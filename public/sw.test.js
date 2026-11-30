// Static contract test for the service worker.
//
// The SW is a raw browser script (no test imports, no build step), so its
// security-critical rules — never cache Supabase/auth traffic, cache name
// generated per build, stale caches swept — are only enforceable by reading
// the file (2026-11-28 audit). This file IS the lint that public/sw.js never
// had while it sat in eslint's `ignores` list.
//
// Behavior is verified live by the Playwright suites in e2e/; this test guards
// the invariants that make those tests meaningful.

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const sw = readFileSync("public/sw.js", "utf8");

describe("public/sw.js (static contract)", () => {
  it("derives the cache name from the build-time placeholder, not a hand-written version", () => {
    // A literal "milk-vNN" would reintroduce the manual-bump bug: returning
    // operators would silently keep an old shell after a release.
    expect(sw).toMatch(/const CACHE = `milk-__SW_VERSION__`/);
    // ...and the placeholder must be present exactly once (scripts/patch-sw.mjs
    // replaces every occurrence; a second one would leave half the file stale).
    expect([...sw.matchAll(/__SW_VERSION__/g)]).toHaveLength(1);
  });

  it("never caches Supabase or API traffic (network-only, pass-through)", () => {
    expect(sw).toContain('parsedUrl.hostname.includes("supabase.co")');
    expect(sw).toMatch(/path\.startsWith\("\/api"\)/);
    expect(sw).toMatch(/path\.startsWith\("\/functions"\)/);
    // The pass-through strategy must NOT be in the handler map: an absent
    // handler means the browser serves the natively (no caching at all).
    expect(sw).not.toMatch(/"pass-through"\s*:\s*_/);
  });

  it("sweeps stale caches by prefix and keeps the current one", () => {
    expect(sw).toMatch(/CACHE_PREFIX/);
    expect(sw).toMatch(/k\.startsWith\(CACHE_PREFIX\) && k !== CACHE/);
  });

  it("keeps caches restricted to same-origin safe asset extensions", () => {
    expect(sw).toMatch(/u\.origin === origin && _isSafeAsset\(u\.pathname\)/);
    expect(sw).toMatch(/\\\.\(js\|css\|json\|png\|svg\|webmanifest\|woff2\?/);
  });

  it("exposes a SKIP_WAITING message hook", () => {
    expect(sw).toMatch(/addEventListener\("message"/);
    expect(sw).toMatch(/"SKIP_WAITING"/);
  });
});