"use strict";
// Black-box tests of the real server.js with the real endpoints/ folder: the page, static files and the
// records API. MongoDB is replaced by an in-memory stand-in. GET /api/logo has its own file
// (server-logo.test.js). Each hook under endpoints/hooks/ has its own tests in its own folder.
//
// Keep fewer than 10 requests with a wrong token in this file: a throttle blocks that IP after 10 in a
// minute (the throttle itself is tested in server-ratelimit.test.js).

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startServer } = require("../testlib/start-server");
const pending = require("../testlib/pending");
const { client } = require("../testlib/client");
const { discover } = require("../lib/endpoints");

const TOKEN = "0123456789abcdef".repeat(3); // 48 characters; the minimum is 32
const ENDPOINT = "/v1/add-record";
const HOUR = 3600 * 1000;

let srv, c;

before(async () => {
  srv = await startServer({
    API_TOKEN: TOKEN,
    API_ENDPOINT: ENDPOINT,
    DEFAULT_EXPIRY: "2h",
    PUBLIC_URL: "https://site.example",
  });
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const addRecordViaApi = (body, opts = {}) => c.postJson(ENDPOINT, body, { token: TOKEN, ...opts });

describe("startup", () => {
  it("lists every endpoint file it found in endpoints/, with how many routes each added, and nothing failed", () => {
    const text = srv.logs.join("\n");
    assert.match(text, /Endpoints \(endpoints\/\):/);
    const found = discover(path.join(__dirname, "..", "endpoints")).filter((e) => e.kind === "endpoint");
    assert.ok(found.length >= 3, "at least logo.js, mind.js and background.js");
    for (const { rel } of found) {
      assert.match(text, new RegExp(`(loaded {3}|disabled )${rel.replace(/[.\\/]/g, "\\$&")}`), `${rel} is in the startup summary`);
    }
    assert.match(text, /loaded {3}logo\.js \(1 route\)/);
    assert.match(text, /loaded {3}mind\.js \(1 route\)/);
    assert.match(text, /loaded {3}background\.js \(1 route\)/);
    assert.ok(!/ failed /.test(text), "nothing failed to load");
  });

  it("creates the indexes the logo endpoint relies on: records by expiry, in both tables", () => {
    const find = (collection) => srv.mongo.indexes.filter((i) => i.collection === collection);
    assert.deepEqual(find("mind").map((i) => i.keys), [{ expiry: 1 }]);
    assert.deepEqual(find("background").map((i) => i.keys), [{ expiry: 1 }]);
  });

  it("reports each API as enabled, on its configured or default path", () => {
    assert.ok(srv.logs.some((l) => l.includes(`Mind API: POST ${ENDPOINT} (enabled)`)));
    assert.ok(srv.logs.some((l) => l.includes("Background API: POST /api/background (enabled)")));
  });

  it("never writes the API token to the log", async () => {
    await addRecordViaApi({ url: "https://example.com/a.png", expiry: "30s" });
    await c.postJson(ENDPOINT, { url: "https://example.com/a.png" }, { token: "wrong" + TOKEN });
    assert.ok(srv.logs.length > 0);
    for (const line of srv.logs) assert.ok(!line.includes(TOKEN), `token found in log: ${line}`);
  });
});

describe("page and static files", () => {
  it("serves the page, always revalidated, without advertising Express", async () => {
    const res = await c.get("/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-cache");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.match(await res.text(), /Bitwise Thought/);
  });

  it("caches images for a day", async () => {
    const res = await c.get("/img/head.png");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control"), /max-age=86400/);
  });

  it("serves the test image", async () => {
    const res = await c.get("/test/teapot.png");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
  });

  it("serves nothing outside public/ (source, config, dotfiles, traversal)", async () => {
    // Every file that exists under endpoints/ (code, tests, docs, helpers of every hook) must be unreachable too.
    const onDisk = [];
    (function walk(rel) {
      for (const e of fs.readdirSync(path.join(__dirname, "..", rel), { withFileTypes: true })) {
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) walk(r); else onDisk.push(`/${r}`);
      }
    })("endpoints");
    assert.ok(onDisk.length >= 3, "endpoints/ has files to try");
    for (const p of [
      "/server.js", "/seed.js", "/package.json", "/lib/record.js", "/.env", "/.env.example", "/.gitignore",
      "/Dockerfile", "/docker-compose.yml", "/lib/endpoints.js", "/lib/http.js", "/..%2fserver.js", "/%2e%2e/server.js",
      "/img/../server.js", "/img/%2e%2e/%2e%2e/server.js", "/..%2f..%2fetc/passwd", "/public/index.html", ...onDisk,
    ]) {
      const res = await c.get(p);
      assert.equal(res.status, 404, `${p} should not be served`);
    }
  });

  it("has no directory listing", async () => {
    assert.equal((await c.get("/img/")).status, 404);
    assert.equal((await c.get("/test/")).status, 404);
  });

  // Review finding F3 is still open: the page sends no CSP or other security headers yet.
  // Skipped until then (see testlib/pending.js); remove pending("F3") once the headers exist.
  it("sends a Content-Security-Policy that allows only this site's scripts", pending("F3"), async () => {
    const csp = (await c.get("/")).headers.get("content-security-policy");
    assert.ok(csp, "no CSP header");
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
  });

  it("sends nosniff and a no-referrer policy", pending("F3"), async () => {
    const res = await c.get("/");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  });
});

describe(`POST ${ENDPOINT}: adding a record`, () => {
  it("creates a record with the default expiry when none is given", async () => {
    const before = Date.now();
    const res = await addRecordViaApi({ url: "https://example.com/a.png" });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.url, "https://example.com/a.png");
    assert.equal(body.usedDefaultExpiry, true);
    assert.ok(body.id);
    const ms = Date.parse(body.expiry) - before;
    assert.ok(ms >= 2 * HOUR && ms < 2 * HOUR + 5000, `default expiry should be about 2h (DEFAULT_EXPIRY), got ${ms} ms`);
  });

  it("treats expiry: null like no expiry", async () => {
    const body = await (await addRecordViaApi({ url: "https://example.com/a.png", expiry: null })).json();
    assert.equal(body.usedDefaultExpiry, true);
  });

  it("accepts a duration", async () => {
    const before = Date.now();
    const res = await addRecordViaApi({ url: "https://example.com/a.png", expiry: "30s" });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.usedDefaultExpiry, false);
    const ms = Date.parse(body.expiry) - before;
    assert.ok(ms >= 30000 && ms < 35000, `got ${ms} ms`);
  });

  it("accepts an ISO datetime with a timezone", async () => {
    const res = await addRecordViaApi({ url: "/test/teapot.png", expiry: "2099-01-01T00:00:00-08:00" });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).expiry, "2099-01-01T08:00:00.000Z");
  });

  it("stores exactly url, expiry, createdAt and source (and a title only when one was sent)", async () => {
    const { id } = await (await addRecordViaApi({ url: "https://example.com/a.png", expiry: "1h" })).json();
    const doc = srv.records().find((d) => String(d._id) === id);
    assert.deepEqual(Object.keys(doc).sort(), ["_id", "createdAt", "expiry", "source", "url"]);
    assert.equal(doc.source, "api");
    assert.ok(doc.expiry instanceof Date && doc.createdAt instanceof Date);
  });

  it("makes the new record the one the page shows", async () => {
    await addRecordViaApi({ url: "https://example.com/first.png", expiry: "1h" });
    await addRecordViaApi({ url: "https://example.com/second.png", expiry: "1h" });
    assert.equal((await (await c.get("/api/logo")).json()).url, "https://example.com/second.png");
  });

  it("accepts the Bearer scheme in any letter case", async () => {
    const res = await c.postJson(ENDPOINT, { url: "https://example.com/a.png" }, { headers: { Authorization: `bearer ${TOKEN}` } });
    assert.equal(res.status, 201);
  });

  it("rejects bad input with 400 and a reason, and stores nothing", async () => {
    const cases = [
      [{}, /url is required/],
      [{ url: "" }, /url is required/],
      [{ url: 5 }, /must be a string/],
      [{ url: ["https://example.com/a.png"] }, /must be a string/],
      [{ url: "javascript:alert(1)" }, /http or https/],
      [{ url: "data:image/png;base64,AAAA" }, /http or https/],
      [{ url: "//evil.example/x.png" }, /protocol-relative/],
      [{ url: "/\t/evil.example/x.png" }, /control characters/],
      [{ url: "https://u:p@example.com/a.png" }, /credentials/],
      [{ url: "example.com/a.png" }, /absolute http/],
      [{ url: "https://example.com/" + "a".repeat(2100) }, /too long/],
      [{ url: "https://example.com/a.png", expiry: 30 }, /expiry must be a string/],
      [{ url: "https://example.com/a.png", expiry: "soon" }, /could not understand expiry/],
      [{ url: "https://example.com/a.png", expiry: "0s" }, /greater than zero/],
      [{ url: "https://example.com/a.png", expiry: "2000-01-01T00:00:00Z" }, /must be in the future/],
      [{ url: "https://example.com/a.png", expiry: "2099-01-01T00:00:00" }, /timezone/],
      [{ url: "https://example.com/a.png", expires: "30s" }, /Unknown field\(s\): expires/],
      [{ url: "https://example.com/a.png", extra: 1, other: 2 }, /Unknown field\(s\): extra, other/],
    ];
    for (const [body, pattern] of cases) {
      const res = await addRecordViaApi(body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      assert.match((await res.json()).error, pattern);
    }
    assert.equal(srv.records().length, 0);
  });

  it("rejects a body that is not a JSON object", async () => {
    for (const body of ["[]", '["https://example.com/a.png"]']) {
      const res = await addRecordViaApi(body);
      assert.equal(res.status, 400, body);
      assert.match((await res.json()).error, /Body must be a JSON object/);
    }
    // Bare values (null, numbers, strings) are refused earlier, by the JSON parser's strict mode.
    for (const body of ["null", "42", '"https://example.com/a.png"']) {
      const res = await addRecordViaApi(body);
      assert.equal(res.status, 400, body);
      assert.match((await res.json()).error, /not valid JSON/);
    }
  });

  it("rejects malformed JSON", async () => {
    for (const body of ["{not json", '{"url": ', "{'url': 'x'}"]) {
      const res = await addRecordViaApi(body);
      assert.equal(res.status, 400, body);
      assert.match((await res.json()).error, /not valid JSON/);
    }
  });

  it("rejects a __proto__ key instead of letting it through", async () => {
    const res = await addRecordViaApi('{"__proto__": {"polluted": true}, "url": "https://example.com/a.png"}');
    assert.equal(res.status, 400);
    assert.equal(({}).polluted, undefined);
  });

  it("rejects a body over 4 KB", async () => {
    const res = await addRecordViaApi({ url: "https://example.com/a.png", expiry: "x".repeat(5000) });
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /too large/);
  });

  it("requires Content-Type: application/json", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const res = await c.postRaw(ENDPOINT, '{"url":"https://example.com/a.png"}', { "Content-Type": type, Authorization: `Bearer ${TOKEN}` });
      assert.equal(res.status, 415, type);
    }
  });

  it("answers 503 when the database is down", async () => {
    srv.mongo.setDown(true);
    const res = await addRecordViaApi({ url: "https://example.com/a.png" });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /Database unavailable/);
  });

  it("only answers POST on that path, and no other path takes records", async () => {
    assert.equal((await c.get(ENDPOINT)).status, 404);
    for (const path of ["/api/mind", "/api/records", "/api/logo", "/", "/records"]) {
      const res = await c.postJson(path, { url: "https://example.com/a.png" }, { token: TOKEN });
      assert.ok([404, 405].includes(res.status), `${path} -> ${res.status}`);
    }
    assert.equal(srv.records().length, 0);
  });
});

