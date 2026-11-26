"use strict";
// POST <API_ENDPOINT> (default /api/records): add a record, authenticated with a bearer token.
// Settings (.env): API_ENDPOINT, API_TOKEN (32+ characters; the endpoint answers 503 until set).
// DEFAULT_EXPIRY (shared) is used when a request has no expiry.

const crypto = require("crypto");
const express = require("express");

const MIN_TOKEN_LENGTH = 32;
const ALLOWED_FIELDS = new Set(["url", "expiry"]);

// Allow only plain path characters, so nothing in the path can be read as an Express route pattern.
function pathProblem(p) {
  if (!/^\/[A-Za-z0-9._~\/-]+$/.test(p)) return "must start with / and use only letters, digits and . _ ~ - /";
  if (p.length > 100) return "is too long (max 100 characters)";
  if (p.includes("//") || p.split("/").some((seg) => seg === "." || seg === "..")) return 'must not contain "//", "." or ".." segments';
  return null;
}

module.exports = {
  register(router, ctx) {
    const { parseExpiry, normalizeUrl, safe, jsonErrorHandler } = ctx.util;
    const API_ENDPOINT = (process.env.API_ENDPOINT || "/api/records").trim();
    const API_TOKEN = (process.env.API_TOKEN || "").trim();
    const API_ENABLED = API_TOKEN.length >= MIN_TOKEN_LENGTH;

    const problem = pathProblem(API_ENDPOINT);
    if (problem) throw ctx.fatal(`API_ENDPOINT "${API_ENDPOINT}" ${problem}.`);
    console.log(`Records API: POST ${API_ENDPOINT} (${API_ENABLED ? "enabled" : `disabled until API_TOKEN is set (at least ${MIN_TOKEN_LENGTH} characters)`})`);

    const sha256 = (value) => crypto.createHash("sha256").update(value).digest();
    const TOKEN_HASH = sha256(API_TOKEN);
    // Hash first so both sides are 32 bytes, then compare in constant time.
    const tokenMatches = (candidate) => crypto.timingSafeEqual(sha256(candidate), TOKEN_HASH);

    // Failed-login throttle: 10 bad tokens per minute per IP, then 429 until the window passes.
    const FAIL_LIMIT = 10;
    const FAIL_WINDOW_MS = 60 * 1000;
    const failures = new Map(); // ip -> { count, resetAt }
    setInterval(() => {
      const now = Date.now();
      for (const [ip, e] of failures) if (e.resetAt <= now) failures.delete(ip);
    }, FAIL_WINDOW_MS).unref();

    const secondsBlocked = (ip) => {
      const e = failures.get(ip);
      return e && e.resetAt > Date.now() && e.count >= FAIL_LIMIT ? Math.ceil((e.resetAt - Date.now()) / 1000) : 0;
    };
    const recordFailure = (ip) => {
      const now = Date.now();
      let e = failures.get(ip);
      if (!e || e.resetAt <= now) {
        if (failures.size >= 10000) failures.clear(); // bound memory under a distributed attack
        e = { count: 0, resetAt: now + FAIL_WINDOW_MS };
        failures.set(ip, e);
      }
      e.count++;
    };

    function requireToken(req, res, next) {
      res.set("Cache-Control", "no-store");
      if (!API_ENABLED) {
        return res.status(503).json({ error: `API disabled: set API_TOKEN (at least ${MIN_TOKEN_LENGTH} characters) in .env` });
      }
      const wait = secondsBlocked(req.ip);
      if (wait) {
        res.set("Retry-After", String(wait));
        return res.status(429).json({ error: "Too many failed attempts; try again later" });
      }
      // The token is only accepted in the Authorization header, never in the URL (URLs get logged).
      const m = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") || "");
      if (!m || !tokenMatches(m[1])) {
        recordFailure(req.ip);
        res.set("WWW-Authenticate", 'Bearer realm="records"');
        return res.status(401).json({ error: "Missing or invalid token" });
      }
      next();
    }

    router.post(
      API_ENDPOINT,
      requireToken, // runs first, so unauthenticated callers never get their body parsed
      (req, res, next) =>
        req.is("application/json") ? next() : res.status(415).json({ error: "Content-Type must be application/json" }),
      express.json({ limit: "4kb" }),
      safe(async (req, res) => {
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return res.status(400).json({ error: 'Body must be a JSON object like {"url": "https://...", "expiry": "30s"}' });
        }
        // Strict on purpose: a typo such as "expires" must not silently fall back to the default expiry.
        const unknown = Object.keys(body).filter((k) => !ALLOWED_FIELDS.has(k));
        if (unknown.length) {
          return res.status(400).json({ error: `Unknown field(s): ${unknown.join(", ")}. Allowed: url, expiry` });
        }

        let url, expiry;
        const now = Date.now();
        const usedDefault = body.expiry === undefined || body.expiry === null;
        try {
          url = normalizeUrl(body.url);
          if (usedDefault) {
            expiry = new Date(now + ctx.config.defaultExpiryMs);
          } else {
            if (typeof body.expiry !== "string") throw new Error("expiry must be a string: a duration (30s, 5m, 2h, 1h30m) or an ISO datetime");
            expiry = parseExpiry(body.expiry, now, { requireTimezone: true });
            if (expiry.getTime() <= now) throw new Error("expiry must be in the future");
          }
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }

        try {
          const r = await ctx.records().insertOne({ url, expiry, createdAt: new Date(now) });
          console.log(`Record ${r.insertedId} added via API, expires ${expiry.toISOString()}`);
          res.status(201).json({ id: String(r.insertedId), url, expiry: expiry.toISOString(), usedDefaultExpiry: usedDefault });
        } catch (err) {
          console.error("Mongo insert failed:", err.message);
          res.status(503).json({ error: "Database unavailable" });
        }
      })
    );

    // Body-parser failures (bad JSON, body over 4 KB) answer as JSON.
    router.use(jsonErrorHandler);
  },
};
