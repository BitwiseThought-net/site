"use strict";
// GET /api/logo: what should the page show right now? Answers {active:false} (show the normal logo)
// or {active:true, url, expiry, title?}. The page calls this on load and at each image's expiry.
// `title` (when the record has one; a hook that writes records may set it) is what the page shows when hovering the brain.
//
// Which record? The NEWEST record that has NOT expired. Expired records are skipped, so when a newer,
// shorter-lived record (say one that lasts 25 minutes) ends, the older record that is still unexpired (say an
// image pushed with a 24 hour expiry) shows again. Only when every record has expired does the page
// get the normal bits-lines logo.

// Records to look at before giving up. Normally the first one examined is used; the cap only matters
// if hundreds of newer records are unusable (an unsafe URL, or an ISO-string expiry that has passed).
const MAX_EXAMINED = 500;

// The title is shown as plain text in a tooltip. Whatever is stored, hand over a short single line:
// control characters and bidirectional-override characters (which can make text read backwards) become
// spaces, whitespace is collapsed, and it is capped at 200 characters. Anything else gives "".
function cleanTitle(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

module.exports = {
  async register(router, ctx) {
    // Only http(s) URLs or site-relative paths (e.g. /media/<id>) are ever handed to the browser.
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

    // The query only returns records that can still be live, so a collection full of old expired
    // records is not read at all: expiry is a BSON Date in everything this app writes (matched by
    // $gt), and ISO strings typed in by hand are also accepted ($type string, checked in code below).
    async function newestUnexpired(now) {
      const cursor = ctx
        .records()
        .find({ $or: [{ expiry: { $gt: now } }, { expiry: { $type: "string" } }] })
        .sort({ _id: -1 });
      let examined = 0;
      for await (const doc of cursor) {
        if (++examined > MAX_EXAMINED) break;
        const expiry = new Date(doc.expiry);
        const url = safeUrl(doc.url);
        // A record with a bad URL or an unreadable/expired date is skipped, never allowed to hide an older good one.
        if (url && !isNaN(expiry) && expiry > now) return { url, expiry, title: cleanTitle(doc.title) };
      }
      return null; // leaving the loop closes the cursor
    }

    // Lets the expiry query use an index instead of reading every record. Failure is harmless.
    try {
      await ctx.records().createIndex({ expiry: 1 });
    } catch (err) {
      console.warn("Could not create the records expiry index:", err.message);
    }

    router.get("/api/logo", async (req, res) => {
      res.set("Cache-Control", "no-store");
      try {
        // Expiry is checked here, on the server clock, not the visitor's.
        const found = await newestUnexpired(new Date());
        res.json(
          found
            ? { active: true, url: found.url, expiry: found.expiry.toISOString(), ...(found.title ? { title: found.title } : {}) }
            : { active: false }
        );
      } catch (err) {
        console.error("Mongo lookup failed:", err.message);
        // Fail safe: show the standard logo.
        res.json({ active: false });
      }
    });
  },
};
