"use strict";
// Link previews (Facebook and others) do not run the page's script, so the server draws the picture.
//
//   GET /preview.png?t=<ms>   the picture at that moment (without t: now)
//   GET / and /index.html     the page, with og:image pointing at the preview for the link's own t
//
// Which records are shown is asked of GET /api/logo, so the preview follows the same rules as the page.

const fs = require("fs");
const path = require("path");
const { render, download } = require("../lib/preview");

const CACHE_SIZE = 50;
const CACHE_MS = 10 * 60 * 1000; // an image may be replaced at the same address

module.exports = {
  register(router, ctx) {
    const self = `http://127.0.0.1:${process.env.PORT || 8181}`;
    const page = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
    const cache = new Map(); // the two image addresses -> { made, png: Promise<Buffer> }

    async function image(rec) {
      if (!rec) return null;
      return rec.url.startsWith("/") ? download(new URL(self + rec.url).href, { local: true }) : download(rec.url);
    }

    // Like the page: an image that cannot be loaded leaves that layer on its default look.
    async function draw(records) {
      let complete = true;
      const [mind, background] = await Promise.all(
        records.map((rec) =>
          image(rec).catch((err) => {
            complete = false;
            console.warn("Preview: could not load an image:", err.message);
            return null;
          })
        )
      );
      let png;
      try {
        png = await render({ mind, background });
      } catch (err) {
        complete = false;
        console.warn("Preview: could not draw an image:", err.message);
        // Keep whichever layer is good.
        png = await render({ mind }).catch(() => render({ background }).catch(() => render()));
      }
      return { png, complete };
    }

    function cached(records) {
      const key = JSON.stringify(records.map((rec) => rec && rec.url));
      const hit = cache.get(key);
      if (hit && Date.now() - hit.made < CACHE_MS) return hit.png;
      const entry = { made: Date.now() };
      entry.png = draw(records).then(({ png, complete }) => {
        if (!complete && cache.get(key) === entry) cache.delete(key); // try again next time
        return png;
      });
      cache.delete(key);
      cache.set(key, entry);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      return entry.png;
    }

    router.get(
      "/preview.png",
      ctx.util.safe(async (req, res) => {
        const query = req.query.t === undefined ? "" : `?t=${encodeURIComponent(String(req.query.t))}`;
        const answer = await fetch(`${self}/api/logo${query}`, { signal: AbortSignal.timeout(5000) });
        const state = answer.ok ? await answer.json() : {}; // a bad t: the default look, as on the page
        const png = await cached([state.active ? state : null, state.background || null]);
        res.set("Cache-Control", "public, max-age=300").type("png").send(png);
      })
    );

    router.get(["/", "/index.html"], (req, res) => {
      // Without t, the moment of this visit is used, so a preview cached elsewhere is never mistaken for a later one.
      const t = typeof req.query.t === "string" && /^\d+$/.test(req.query.t) ? req.query.t : req.query.t === undefined ? String(Date.now()) : "invalid";
      const html = page.replace(/(<meta property="og:image" content=")([^"]*)(">)/, (all, start, address, end) => {
        const url = new URL(address);
        const origin = ctx.config.publicUrl || url.origin;
        return `${start}${origin}${url.pathname}?t=${t}${end}`;
      });
      res.set("Cache-Control", "no-cache").type("html").send(html);
    });
  },
};
