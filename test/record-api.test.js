"use strict";
// The record API, run against BOTH endpoints that offer it: POST /api/mind (fills the brain) and
// POST /api/background (fills the area behind the head). They share one implementation (lib/record-api.js),
// so every check here runs twice with only the path and the table changed; if one drifts from the other,
// a test fails. (Details of the mind endpoint on a custom path, and the throttle, are in server.test.js
// and server-ratelimit.test.js.)

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const TOKEN = "r".repeat(40);
const HOUR = 3600 * 1000;

const TARGETS = [
  { name: "mind", path: "/api/mind", own: (s) => s.records(), other: (s) => s.background(), realm: "mind", ip: "10.0.0.1" },
  { name: "background", path: "/api/background", own: (s) => s.background(), other: (s) => s.records(), realm: "background", ip: "10.0.0.2" },
];

let srv, c;
before(async () => {
  // TRUST_PROXY=1 lets each target act as its own client (the failed-token throttle is per address and is
  // shared by both endpoints, so two targets from one address would use up one allowance together).
  srv = await startServer({ API_TOKEN: TOKEN, DEFAULT_EXPIRY: "2h", TRUST_PROXY: "1" });
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

for (const target of TARGETS) {
  const as = { "X-Forwarded-For": target.ip };
  // every request below is "from" this target's own address
  const send = (path, body, opts = {}) => c.postJson(path, body, { ...opts, headers: { ...as, ...(opts.headers || {}) } });
  const post = (body, opts = {}) => send(target.path, body, { token: TOKEN, ...opts });
  const raw = (body, type, auth = `Bearer ${TOKEN}`) => c.postRaw(target.path, body, { "Content-Type": type, Authorization: auth, ...as });
  const URL1 = "https://example.com/a.png";

  describe(`POST ${target.path}: adding a ${target.name} record`, () => {
    it("stores the record in its own table only", async () => {
      const res = await post({ url: URL1, expiry: "1h" });
      assert.equal(res.status, 201);
      assert.equal(target.own(srv).length, 1);
      assert.equal(target.other(srv).length, 0, "the other table is untouched");
      assert.equal(target.own(srv)[0].url, URL1);
    });

    it("stores exactly url, expiry, createdAt and source: 'api'; a title only when one was sent", async () => {
      const { id } = await (await post({ url: URL1, expiry: "1h" })).json();
      const doc = target.own(srv).find((d) => String(d._id) === id);
      assert.deepEqual(Object.keys(doc).sort(), ["_id", "createdAt", "expiry", "source", "url"]);
      assert.equal(doc.source, "api");
      assert.ok(doc.expiry instanceof Date && doc.createdAt instanceof Date);
    });

    it("answers 201 with the id, the url, the expiry as UTC text, and whether the default expiry was used", async () => {
      const before = Date.now();
      const res = await post({ url: URL1, expiry: "30s" });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.deepEqual(Object.keys(body).sort(), ["expiry", "id", "url", "usedDefaultExpiry"]);
      assert.equal(body.url, URL1);
      assert.equal(body.usedDefaultExpiry, false);
      assert.match(body.expiry, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      const seconds = (Date.parse(body.expiry) - before) / 1000;
      assert.ok(seconds >= 29.9 && seconds <= 31, `expiry is about 30 s away, was ${seconds}`);
    });

    it("uses DEFAULT_EXPIRY (2h here) when no expiry is sent, or expiry is null", async () => {
      for (const body of [{ url: URL1 }, { url: URL1, expiry: null }]) {
        const res = await (await post(body)).json();
        assert.equal(res.usedDefaultExpiry, true);
        const hours = (Date.parse(res.expiry) - Date.now()) / HOUR;
        assert.ok(hours > 1.99 && hours <= 2, `${hours}`);
      }
    });

    it("accepts a duration, and an ISO datetime with a timezone (turned into the exact moment)", async () => {
      const res = await (await post({ url: URL1, expiry: "2099-01-01T00:00:00-08:00" })).json();
      assert.equal(res.expiry, "2099-01-01T08:00:00.000Z");
      assert.equal((await post({ url: URL1, expiry: "1h30m15s" })).status, 201);
    });

    it("accepts a site-relative path as the url", async () => {
      assert.equal((await post({ url: "/media/wall.png", expiry: "1h" })).status, 201);
    });

    it("rejects bad input with 400 and a reason, and stores nothing", async () => {
      const bad = [
        [{ expiry: "30s" }, /url/i],
        [{ url: "javascript:alert(1)" }, /http/i],
        [{ url: "//evil.example/x.png" }, /protocol-relative/i],
        [{ url: "https://user:pw@example.com/a.png" }, /credentials/i],
        [{ url: URL1, expiry: "2020-01-01T00:00:00Z" }, /future/i],
        [{ url: URL1, expiry: "2099-01-01T00:00:00" }, /timezone/i],
        [{ url: URL1, expiry: "30" }, /understand/i],
        [{ url: URL1, expiry: 30 }, /string/i],
        [{ url: URL1, expires: "30s" }, /Unknown field\(s\): expires\. Allowed: url, expiry, title/],
      ];
      for (const [body, message] of bad) {
        const res = await post(body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match((await res.json()).error, message, JSON.stringify(body));
      }
      assert.equal(target.own(srv).length + target.other(srv).length, 0);
    });

    it("rejects a body that is not a JSON object, malformed JSON, and a __proto__ key", async () => {
      assert.equal((await post([1, 2])).status, 400);
      assert.equal((await raw('{"url":', "application/json")).status, 400);
      assert.equal((await raw('{"url":"https://example.com/a.png","__proto__":{"x":1}}', "application/json")).status, 400);
    });

    it("rejects a body over 4 KB with 413, and anything but JSON with 415", async () => {
      assert.equal((await post({ url: URL1, title: "t".repeat(5000) })).status, 413);
      assert.equal((await raw('{"url":"https://example.com/a.png"}', "text/plain")).status, 415);
    });

    it("answers 503 when the database is down, and only answers POST on its path", async () => {
      assert.equal((await c.get(target.path, { headers: as })).status, 404);
      srv.mongo.setDown(true);
      const res = await post({ url: URL1 });
      srv.mongo.setDown(false);
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error, "Database unavailable");
    });

    it("shows up on the page: the newest unexpired record of this layer", async () => {
      await post({ url: "https://example.com/first.png", expiry: "1h" });
      await post({ url: "https://example.com/second.png", expiry: "1h" });
      const answer = await (await c.get("/api/logo")).json();
      if (target.name === "mind") assert.equal(answer.url, "https://example.com/second.png");
      else assert.equal(answer.background.url, "https://example.com/second.png");
    });
  });

  describe(`POST ${target.path}: the title`, () => {
    const stored = () => target.own(srv)[0];

    it("is stored and echoed when sent", async () => {
      const res = await post({ url: URL1, expiry: "1h", title: "The Real Ghostbusters - Ghosts Я Us" });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).title, "The Real Ghostbusters - Ghosts Я Us");
      assert.equal(stored().title, "The Real Ghostbusters - Ghosts Я Us");
      assert.deepEqual(Object.keys(stored()).sort(), ["_id", "createdAt", "expiry", "source", "title", "url"]);
    });

    it("is not stored, and not echoed, when absent, null, empty or only whitespace: no title means no tooltip", async () => {
      for (const title of [undefined, null, "", "  \n\t "]) {
        srv.clearData();
        const res = await post({ url: URL1, expiry: "1h", ...(title === undefined ? {} : { title }) });
        assert.equal(res.status, 201, JSON.stringify(title));
        assert.ok(!("title" in (await res.json())), JSON.stringify(title));
        assert.ok(!("title" in stored()), JSON.stringify(title));
      }
    });

    it("is tidied before it is stored: control and direction characters become spaces, whitespace collapses", async () => {
      await post({ url: URL1, expiry: "1h", title: "  a\u0000b\u202ec \n d  " });
      assert.equal(stored().title, "a b c d");
    });

    it("keeps markup as plain text (the page never treats it as HTML)", async () => {
      await post({ url: URL1, expiry: "1h", title: "<b>bold</b> & <img src=x onerror=alert(1)>" });
      assert.equal(stored().title, "<b>bold</b> & <img src=x onerror=alert(1)>");
    });

    it("may be exactly 200 characters; 201 is refused with 400 instead of being cut", async () => {
      assert.equal((await post({ url: URL1, expiry: "1h", title: "y".repeat(200) })).status, 201);
      assert.equal(stored().title.length, 200);
      srv.clearData();
      const res = await post({ url: URL1, expiry: "1h", title: "y".repeat(201) });
      assert.equal(res.status, 400);
      assert.match((await res.json()).error, /title is too long \(max 200 characters\)/);
      assert.equal(target.own(srv).length, 0);
    });

    it("must be text: a number, boolean, object or array is refused with 400", async () => {
      for (const title of [42, true, {}, ["x"]]) {
        const res = await post({ url: URL1, expiry: "1h", title });
        assert.equal(res.status, 400, JSON.stringify(title));
        assert.match((await res.json()).error, /title must be a string/);
      }
      assert.equal(target.own(srv).length, 0);
    });

    it("is checked even when the url is fine and the expiry is the default", async () => {
      const res = await post({ url: URL1, title: 42 });
      assert.equal(res.status, 400);
    });

    it("comes back on /api/logo for this layer only", async () => {
      await post({ url: URL1, expiry: "1h", title: "Shown on hover" });
      const answer = await (await c.get("/api/logo")).json();
      if (target.name === "mind") {
        assert.equal(answer.title, "Shown on hover");
        assert.ok(!("background" in answer));
      } else {
        assert.equal(answer.background.title, "Shown on hover");
        assert.ok(!("title" in answer));
      }
    });
  });

  describe(`POST ${target.path}: authentication`, () => {
    it("refuses a missing, wrong or malformed token with 401 and a realm naming this endpoint, and stores nothing", async () => {
      const body = { url: URL1 };
      const attempts = [
        send(target.path, body),
        send(target.path, body, { token: "wrong-token" }),
        send(target.path, body, { headers: { Authorization: `Basic ${TOKEN}` } }),
        send(target.path, body, { headers: { Authorization: "Bearer" } }),
        send(`${target.path}?token=${TOKEN}`, body), // a token in the URL is ignored
      ];
      for (const res of await Promise.all(attempts)) {
        assert.equal(res.status, 401);
        assert.equal(res.headers.get("www-authenticate"), `Bearer realm="${target.realm}"`);
      }
      assert.equal(target.own(srv).length + target.other(srv).length, 0);
    });

    it("accepts the same token on both endpoints, and the scheme in any letter case", async () => {
      const res = await send(target.path, { url: URL1 }, { headers: { Authorization: `bearer ${TOKEN}` } });
      assert.equal(res.status, 201);
    });
  });
}
