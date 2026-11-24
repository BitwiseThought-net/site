"use strict";
// The command-line helpers: seed.js, scripts/add-record.sh, scripts/test-image.sh and the
// command line of endpoints/hooks/plex.js. They run as child processes against the in-memory database.
//
// The shell scripts are exercised in the layout the Docker image uses, where add-record.sh,
// test-image.sh and seed.js sit in the same folder (the scripts `cd` to their own folder).

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PRELOAD = path.join(ROOT, "testlib", "preload-mongo-stub.js");
const HAS_BASH = spawnSync("bash", ["--version"]).status === 0;

function run(command, args, { cwd = ROOT, env = {} } = {}) {
  const base = { ...process.env, NODE_OPTIONS: `--require ${PRELOAD}` };
  for (const key of ["DRY_RUN", "TEST_URL", "PUBLIC_URL", "STUB_MONGO_FAIL_CONNECT", "MONGO_URI", "API_TOKEN"]) delete base[key];
  return spawnSync(command, args, { cwd, env: { ...base, ...env }, encoding: "utf8", timeout: 15000 });
}
const seed = (args, env) => run(process.execPath, ["seed.js", ...args], { env });

describe("seed.js", () => {
  it("prints usage and exits 1 without arguments", () => {
    const r = seed([]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /usage: node seed\.js <image-url> \[/);
  });

  it("with DRY_RUN=1 shows what it would insert and touches no database", () => {
    const r = seed(["https://example.com/a.png", "30s"], { DRY_RUN: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\(dry run\)/);
    assert.match(r.stdout, /"url":"https:\/\/example\.com\/a\.png"/);
    assert.match(r.stdout, /expires in 30s/);
  });

  it("reads a bare number as hours", () => {
    const r = seed(["/test/teapot.png", "2"], { DRY_RUN: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /expires in 7200s/);
  });

  it("defaults to 24 hours when no expiry is given", () => {
    const r = seed(["/test/teapot.png"], { DRY_RUN: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /expires in 86400s/);
  });

  it("warns, but still proceeds, when the expiry is already in the past", () => {
    const r = seed(["/test/teapot.png", "2000-01-01T00:00:00Z"], { DRY_RUN: "1" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout + r.stderr, /already in the past/);
  });

  it("refuses unsafe URLs with exit 1 and a reason", () => {
    for (const url of ["javascript:alert(1)", "//evil.example/x.png", "/\t/evil.example/x.png", "https://u:p@example.com/a.png", "example.com/a.png"]) {
      const r = seed([url, "30s"], { DRY_RUN: "1" });
      assert.equal(r.status, 1, url);
      assert.match(r.stderr, /^Error: /m);
    }
  });

  it("refuses an expiry it cannot understand", () => {
    const r = seed(["/test/teapot.png", "soon"], { DRY_RUN: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not understand expiry/);
  });

  it("inserts a record when not a dry run", () => {
    const r = seed(["https://example.com/a.png", "30s"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Inserted/);
  });

  it("exits 1 with a message when the database is unreachable", () => {
    const r = seed(["https://example.com/a.png", "30s"], { STUB_MONGO_FAIL_CONNECT: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Error:/);
  });
});

describe("shell helpers", { skip: !HAS_BASH && "bash not available" }, () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bwt-scripts-"));
    for (const [from, to] of [["scripts/add-record.sh", "add-record.sh"], ["scripts/test-image.sh", "test-image.sh"], ["seed.js", "seed.js"]]) {
      fs.copyFileSync(path.join(ROOT, from), path.join(dir, to));
      fs.chmodSync(path.join(dir, to), 0o755);
    }
    fs.cpSync(path.join(ROOT, "lib"), path.join(dir, "lib"), { recursive: true });
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const add = (args, env = {}) => run("bash", ["add-record.sh", ...args], { cwd: dir, env: { DRY_RUN: "1", ...env } });

  it("add-record.sh shows usage and exits 2 without a URL", () => {
    const r = add([]);
    assert.equal(r.status, 2);
    assert.match(r.stderr + r.stdout, /Usage/);
  });

  it("add-record.sh passes a valid URL and expiry on to seed.js", () => {
    const r = add(["https://example.com/a.png", "30s"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\(dry run\)/);
    assert.match(r.stdout, /example\.com\/a\.png/);
  });

  it("add-record.sh refuses something that is not a URL or site path, with exit 2", () => {
    for (const url of ["ftp://example.com/a.png", "example.com/a.png", "javascript:alert(1)"]) {
      const r = add([url, "30s"]);
      assert.equal(r.status, 2, url);
    }
  });

  it("add-record.sh refuses an expiry it cannot understand, with exit 2", () => {
    const r = add(["https://example.com/a.png", "soon"]);
    assert.equal(r.status, 2);
  });

  it("test-image.sh adds the teapot test record for 15 seconds", () => {
    const r = run("bash", ["test-image.sh"], { cwd: dir, env: { DRY_RUN: "1" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout + r.stderr, /teapot\.png/);
    assert.match(r.stdout, /expires in 15s/);
  });

  it("test-image.sh uses TEST_URL when it is set", () => {
    const r = run("bash", ["test-image.sh"], { cwd: dir, env: { DRY_RUN: "1", TEST_URL: "https://example.com/other.png" } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout + r.stderr, /example\.com\/other\.png/);
  });
});

describe("endpoints/hooks/plex.js as a command (show, rotate)", () => {
  const cli = (args, env) => run(process.execPath, ["endpoints/hooks/plex.js", ...args], { env });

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
    assert.match(r.stderr, /Usage: node endpoints\/hooks\/plex\.js/);
  });

  it("exits 1 with a message when the database is unreachable", () => {
    const r = cli(["show"], { STUB_MONGO_FAIL_CONNECT: "1" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Error:/);
  });
});

describe("package.json scripts", () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;

  it("every `node <file>` script points at a file that exists (a refactor can break these silently)", () => {
    const targets = Object.entries(scripts)
      .map(([name, cmd]) => [name, /^node\s+(\S+\.js)\b/.exec(cmd)])
      .filter(([, m]) => m);
    assert.ok(targets.length >= 3, "start, plex-url and plex-rotate");
    for (const [name, m] of targets) assert.ok(fs.existsSync(path.join(ROOT, m[1])), `npm run ${name} -> ${m[1]} is missing`);
  });

  it("npm run plex-url runs the same command the tests above exercise", () => {
    assert.equal(scripts["plex-url"], "node endpoints/hooks/plex.js show");
    assert.equal(scripts["plex-rotate"], "node endpoints/hooks/plex.js rotate");
  });
});
