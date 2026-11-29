"use strict";
// The HTTP API for adding a record, shared by the endpoint files that offer it (endpoints/mind.js and
// endpoints/background.js each call registerRecordApi with their own path setting and their own table).
// Keeping it here means the token check, the throttle and the validation exist once.
//
//   POST <path>   Authorization: Bearer <API_TOKEN>   Content-Type: application/json
//   {"url": "https://...", "expiry": "30s", "title": "optional hover label"}
//
// Settings (.env): API_TOKEN (32+ characters; the endpoints answer 503 until it is set), DEFAULT_EXPIRY
// (used when a request has no expiry), and each endpoint's own path variable.

const crypto = require("crypto");
const express = require("express");
const { parseExpiry, normalizeUrl, normalizeTitle } = require("./record");
const { safe, jsonErrorHandler } = require("./http");

const MIN_TOKEN_LENGTH = 32;
const ALLOWED_FIELDS = new Set(["url", "expiry", "title"]);

// Failed-login throttle: 10 bad tokens per minute per IP, then 429 until the window passes. The state is
// module-wide on purpose: both endpoints take the same token, so one client gets one budget of guesses,
// not one per endpoint.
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

const sha256 = (value) => crypto.createHash("sha256").update(value).digest();

// Allow only plain path characters, so nothing in the path can be read as an Express route pattern.
function pathProblem(p) {
  if (!/^\/[A-Za-z0-9._~\/-]+$/.test(p)) return "must start with / and use only letters, digits and . _ ~ - /";
  if (p.length > 100) return "is too long (max 100 characters)";
  if (p.includes("//") || p.split("/").some((seg) => seg === "." || seg === "..")) return 'must not contain "//", "." or ".." segments';
  return null;
}

/**
 * @param {import("express").Router} router the endpoint file's own router
 * @param {object} ctx what the endpoint file received (see server.js)
 * @param {{label: string, pathVar: string, defaultPath: string, collection: () => object}} api
 *   label: "Mind" or "Background" (log lines, and the realm sent with a 401);
 *   pathVar: the .env variable that sets the path; defaultPath: the path when it is not set;
 *   collection: returns the table this endpoint writes to.
 */
function registerRecordApi(router, ctx, { label, pathVar, defaultPath, collection }) {
  const path = (process.env[pathVar] || defaultPath).trim();
  const token = (process.env.API_TOKEN || "").trim();
  const enabled = token.length >= MIN_TOKEN_LENGTH;

  const problem = pathProblem(path);
  if (problem) throw ctx.fatal(`${pathVar} "${path}" ${problem}.`);
  console.log(`${label} API: POST ${path} (${enabled ? "enabled" : `disabled until API_TOKEN is set (at least ${MIN_TOKEN_LENGTH} characters)`})`);

  const tokenHash = sha256(token);
  // Hash first so both sides are 32 bytes, then compare in constant time.
  const tokenMatches = (candidate) => crypto.timingSafeEqual(sha256(candidate), tokenHash);

  function requireToken(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!enabled) {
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
      res.set("WWW-Authenticate", `Bearer realm="${label.toLowerCase()}"`);
      return res.status(401).json({ error: "Missing or invalid token" });
    }
    next();
  }

  router.post(
    path,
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
        return res.status(400).json({ error: `Unknown field(s): ${unknown.join(", ")}. Allowed: url, expiry, title` });
      }

      let url, expiry, title;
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
        title = normalizeTitle(body.title); // "" = no title
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      try {
        const doc = { url, expiry, createdAt: new Date(now), source: "api", ...(title ? { title } : {}) };
        const r = await collection().insertOne(doc);
        console.log(`${label} record ${r.insertedId} added via API, expires ${expiry.toISOString()}`);
        res.status(201).json({ id: String(r.insertedId), url, expiry: expiry.toISOString(), usedDefaultExpiry: usedDefault, ...(title ? { title } : {}) });
      } catch (err) {
        console.error("Mongo insert failed:", err.message);
        res.status(503).json({ error: "Database unavailable" });
      }
    })
  );

  // Body-parser failures (bad JSON, body over 4 KB) answer as JSON.
  router.use(jsonErrorHandler);
}

module.exports = { registerRecordApi, pathProblem, MIN_TOKEN_LENGTH };
