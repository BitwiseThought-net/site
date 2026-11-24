"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { safe, jsonErrorHandler, parsePublicUrl } = require("../lib/http");

// A stand-in for Express's response object that records what was sent.
function fakeRes({ headersSent = false } = {}) {
  const res = { headersSent, statusCode: null, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

test("safe: hands a rejected promise to next() instead of leaving it unhandled", async () => {
  const boom = new Error("boom");
  const calls = [];
  await safe(async () => { throw boom; })({}, {}, (err) => calls.push(err));
  assert.deepEqual(calls, [boom]);
});

test("safe: does not call next() when the handler succeeds, and passes req, res and next through", async () => {
  const seen = [];
  const next = () => seen.push("next called");
  const req = {}, res = {};
  await safe(async (a, b, c) => { seen.push(a === req && b === res && c === next); })(req, res, next);
  assert.deepEqual(seen, [true]);
});

test("safe: a handler that throws before returning a promise still reaches Express's own handling", () => {
  // Express catches synchronous throws itself, so safe() leaves them alone.
  assert.throws(() => safe(() => { throw new Error("sync"); })({}, {}, () => {}), /sync/);
});

test("jsonErrorHandler", async (t) => {
  await t.test("answers 413 for a body that is too large", () => {
    const res = fakeRes();
    jsonErrorHandler({ type: "entity.too.large" }, {}, res, () => assert.fail("should not pass on"));
    assert.equal(res.statusCode, 413);
    assert.deepEqual(res.body, { error: "Body too large" });
  });

  await t.test("answers 400 for a body that is not valid JSON", () => {
    const res = fakeRes();
    jsonErrorHandler({ type: "entity.parse.failed" }, {}, res, () => assert.fail("should not pass on"));
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "Body is not valid JSON" });
  });

  await t.test("passes any other error on to the next handler, untouched", () => {
    const err = new Error("something else");
    const res = fakeRes();
    let passed;
    jsonErrorHandler(err, {}, res, (e) => { passed = e; });
    assert.equal(passed, err);
    assert.equal(res.statusCode, null);
  });

  await t.test("passes null-ish errors on too instead of crashing", () => {
    let passed = "not called";
    jsonErrorHandler(undefined, {}, fakeRes(), (e) => { passed = e; });
    assert.equal(passed, undefined);
  });

  await t.test("does not try to answer once the response has started", () => {
    const err = { type: "entity.too.large" };
    const res = fakeRes({ headersSent: true });
    let passed;
    jsonErrorHandler(err, {}, res, (e) => { passed = e; });
    assert.equal(passed, err);
    assert.equal(res.statusCode, null);
  });
});

test("parsePublicUrl", async (t) => {
  await t.test("empty or missing means 'not set', with no warning", () => {
    for (const raw of [undefined, null, "", "   ", "/"]) {
      assert.deepEqual(parsePublicUrl(raw), { url: "", warning: null }, JSON.stringify(raw));
    }
  });

  await t.test("accepts an http or https origin and drops trailing slashes and whitespace", () => {
    assert.deepEqual(parsePublicUrl("https://bitwisethought.net"), { url: "https://bitwisethought.net", warning: null });
    assert.deepEqual(parsePublicUrl("  https://example.com//  "), { url: "https://example.com", warning: null });
    assert.deepEqual(parsePublicUrl("http://localhost:8181"), { url: "http://localhost:8181", warning: null });
    assert.equal(parsePublicUrl("HTTPS://Example.COM").url, "HTTPS://Example.COM");
  });

  await t.test("ignores anything that is not a plain origin, with a warning that names the value", () => {
    for (const raw of ["bitwisethought.net", "ftp://example.com", "https://example.com/path", "https://exa mple.com", "javascript:alert(1)", "https://"]) {
      const result = parsePublicUrl(raw);
      assert.equal(result.url, "", raw);
      assert.match(result.warning, /PUBLIC_URL/, raw);
      assert.match(result.warning, /ignored/, raw);
    }
  });
});
