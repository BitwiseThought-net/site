"use strict";
// The command line of endpoints/hooks/plex/plex.js (`npm run plex-url` and `npm run plex-rotate`): it runs the
// file directly, as a child process, against the in-memory database.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const PLEX_JS = path.join("endpoints", "hooks", "plex", "plex.js");
const PRELOAD = path.join(ROOT, "testlib", "preload-mongo-stub.js");

function run(command, args, { env = {} } = {}) {
  const base = { ...process.env, NODE_OPTIONS: `--require ${PRELOAD}` };
  for (const key of ["PUBLIC_URL", "STUB_MONGO_FAIL_CONNECT", "MONGO_URI"]) delete base[key];
  return spawnSync(command, args, { cwd: ROOT, env: { ...base, ...env }, encoding: "utf8", timeout: 15000 });
}

describe("plex.js as a command (show, rotate)", () => {
  const cli = (args, env) => run(process.execPath, [PLEX_JS, ...args], { env });

  it("`show` prints just the webhook URL on stdout", () => {
    const r = cli(["show"], { PUBLIC_URL: "https://site.example" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^https:\/\/site\.example\/hooks\/plex\/[0-9a-f]{32}\n$/);
  });

  it("`show` is the default command", () => {
    const r = cli([], { PUBLIC_URL: "https://site.example" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^https:\/\/site\.example\/hooks\/plex\/[0-9a-f]{32}\n$/);
  });

  it("uses a placeholder host and says how to fix it when PUBLIC_URL is not set", () => {
    const r = cli(["show"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^https:\/\/<your-site>\/hooks\/plex\/[0-9a-f]{32}\n$/);
    assert.match(r.stderr, /PUBLIC_URL/);
  });

  it("`rotate` prints a new URL and reminds you to restart the app", () => {
    const r = cli(["rotate"], { PUBLIC_URL: "https://site.example" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^https:\/\/site\.example\/hooks\/plex\/[0-9a-f]{32}\n$/);
    assert.match(r.stderr, /[Rr]estart/);
  });

  it("shows usage and exits 2 for an unknown command", () => {
    const r = cli(["bogus"]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Usage: node endpoints\/hooks\/plex\/plex\.js/);
  });

  it("exits 1 with a message when the database is unreachable", () => {
    const r = cli(["show"], { STUB_MONGO_FAIL_CONNECT: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Error:/);
  });
});
