"use strict";
// Settings that must stop the server at startup with a clear message instead of running half-configured.
// Each case starts the real server.js in a child process (against the in-memory database) and
// checks the exit code and message.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PRELOAD = path.join(ROOT, "testlib", "preload-mongo-stub.js");

function runServer(env) {
  const clean = { ...process.env };
  for (const key of ["API_ENDPOINT", "API_BACKGROUND_ENDPOINT", "MONGO_COLLECTION", "MONGO_BACKGROUND_COLLECTION", "API_TOKEN", "DEFAULT_EXPIRY", "PUBLIC_URL", "TRUST_PROXY", "PORT", "MONGO_URI", "STUB_MONGO_FAIL_CONNECT", "STUB_MONGO_FAIL_INDEX"]) delete clean[key];
  return spawnSync(process.execPath, ["-r", PRELOAD, "server.js"], {
    cwd: ROOT, env: { ...clean, PORT: "0", ...env }, encoding: "utf8", timeout: 15000,
  });
}

// Each endpoint that accepts records has its own path setting; both are checked the same way.
for (const [file, setting] of [["mind.js", "API_ENDPOINT"], ["background.js", "API_BACKGROUND_ENDPOINT"]]) {
  describe(setting, () => {
    const bad = [
      "api/mind",                    // no leading slash
      "/",                           // nothing after the slash
      "/api/*", "/api/:id", "/api/(x)", "/api/a?b=1", "/api/a#b", "/api/a b", // characters that would make it a route pattern or a URL
      "/api//mind", "/api/../x", "/api/./x", "/a/.", // empty or dot segments
      "/" + "a".repeat(101),                            // too long
    ];
    for (const endpoint of bad) {
      it(`refuses to start with ${JSON.stringify(endpoint.length > 30 ? endpoint.slice(0, 20) + "…" : endpoint)}`, () => {
        const r = runServer({ API_TOKEN: "t".repeat(40), [setting]: endpoint });
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stderr, new RegExp(`${file.replace(".", "\\.")}: ${setting}`), "names the endpoint file and the setting");
      });
    }

    it("is checked even while the API is disabled (no token), so a typo is caught early", () => {
      const r = runServer({ [setting]: "api/mind" });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, new RegExp(setting));
    });
  });
}

describe("DEFAULT_EXPIRY", () => {
  for (const value of ["banana", "0s", "-5m", "1.5h"]) {
    it(`refuses to start with ${JSON.stringify(value)}`, () => {
      const r = runServer({ DEFAULT_EXPIRY: value });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stderr, /DEFAULT_EXPIRY/);
    });
  }
});

describe("database", () => {
  it("exits with an error message if MongoDB cannot be reached, instead of serving without it", () => {
    const r = runServer({ STUB_MONGO_FAIL_CONNECT: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Could not connect to MongoDB/);
  });
});
