"use strict";
// The endpoint loader (lib/endpoints.js): which files it picks up, how it reports and isolates failures,
// and how it stops two files from serving the same route. Each test builds a throwaway endpoints folder.

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadEndpoints, discover } = require("../lib/endpoints");

const made = [];
afterEach(() => { for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

/** Create a folder named `endpoints` holding the given { "relative/path": "file contents" }. */
function makeDir(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bwt-endpoints-"));
  made.push(root);
  const dir = path.join(root, "endpoints");
  fs.mkdirSync(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

// An endpoint file that serves GET <route> with the given text.
const serving = (route, text = route, extra = "") => `module.exports = { ${extra} register(router) { router.get(${JSON.stringify(route)}, (req, res) => res.send(${JSON.stringify(text)})); } };`;

function capture() {
  const lines = [];
  return { lines, log: { log: (m) => lines.push(`log: ${m}`), error: (m) => lines.push(`error: ${m}`) } };
}

/** Load a folder and serve the result, so tests can check what is really reachable. */
async function load(files, { ctx = {} } = {}) {
  const dir = makeDir(files);
  const router = express.Router();
  const { lines, log } = capture();
  const results = await loadEndpoints({ dir, router, ctx, log });
  const app = express();
  app.use(router);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; };
  const stop = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return { results, lines, get, stop, dir, base };
}

const statusOf = (results) => Object.fromEntries(results.map((r) => [r.rel, r.status]));

describe("which files are endpoints", () => {
  it("loads every .js file, including subfolders, in alphabetical order of path", async () => {
    const { results, get, stop } = await load({
      "b.js": serving("/b"),
      "a.js": serving("/a"),
      "hooks/c.js": serving("/c"),
      "10-first.js": serving("/first"),
    });
    try {
      assert.deepEqual(results.map((r) => r.rel), ["10-first.js", "a.js", "b.js", "hooks/c.js"]);
      assert.ok(results.every((r) => r.status === "loaded" && r.routes === 1));
      for (const route of ["/first", "/a", "/b", "/c"]) assert.equal((await get(route)).text, route);
    } finally { await stop(); }
  });

  it("ignores names starting with _ or ., node_modules, and files that do not end in .js", async () => {
    const dir = makeDir({
      "ok.js": serving("/ok"),
      "_helpers.js": "throw new Error('must not be loaded');",
      ".hidden.js": "throw new Error('must not be loaded');",
      "_private/inside.js": "throw new Error('must not be loaded');",
      ".git/hook.js": "throw new Error('must not be loaded');",
      "node_modules/pkg/index.js": "throw new Error('must not be loaded');",
      "README.md": "# not an endpoint",
      "old.js.bak": "throw new Error('must not be loaded');",
      "notes.txt": "x",
      "backup.js~": "x",
      "ok.json": "{}",
    });
    assert.deepEqual(discover(dir), [{ rel: "ok.js", kind: "endpoint" }]);
  });

  it("never loads test files, so an endpoint's tests can sit in its own folder", async () => {
    const throws = "throw new Error('a test file must not be loaded as an endpoint');";
    const dir = makeDir({
      "hooks/demo/demo.js": serving("/demo"),
      "hooks/demo/demo.test.js": throws,
      "hooks/demo/settings.test.js": throws,
      "logo.test.js": throws,
      "deep/er/thing.test.js": throws,
    });
    assert.deepEqual(discover(dir), [{ rel: "hooks/demo/demo.js", kind: "endpoint" }]);
    const { results, get, stop } = await load({ "hooks/demo/demo.js": serving("/demo"), "hooks/demo/demo.test.js": throws });
    try {
      assert.deepEqual(results.map((r) => r.rel), ["hooks/demo/demo.js"]);
      assert.equal((await get("/demo")).text, "/demo");
    } finally { await stop(); }
  });

  it("never looks inside a folder named test, tests or __tests__, whatever the files in it are called", async () => {
    const throws = "throw new Error('nothing inside a test folder may be loaded');";
    const dir = makeDir({
      "hooks/demo/demo.js": serving("/demo"),
      "hooks/demo/test/helper.js": throws,
      "hooks/demo/test/fixtures/data.js": throws,
      "hooks/demo/tests/one.js": throws,
      "hooks/demo/__tests__/two.js": throws,
      "test/top.js": throws,
    });
    assert.deepEqual(discover(dir), [{ rel: "hooks/demo/demo.js", kind: "endpoint" }]);
  });

  it("a folder merely containing 'test' in its name is still looked at", async () => {
    const dir = makeDir({ "hooks/contest/contest.js": serving("/contest"), "latest/latest.js": serving("/latest") });
    assert.deepEqual(discover(dir).map((e) => e.rel), ["hooks/contest/contest.js", "latest/latest.js"]);
  });

  it("a whole folder whose name starts with _ is switched off, tests and all", async () => {
    const dir = makeDir({ "hooks/_demo/demo.js": "throw new Error('must not be loaded');", "hooks/live/live.js": serving("/live") });
    assert.deepEqual(discover(dir), [{ rel: "hooks/live/live.js", kind: "endpoint" }]);
  });

  it("lists a file renamed to .disabled but never loads it", async () => {
    const dir = makeDir({ "a.js": serving("/a"), "demo.js.disabled": "throw new Error('must not be loaded');" });
    assert.deepEqual(discover(dir), [
      { rel: "a.js", kind: "endpoint" },
      { rel: "demo.js.disabled", kind: "disabled-file" },
    ]);
    const { results, stop } = await load({ "demo.js.disabled": "throw new Error('must not be loaded');" });
    await stop();
    assert.deepEqual(results, [{ rel: "demo.js.disabled", status: "disabled", reason: "renamed to .disabled" }]);
  });

  it("does not follow symbolic links, so a link cannot pull in code from elsewhere", async (t) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "bwt-outside-"));
    made.push(outside);
    fs.writeFileSync(path.join(outside, "evil.js"), "throw new Error('must not be loaded');");
    const dir = makeDir({ "ok.js": serving("/ok") });
    try {
      fs.symlinkSync(path.join(outside, "evil.js"), path.join(dir, "linked.js"));
      fs.symlinkSync(outside, path.join(dir, "linked-dir"));
    } catch (err) {
      return t.skip(`cannot create symlinks here: ${err.code}`);
    }
    assert.deepEqual(discover(dir).map((e) => e.rel), ["ok.js"]);
  });

  it("treats a missing or empty folder as 'none found', not an error", async () => {
    const missing = path.join(os.tmpdir(), "bwt-does-not-exist-" + process.pid);
    const a = capture();
    assert.deepEqual(await loadEndpoints({ dir: missing, router: express.Router(), ctx: {}, log: a.log }), []);
    assert.deepEqual(a.lines, [`log: Endpoints (${path.basename(missing)}/): none found`]);

    const { results, lines, stop } = await load({});
    await stop();
    assert.deepEqual(results, []);
    assert.deepEqual(lines, ["log: Endpoints (endpoints/): none found"]);
  });
});

