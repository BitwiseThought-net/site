"use strict";
// If the database user may not create indexes, the site must still start and work: the index only makes
// lookups faster, and the endpoint says so in the log. (The Plex thumbnail index has its own test in
// endpoints/hooks/plex/index-failure.test.js.)

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startServer } = require("../testlib/start-server");
const { client } = require("../testlib/client");

let srv, c;
before(async () => {
  srv = await startServer({ STUB_MONGO_FAIL_INDEX: "1", API_TOKEN: "i".repeat(40), PLEX_WEBHOOK: "off" });
  c = client(srv.base);
});
after(() => srv.stop());

describe("when the records index cannot be created", () => {
  it("warns and keeps going", () => {
    const warnings = srv.logs.filter((l) => l.startsWith("warn:"));
    assert.ok(warnings.some((l) => /Could not create the records expiry index/.test(l)), warnings.join("\n"));
  });

  it("still loads the endpoints and answers /api/logo", async () => {
    const text = srv.logs.join("\n");
    assert.match(text, /loaded {3}logo\.js/);
    assert.match(text, /loaded {3}records\.js/);
    assert.deepEqual(await (await c.get("/api/logo")).json(), { active: false });
  });
});
