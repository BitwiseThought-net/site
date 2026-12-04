# endpoints/

Every `*.js` file in this folder (and its subfolders) is one endpoint, loaded automatically at startup by
`lib/endpoints.js`. `server.js` does not know the files here. This README is ignored by the loader (it is not `.js`).

## Add, remove, disable

| to | do |
|----|----|
| add | drop a `.js` file here (subfolders allowed). A hook gets its own folder under `hooks/`: just drop the folder in (see "Hook folders" below) |
| remove | delete the file, or a hook's whole folder |
| disable | rename so it does not end in `.js`: `example.js.disabled` (listed at startup), or `.bak`, `.off`, `~` (silently ignored); rename a whole folder to `_example` to switch off everything in it |
| enable | rename it back |
| helper code | name it `_something.js` (ignored by the loader), or put it in `lib/` |
| tests | `*.test.js` files, or anything inside a folder named `test`, `tests` or `__tests__`; never loaded as endpoints, not copied into the Docker image |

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
      const latest = await ctx.mind().find().sort({ _id: -1 }).limit(1).next();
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
| `ctx.mind()` | the `mind` collection: records for the brain (the page shows the newest unexpired one) |
| `ctx.background()` | the `background` collection: records for the area behind the head (same rule). Both hold `{url, expiry, createdAt, source, title?}`. `ctx.records()` from before the rename no longer exists: use `ctx.mind()` |
| `ctx.config` | `defaultExpiry` (text), `defaultExpiryMs`, `publicUrl` (from `.env`; may be empty) |
| `ctx.util` | `safe(handler)` wraps async handlers so a throw becomes a JSON 500; `jsonErrorHandler`; `parseDuration`, `parseExpiry`, `normalizeUrl`, `cleanTitle`, `normalizeTitle` (the shared record validation, `lib/record.js`) |
| `ctx.fatal(message)` | `throw ctx.fatal("...")` stops the whole server with that message (use for a configuration mistake) |

Need a rate limit? `lib/rate-limit.js` exports `createWindowLimiter({ limit, windowMs })`, a factory: build one limiter per
policy and decide what counts (`blocked(key)`, `hit(key)`, or `take(key)` for both at once). `lib/record-api.js` counts only
wrong tokens with one; a hook can require it with a relative path (`require("../../../lib/rate-limit")`), since `lib/` is
allowed.

Read your own settings from `process.env` (document them in your folder's `.env.example` if it is a hook, otherwise in the root one). Use only `ctx` and `lib/` for shared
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

## Hook folders: `hooks/<name>/`

A hook is an endpoint that connects the site to something else (a webhook from another service, for example). Each
one is a **folder of its own**, so it can be added or removed by adding or deleting that folder, and nothing outside
the folder may mention it.

```
endpoints/hooks/<name>/
  <name>.js          the endpoint (the loader loads this; required)
  README.md          what it does, how to set it up, its settings, its security notes (required)
  .env.example       the settings it reads, with defaults (copied by hand into the site's .env)
  test/              its tests (required): one or more *.test.js files, and nothing else that is JavaScript
  _testkit.js        helpers shared by those tests, if it needs any (beside the endpoint, not in test/: Node runs
                     every .js file inside a folder named test as a test; the loader ignores names starting with "_")
  SECURITY_REVIEW.md, FUTURE_IDEAS.md    optional: findings and ideas that concern only this hook
```

Rules that keep that true (all checked by `test/hook-folders.test.js` and `test/repo-hygiene.test.js`):

- **Only `ctx` and `lib/`.** The hook uses `ctx` and `lib/` for shared things and never requires another endpoint or
  hook. Nothing outside the folder requires anything inside it. The root `package.json` has no script that points
  into a hook folder; document a command-line use in the hook's README instead (`node endpoints/hooks/<name>/<name>.js ...`).
- **Own settings.** The hook reads its own environment variables and documents them in its `.env.example`; the
  root `.env.example` and README do not list them. The one shared setting hooks may use is `PUBLIC_URL`.
- **Own tests.** Put its tests in a `test/` folder inside its own folder, not in the root `test/`. `testlib/start-server.js` starts the whole server; wrap it in
  `_testkit.js` to clean the hook's own settings (`startServer(env, { cleanEnv: [...] })`) and add helpers. Keep every
  test inside the folder; a test that needs a file outside it belongs in `test/`.
- **Own data.** The hook uses its own collections and its own `source` value in the records it writes, so removing the
  folder leaves only inert data behind (say how to clean it up in the README).
- **Never named elsewhere.** No other file (README, docs, tests, scripts, workflows, config) may mention the hook by name.
  Describe hooks generically ("a hook that ...") outside the folder.