describe(`POST ${ENDPOINT}: authentication`, () => {
  // Five failed attempts in total: well under the throttle, which has its own test file.
  const body = { url: "https://example.com/a.png" };

  it("refuses requests without a valid bearer token, and stores nothing", async () => {
    const attempts = [
      c.postJson(ENDPOINT, body),                                                    // no header
      c.postJson(ENDPOINT, body, { token: "wrong-token" }),                           // wrong token
      c.postJson(ENDPOINT, body, { headers: { Authorization: `Basic ${TOKEN}` } }),   // wrong scheme
      c.postJson(ENDPOINT, body, { headers: { Authorization: "Bearer" } }),           // no token after the scheme
      c.postJson(`${ENDPOINT}?token=${TOKEN}`, body),                                 // token in the URL is ignored
    ];
    for (const res of await Promise.all(attempts)) {
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("www-authenticate"), 'Bearer realm="mind"');
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.match((await res.json()).error, /Missing or invalid token/);
    }
    assert.equal(srv.records().length, 0);
  });

  it("checks the token before reading the body (a huge body from a stranger is not parsed)", async () => {
    const res = await c.postJson(ENDPOINT, '{"url":"' + "a".repeat(100000) + '"}', { token: "wrong-token" });
    assert.equal(res.status, 401);
  });
});
