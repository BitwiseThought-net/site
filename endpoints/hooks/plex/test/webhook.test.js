"use strict";
// Black-box tests of the Plex webhook and GET /thumb/<id> in endpoints/hooks/plex/plex.js: the real server.js
// runs with the real endpoints/ folder and an in-memory stand-in for MongoDB.
//
// Keep fewer than 30 requests reaching the webhook route in this file: the webhook has a 30-per-minute cap
// (that cap has its own file, budget.test.js).

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const pending = require("../../../../testlib/pending");
const { startPlexServer } = require("../_testkit");
const { plexClient, fakePng, fakeJpeg, playPayload } = require("../_testkit");

const HOUR = 3600 * 1000;

let srv, c;
before(async () => {
  srv = await startPlexServer({ DEFAULT_EXPIRY: "2h", PUBLIC_URL: "https://site.example" });
  c = plexClient(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const hookPath = () => srv.webhookPath();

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
