"use strict";
// The webhook has two budgets per minute, in total (it has one sender), as a backstop in case the secret path
// ever leaks (review finding F11 part 2):
//   intake  120 requests of any kind, counted before the body is read. Only stops floods.
//   writes   30 plays that are about to be stored. The strict one.
// They are kept apart so that ignored events can never use up the room real plays need.
// Both are built with lib/rate-limit.js (tested in test/rate-limit.test.js).

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startPlexServer, plexClient, fakePng, playPayload } = require("../_testkit");

const INTAKE_BUDGET = 120; // INTAKE_BUDGET in plex.js; update here if you change it
const WRITE_BUDGET = 30; // WRITE_BUDGET in plex.js; update here if you change it

const retryAfter = (res) => Number(res.headers.get("retry-after"));
const ignored = () => playPayload({ event: "media.pause" }); // answered 200, stores nothing

// Each group starts its own server, so each begins with both budgets full.
function budgetServer(token) {
  const box = {};
  before(async () => {
    box.srv = await startPlexServer({ API_TOKEN: token.repeat(40) });
    box.c = plexClient(box.srv.base);
    box.send = (payload, thumb) => box.c.postPlex(box.srv.webhookPath(), payload, thumb);
  });
  after(() => box.srv.stop());
  return box;
}

describe("the write budget", () => {
  const t = budgetServer("a");

  it("accepts 30 plays in a minute, then answers 429 with the seconds to wait", async () => {
    for (let i = 1; i <= WRITE_BUDGET; i++) {
      const res = await t.send(playPayload(), fakePng());
      assert.equal(res.status, 201, `play ${i}`);
    }
    const res = await t.send(playPayload(), fakePng());
    assert.equal(res.status, 429);
    const wait = retryAfter(res);
    assert.ok(wait >= 55 && wait <= 60, `Retry-After is the real time left in the minute, was ${wait}`);
    assert.match((await res.json()).error, /Too many/);
    assert.equal(t.srv.thumbs().length, WRITE_BUDGET, "the refused play stored nothing");
    assert.equal(t.srv.records().length, WRITE_BUDGET);
  });

  it("keeps refusing plays until the minute is up", async () => {
    for (let i = 0; i < 5; i++) assert.equal((await t.send(playPayload(), fakePng())).status, 429);
  });

  it("a wrong-path guess is still a plain 404 while the budget is used up", async () => {
    const res = await t.c.postPlex("/hooks/plex/" + "0".repeat(32), playPayload(), fakePng());
    assert.equal(res.status, 404);
  });
});

describe("what does NOT use the write budget", () => {
  const t = budgetServer("b");

  it("ignored events, other accounts' plays, plays without a thumbnail and refused uploads leave all 30 writes available", async () => {
    for (let i = 1; i < WRITE_BUDGET; i++) assert.equal((await t.send(playPayload(), fakePng())).status, 201, `play ${i}`);
    // 29 of 30 used. Now 20 requests that must not count: none of them stores anything.
    for (let i = 0; i < 4; i++) assert.equal((await t.send(ignored(), fakePng())).status, 200, "ignored event");
    for (let i = 0; i < 4; i++) assert.equal((await t.send(playPayload({ owner: false }), fakePng())).status, 200, "other account");
    for (let i = 0; i < 4; i++) assert.equal((await t.send(playPayload(), null)).status, 200, "no thumbnail attached");
    for (let i = 0; i < 4; i++) assert.equal((await t.send(playPayload(), Buffer.from("not an image at all, just text".padEnd(40, " ")))).status, 400, "not an image");
    for (let i = 0; i < 4; i++) assert.equal((await t.c.postPlex(t.srv.webhookPath(), "{ this is not json", fakePng())).status, 400, "bad payload");
    // The 30th real play is still accepted, and only the 31st is refused.
    assert.equal((await t.send(playPayload(), fakePng())).status, 201, "the 30th play");
    assert.equal((await t.send(playPayload(), fakePng())).status, 429, "the 31st");
    assert.equal(t.srv.thumbs().length, WRITE_BUDGET);
  });
});

describe("the intake budget", () => {
  const t = budgetServer("c");

  it("accepts 120 requests of any kind in a minute, then refuses everything with 429, even a real play", async () => {
    for (let i = 1; i <= INTAKE_BUDGET; i++) {
      const res = await t.send(ignored(), null);
      assert.equal(res.status, 200, `request ${i}`);
    }
    for (const [payload, thumb] of [[ignored(), null], [playPayload(), fakePng()]]) {
      const res = await t.send(payload, thumb);
      assert.equal(res.status, 429);
      const wait = retryAfter(res);
      assert.ok(wait >= 55 && wait <= 60, `was ${wait}`);
    }
    assert.equal(t.srv.thumbs().length, 0, "nothing was stored");
  });

  it("is checked before the body is read: a refused request is not parsed at all", async () => {
    const res = await t.c.postPlex(t.srv.webhookPath(), "{ not json", fakePng());
    assert.equal(res.status, 429, "429, not the 400 that a parsed bad payload would get");
  });
});

describe("the two budgets together", () => {
  const t = budgetServer("d");

  it("85 ignored events leave room for all 30 real plays; the 31st play is then refused by the write budget", async () => {
    for (let i = 0; i < 85; i++) assert.equal((await t.send(ignored(), null)).status, 200);
    for (let i = 1; i <= WRITE_BUDGET; i++) assert.equal((await t.send(playPayload(), fakePng())).status, 201, `play ${i}`);
    // 85 + 30 = 115 requests so far: intake (120) still has room, writes (30) does not.
    const res = await t.send(playPayload(), fakePng());
    assert.equal(res.status, 429);
    assert.equal(t.srv.thumbs().length, WRITE_BUDGET);
  });
});
