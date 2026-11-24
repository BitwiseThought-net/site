"use strict";
// Black-box tests of the real server.js with the real endpoints/ folder: the page, the records API, the
// Plex webhook and /thumb. Runs with the API and the Plex webhook switched on. MongoDB is replaced by an
// in-memory stand-in. (GET /api/logo has its own file, server-logo.test.js.)
//
// Two budgets to keep in mind when adding tests to this file (both are tested on their own in
// server-ratelimit.test.js and server-plex-budget.test.js):
//   * fewer than 10 requests with a wrong token (a throttle blocks that IP after 10 in a minute)
//   * fewer than 30 requests that reach the webhook route (the webhook has a 30-per-minute cap)

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const pending = require("../testlib/pending");
const { client, fakePng, fakeJpeg, playPayload } = require("../testlib/client");

const TOKEN = "0123456789abcdef".repeat(3); // 48 characters; the minimum is 32
const ENDPOINT = "/v1/add-record";
const HOUR = 3600 * 1000;
const HEX32 = /[0-9a-f]{32}/;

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
const hookPath = () => srv.webhookPath();

describe("startup", () => {
  it("generates a random Plex webhook path, stores it, and logs the full URL", () => {
    assert.match(hookPath(), /^\/hooks\/plex\/[0-9a-f]{32}$/);
    const line = srv.logs.find((l) => l.includes("Plex webhook URL"));
    assert.ok(line, "the webhook URL is printed at startup (owner decision)");
    assert.ok(line.endsWith(`https://site.example${hookPath()}`), line);
  });

  it("lists the endpoints it found in endpoints/, with how many routes each added", () => {
    const text = srv.logs.join("\n");
    assert.match(text, /Endpoints \(endpoints\/\):/);
    assert.match(text, /loaded {3}hooks\/plex\.js \(2 routes\)/);
    assert.match(text, /loaded {3}logo\.js \(1 route\)/);
    assert.match(text, /loaded {3}records\.js \(1 route\)/);
    assert.ok(!/failed|disabled {1,}\S+\.js/.test(text.split("Endpoints (endpoints/):")[1].split("Records API")[0]), "nothing failed or disabled");
  });

  it("prints the secret webhook path only in the one line the owner asked for", () => {
    const path = hookPath().match(HEX32)[0];
    const withSecret = srv.logs.filter((l) => l.includes(path));
    assert.equal(withSecret.length, 1, withSecret.join("\n"));
    assert.match(withSecret[0], /Plex webhook URL \(keep it secret\)/);
  });

  it("creates the database indexes it relies on: records by expiry, thumbnails expiring after 7 days", () => {
    const find = (collection) => srv.mongo.indexes.filter((i) => i.collection === collection);
    assert.deepEqual(find("logo_overrides").map((i) => i.keys), [{ expiry: 1 }]);
    assert.deepEqual(find("plex_thumbs").map((i) => [i.keys, i.options]), [[{ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 }]]);
  });

  it("reports the records API as enabled on the configured path", () => {
    assert.ok(srv.logs.some((l) => l.includes(`POST ${ENDPOINT} (enabled)`)));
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
    for (const path of [
      "/server.js", "/seed.js", "/package.json", "/lib/record.js", "/.env", "/.env.example", "/.gitignore",
      "/Dockerfile", "/docker-compose.yml", "/endpoints/logo.js", "/endpoints/hooks/plex.js", "/endpoints/README.md",
      "/lib/endpoints.js", "/lib/http.js", "/..%2fserver.js", "/%2e%2e/server.js", "/img/../server.js",
      "/img/%2e%2e/%2e%2e/server.js", "/..%2f..%2fetc/passwd", "/public/index.html",
    ]) {
      const res = await c.get(path);
      assert.equal(res.status, 404, `${path} should not be served`);
    }
  });

  it("answers a broken percent-encoding in a route with a generic JSON error, never internal details", async () => {
    const res = await c.get("/thumb/%E0%A4%A");
    assert.match(res.headers.get("content-type"), /^application\/json/);
    const body = await res.json();
    assert.deepEqual(body, { error: "Internal error" });
    assert.ok(srv.logs.some((l) => l.includes("Unhandled error:")), "logged for the owner");
  });

  // Review finding F18: that same request should be a client error (400 or 404), not a 500 and a log line.
  it("treats a broken percent-encoding as a bad request, not a server error", pending("F18"), async () => {
    const res = await c.get("/thumb/%E0%A4%A");
    assert.ok(res.status === 400 || res.status === 404, `got ${res.status}`);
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

  it("stores exactly url, expiry and createdAt", async () => {
    const { id } = await (await addRecordViaApi({ url: "https://example.com/a.png", expiry: "1h" })).json();
    const doc = srv.records().find((d) => String(d._id) === id);
    assert.deepEqual(Object.keys(doc).sort(), ["_id", "createdAt", "expiry", "url"]);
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
    for (const path of ["/api/records", "/api/logo", "/", "/records"]) {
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
      assert.equal(res.headers.get("www-authenticate"), 'Bearer realm="records"');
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

describe("Plex webhook", () => {
  const send = (payload, thumb, options) => c.postPlex(hookPath(), payload, thumb, options);

  it("stores a play event's thumbnail and shows it for the time left in the episode", async () => {
    const png = fakePng(200);
    const res = await send(playPayload({ Metadata: { title: "Ghosts", grandparentTitle: "The Show", duration: 600000, viewOffset: 120000 } }), png);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.match(body.url, /^\/thumb\/[0-9a-f]{32}$/);
    assert.equal(body.title, "The Show - Ghosts");

    const [rec] = srv.records();
    assert.equal(rec.url, body.url);
    assert.equal(rec.source, "plex");
    assert.equal(rec.title, "The Show - Ghosts");
    assert.equal(rec.expiry.getTime() - rec.createdAt.getTime(), 480000, "duration - viewOffset");

    const [thumb] = srv.thumbs();
    assert.equal(`/thumb/${thumb._id}`, body.url);
    assert.equal(thumb.contentType, "image/png");
    assert.ok(Buffer.compare(thumb.data, png) === 0);

    const logo = await (await c.get("/api/logo")).json();
    assert.equal(logo.active, true);
    assert.equal(logo.url, body.url);
    assert.equal(logo.title, "The Show - Ghosts", "the page shows this as the hover label");
  });

  it("also acts on media.resume", async () => {
    assert.equal((await send(playPayload({ event: "media.resume" }), fakePng())).status, 201);
  });

  it("uses DEFAULT_EXPIRY when Plex sends no duration", async () => {
    const res = await send(playPayload({ Metadata: { title: "x" } }), fakePng());
    assert.equal(res.status, 201);
    const [rec] = srv.records();
    assert.equal(rec.expiry.getTime() - rec.createdAt.getTime(), 2 * HOUR);
  });

  it("accepts a JPEG, and reads the payload when Plex sends it as a file part", async () => {
    const res = await send(playPayload(), fakeJpeg(), { payloadAsFile: true });
    assert.equal(res.status, 201);
    assert.equal(srv.thumbs()[0].contentType, "image/jpeg");
  });

  it("uses any attached file as the thumbnail if it is not named thumb", async () => {
    assert.equal((await send(playPayload(), fakePng(), { thumbField: "poster" })).status, 201);
  });

  it("ignores events other than play and resume, with a 200 so Plex does not retry", async () => {
    for (const event of ["media.pause", "media.stop", "media.scrobble", "library.new"]) {
      const res = await send(playPayload({ event }), fakePng());
      assert.equal(res.status, 200, event);
      assert.deepEqual(await res.json(), { ignored: `event ${event}` });
    }
    assert.equal(srv.records().length, 0);
    assert.equal(srv.thumbs().length, 0);
  });

  it("ignores plays by someone other than the server owner", async () => {
    const res = await send(playPayload({ owner: false }), fakePng());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ignored: "other account" });
    assert.equal(srv.records().length, 0);
  });

  it("ignores a play with no thumbnail attached", async () => {
    const res = await send(playPayload(), null);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ignored: "no thumbnail attached" });
  });

  it("ignores an event with a missing or non-string name", async () => {
    const res = await send({ owner: true, event: 7 }, fakePng());
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ignored: "event unknown" });
  });

  it("rejects a thumbnail that is not a JPEG or PNG, whatever its name or Content-Type says", async () => {
    for (const thumb of [
      Buffer.from("<html><script>alert(1)</script></html>" + " ".repeat(30)),
      Buffer.from("GIF89a" + "x".repeat(40)),
      Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>" + " ".repeat(20)),
    ]) {
      const res = await send(playPayload(), thumb);
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /not a JPEG or PNG/);
    }
    assert.equal(srv.thumbs().length, 0);
  });

  it("rejects a thumbnail over 2 MB", async () => {
    const res = await send(playPayload(), Buffer.concat([fakePng(), Buffer.alloc(2 * 1024 * 1024)]));
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /LIMIT_FILE_SIZE/);
    assert.equal(srv.thumbs().length, 0);
  });

  it("rejects a payload that is missing, not JSON, or not an object", async () => {
    for (const [payload, pattern] of [
      [undefined, /missing or is not valid JSON/],
      ["not json at all", /missing or is not valid JSON/],
      ["[1,2]", /must be a JSON object/],
      ["null", /must be a JSON object/],
      ["42", /must be a JSON object/],
    ]) {
      const res = await send(payload, fakePng());
      assert.equal(res.status, 400, String(payload));
      assert.match((await res.json()).error, pattern);
    }
  });

  it("answers 400 to a broken multipart body instead of crashing", async () => {
    const noBoundary = await c.postRaw(hookPath(), "garbage", { "Content-Type": "multipart/form-data" });
    assert.equal(noBoundary.status, 400);
    const truncated = await c.postRaw(hookPath(), '--xyz\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{"ev', { "Content-Type": "multipart/form-data; boundary=xyz" });
    assert.equal(truncated.status, 400);
    assert.match((await truncated.json()).error, /Malformed multipart/);
  });

  it("needs multipart/form-data", async () => {
    const res = await c.postJson(hookPath(), playPayload());
    assert.equal(res.status, 415);
  });

  it("is a 404 on any other path, and on GET, so a wrong guess looks like nothing is there", async () => {
    const wrong = "/hooks/plex/" + "0".repeat(32);
    assert.notEqual(wrong, hookPath());
    assert.equal((await c.postPlex(wrong, playPayload(), fakePng())).status, 404);
    assert.equal((await c.postPlex("/hooks/plex", playPayload(), fakePng())).status, 404);
    assert.equal((await c.postPlex("/hooks/plex/", playPayload(), fakePng())).status, 404);
    assert.equal((await c.get(hookPath())).status, 404);
    assert.equal(srv.records().length, 0);
  });

  it("answers 503 and keeps no half-written data when the database fails", async () => {
    srv.mongo.setDown(true);
    const res = await send(playPayload(), fakePng());
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /Database unavailable/);
    srv.mongo.setDown(false);
    assert.equal(srv.records().length, 0);
    assert.equal(srv.thumbs().length, 0);
  });
});

