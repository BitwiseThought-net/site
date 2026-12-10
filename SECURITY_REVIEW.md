# SECURITY_REVIEW.md

Public summary of the security reviews of this repository. It lists what was reviewed, what was checked, and the findings
that have been fixed and verified. Findings that are still open are tracked privately by the maintainer and are not listed
here. To report a vulnerability, use GitHub's private vulnerability reporting for this repository.

## Reviews

| # | Date | Method |
|---|------|--------|
| 1 | 2026-11-16 | Static review of the first version of the logo page and its command-line scripts |
| 2 | 2026-11-18 | Static review, secret and personal-data scan, `npm audit`, dynamic tests of `server.js` against an in-memory MongoDB |
| 3 | 2026-11-18 | Static review of every file, secret and personal-data scan, image metadata check, `npm audit`, and a test suite run against the real server code with MongoDB replaced by an in-memory stand-in |
| 4 | 2026-12-09 | Pre-publication review: secret and personal-data scan, workflow review, dependency audit, `.gitignore` review |

## Scope

Node 20, Express 4, MongoDB 7, Docker Compose. Runtime dependencies: `express`, `mongodb`, `multer`. The server loads one
file per endpoint from `endpoints/` (see `endpoints/README.md`). The record endpoints are protected by a bearer token of at
least 32 characters (`API_TOKEN`, compared in constant time and never logged); hooks may use their own secrets.

## Secrets and personal data

No credentials, tokens, keys, personal data, EXIF or GPS metadata were found in the files reviewed. `.env` is git-ignored
and excluded from the Docker image; `.env.example` ships with an empty `API_TOKEN=`. `test/repo-hygiene.test.js` repeats the
secret scan on every `npm test`, so a secret added later fails the build.

## Fixed findings

| ID | Title | Summary of the fix |
|----|-------|--------------------|
| F6 | `safeUrl()` bypass via tab or newline | URLs containing whitespace, control characters or backslashes are rejected on write and on read (`lib/record.js`) |
| F11 | The wrong-token throttle could lock out the owner | A correct token is accepted first and never throttled; only wrong tokens are counted (`lib/record-api.js`, `lib/rate-limit.js`). Tests: `test/server-ratelimit.test.js`, `test/rate-limit.test.js` |
| F12 | `auto-pr.yml` script injection through the branch name | The branch name is passed through an environment variable instead of being expanded inside the shell script, and the checkout action is pinned to a commit. Test: `test/repo-hygiene.test.js` |
| F13 | `.gitignore` too narrow | Now ignores `.env.*` (keeping `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.sqlite` and `*.bak`. Test: `test/repo-hygiene.test.js` |

## Practices in this repository

- GitHub Actions in `tests-node.yml` are pinned to commit ids and use least-privilege permissions; workflow steps never
  expand untrusted values inside `run:` scripts (checked by `test/repo-hygiene.test.js`).
- Endpoint files are loaded only from the `endpoints/` folder that is baked into the image as root, while the app runs as
  the unprivileged `node` user.
- Titles shown on the page are inserted with `textContent`, never as HTML.