describe("enabled()", () => {
  it("false switches the endpoint off, and register() is never called", async () => {
    const { results, get, stop } = await load({
      "off.js": 'module.exports = { enabled: () => false, register() { throw new Error("must not run"); } };',
    });
    try {
      assert.deepEqual(results, [{ rel: "off.js", status: "disabled", reason: "enabled() returned false" }]);
      assert.equal((await get("/anything")).status, 404);
    } finally { await stop(); }
  });

  it("a string switches it off and is shown as the reason", async () => {
    const { results, stop } = await load({
      "off.js": 'module.exports = { enabled: () => "FEATURE=off", register() { throw new Error("must not run"); } };',
    });
    await stop();
    assert.deepEqual(results, [{ rel: "off.js", status: "disabled", reason: "FEATURE=off" }]);
  });

  it("true, or returning nothing, leaves it on; an async enabled() is awaited", async () => {
    const { results, stop } = await load({
      "a.js": serving("/a", "a", "enabled: () => true,"),
      "b.js": serving("/b", "b", "enabled: () => undefined,"),
      "c.js": serving("/c", "c", "enabled: async () => { await null; return true; },"),
      "d.js": serving("/d", "d", "enabled: async () => 'async says no',"),
    });
    await stop();
    assert.deepEqual(statusOf(results), { "a.js": "loaded", "b.js": "loaded", "c.js": "loaded", "d.js": "disabled" });
  });

  it("an enabled() that throws is reported as failed and does not stop the others", async () => {
    const { results, stop } = await load({
      "a.js": 'module.exports = { enabled() { throw new Error("cannot decide"); }, register() {} };',
      "b.js": serving("/b"),
    });
    await stop();
    assert.deepEqual(results[0], { rel: "a.js", status: "failed", reason: "cannot decide" });
    assert.equal(results[1].status, "loaded");
  });

  it("receives the same ctx object that register() gets", async () => {
    const ctx = { marker: "shared" };
    const seen = [];
    global.__loaderSeen = seen;
    const { stop } = await load({
      "a.js": "module.exports = { enabled(ctx) { global.__loaderSeen.push(ctx); return true; }, register(router, ctx) { global.__loaderSeen.push(ctx); } };",
    }, { ctx });
    await stop();
    delete global.__loaderSeen;
    assert.equal(seen.length, 2);
    assert.ok(seen.every((c) => c === ctx));
  });
});

