"use strict";
// Small HTTP helpers shared by server.js and the endpoint files (handed to endpoints as ctx.util).

// Express 4 ignores promises that reject inside async handlers, which would crash the process.
// Wrapping hands any thrown error to the error handlers (a clean JSON 500).
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Turns body-parser failures (bad JSON, oversized body) into JSON answers; passes everything else on.
function jsonErrorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Body too large" });
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Body is not valid JSON" });
  next(err);
}

// PUBLIC_URL such as https://bitwisethought.net (no path). Returns { url, warning }.
function parsePublicUrl(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return { url: "", warning: null };
  if (!/^https?:\/\/[^\s/]+$/i.test(value)) {
    return { url: "", warning: `PUBLIC_URL "${value}" is not like https://example.com; it is ignored.` };
  }
  return { url: value, warning: null };
}

module.exports = { safe, jsonErrorHandler, parsePublicUrl };
