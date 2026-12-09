/**
 * Builds F1 Manager.app, installs it into /Applications (or ~/Applications if
 * that is not writable), pins it to the Dock and opens it. Your saves live
 * outside the app, so reinstalling never touches them.
 *
 *   npm run desktop:install              build + install + pin to Dock + open
 *   npm run desktop:install -- --no-dock skip the Dock pin
 *   npm run desktop:install -- --no-open don't open it afterwards
 */
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_NAME, build } from "./build.mjs";

const args = new Set(process.argv.slice(2));

function isRunning() {
  return spawnSync("pgrep", ["-f", `${APP_NAME}.app/Contents/MacOS/`]).status === 0;
}

function installDir() {
  try {
    accessSync("/Applications", constants.W_OK);
    return "/Applications";
  } catch {
    const dir = path.join(os.homedir(), "Applications");
    mkdirSync(dir, { recursive: true });
    return dir;
  }
}

function pinToDock(appPath) {
  const url = `file://${encodeURI(appPath)}/`;
  let current = "";
  try { current = execFileSync("defaults", ["read", "com.apple.dock", "persistent-apps"], { encoding: "utf8" }); } catch { /* no Dock prefs yet */ }
  if (current.includes(encodeURI(appPath)) || current.includes(appPath)) {
    console.log("Already in the Dock.");
    return;
  }
  const tile = `<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>${url}</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>`;
  execFileSync("defaults", ["write", "com.apple.dock", "persistent-apps", "-array-add", tile]);
  spawnSync("killall", ["Dock"]);
  console.log("Pinned to the Dock.");
}

if (isRunning()) {
  console.error(`${APP_NAME} is running. Quit it (⌘Q), or use F1 Manager > Check for Updates… inside the app.`);
  process.exit(1);
}

const built = build();
const dest = path.join(installDir(), `${APP_NAME}.app`);
if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
execFileSync("ditto", [built, dest]);
console.log(`Installed ${dest}`);

if (!args.has("--no-dock")) pinToDock(dest);
if (!args.has("--no-open")) spawnSync("open", [dest]);