describe("failures are contained", () => {
  it("a file that throws while loading is reported with one line of the message, and skipped", async () => {
    const { results, lines, get, stop } = await load({
      "a.js": "throw new Error('first line\\nsecond line with detail');",
      "b.js": serving("/b"),
    });
    try {
      assert.deepEqual(results[0], { rel: "a.js", status: "failed", reason: "could not load: first line" });
      assert.equal((await get("/b")).text, "/b");
      assert.ok(lines.some((l) => l.startsWith("error:") && l.includes("failed") && l.includes("a.js")), lines.join("\n"));
    } finally { await stop(); }
  });

  it("a syntax error in one file does not stop the site", async () => {
    const { results, stop } = await load({ "a.js": "module.exports = {", "b.js": serving("/b") });
    await stop();
    assert.equal(results[0].status, "failed");
    assert.match(results[0].reason, /^could not load:/);
    assert.equal(results[1].status, "loaded");
  });

  it("a file without a register() function is reported", async () => {
    const { results, stop } = await load({
      "a.js": "module.exports = {};",
      "b.js": "module.exports = null;",
      "c.js": "module.exports = { register: 'not a function' };",
      "d.js": "module.exports = function () {};",
    });
    await stop();
    for (const r of results) assert.deepEqual(r, { rel: r.rel, status: "failed", reason: "does not export register(router, ctx)" });
  });

  it("when register() throws, none of that file's routes are mounted, even ones added before the throw", async () => {
    const { results, get, stop } = await load({
      "half.js": 'module.exports = { register(router) { router.get("/half", (q, r) => r.send("stray")); throw new Error("went wrong"); } };',
      "ok.js": serving("/ok"),
    });
    try {
      assert.deepEqual(results[0], { rel: "half.js", status: "failed", reason: "went wrong" });
      assert.equal((await get("/half")).status, 404, "no stray route left behind");
      assert.equal((await get("/ok")).status, 200);
    } finally { await stop(); }
  });

  it("an async register() that rejects is handled the same way", async () => {
    const { results, get, stop } = await load({
      "a.js": 'module.exports = { async register(router) { router.get("/a", (q, r) => r.send("stray")); await null; throw new Error("late failure"); } };',
    });
    try {
      assert.deepEqual(results[0], { rel: "a.js", status: "failed", reason: "late failure" });
      assert.equal((await get("/a")).status, 404);
    } finally { await stop(); }
  });

  it("a thrown value that is not an Error is still reported", async () => {
    const { results, stop } = await load({ "a.js": 'module.exports = { register() { throw "just a string"; } };' });
    await stop();
    assert.deepEqual(results[0], { rel: "a.js", status: "failed", reason: "just a string" });
  });

  it("an error marked fatal stops everything, naming the file", async () => {
    const dir = makeDir({
      "a.js": serving("/a"),
      "records.js": 'module.exports = { register() { throw Object.assign(new Error("API_ENDPOINT is wrong"), { fatal: true }); } };',
      "z.js": serving("/z"),
    });
    await assert.rejects(
      loadEndpoints({ dir, router: express.Router(), ctx: {}, log: capture().log }),
      { message: "records.js: API_ENDPOINT is wrong" }
    );
  });

  it("a fatal error from enabled() stops everything too", async () => {
    const dir = makeDir({ "a.js": 'module.exports = { enabled() { throw Object.assign(new Error("bad config"), { fatal: true }); }, register() {} };' });
    await assert.rejects(loadEndpoints({ dir, router: express.Router(), ctx: {}, log: capture().log }), { message: "a.js: bad config" });
  });
});

