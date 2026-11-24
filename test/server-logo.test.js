"use strict";
// GET /api/logo (endpoints/logo.js): what the page should show right now.
// The rule: the NEWEST record that has not expired and has a usable URL. Older, still-live records
// show again when a newer one ends; the default logo appears only when nothing usable is left.

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");
const pending = require("../testlib/pending");

const HOUR = 3600 * 1000;
const future = (ms = HOUR) => new Date(Date.now() + ms);
const past = (ms = 1000) => new Date(Date.now() - ms);

let srv, c;
before(async () => {
  srv = await startServer({ PLEX_WEBHOOK: "off" });
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const logo = async () => (await c.get("/api/logo")).json();

describe("what is shown", () => {
  it("says inactive when there are no records, and is never cached", async () => {
    const res = await c.get("/api/logo");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { active: false });
  });

  it("returns the newest unexpired record", async () => {
    const expiry = future();
    await srv.addRecord({ url: "https://example.com/a.png", expiry });
    assert.deepEqual(await logo(), { active: true, url: "https://example.com/a.png", expiry: expiry.toISOString() });
  });

  it("accepts a site-relative path", async () => {
    await srv.addRecord({ url: "/test/teapot.png", expiry: future() });
    assert.equal((await logo()).url, "/test/teapot.png");
  });

  it("hands the browser the canonical form of an external URL", async () => {
    await srv.addRecord({ url: "https:example.com/a b".replace(" ", "%20"), expiry: future() });
    assert.equal((await logo()).url, "https://example.com/a%20b");
  });

  it("a newer live record takes priority, whether it expires sooner or later than an older one", async () => {
    await srv.addRecord({ url: "https://example.com/old.png", expiry: future(24 * HOUR) });
    await srv.addRecord({ url: "https://example.com/new.png", expiry: future(60 * 1000) });
    assert.equal((await logo()).url, "https://example.com/new.png");
  });

  it("when the newest record has expired, the next newest live one shows again", async () => {
    await srv.addRecord({ url: "https://example.com/pushed.png", expiry: future(24 * HOUR) });
    await srv.addRecord({ url: "https://example.com/show.png", expiry: past() });
    assert.equal((await logo()).url, "https://example.com/pushed.png");
  });

  it("is inactive only when every record has expired", async () => {
    await srv.addRecord({ url: "https://example.com/a.png", expiry: past(5000) });
    await srv.addRecord({ url: "https://example.com/b.png", expiry: past(1000) });
    assert.deepEqual(await logo(), { active: false });
  });

  it("the expiry is judged on the server's clock, to the millisecond", async () => {
    await srv.addRecord({ url: "https://example.com/a.png", expiry: new Date(Date.now() + 150) });
    assert.equal((await logo()).active, true);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal((await logo()).active, false);
  });

  it("accepts an ISO string as the expiry, as the README says, and skips one that has passed", async () => {
    await srv.addRecord({ url: "https://example.com/older.png", expiry: future().toISOString() });
    await srv.addRecord({ url: "https://example.com/newer.png", expiry: past().toISOString() });
    assert.equal((await logo()).url, "https://example.com/older.png");
  });
});

describe("records that cannot be used are skipped, never allowed to hide a good one", () => {
  it("skips unsafe URLs, even if one got into the database, and shows the older good record", async () => {
    await srv.addRecord({ url: "https://example.com/good.png", expiry: future() });
    for (const url of [
      "javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "//evil.example/x.png", "/\t/evil.example/x.png",
      "file:///etc/passwd", "https://user:pw@example.com/x.png", "not a url", "", null, 42, { $ne: 1 }, ["https://example.com/arr.png"],
    ]) {
      await srv.addRecord({ url, expiry: future() });
      assert.equal((await logo()).url, "https://example.com/good.png", `after adding url ${JSON.stringify(url)}`);
    }
  });

  it("is inactive when the only records have unsafe URLs", async () => {
    await srv.addRecord({ url: "javascript:alert(1)", expiry: future() });
    assert.deepEqual(await logo(), { active: false });
  });

  it("skips a missing or malformed expiry", async () => {
    await srv.addRecord({ url: "https://example.com/good.png", expiry: future() });
    for (const expiry of ["garbage", "2026-13-99", undefined, null, {}, 12345, true, []]) {
      await srv.addRecord({ url: "https://example.com/bad.png", expiry });
      assert.equal((await logo()).url, "https://example.com/good.png", `expiry ${JSON.stringify(expiry)}`);
    }
  });

  it("gives up after examining 500 unusable newer records", async () => {
    // The cap keeps one request from reading an unbounded number of documents. With 499 unusable
    // newer records the good one is the 500th examined and is found; with 500 it is not.
    await srv.addRecord({ url: "https://example.com/good.png", expiry: future() });
    const rows = srv.records();
    for (let i = 0; i < 499; i++) await srv.addRecord({ url: "javascript:void(0)", expiry: future() });
    assert.equal(rows.length, 500);
    assert.equal((await logo()).active, true, "found as the 500th record");
    await srv.addRecord({ url: "javascript:void(0)", expiry: future() });
    assert.deepEqual(await logo(), { active: false }, "the 501st is not looked at");
  });
});

describe("the hover title", () => {
  const addTitled = (title) => srv.addRecord({ url: "https://example.com/a.png", expiry: future(), title });

  it("is included when the record has one", async () => {
    await addTitled("The Show - Pilot");
    assert.equal((await logo()).title, "The Show - Pilot");
  });

  it("is left out when there is none, so non-Plex records carry no label", async () => {
    await srv.addRecord({ url: "https://example.com/a.png", expiry: future() });
    assert.ok(!("title" in (await logo())));
  });

  it("is left out when it is empty, only whitespace, or not text", async () => {
    for (const title of ["", "   \n\t ", 42, null, {}, ["x"], true]) {
      srv.clearData();
      await addTitled(title);
      assert.ok(!("title" in (await logo())), JSON.stringify(title));
    }
  });

  it("has control characters and text-direction overrides turned into spaces, and whitespace collapsed", async () => {
    await addTitled("line1\nline2\r\u0000\u001b[31m\u202eevil\u202c\u2066x\u2069 \u200ey\u200f\u0085z");
    const { title } = await logo();
    assert.doesNotMatch(title, /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    assert.doesNotMatch(title, /\s{2,}/);
    assert.equal(title, "line1 line2 [31m evil x y z");
  });

  it("is trimmed and cut to 200 characters", async () => {
    await addTitled("   " + "x".repeat(500) + "   ");
    assert.equal((await logo()).title, "x".repeat(200));
  });

  it("keeps ordinary non-ASCII text", async () => {
    await addTitled("The Real Ghostbusters - Ghosts Я Us");
    assert.equal((await logo()).title, "The Real Ghostbusters - Ghosts Я Us");
  });

  it("is sent as JSON text, so markup in it is data and not something the server interprets", async () => {
    await addTitled("<img src=x onerror=alert(1)>");
    const res = await c.get("/api/logo");
    assert.match(res.headers.get("content-type"), /^application\/json/);
    assert.equal((await res.json()).title, "<img src=x onerror=alert(1)>");
  });
});

describe("when the database misbehaves", () => {
  it("falls back to the normal logo (not an error) when the database is down", async () => {
    await srv.addRecord({ url: "https://example.com/a.png", expiry: future() });
    srv.mongo.setDown(true);
    const res = await c.get("/api/logo");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { active: false });
    assert.ok(srv.logs.some((l) => l.includes("Mongo lookup failed")));
  });

  it("asks the database for live records only, so old expired ones are never read", async () => {
    // Expired Date-typed records do not match the query at all (the cap above never comes into play).
    for (let i = 0; i < 700; i++) await srv.addRecord({ url: "https://example.com/old.png", expiry: past(60 * 1000 + i) });
    await srv.addRecord({ url: "https://example.com/good.png", expiry: future() });
    assert.equal((await logo()).url, "https://example.com/good.png");
    await srv.addRecord({ url: "https://example.com/newest-but-expired.png", expiry: past() });
    assert.equal((await logo()).url, "https://example.com/good.png");
  });
});

describe("load on the database", () => {
  // Review finding F2: every visitor request runs a query. Skipped until a short in-memory cache
  // (of the record, not of the "active" answer) is added to endpoints/logo.js.
  it("answers repeated requests within a second from memory", pending("F2"), async () => {
    await srv.addRecord({ url: "https://example.com/a.png", expiry: future() });
    const before = srv.mongo.queryCount();
    for (let i = 0; i < 20; i++) await logo();
    assert.ok(srv.mongo.queryCount() - before <= 2, `${srv.mongo.queryCount() - before} queries for 20 requests`);
  });
});
