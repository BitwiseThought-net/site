"use strict";
// Review finding F11 part 2 (fixed): events the server ignores (pause, stop, scrobble, library.new) used to use
// the same budget as real plays, so a burst of them, for example from a library import, could leave no room for
// a real "play". Ignored events now only count against the generous intake budget; the strict write budget
// counts plays that are stored. (The budgets in detail: budget.test.js.)

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startPlexServer } = require("../_testkit");
const { plexClient, fakePng, playPayload } = require("../_testkit");

let srv, c;
before(async () => {
  srv = await startPlexServer({ API_TOKEN: "y".repeat(40) });
  c = plexClient(srv.base);
});
after(() => srv.stop());

describe("ignored events and the webhook budget", () => {
  it("a burst of ignored events does not stop a real play from being accepted", async () => {
    for (let i = 0; i < 40; i++) {
      await c.postPlex(srv.webhookPath(), playPayload({ event: "library.new" }), null);
    }
    const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
    assert.equal(res.status, 201);
  });
});
