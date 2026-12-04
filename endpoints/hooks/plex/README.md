# Plex "now playing" hook

Shows the thumbnail of what you are watching in the brain, for the time left in the episode or movie.
Requires **Plex Pass** (webhooks) and the site reachable from your Plex server, ideally over HTTPS.

Everything for this hook lives in this folder. Nothing outside it knows about it: **to remove the hook, delete the
folder; to add it to another copy of the site, drop the folder into `endpoints/hooks/`.** (The data it stored in
MongoDB stays behind; see "Removing it" below.)

| File | What it is |
|------|-----------|
| `plex.js` | The endpoint: `POST /hooks/plex/<secret>` (the webhook), `GET /thumb/<id>`, and the command line (`show`, `rotate`). |
| `.env.example` | The settings this hook reads, with their defaults. Copy the lines you want into the site's `.env`. |
| `SECURITY_REVIEW.md` | Security findings that apply to this hook only. |
| `FUTURE_IDEAS.md` | Ideas for this hook that are not built. |
| `test/` | Its tests (`*.test.js` only). |
| `_testkit.js` | Helpers shared by those tests. It sits here rather than in `test/` because Node runs every file inside a `test` folder as a test. |

The loader never loads the tests or the test kit as endpoints, and `.dockerignore` keeps them out of the image.

## Setup: there is nothing to generate or configure

1. `docker compose up -d --build`. On first start the app creates a random secret webhook URL, stores it in
   MongoDB (so it survives restarts and rebuilds) and prints it in the container log:

       docker compose logs bitwisethought-net | grep "Plex webhook"
       Plex webhook URL (keep it secret): https://bitwisethought.net/hooks/plex/<32 random hex characters>

   Set `PUBLIC_URL=https://bitwisethought.net` in `.env` (the site-wide setting for your address) so the logged URL
   is complete; otherwise it shows `https://<your-site>/hooks/plex/...` and you just substitute your address.
2. In Plex (web app): *Settings > Webhooks > Add Webhook*, and paste that URL.

## Finding or replacing the URL later

    docker compose exec bitwisethought-net node endpoints/hooks/plex/plex.js show      # print the current URL (creates one if missing)
    docker compose exec bitwisethought-net node endpoints/hooks/plex/plex.js rotate    # generate a new one, e.g. if it leaked
    docker compose restart bitwisethought-net                                          # needed after a rotate; then update Plex with the new URL

Without Docker: `node endpoints/hooks/plex/plex.js show` from the project folder (set `MONGO_URI` and `PUBLIC_URL`
as for the server). `docker compose down -v` deletes the database volume, and with it the URL; a new one is
generated next start.

## What it does

- Plex sends `multipart/form-data`: a `payload` field (JSON) and the thumbnail as a file (`thumb.jpg`).
- Only `media.play` and `media.resume` act; every other event (pause, stop, scrobble, library.new ...) is
  acknowledged with 200 and ignored. Plays by other accounts are ignored (default: owner only; or set
  `PLEX_ACCOUNT`).
- The image is checked by its content (JPEG or PNG, up to 2 MB; the filename and Content-Type are not trusted),
  stored in MongoDB (collection `plex_thumbs`, deleted automatically after 7 days) and served at
  `/thumb/<random id>`.
- A normal record `{url: "/thumb/<id>", expiry, title, source: "plex"}` is then written, so the page works exactly
  as for any other image. The `title` ("Show - Episode") is what the page shows when you hover the brain.
- Shown for `duration - viewOffset` (time left), at least 10 seconds and at most 12 hours. If Plex sends no
  duration, the site's `DEFAULT_EXPIRY` is used.
- A new play takes priority over any older record while it is live. When it expires, the page falls back to the
  next newest unexpired record (for example an image you pushed with a longer expiry), or to the bits lines if there
  is none. An already-open page notices at the current image's expiry or on the next load (there is deliberately no
  polling; see the site's `FUTURE_IDEAS.md`).
