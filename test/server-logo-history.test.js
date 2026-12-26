"use strict";
// GET /api/logo?t=<ms> (endpoints/logo.js): what the page showed at that moment.

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

const HOUR = 3600 * 1000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
const at = (hours) => new Date(T0 + hours * HOUR);

let srv, c;
before(async () => {
  srv = await startServer();
  c = client(srv.base);
});
after(() => srv.stop());
beforeEach(() => srv.clearData());

const url = (name) => `https://example.com/${name}.png`;
const record = (name, added, expires, extra = {}) => ({ url: url(name), createdAt: at(added), expiry: at(expires), ...extra });
const logo = async (hours) => (await c.get(`/api/logo?t=${T0 + hours * HOUR}`)).json();

describe("the picture at a past moment", () => {
  it("follows the records as they stacked up", async () => {
    await srv.addRecord(record("long", 1, 10));
    await srv.addRecord(record("short", 3, 4));
    assert.deepEqual(await logo(0), { active: false });
    assert.equal((await logo(2)).url, url("long"));
    assert.equal((await logo(3.5)).url, url("short"));
    assert.equal((await logo(5)).url, url("long"));
    assert.deepEqual(await logo(11), { active: false });
  });

  it("includes a record from the millisecond it was added until just before it expires", async () => {
    await srv.addRecord(record("a", 1, 2));
    assert.equal((await logo(1)).active, true);
    assert.equal((await logo(2)).active, false);
  });

  it("covers the background and titles too", async () => {
    await srv.addBackground(record("wall", 1, 2, { title: "Aurora" }));
    assert.deepEqual(await logo(1.5), { active: false, background: { url: url("wall"), expiry: at(2).toISOString(), title: "Aurora" } });
  });

  it("is not crowded out by any number of later records", async () => {
    await srv.addRecord(record("old", 1, 1000));
    for (let i = 0; i < 600; i++) await srv.addRecord(record("later", 5, 1000));
    assert.equal((await logo(2)).url, url("old"));
  });

  it("reads createdAt typed as a string, or else the ObjectId's time", async () => {
    await srv.addRecord({ url: url("string"), createdAt: at(3).toISOString(), expiry: at(10) });
    assert.equal((await logo(2)).active, false);
    assert.equal((await logo(3)).url, url("string"));
    srv.clearData();
    await srv.addRecord({ _id: { getTimestamp: () => at(3) }, url: url("id"), expiry: at(10) });
    assert.equal((await logo(2)).active, false);
    assert.equal((await logo(3)).url, url("id"));
  });

  it("treats a future time as now", async () => {
    await srv.addRecord({ url: url("live"), createdAt: new Date(), expiry: new Date(Date.now() + HOUR) });
    const body = await (await c.get(`/api/logo?t=${Date.now() + 100 * HOUR}`)).json();
    assert.equal(body.url, url("live"));
  });

  it("refuses a value that is not a time", async () => {
    for (const query of ["t=", "t=abc", "t=-1", "t=1.5", "t=1e12", "t=99999999999999999", "t=1&t=2"]) {
      assert.equal((await c.get(`/api/logo?${query}`)).status, 400, query);
    }
  });
});
