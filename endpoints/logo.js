"use strict";
// GET /api/logo: what should the page show right now? One answer covers both layers of the picture:
//
//   {active: false}                                         no live "mind" record: show the bits lines in the brain
//   {active: true, url, expiry, title?}                     the "mind" record to show in the brain
//   ... plus {background: {url, expiry, title?}}            the "background" record, when there is one live
//
// `title` (when the record has one) is what the page shows when hovering that layer. The page calls this
// on load and at each image's expiry.
//
// Which record, for each layer? The NEWEST record in that table that has NOT expired. Expired records are
// skipped, so when a newer, shorter-lived record ends, the older record that is still unexpired (say an
// image pushed with a 24 hour expiry) shows again. Only when every record in a table has expired does
// that layer fall back to its default: the bits lines in the brain, the plain black disc behind the head.
// The two tables are independent: each is looked up on its own, and a problem with one never hides the other.

// Records to look at before giving up. Normally the first one examined is used; the cap only matters
// if hundreds of newer records are unusable (an unsafe URL, or an ISO-string expiry that has passed).
const MAX_EXAMINED = 500;

module.exports = {
  async register(router, ctx) {
    // Only http(s) URLs or site-relative paths (e.g. /media/<id>) are ever handed to the browser.
    // Same rule as seed.js and the record API (lib/record.js): rejects whitespace/control characters,
    // backslashes, "//host" and embedded credentials.
    function safeUrl(value) {
      try {
        const str = ctx.util.normalizeUrl(value);
        return str.startsWith("/") ? str : new URL(str).href;
      } catch {
        return null;
      }
    }

    // The query only returns records that can still be live, so a table full of old expired records is
    // not read at all: expiry is a BSON Date in everything this app writes (matched by $gt), and ISO
    // strings typed in by hand are also accepted ($type string, checked in code below).
    async function newestUnexpired(collection, now) {
      const cursor = collection
        .find({ $or: [{ expiry: { $gt: now } }, { expiry: { $type: "string" } }] })
        .sort({ _id: -1 });
      let examined = 0;
      for await (const doc of cursor) {
        if (++examined > MAX_EXAMINED) break;
        const expiry = new Date(doc.expiry);
        const url = safeUrl(doc.url);
        // A record with a bad URL or an unreadable/expired date is skipped, never allowed to hide an older good one.
        if (url && !isNaN(expiry) && expiry > now) return { url, expiry, title: ctx.util.cleanTitle(doc.title) };
      }
      return null; // leaving the loop closes the cursor
    }

    const tables = [
      { name: "mind", get: () => ctx.mind() },
      { name: "background", get: () => ctx.background() },
    ];

    // Lets the expiry query use an index instead of reading every record. Failure is harmless.
    for (const { name, get } of tables) {
      try {
        await get().createIndex({ expiry: 1 });
      } catch (err) {
        console.warn(`Could not create the ${name} expiry index:`, err.message);
      }
    }

    // One table's answer. A failure becomes "nothing live" for that layer (fail safe: the default look).
    async function lookup({ name, get }, now) {
      try {
        return await newestUnexpired(get(), now);
      } catch (err) {
        console.error(`Mongo lookup failed (${name}):`, err.message);
        return null;
      }
    }

    const part = (found) => ({ url: found.url, expiry: found.expiry.toISOString(), ...(found.title ? { title: found.title } : {}) });

    router.get("/api/logo", async (req, res) => {
      res.set("Cache-Control", "no-store");
      // Expiry is checked here, on the server clock, not the visitor's.
      const now = new Date();
      const [mind, background] = await Promise.all(tables.map((table) => lookup(table, now)));
      res.json({
        ...(mind ? { active: true, ...part(mind) } : { active: false }),
        ...(background ? { background: part(background) } : {}),
      });
    });
  },
};