- Indexes: it creates a TTL index on `plex_thumbs` (images expire after 7 days). If the database user may not create
  indexes, it logs a warning and carries on.

## Settings

Defined in this folder's `.env.example`; copy what you need into the site's `.env`.

| variable | default | meaning |
|----------|---------|---------|
| `PLEX_WEBHOOK` | `on` | `off` removes the webhook and `/thumb/` routes entirely and generates nothing. The secret URL needs no setup: the app generates it. |
| `PLEX_ACCOUNT` | *(owner only)* | show only this Plex account's plays (case-insensitive name) |
| `PLEX_WEBHOOK_PATH` | | retired: a value here is ignored with a warning (the path is generated and stored in MongoDB) |

It also uses the site-wide `PUBLIC_URL` (to print a complete URL) and `DEFAULT_EXPIRY`.

## Security notes

- The random path is the credential (128 bits; Plex cannot send a token). Anyone who has the URL can post
  thumbnails, so keep it private and serve the site over HTTPS. It appears in the container log by design, and in
  reverse-proxy access logs, so treat those logs as sensitive. Rotate it if it leaks.
- A wrong or missing path is a plain 404. As a backstop the webhook has two budgets per minute in total: 120 requests of any kind (counted before the body is read), and 30 plays that are actually stored. Ignored events never use up the room for real plays; over either budget the answer is 429 with `Retry-After`.
- The server never fetches anything from Plex or from the thumbnail's metadata paths; it only stores the uploaded file.
- `/thumb/<id>` is public (the page needs it) but unguessable (128-bit random id).
- The page publicly shows what is playing, including its title. `PLEX_ACCOUNT` limits whose plays show;
  `PLEX_WEBHOOK=off` disables the feature.
- See `SECURITY_REVIEW.md` in this folder for the open findings.

## Switch it off, or remove it

- Set `PLEX_WEBHOOK=off` in `.env`; or
- rename `plex.js` to `plex.js.disabled`; or
- rename this folder to `_plex` (the loader skips every name starting with `_` or `.`); or
- **delete this folder.** The site, the other endpoints and the tests keep working; the startup log simply no longer
  lists it. (`test/hook-folders.test.js` proves this by removing each hook folder from a copy of the project and
  running the rest of the tests.)

Removing it does not touch the database. To clean up, in `mongosh`: `db.plex_thumbs.drop()` and
`db.settings.deleteOne({_id: "plex_webhook"})`; records it wrote are `{source: "plex"}` and expire on their own.

## Tests

    npm test                                       # everything, including this folder
    node --test endpoints/hooks/plex/test/*.test.js     # just this hook

| Test file (in `test/`) | Covers |
|-----------------------|--------|
| `plex.test.js` | The helpers: image detection, which account counts, how long a poster stays up, titles. |
| `secret.test.js` | Creating, keeping and rotating the secret webhook path. |
| `webhook.test.js` | The webhook and `/thumb/<id>` end to end, through the real server. |
| `startup.test.js` | What is logged and created when the server starts. |
| `settings.test.js` | `PLEX_ACCOUNT`, the retired `PLEX_WEBHOOK_PATH`, and a missing `PUBLIC_URL`. |
| `disabled.test.js` | `PLEX_WEBHOOK=off` leaves no trace and does not affect other endpoints. |
| `index-failure.test.js` | The hook still works if the database refuses to create its index. |
| `budget.test.js` | The two budgets (120 requests, 30 stored plays) and exactly what counts toward each. |
| `starvation.test.js` | A burst of ignored events does not stop a real play (F11 part 2). |
| `cli.test.js` | `show` and `rotate` from the command line. |

`_testkit.js` starts the whole server with this hook's settings cleaned (`startPlexServer`) and sends what Plex sends
(`plexClient().postPlex`, `playPayload`, `fakePng`, `fakeJpeg`). Keep fewer than 30 stored plays, and fewer than 120
requests of any kind, reaching the webhook in any one test file: the budgets would answer 429. Tests for findings that are not fixed yet are skipped by default;
`RUN_PENDING=1 npm test` runs them.
