// scripts/patch-sw.mjs — stamp the service-worker cache name after `vite build`.
//
// Why this exists (2026-11-28 audit): the SW's CACHE name was a hand-maintained
// "milk-v30" string. Forgetting to bump it means a returning operator's SW
// keeps its old shell and old content-hashed bundle names forever — a silent
// staleness bug with no visible error. A hand-edited counter cannot solve a
// problem that is "did the human remember".
//
// Vite's `define` cannot help here: `public/` is copied to `dist/` byte-for-byte
// and is not part of the module graph, so the placeholder must be replaced as a
// post-build file transformation.
//
// The generated name is derived from the git commit + branch. It deliberately
// does NOT fall back to a generic value: if both builds share one cache name, no
// client ever sees a fresh shell. Unknown version => throw, failing the build.
//
// Writes dist/version.json so the deploy job can log/verify what it shipped.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const DIST = "dist";
const placeholder = "__SW_VERSION__";

function git(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null; // not a git repo, or git unavailable
  }
}

const commit = git(["rev-parse", "--short", "HEAD"]);
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
const dirty = git(["status", "--porcelain"]);

if (!commit) {
  throw new Error(
    "patch-sw: cannot determine the build version — no git HEAD. Refusing to write a generic CACHE name (every build would share it).",
  );
}

// Branch names can contain characters that are awkward in a cache key
// (/ and spaces); keep it shell/log-safe.
const safeBranch =
  branch && branch !== "HEAD" ? branch.replace(/[^\w.-]+/g, "-") : "detached";
const marker = dirty
  ? `${commit}-${safeBranch}-dirty`
  : `${commit}-${safeBranch}`;

const swPath = join(DIST, "sw.js");
if (!existsSync(swPath)) {
  throw new Error(`patch-sw: ${swPath} not found — run vite build first.`);
}

const source = readFileSync(swPath, "utf8");
if (!source.includes(placeholder)) {
  throw new Error(
    `patch-sw: ${placeholder} not found in ${swPath} — the service worker's CACHE constant must be built from the placeholder, not a hand-written value.`,
  );
}

const patched = source.replaceAll(placeholder, marker);
writeFileSync(swPath, patched, "utf8");

writeFileSync(
  join(DIST, "version.json"),
  JSON.stringify({ version: marker, commit, branch, dirty: !!dirty }, null, 2) +
    "\n",
  "utf8",
);

console.log(`patch-sw: CACHE -> milk-${marker} (dirty=${!!dirty})`);