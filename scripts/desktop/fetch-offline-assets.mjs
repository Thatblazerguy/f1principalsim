/**
 * Downloads the images the game normally loads from the internet (driver
 * headshots, country flags) into assets/offline/, so the desktop app works
 * with no connection. The folder is git-ignored: the files are only for your
 * own local build. Files already downloaded are skipped, so re-running is cheap.
 *
 * Fallback headshots (data/fallbackHeadshots.js) end up as transparent PNGs in
 * headshots-alt/: cutouts are downloaded as they are; plain photos are saved
 * to headshots-alt/src/ and the person is cut out with macOS Vision
 * (lift-subject.swift). Off macOS, or if that fails, the plain photo is used.
 *
 *   node scripts/desktop/fetch-offline-assets.mjs
 */
import { mkdir, writeFile, access, readdir, rm, copyFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "assets/offline");

// Headshot paths come straight from data/drivers.js (STATIC_HEADSHOTS).
const driversSrc = readFileSync(path.join(root, "data/drivers.js"), "utf8");
const block = driversSrc.match(/const STATIC_HEADSHOTS = \{([\s\S]*?)\};/)?.[1] || "";
const headshotPaths = [...block.matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]);
const headshotUrl = (p) => `https://media.formula1.com/content/dam/fom-website/drivers/${p}.png.transform/2col/image.png`;

// Fallback headshots for drivers with no official one (data/fallbackHeadshots.js).
const { CUTOUT_HEADSHOT_FILES, FALLBACK_HEADSHOT_FILES, FALLBACK_HEADSHOT_NAMES, fallbackHeadshotKey, fallbackHeadshotRemoteUrl } = await import(
  pathToFileURL(path.join(root, "data/fallbackHeadshots.js")).href
);

const exists = (f) => access(f).then(() => true, () => false);

async function download(url, file) {
  if (await exists(file)) return "skip";
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return `HTTP ${res.status}`;
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    return "ok";
  } catch (err) {
    return err.message;
  }
}

async function runAll(jobs, limit = 8) {
  const results = { ok: 0, skip: 0, failed: [] };
  let i = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < jobs.length) {
      const job = jobs[i++];
      const r = await download(job.url, job.file);
      if (r === "ok" || r === "skip") results[r] += 1;
      else results.failed.push(`${path.basename(job.file)} (${r})`);
    }
  }));
  return results;
}

/** Cuts the person out of each downloaded photo that has no cutout yet. Returns how many were made. */
async function liftPhotos(jobs, altDir) {
  const todo = [];
  for (const j of jobs) {
    const out = path.join(altDir, `${j.key}.png`);
    if ((await exists(j.file)) && !(await exists(out))) todo.push([j.file, out]);
  }
  let made = 0;
  if (todo.length && process.platform === "darwin") {
    try {
      const log = execFileSync("swift", [path.join(root, "scripts/desktop/lift-subject.swift"), ...todo.flat()], { encoding: "utf8" });
      made = log.split("\n").filter((l) => l.startsWith("ok ")).length;
      log.split("\n").filter((l) => l.startsWith("fail ")).forEach((l) => console.warn(`Cutout ${l}`));
    } catch (err) {
      console.warn(`Subject lifting unavailable (${err.message.split("\n")[0]}); using plain photos.`);
    }
  }
  // Anything still without a cutout uses the plain photo.
  for (const [src, out] of todo) {
    if (!(await exists(out))) await copyFile(src, out.replace(/\.png$/, path.extname(src)));
  }
  return made;
}

/** Keeps one file per driver in headshots-alt/ (the .png cutout wins) and drops drivers no longer listed. */
async function pruneAlt(altDir, keys) {
  const files = (await readdir(altDir, { withFileTypes: true })).filter((d) => d.isFile()).map((d) => d.name);
  for (const f of files) {
    const key = f.replace(/\.[^.]+$/, "");
    const stale = !keys.has(key) || (!f.endsWith(".png") && files.includes(`${key}.png`));
    if (stale) await rm(path.join(altDir, f));
  }
}

async function main() {
  await mkdir(path.join(outDir, "headshots"), { recursive: true });
  await mkdir(path.join(outDir, "flags"), { recursive: true });
  const altDir = path.join(outDir, "headshots-alt");
  const srcDir = path.join(altDir, "src");
  await mkdir(srcDir, { recursive: true });

  const headshotJobs = headshotPaths.map((p) => ({
    url: headshotUrl(p),
    file: path.join(outDir, "headshots", `${p.split("/").pop()}.png`),
  }));

  // Cutouts go straight to headshots-alt/<key>.png; plain photos to src/ for lifting.
  const altJobs = FALLBACK_HEADSHOT_NAMES.map((name) => {
    const key = fallbackHeadshotKey(name);
    const cutout = Boolean(CUTOUT_HEADSHOT_FILES[name]);
    const ext = cutout ? ".png" : path.extname(FALLBACK_HEADSHOT_FILES[name]).toLowerCase();
    return { url: fallbackHeadshotRemoteUrl(name), key, cutout, ext, file: path.join(cutout ? altDir : srcDir, `${key}${ext}`) };
  });

  let flagCodes = [];
  try {
    const res = await fetch("https://flagcdn.com/en/codes.json", { signal: AbortSignal.timeout(15000) });
    flagCodes = Object.keys(await res.json()).filter((c) => /^[a-z]{2}$/.test(c));
  } catch (err) {
    console.warn(`Flag list unavailable (${err.message}); keeping any flags already downloaded.`);
  }
  const flagJobs = flagCodes.map((code) => ({
    url: `https://flagcdn.com/w80/${code}.png`,
    file: path.join(outDir, "flags", `${code}.png`),
  }));

  const h = await runAll(headshotJobs);
  const a = await runAll(altJobs);
  const lifted = await liftPhotos(altJobs.filter((j) => !j.cutout), altDir);
  await pruneAlt(altDir, new Set(altJobs.map((j) => j.key)));
  const f = await runAll(flagJobs);
  console.log(`Offline assets: headshots ${h.ok} new, ${h.skip} cached; fallback headshots ${a.ok} new, ${a.skip} cached, ${lifted} cut out; flags ${f.ok} new, ${f.skip} cached.`);
  const failed = [...h.failed, ...a.failed, ...f.failed];
  if (failed.length) console.log(`Not downloaded (the game shows a fallback): ${failed.join(", ")}`);
}

main();
