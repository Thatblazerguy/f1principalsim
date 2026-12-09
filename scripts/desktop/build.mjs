/**
 * Builds the Mac app (F1 Manager.app), stamped with what the in-app updater
 * needs: this project folder, a fingerprint of the source, the commit and where
 * node/npm/cargo live. Last line printed: `F1M_APP=<path to the .app>`.
 *
 *   npm run desktop:build      (npm run desktop:install also installs it)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint, projectRoot } from "./fingerprint.mjs";

export const APP_NAME = "F1 Manager";

function git(args) {
  try { return execFileSync("git", args, { cwd: projectRoot, encoding: "utf8" }).trim(); } catch { return ""; }
}

export function build() {
  // 1. Images for offline play (cached; a failure only means fallbacks are shown).
  spawnSync(process.execPath, [path.join(projectRoot, "scripts/desktop/fetch-offline-assets.mjs")], { cwd: projectRoot, stdio: "inherit" });

  // 2. Stamp the build. The fingerprint is taken before building, so edits made
  //    during the build show up as the next update.
  const cargoBin = path.join(os.homedir(), ".cargo/bin");
  const toolPath = [path.dirname(process.execPath), cargoBin, ...(process.env.PATH || "").split(":")]
    .filter((p, i, all) => p && all.indexOf(p) === i)
    .join(":");
  const env = {
    ...process.env,
    PATH: toolPath,
    F1M_PROJECT_DIR: projectRoot,
    F1M_BUILD_FINGERPRINT: fingerprint(),
    F1M_BUILD_COMMIT: git(["rev-parse", "HEAD"]),
    F1M_BUILD_TIME: new Date().toISOString(),
    F1M_TOOL_PATH: toolPath,
  };

  // 3. Build the web game and the .app around it.
  console.log("Building F1 Manager.app…");
  const npx = path.join(path.dirname(process.execPath), "npx");
  const result = spawnSync(existsSync(npx) ? npx : "npx", ["tauri", "build", "--bundles", "app"], { cwd: projectRoot, env, stdio: "inherit" });
  if (result.status !== 0) {
    console.error("Build failed.");
    process.exit(result.status || 1);
  }

  const app = path.join(projectRoot, "src-tauri/target/release/bundle/macos", `${APP_NAME}.app`);
  if (!existsSync(app)) {
    console.error(`Build finished but ${app} is missing.`);
    process.exit(1);
  }
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = build();
  console.log(`F1M_APP=${app}`);
}
