# endpoints/

Every `*.js` file in this folder (and its subfolders) is one endpoint, loaded automatically at startup by
`lib/endpoints.js`. `server.js` does not know the files here. This README is ignored by the loader (it is not `.js`).

## Add, remove, disable

| to | do |
|----|----|
| add | drop a `.js` file here (subfolders allowed). A webhook gets its own folder under `hooks/`, named after it: `hooks/plex/plex.js` |
| remove | delete the file |
| disable | rename so it does not end in `.js`: `plex.js.disabled` (listed at startup), or `.bak`, `.off`, `~` (silently ignored); rename a whole folder to `_plex` to switch off everything in it |
| enable | rename it back |
| helper code | name it `_something.js` (ignored by the loader), or put it in `lib/` |
| tests | `*.test.js` beside the endpoint (`hooks/plex/plex.test.js`); never loaded as endpoints, not copied into the Docker image |

Files load in alphabetical order of their relative path. Docker copies this folder into the image at build time, so
changes need `docker compose up -d --build` (or bind-mount `./endpoints:/app/endpoints` and restart the app).

## Writing an endpoint file

```js
"use strict";
module.exports = {
  // optional: return false, or a string saying why, to switch this endpoint off (may be async)
  enabled(ctx) { return process.env.MY_THING === "off" ? "MY_THING=off" : true; },

  // required (may be async): add routes to `router`, an express.Router just for this file
  register(router, ctx) {
    router.get("/hello", ctx.util.safe(async (req, res) => {
      const latest = await ctx.records().find().sort({ _id: -1 }).limit(1).next();
      res.json({ hello: "world", latest });
    }));
  },
};
```

`register` runs once, after MongoDB is connected and before the server starts listening.

### What `ctx` gives you

| property | meaning |
|----------|---------|
| `ctx.db` | the MongoDB database |
| `ctx.collection(name)` | a collection in it |
| `ctx.records()` | the records collection the page reads from (it shows the newest unexpired record) |
| `ctx.config` | `defaultExpiry` (text), `defaultExpiryMs`, `publicUrl` (from `.env`; may be empty) |
| `ctx.util` | `safe(handler)` wraps async handlers so a throw becomes a JSON 500; `jsonErrorHandler`; `parseDuration`, `parseExpiry`, `normalizeUrl` (the shared record validation, `lib/record.js`) |
| `ctx.fatal(message)` | `throw ctx.fatal("...")` stops the whole server with that message (use for a configuration mistake) |

Read your own settings from `process.env` (document them in `.env.example`). Use only `ctx` and `lib/` for shared
things, so the file works at any depth and does not depend on other endpoint files.

### Rules the loader applies

- If the file throws while loading or in `register`, it is reported as `failed` and skipped, and none of its routes
  are mounted. Everything else keeps running. (Only `ctx.fatal` stops the server.)
- If two files claim the same `METHOD /path`, the later file (alphabetically) is refused and reported.
- Add your own error handler at the end of `register` (`router.use((err, req, res, next) => ...)`) for errors that
  only your routes can produce; anything else falls through to the server's JSON 500.
- Never print secrets in the log or in error messages. The startup summary deliberately lists only file names and
  route counts, never paths.
- Keep the page's fail-safe: when in doubt, the page shows the normal bits-lines logo.
