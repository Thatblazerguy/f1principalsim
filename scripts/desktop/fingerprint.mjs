/**
 * Prints a fingerprint of the project's source files. The desktop build is
 * stamped with it; the app recomputes it to tell whether the code has changed
 * since it was built (see src-tauri/src/updater.rs). Covers committed and
 * uncommitted edits; skips files that don't affect the app (docs, ML training,
 * screenshots, SQL).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const IGNORED = [
  /\.md$/i,
  /^strategy_ml\//,
  /^supabase\//,
  /^assets\/screenshots\//,
  /^\.claude\//,
  /^\.github\//,
  /^scripts\/(?!desktop\/)/,
  /\.test\.(js|ts)$/,
];

export function fingerprint(root = projectRoot) {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((f) => f && !IGNORED.some((re) => re.test(f)))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    let content;
    try { content = readFileSync(path.join(root, file)); } catch { continue; } // deleted but still listed
    hash.update(file).update("\0").update(content).update("\0");
  }
  return hash.digest("hex").slice(0, 32);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(fingerprint());
}