describe("GET /thumb/:id", () => {
  async function storeThumb(thumb) {
    const res = await c.postPlex(hookPath(), playPayload(), thumb);
    assert.equal(res.status, 201);
    return (await res.json()).url;
  }

  it("serves the stored image with the right type, a long cache, and nosniff", async () => {
    const png = fakePng(300);
    const res = await c.get(await storeThumb(png));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cache-control"), "public, max-age=86400, immutable");
    assert.equal(res.headers.get("content-length"), String(png.length));
    assert.ok(Buffer.compare(Buffer.from(await res.arrayBuffer()), png) === 0);
  });

  it("serves a JPEG as image/jpeg", async () => {
    const res = await c.get(await storeThumb(fakeJpeg()));
    assert.equal(res.headers.get("content-type"), "image/jpeg");
  });

  it("serves a file that only starts like a JPEG as an image, never as something that can run", async () => {
    // The server checks only the first bytes. What protects visitors is the fixed image type plus nosniff.
    const polyglot = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("<script>alert(1)</script>"), Buffer.alloc(20)]);
    const res = await c.get(await storeThumb(polyglot));
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  });

  it("never serves a stored type other than PNG or JPEG, even if the database holds one", async () => {
    const id = "ab".repeat(16);
    srv.thumbs().push({ _id: id, data: fakePng(), contentType: "text/html" });
    const res = await c.get(`/thumb/${id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
  });

  it("reads image data from the database's binary wrapper too", async () => {
    // The real driver returns BSON Binary objects, which carry the bytes in `.buffer`.
    const id = "cd".repeat(16);
    const bytes = fakePng(50);
    srv.thumbs().push({ _id: id, data: { buffer: bytes }, contentType: "image/png" });
    const res = await c.get(`/thumb/${id}`);
    assert.equal(res.status, 200);
    assert.ok(Buffer.compare(Buffer.from(await res.arrayBuffer()), bytes) === 0);
  });

  it("is a 404 for ids that are unknown or not 32 lowercase hex characters", async () => {
    for (const id of ["0".repeat(32), "g".repeat(32), "A".repeat(32), "a".repeat(31), "a".repeat(33), "..%2f..%2fetc%2fpasswd", "%00", "abc", "a".repeat(32) + "%0a"]) {
      assert.equal((await c.get(`/thumb/${id}`)).status, 404, id);
    }
    assert.equal((await c.get("/thumb/")).status, 404);
    assert.equal((await c.get("/thumb")).status, 404);
  });

  it("answers 503 when the database is down", async () => {
    srv.mongo.setDown(true);
    assert.equal((await c.get(`/thumb/${"ef".repeat(16)}`)).status, 503);
  });
});
