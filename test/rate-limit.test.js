"use strict";
// lib/rate-limit.js: the fixed-window limiter factory. Time is moved by hand through the `now` option, so
// none of these wait for a real clock (the one test about the clean-up timer uses the test runner's mock timers).

const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createWindowLimiter } = require("../lib/rate-limit");

// A clock the test controls.
function fakeClock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

const made = [];
const make = (options) => {
  const limiter = createWindowLimiter(options);
  made.push(limiter);
  return limiter;
};
afterEach(() => { while (made.length) made.pop().stop(); });

describe("createWindowLimiter: options", () => {
  it("needs a whole-number limit of 1 or more", () => {
    for (const limit of [undefined, 0, -1, 1.5, "10", NaN, null]) {
      assert.throws(() => createWindowLimiter({ limit, windowMs: 1000 }), /limit must be a whole number, 1 or more/, String(limit));
    }
  });

  it("needs a window of 1 millisecond or more", () => {
    for (const windowMs of [undefined, 0, -5, NaN, Infinity, "60000"]) {
      assert.throws(() => createWindowLimiter({ limit: 1, windowMs }), /windowMs must be a number of milliseconds, 1 or more/, String(windowMs));
    }
  });

  it("needs maxKeys to be a whole number of 1 or more, and now to be a function", () => {
    assert.throws(() => createWindowLimiter({ limit: 1, windowMs: 1000, maxKeys: 0 }), /maxKeys/);
    assert.throws(() => createWindowLimiter({ limit: 1, windowMs: 1000, maxKeys: 2.5 }), /maxKeys/);
    assert.throws(() => createWindowLimiter({ limit: 1, windowMs: 1000, now: 5 }), /now must be a function/);
  });

  it("says what is wrong when called with nothing at all", () => {
    assert.throws(() => createWindowLimiter(), /limit/);
  });

  it("exposes the policy it was built with", () => {
    const limiter = make({ limit: 7, windowMs: 1234 });
    assert.equal(limiter.limit, 7);
    assert.equal(limiter.windowMs, 1234);
  });
});

describe("hit and blocked: counting by hand", () => {
  it("a key is not blocked until it has used its whole allowance", () => {
    const limiter = make({ limit: 3, windowMs: 60_000, now: fakeClock() });
    assert.equal(limiter.blocked("a"), 0, "nothing counted yet");
    assert.equal(limiter.hit("a"), 1);
    assert.equal(limiter.hit("a"), 2);
    assert.equal(limiter.blocked("a"), 0, "2 of 3 used");
    assert.equal(limiter.hit("a"), 3);
    assert.ok(limiter.blocked("a") > 0, "3 of 3 used: blocked");
  });

  it("blocked() only looks: asking never counts", () => {
    const limiter = make({ limit: 2, windowMs: 60_000, now: fakeClock() });
    for (let i = 0; i < 50; i++) limiter.blocked("a");
    assert.equal(limiter.hit("a"), 1, "still the first hit");
  });

  it("counting past the limit keeps the key blocked and does not reopen the window", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("a");
    now.advance(10_000);
    assert.equal(limiter.hit("a"), 2);
    assert.equal(limiter.blocked("a"), 50, "the window still ends 60 s after the FIRST hit");
  });

  it("reports whole seconds, rounded up, never 0 while blocked", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("a");
    assert.equal(limiter.blocked("a"), 60);
    now.advance(1);
    assert.equal(limiter.blocked("a"), 60, "59.999 s left rounds up");
    now.advance(59_000);
    assert.equal(limiter.blocked("a"), 1, "0.999 s left rounds up to 1");
    now.advance(998);
    assert.equal(limiter.blocked("a"), 1, "1 ms left");
  });

  it("keys are independent of each other", () => {
    const limiter = make({ limit: 1, windowMs: 60_000, now: fakeClock() });
    limiter.hit("a");
    assert.ok(limiter.blocked("a") > 0);
    assert.equal(limiter.blocked("b"), 0, "a different key is not affected");
    assert.equal(limiter.hit("b"), 1);
  });
});

describe("the window", () => {
  it("opens at the first hit and ends exactly windowMs later; then the key starts again from zero", () => {
    const now = fakeClock();
    const limiter = make({ limit: 2, windowMs: 60_000, now });
    limiter.hit("a");
    limiter.hit("a");
    now.advance(59_999);
    assert.ok(limiter.blocked("a") > 0, "1 ms before the end");
    now.advance(1);
    assert.equal(limiter.blocked("a"), 0, "at the end: free again");
    assert.equal(limiter.hit("a"), 1, "and counting starts over");
  });

  it("is fixed, not sliding: hits do not push the end of the window back", () => {
    const now = fakeClock();
    const limiter = make({ limit: 5, windowMs: 60_000, now });
    limiter.hit("a");
    now.advance(30_000);
    limiter.hit("a");
    now.advance(29_999);
    limiter.hit("a");
    now.advance(1);
    assert.equal(limiter.hit("a"), 1, "60 s after the first hit it is a new window, whatever came in between");
  });

  it("each key has its own window, starting at its own first hit", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("early");
    now.advance(40_000);
    limiter.hit("late");
    now.advance(20_000);
    assert.equal(limiter.blocked("early"), 0, "early's window has ended");
    assert.equal(limiter.blocked("late"), 40, "late's has 40 s to go");
  });
});

