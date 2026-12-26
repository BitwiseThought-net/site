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
// GET /api/logo?t=<ms since the Unix epoch, UTC> answers for that moment instead of now: the newest record in
// each table that had been added by then and had not yet expired. A time in the future means now. It is
// worked out from the records as they are stored today, so deleted or edited records are not recalled.
//
// Which record, for each layer? The NEWEST record in that table that has NOT expired. Expired records are
// skipped, so when a newer, shorter-lived record ends, the older record that is still unexpired (say an
// image pushed with a 24 hour expiry) shows again. Only when every record in a table has expired does
// that layer fall back to its default: the bits lines in the brain, the plain black disc behind the head.
// The two tables are independent: each is looked up on its own, and a problem with one never hides the other.

// Records to look at before giving up. Normally the first one examined is used; the cap only matters
// if hundreds of newer records are unusable (an unsafe URL, or an ISO-string expiry that has passed).
const MAX_EXAMINED = 500;

// The ?t= value as a Date, or null when it is not a whole number of milliseconds that a Date can hold.
function parseTime(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const date = new Date(Number(value));
  return isNaN(date) ? null : date;
}

// When a record was added: createdAt, which everything in this app writes, else the time built into the
// ObjectId MongoDB gave it (whole seconds), for records typed in by hand. null when neither is readable.
function addedAt(doc) {
  if (doc.createdAt !== undefined && doc.createdAt !== null) {
    const date = new Date(doc.createdAt);
    return isNaN(date) ? null : date;
  }
  return typeof doc._id?.getTimestamp === "function" ? doc._id.getTimestamp() : null;
}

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
    // With `past`, records added after `now` are left out too. The database does that for Date createdAt
    // values, so that later records don't use up MAX_EXAMINED; any other kind is checked in code below.
    async function newestUnexpired(collection, now, past) {
      const unexpired = { $or: [{ expiry: { $gt: now } }, { expiry: { $type: "string" } }] };
      const existed = { $or: [{ createdAt: { $lte: now } }, { createdAt: { $not: { $type: "date" } } }] };
      const cursor = collection.find(past ? { $and: [unexpired, existed] } : unexpired).sort({ _id: -1 });
      let examined = 0;
      for await (const doc of cursor) {
        if (++examined > MAX_EXAMINED) break;
        if (past) {
          const added = addedAt(doc);
          if (!added || added > now) continue;
        }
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
    async function lookup({ name, get }, now, past) {
      try {
        return await newestUnexpired(get(), now, past);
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
      let at = now;
      const past = req.query.t !== undefined;
      if (past) {
        const asked = parseTime(req.query.t);
        if (!asked) return res.status(400).json({ error: "t must be a whole number of milliseconds since the Unix epoch" });
        if (asked < now) at = asked;
      }
      const [mind, background] = await Promise.all(tables.map((table) => lookup(table, at, past)));
      res.json({
        ...(mind ? { active: true, ...part(mind) } : { active: false }),
        ...(background ? { background: part(background) } : {}),
      });
    });
  },
};
