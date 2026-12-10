# SECURITY_REVIEW.md: Plex hook

Public summary of the security review of this hook (`plex.js` and its tests, in this folder). Findings about the site as a
whole are in the project's own `SECURITY_REVIEW.md`. Findings that are still open are tracked privately by the maintainer and
are not listed here. To report a vulnerability, use GitHub's private vulnerability reporting for this repository.

Reviewed 2026-11-18 (static review of `plex.js` and its tests, plus the test suite run against the real server code with
MongoDB replaced by an in-memory stand-in).

## Fixed findings

| ID | Title | Summary of the fix |
|----|-------|--------------------|
| F11 part 2 | The webhook cap counted ignored events, so they could starve real plays | Two separate per-minute budgets: an intake budget (`INTAKE_BUDGET`) that counts every request before its body is read, and a write budget (`WRITE_BUDGET`) that counts only a play about to be stored. Ignored events, other accounts' plays and refused uploads never use the write budget. Tests: `test/starvation.test.js`, `test/budget.test.js` |

## Properties checked

- The image type is decided from the file's first bytes, never from the client's `Content-Type` or filename, and is served with
  `X-Content-Type-Options: nosniff`.
- The server never fetches an image from a URL it was given; thumbnails are uploaded to it.
- Titles are reduced to one plain line (control and text-direction characters removed, length capped) and shown with `textContent`.
- The webhook path is 128 random bits, generated on first start and replaceable with the `rotate` command.