describe("take: allow-and-count in one step", () => {
  it("allows exactly `limit` calls (returning 0), then refuses with the seconds to wait", () => {
    const limiter = make({ limit: 3, windowMs: 60_000, now: fakeClock() });
    assert.deepEqual([limiter.take("a"), limiter.take("a"), limiter.take("a")], [0, 0, 0]);
    assert.equal(limiter.take("a"), 60);
  });

  it("a refused call counts nothing (hit() shows the real count), and the block still ends with the first window", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.take("a");
    for (let i = 0; i < 100; i++) assert.ok(limiter.take("a") > 0);
    assert.equal(limiter.hit("a"), 2, "one allowed call + this hit: the 100 refused calls were not counted");
    now.advance(60_000);
    assert.equal(limiter.take("a"), 0, "free exactly when the first window ends, however hard it was hammered");
  });

  it("counts a key again after its window ends", () => {
    const now = fakeClock();
    const limiter = make({ limit: 2, windowMs: 1000, now });
    limiter.take("a"); limiter.take("a");
    assert.ok(limiter.take("a") > 0);
    now.advance(1000);
    assert.deepEqual([limiter.take("a"), limiter.take("a")], [0, 0]);
    assert.ok(limiter.take("a") > 0);
  });

  it("works with a single shared key, the way a global budget uses it", () => {
    const limiter = make({ limit: 2, windowMs: 60_000, maxKeys: 1, now: fakeClock() });
    assert.equal(limiter.take("all"), 0);
    assert.equal(limiter.take("all"), 0);
    assert.ok(limiter.take("all") > 0);
    assert.equal(limiter.size, 1);
  });
});

describe("separate limiters share nothing", () => {
  it("two limiters with the same keys keep their own counts", () => {
    const now = fakeClock();
    const intake = make({ limit: 5, windowMs: 60_000, now });
    const writes = make({ limit: 1, windowMs: 60_000, now });
    for (let i = 0; i < 4; i++) intake.take("all");
    assert.equal(intake.blocked("all"), 0, "intake still has room");
    writes.take("all");
    assert.ok(writes.blocked("all") > 0, "writes is used up");
    assert.equal(intake.blocked("all"), 0, "and that did not touch intake");
  });
});

describe("memory", () => {
  it("prune() forgets windows that have ended, and only those", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("old");
    now.advance(40_000);
    limiter.hit("recent");
    assert.equal(limiter.size, 2);
    now.advance(20_000);
    limiter.prune();
    assert.equal(limiter.size, 1, "old ended, recent has 40 s left");
    assert.ok(limiter.blocked("recent") > 0);
  });

  it("when the table is full and a NEW key arrives, everything is forgotten first", () => {
    const limiter = make({ limit: 1, windowMs: 60_000, maxKeys: 3, now: fakeClock() });
    for (const key of ["a", "b", "c"]) limiter.hit(key);
    assert.equal(limiter.size, 3);
    limiter.hit("d");
    assert.equal(limiter.size, 1, "only d is left");
    assert.equal(limiter.blocked("a"), 0, "a was forgotten");
  });

  it("a key that is already tracked never triggers that: it can use its window up at a full table", () => {
    const limiter = make({ limit: 2, windowMs: 60_000, maxKeys: 2, now: fakeClock() });
    limiter.hit("a");
    limiter.hit("b");
    assert.equal(limiter.hit("a"), 2);
    assert.equal(limiter.size, 2);
    assert.ok(limiter.blocked("a") > 0, "a kept its count");
  });

  it("a key whose window ended is replaced in place, not counted as a new key", () => {
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 1000, maxKeys: 2, now });
    limiter.hit("a");
    limiter.hit("b");
    now.advance(1000);
    limiter.hit("a");
    assert.equal(limiter.size, 2, "b's ended window is still there, nothing was cleared");
  });

  it("the clean-up timer prunes by itself every windowMs, without keeping the process alive", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("a");
    assert.equal(limiter.size, 1);
    now.advance(60_000);
    t.mock.timers.tick(60_000);
    assert.equal(limiter.size, 0, "pruned without anyone calling prune()");
  });

  it("stop() ends the clean-up timer", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const now = fakeClock();
    const limiter = make({ limit: 1, windowMs: 60_000, now });
    limiter.hit("a");
    limiter.stop();
    now.advance(60_000);
    t.mock.timers.tick(120_000);
    assert.equal(limiter.size, 1, "nothing pruned it, because the timer is stopped");
  });

  it("works with the real clock when no clock is given", () => {
    const limiter = make({ limit: 1, windowMs: 60_000 });
    assert.equal(limiter.take("a"), 0);
    const wait = limiter.take("a");
    assert.ok(wait >= 59 && wait <= 60, `${wait}`);
  });
});