describe("route conflicts", () => {
  it("the second file claiming a route is refused, and the first keeps serving it", async () => {
    const { results, get, stop } = await load({ "a.js": serving("/x", "from a"), "b.js": serving("/x", "from b") });
    try {
      assert.equal(results[0].status, "loaded");
      assert.equal(results[1].status, "failed");
      assert.match(results[1].reason, /^route conflict: GET \/x is already served by a\.js$/);
      assert.equal((await get("/x")).text, "from a");
    } finally { await stop(); }
  });

  it("a refused file loses all its routes, not just the clashing one", async () => {
    const { results, get, stop } = await load({
      "a.js": serving("/x"),
      "b.js": 'module.exports = { register(router) { router.get("/only-b", (q, r) => r.send("b")); router.get("/x", (q, r) => r.send("b")); } };',
    });
    try {
      assert.equal(results[1].status, "failed");
      assert.equal((await get("/only-b")).status, 404);
    } finally { await stop(); }
  });

  it("matches paths ignoring case and a trailing slash, as Express does", async () => {
    const { results, stop } = await load({ "a.js": serving("/Thing"), "b.js": serving("/thing/") });
    await stop();
    assert.equal(results[1].status, "failed");
    assert.match(results[1].reason, /GET \/thing is already served by a\.js/);
  });

  it("the same path with a different method is not a conflict", async () => {
    const { results, get, stop, base } = await load({
      "a.js": serving("/same", "get"),
      "b.js": 'module.exports = { register(router) { router.post("/same", (q, r) => r.send("post")); } };',
    });
    try {
      assert.deepEqual(statusOf(results), { "a.js": "loaded", "b.js": "loaded" });
      assert.equal((await get("/same")).text, "get");
      const post = await fetch(`${base}/same`, { method: "POST" });
      assert.equal(await post.text(), "post");
    } finally { await stop(); }
  });

  it("never prints a secret-looking path segment in the conflict message", async () => {
    const secret = "0123456789abcdef0123456789abcdef";
    const { results, lines, stop } = await load({ "a.js": serving(`/hooks/${secret}`), "b.js": serving(`/hooks/${secret}`) });
    await stop();
    assert.match(results[1].reason, /GET \/hooks\/… is already served by a\.js/);
    assert.ok(!results[1].reason.includes(secret));
    assert.ok(!lines.join("\n").includes(secret));
  });

  it("counts a file's several routes (2 routes) correctly in the summary", async () => {
    const { results, lines, stop } = await load({
      "two.js": 'module.exports = { register(r) { r.get("/one", (q, s) => s.end()); r.post("/two", (q, s) => s.end()); } };',
    });
    await stop();
    assert.equal(results[0].routes, 2);
    assert.ok(lines.includes("log:   loaded   two.js (2 routes)"), lines.join("\n"));
  });
});

describe("the startup summary", () => {
  it("lists every file with its status, sending only failures to the error log", async () => {
    const { lines, stop } = await load({
      "a.js": serving("/a"),
      "b.js": 'module.exports = { enabled: () => "B=off", register() {} };',
      "c.js": "throw new Error('nope');",
      "d.js.disabled": "",
    });
    await stop();
    assert.deepEqual(lines, [
      "log: Endpoints (endpoints/):",
      "log:   loaded   a.js (1 route)",
      "log:   disabled b.js - B=off",
      "error:   failed   c.js - could not load: nope",
      "log:   disabled d.js.disabled - renamed to .disabled",
    ]);
  });
});
