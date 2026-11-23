"use strict";
// GET /api/logo: what should the page show right now? Answers {active:false} (show the normal logo)
// or {active:true, url, expiry}. The page calls this on load and at each image's expiry.

module.exports = {
  register(router, ctx) {
    // Only http(s) URLs or site-relative paths (e.g. /thumb/<id>) are ever handed to the browser.
    // Same rule as seed.js and the records API (lib/record.js): rejects whitespace/control characters,
    // backslashes, "//host" and embedded credentials.
    function safeUrl(value) {
      try {
        const str = ctx.util.normalizeUrl(value);
        return str.startsWith("/") ? str : new URL(str).href;
      } catch {
        return null;
      }
    }

    router.get("/api/logo", async (req, res) => {
      res.set("Cache-Control", "no-store");
      try {
        // "Latest record" = newest _id (ObjectIds increase over time).
        const doc = await ctx.records().find().sort({ _id: -1 }).limit(1).next();

        const expiry = doc && new Date(doc.expiry);
        const url = doc && safeUrl(doc.url);
        const active = Boolean(url) && expiry instanceof Date && !isNaN(expiry) && expiry > new Date();

        // Expiry is checked here, on the server clock, not the visitor's.
        res.json(active ? { active: true, url, expiry: expiry.toISOString() } : { active: false });
      } catch (err) {
        console.error("Mongo lookup failed:", err.message);
        // Fail safe: show the standard logo.
        res.json({ active: false });
      }
    });
  },
};
