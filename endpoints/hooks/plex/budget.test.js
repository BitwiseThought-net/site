"use strict";
// The webhook accepts at most 30 requests per minute in total; the 31st gets 429.
// Uses real play events (which store a thumbnail), so it holds whichever way
// F11 part 2 (ignored events using the budget) is eventually resolved.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../../../testlib/start-server");
const { client, fakePng, playPayload } = require("../../../testlib/client");

const WEBHOOK_BUDGET = 30; // WEBHOOK_BUDGET in plex.js; update here if you change it
let srv, c;
before(async () => {
  srv = await startServer({ API_TOKEN: "x".repeat(40) });
  c = client(srv.base);
});
after(() => srv.stop());

describe("webhook request budget", () => {
  it("accepts 30 plays in a minute, then answers 429 with Retry-After", async () => {
    for (let i = 1; i <= WEBHOOK_BUDGET; i++) {
      const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
      assert.equal(res.status, 201, `request ${i}`);
    }
    const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
    assert.equal(res.status, 429);
    assert.equal(res.headers.get("retry-after"), "60");
    assert.match((await res.json()).error, /Too many/);
    assert.equal(srv.thumbs().length, WEBHOOK_BUDGET, "the refused request stored nothing");
  });

  it("a wrong-path guess is still a plain 404 while the budget is used up", async () => {
    const res = await c.postPlex("/hooks/plex/" + "0".repeat(32), playPayload(), fakePng());
    assert.equal(res.status, 404);
  });
});
