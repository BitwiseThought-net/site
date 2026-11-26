"use strict";
// Review finding F11 part 2: every request to the webhook uses the 30-per-minute budget,
// including events the server ignores (pause, stop, scrobble, library.new). A burst of those,
// for example from a library import, can leave no room for a real "play".
// This documents the behaviour we want; it is skipped (see testlib/pending.js) until the limiter counts only writes.

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startPlexServer } = require("../_testkit");
const pending = require("../../../../testlib/pending");
const { plexClient, fakePng, playPayload } = require("../_testkit");

let srv, c;
before(async () => {
  srv = await startPlexServer({ API_TOKEN: "y".repeat(40) });
  c = plexClient(srv.base);
});
after(() => srv.stop());

describe("ignored events and the webhook budget", () => {
  it("a burst of ignored events does not stop a real play from being accepted", pending("F11"), async () => {
    for (let i = 0; i < 40; i++) {
      await c.postPlex(srv.webhookPath(), playPayload({ event: "library.new" }), null);
    }
    const res = await c.postPlex(srv.webhookPath(), playPayload(), fakePng());
    assert.equal(res.status, 201);
  });
});
