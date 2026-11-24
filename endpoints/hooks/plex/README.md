# Plex "now playing" hook

Everything for the Plex webhook lives in this folder.

| File | What it is |
|------|-----------|
| `plex.js` | The endpoint: `POST /hooks/plex/<secret>` (the webhook), `GET /thumb/<id>`, and the command line behind `npm run plex-url` and `npm run plex-rotate`. |
| `*.test.js` | Its tests. The endpoint loader never loads them as endpoints, and `.dockerignore` keeps them out of the Docker image. |

How it works, the settings (`PLEX_WEBHOOK`, `PLEX_ACCOUNT`, `PUBLIC_URL`) and how to set Plex up are in the main
[README](../../../README.md#plex-now-playing-webhook).

## Switch it off

- Set `PLEX_WEBHOOK=off` in `.env`; or
- rename `plex.js` to `plex.js.disabled`; or
- rename this folder to `_plex` (the loader skips every name starting with `_` or `.`).

## Tests

    node --test endpoints/hooks/plex/        # on Node 22 and newer; or just: npm test

| Test file | Covers |
|-----------|--------|
| `plex.test.js` | The helpers: image detection, which account counts, how long a poster stays up, titles. |
| `secret.test.js` | Creating, keeping and rotating the secret webhook path. |
| `webhook.test.js` | The webhook and `/thumb/<id>` end to end, through the real server. |
| `startup.test.js` | What is logged and created when the server starts. |
| `settings.test.js` | `PLEX_ACCOUNT`, the retired `PLEX_WEBHOOK_PATH`, and a missing `PUBLIC_URL`. |
| `disabled.test.js` | `PLEX_WEBHOOK=off` leaves no trace and does not affect other endpoints. |
| `index-failure.test.js` | The hook still works if the database refuses to create its index. |
| `budget.test.js` | The 30-requests-a-minute cap. |
| `starvation.test.js` | (skipped until fixed) ignored events should not use up the cap; see `SECURITY_REVIEW.md` F11. |
| `cli.test.js` | `show` and `rotate` from the command line. |

Keep fewer than 30 requests reaching the webhook in any one test file: the cap would answer 429.

## Adding another hook

Make a folder next to this one, named after the hook (`endpoints/hooks/github/`), put the endpoint in
`github.js` with a `README.md` and its `*.test.js` files beside it. A test in `test/repo-hygiene.test.js` checks
that every hook folder has that shape. Shared test helpers (`startServer`, the in-memory database, `client`) are in
`testlib/`.
