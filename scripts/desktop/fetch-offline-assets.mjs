/**
 * Downloads the images the game normally loads from the internet (driver
 * headshots, country flags) into assets/offline/, so the desktop app works
 * with no connection. The folder is git-ignored: the files are only for your
 * own local build. Files already downloaded are skipped, so re-running is cheap.
 *
 *   node scripts/desktop/fetch-offline-assets.mjs
 */
import { mkdir, writeFile, access } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = path.join(root, "assets/offline");

// Headshot paths come straight from data/drivers.js (STATIC_HEADSHOTS).
const driversSrc = readFileSync(path.join(root, "data/drivers.js"), "utf8");
const block = driversSrc.match(/const STATIC_HEADSHOTS = \{([\s\S]*?)\};/)?.[1] || "";
const headshotPaths = [...block.matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]);
const headshotUrl = (p) => `https://media.formula1.com/content/dam/fom-website/drivers/${p}.png.transform/2col/image.png`;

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

async function main() {
  await mkdir(path.join(outDir, "headshots"), { recursive: true });
  await mkdir(path.join(outDir, "flags"), { recursive: true });

  const headshotJobs = headshotPaths.map((p) => ({
    url: headshotUrl(p),
    file: path.join(outDir, "headshots", `${p.split("/").pop()}.png`),
  }));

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
  const f = await runAll(flagJobs);
  console.log(`Offline assets: headshots ${h.ok} new, ${h.skip} cached; flags ${f.ok} new, ${f.skip} cached.`);
  const failed = [...h.failed, ...f.failed];
  if (failed.length) console.log(`Not downloaded (the game shows a fallback): ${failed.join(", ")}`);
}

main();
