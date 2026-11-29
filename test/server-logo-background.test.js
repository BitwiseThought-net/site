"use strict";
// GET /api/logo (endpoints/logo.js), the BACKGROUND layer: the area inside the white border and outside
// the white head. The "background" table follows the same rule as the "mind" table (the newest record that
// has not expired and has a usable URL), but the two are independent: each fills its own layer, and a
// problem with one never hides the other. Mind-only behaviour is tested in server-logo.test.js.

const { describe, it, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const HOUR = 3600 * 1000;
const future = (ms = HOUR) => new Date(Date.now() + ms);
const past = (ms = 1000) => new Date(Date.now() - ms);

let srv, c;
before(async () => {
  srv = await startServer();
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());
afterEach(() => { delete process.env.STUB_MONGO_FAIL_FIND; });

const logo = async () => (await c.get("/api/logo")).json();
const bg = (url, expiry = future(), extra = {}) => srv.addBackground({ url, expiry, ...extra });
const mind = (url, expiry = future(), extra = {}) => srv.addRecord({ url, expiry, ...extra });

describe("the background layer", () => {
  it("is left out of the answer when there is no live background record", async () => {
    assert.deepEqual(await logo(), { active: false });
    await mind("https://example.com/brain.png");
    assert.ok(!("background" in (await logo())));
  });

  it("is returned on its own, without a mind record: the brain stays on its default", async () => {
    const expiry = future();
    await bg("https://example.com/wall.png", expiry);
    assert.deepEqual(await logo(), { active: false, background: { url: "https://example.com/wall.png", expiry: expiry.toISOString() } });
  });

  it("is returned next to the mind record, each with its own url and expiry", async () => {
    const mindExpiry = future(HOUR), bgExpiry = future(2 * HOUR);
    await mind("https://example.com/brain.png", mindExpiry);
    await bg("https://example.com/wall.png", bgExpiry);
    assert.deepEqual(await logo(), {
      active: true, url: "https://example.com/brain.png", expiry: mindExpiry.toISOString(),
      background: { url: "https://example.com/wall.png", expiry: bgExpiry.toISOString() },
    });
  });

  it("keeps the tables apart: a mind record is never shown as the background, nor the other way round", async () => {
    await mind("https://example.com/only-mind.png");
    assert.ok(!("background" in (await logo())));
    srv.clearData();
    await bg("https://example.com/only-background.png");
    const answer = await logo();
    assert.equal(answer.active, false);
    assert.equal(answer.background.url, "https://example.com/only-background.png");
  });

  it("accepts a site-relative path", async () => {
    await bg("/media/wall.png");
    assert.equal((await logo()).background.url, "/media/wall.png");
  });
});

describe("which background record is shown", () => {
  it("the newest unexpired one, whether it expires sooner or later than an older one", async () => {
    await bg("https://example.com/old.png", future(24 * HOUR));
    await bg("https://example.com/new.png", future(60 * 1000));
    assert.equal((await logo()).background.url, "https://example.com/new.png");
  });

  it("when the newest has expired, the next newest live one shows again", async () => {
    await bg("https://example.com/pushed.png", future(24 * HOUR));
    await bg("https://example.com/newer.png", past());
    assert.equal((await logo()).background.url, "https://example.com/pushed.png");
  });

  it("the layer is left out only when every background record has expired", async () => {
    await bg("https://example.com/a.png", past(60 * 1000));
    await bg("https://example.com/b.png", past());
    assert.ok(!("background" in (await logo())));
  });

  it("an expired background does not take the mind record with it, nor the other way round", async () => {
    await mind("https://example.com/brain.png");
    await bg("https://example.com/wall.png", past());
    let answer = await logo();
    assert.equal(answer.url, "https://example.com/brain.png");
    assert.ok(!("background" in answer));
    srv.clearData();
    await mind("https://example.com/brain.png", past());
    await bg("https://example.com/wall.png");
    answer = await logo();
    assert.equal(answer.active, false);
    assert.equal(answer.background.url, "https://example.com/wall.png");
  });

  it("skips unsafe URLs, even if one got into the database, and shows the older good record", async () => {
    await bg("https://example.com/good.png");
    for (const bad of ["javascript:alert(1)", "//evil.example/x.png", "https://user:pw@evil.example/x.png", "/a b", "data:text/html,x"]) {
      await bg(bad);
    }
    assert.equal((await logo()).background.url, "https://example.com/good.png");
  });

  it("accepts an ISO string as the expiry and skips one that has passed", async () => {
    await bg("https://example.com/string-future.png", "2099-01-01T00:00:00Z");
    await bg("https://example.com/string-past.png", "2020-01-01T00:00:00Z");
    await bg("https://example.com/junk.png", "not a date");
    assert.equal((await logo()).background.url, "https://example.com/string-future.png");
  });

  it("finds the live record behind hundreds of newer expired ones", async () => {
    for (let i = 0; i < 700; i++) await bg("https://example.com/old.png", past(60 * 1000 + i));
    await bg("https://example.com/good.png");
    assert.equal((await logo()).background.url, "https://example.com/good.png");
  });
});

describe("the background hover title", () => {
  it("is included when the record has one, and only then", async () => {
    await bg("https://example.com/wall.png", future(), { title: "Aurora over Tromsø" });
    assert.equal((await logo()).background.title, "Aurora over Tromsø");
    srv.clearData();
    await bg("https://example.com/wall.png");
    assert.ok(!("title" in (await logo()).background), "no title key, so the page shows no tooltip");
  });

  it("is left out when it is empty, only whitespace, or not text", async () => {
    for (const title of ["", "   \n\t ", 42, null, {}, ["x"], true]) {
      srv.clearData();
      await bg("https://example.com/wall.png", future(), { title });
      assert.ok(!("title" in (await logo()).background), JSON.stringify(title));
    }
  });

  it("is tidied the same way as the mind title: control and direction characters, whitespace, 200 characters", async () => {
    await bg("https://example.com/wall.png", future(), { title: "  a\u0000b\u202ec \n d  " });
    assert.equal((await logo()).background.title, "a b c d");
    srv.clearData();
    await bg("https://example.com/wall.png", future(), { title: "x".repeat(500) });
    assert.equal((await logo()).background.title, "x".repeat(200));
  });

  it("is the title of the record being shown, not of an expired newer one", async () => {
    await bg("https://example.com/old.png", future(24 * HOUR), { title: "Old" });
    await bg("https://example.com/new.png", past(), { title: "Expired" });
    assert.equal((await logo()).background.title, "Old");
  });

  it("is independent of the mind title", async () => {
    await mind("https://example.com/brain.png", future(), { title: "Mind title" });
    await bg("https://example.com/wall.png", future(), { title: "Background title" });
    const answer = await logo();
    assert.equal(answer.title, "Mind title");
    assert.equal(answer.background.title, "Background title");
    srv.clearData();
    await mind("https://example.com/brain.png", future(), { title: "Mind title" });
    await bg("https://example.com/wall.png");
    const without = await logo();
    assert.equal(without.title, "Mind title");
    assert.ok(!("title" in without.background));
  });

  it("is sent as JSON text, so markup in it is data and not something the server interprets", async () => {
    await bg("https://example.com/wall.png", future(), { title: "<img src=x onerror=alert(1)>" });
    const res = await c.get("/api/logo");
    assert.match(res.headers.get("content-type"), /^application\/json/);
    assert.equal((await res.json()).background.title, "<img src=x onerror=alert(1)>");
  });
});

describe("when one table cannot be read", () => {
  it("a failing background table leaves the mind layer working", async () => {
    await mind("https://example.com/brain.png");
    await bg("https://example.com/wall.png");
    process.env.STUB_MONGO_FAIL_FIND = "background";
    const answer = await logo();
    assert.equal(answer.active, true);
    assert.equal(answer.url, "https://example.com/brain.png");
    assert.ok(!("background" in answer));
    assert.ok(srv.logs.some((l) => l.includes("Mongo lookup failed (background)")), srv.logs.join("\n"));
  });

  it("a failing mind table leaves the background layer working", async () => {
    await mind("https://example.com/brain.png");
    await bg("https://example.com/wall.png");
    process.env.STUB_MONGO_FAIL_FIND = "mind";
    const answer = await logo();
    assert.equal(answer.active, false);
    assert.equal(answer.background.url, "https://example.com/wall.png");
    assert.ok(srv.logs.some((l) => l.includes("Mongo lookup failed (mind)")), srv.logs.join("\n"));
  });

  it("with both failing, or the database down, the page gets the normal look: not an error", async () => {
    await mind("https://example.com/brain.png");
    await bg("https://example.com/wall.png");
    process.env.STUB_MONGO_FAIL_FIND = "mind,background";
    let res = await c.get("/api/logo");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { active: false });
    delete process.env.STUB_MONGO_FAIL_FIND;
    srv.mongo.setDown(true);
    res = await c.get("/api/logo");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { active: false });
    srv.mongo.setDown(false);
  });
});
