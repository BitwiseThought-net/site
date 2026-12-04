"use strict";
// A fixed-window rate limiter, built by a factory so that every place that needs one states its own policy
// (how many, per how long, and what counts) instead of carrying its own copy of the counting code.
//
//   const failedLogins = createWindowLimiter({ limit: 10, windowMs: 60_000 });
//   const wait = failedLogins.blocked(ip);   // 0, or the seconds until this key may try again
//   failedLogins.hit(ip);                    // count one
//
//   const budget = createWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 1 });
//   const wait = budget.take("all");         // counts one and returns 0, or refuses and returns the seconds to wait
//
// A key's window starts at its first hit and lasts windowMs; within it, up to `limit` hits are allowed. The
// window is fixed, not sliding: a burst at the end of one window and the start of the next can briefly
// exceed `limit` per windowMs, which is fine for the abuse backstops this is used for.
//
// What counts is the caller's choice, and that is the point: the failed-token throttle counts only wrong
// tokens, the webhook's intake budget counts every request, its write budget only those that store something.
// Each is its own limiter, with its own state.

/**
 * @param {object} options
 * @param {number} options.limit hits allowed per window (a whole number, 1 or more)
 * @param {number} options.windowMs how long a window lasts, in milliseconds
 * @param {number} [options.maxKeys=10000] keys tracked at once. When a new key arrives and the table is full,
 *   everything is forgotten (the same memory bound the app has always had): an attacker with thousands of
 *   addresses can reset the counts, which only costs the limiter its memory of them, never correctness.
 * @param {() => number} [options.now=Date.now] the clock, so tests can move time without waiting
 */
function createWindowLimiter({ limit, windowMs, maxKeys = 10000, now = Date.now } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError("limit must be a whole number, 1 or more");
  if (!Number.isFinite(windowMs) || windowMs < 1) throw new TypeError("windowMs must be a number of milliseconds, 1 or more");
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new TypeError("maxKeys must be a whole number, 1 or more");
  if (typeof now !== "function") throw new TypeError("now must be a function returning milliseconds");

  const windows = new Map(); // key -> { count, resetAt }

  const live = (key) => {
    const w = windows.get(key);
    return w && w.resetAt > now() ? w : undefined;
  };
  const secondsLeft = (w) => Math.ceil((w.resetAt - now()) / 1000); // at least 1: the window is still open

  /** 0 while `key` is under its limit, else the whole seconds until its window ends. Counts nothing. */
  function blocked(key) {
    const w = live(key);
    return w && w.count >= limit ? secondsLeft(w) : 0;
  }

  /** Counts one for `key`, opening a new window if it has none. Returns the count in the window. */
  function hit(key) {
    let w = live(key);
    if (!w) {
      if (!windows.has(key) && windows.size >= maxKeys) windows.clear();
      w = { count: 0, resetAt: now() + windowMs };
      windows.set(key, w);
    }
    return ++w.count;
  }

  /** blocked() and hit() in one step: 0 if allowed (and counted), else the seconds to wait (and nothing counted). */
  function take(key) {
    const wait = blocked(key);
    if (wait) return wait;
    hit(key);
    return 0;
  }

  /** Forgets windows that have ended. Runs by itself every windowMs; exposed for tests. */
  function prune() {
    const t = now();
    for (const [key, w] of windows) if (w.resetAt <= t) windows.delete(key);
  }

  // Keeps the table from growing with every address ever seen. unref(): never keeps the process alive.
  const timer = setInterval(prune, windowMs);
  timer.unref();

  return {
    blocked,
    hit,
    take,
    prune,
    /** Stops the clean-up timer (for tests that create many limiters). */
    stop: () => clearInterval(timer),
    /** How many keys have a window right now (ended windows not yet pruned count too). */
    get size() {
      return windows.size;
    },
    limit,
    windowMs,
  };
}

module.exports = { createWindowLimiter };
