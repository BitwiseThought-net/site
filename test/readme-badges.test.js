"use strict";
// The badges at the top of README.md must show for everyone who can see the repository, including when
// it is private. GitHub shows repo-relative images (and its own workflow badge) to signed-in viewers of a
// private repository, but a https://raw.githubusercontent.com/... link carries no access token, so it is a
// broken image there. These checks keep that from coming back, and check the badge files themselves.
// (CI regenerates the two badge files on every pull request: scripts/make-badges.js.)

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const BADGES = ["badges/coverage-badge.svg", "badges/tests-badge.svg"];

/** The URL of every markdown image: ![alt](url "title"). */
function imageUrls(markdown) {
  return [...markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)].map((m) => m[1]);
}

/** Reasons an image in `markdown` would be broken for a viewer of a private repository. `exists(rel)` says whether a repo file exists. */
function imageProblems(markdown, exists) {
  const problems = [];
  for (const url of imageUrls(markdown)) {
    if (/^https?:\/\/raw\.githubusercontent\.com\//i.test(url)) {
      problems.push(`${url}: raw.githubusercontent.com links carry no access token, so they are broken images when the repository is private; use a repo-relative path such as ${BADGES[0]}`);
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) {
      continue; // another site's image (for example GitHub's own workflow badge): not judged here
    } else if (url.startsWith("/") || url.split(/[\\/]/).includes("..")) {
      problems.push(`${url}: a repo-relative image path must stay inside the repository and must not start with /`);
    } else if (!exists(url.split("#")[0].split("?")[0])) {
      problems.push(`${url}: there is no such file in the repository`);
    }
  }
  return problems;
}

const existsInRepo = (rel) => fs.existsSync(path.join(ROOT, rel));

describe("README badges", () => {
  it("shows the coverage and the test-results badge, from the files CI keeps up to date", () => {
    const urls = imageUrls(readme);
    for (const badge of BADGES) assert.ok(urls.includes(badge), `README.md should show ${badge}`);
  });

  it("uses no raw.githubusercontent.com image and no image whose file is missing", () => {
    assert.deepEqual(imageProblems(readme, existsInRepo), []);
  });

  for (const badge of BADGES) {
    it(`${badge} is a standalone SVG that a browser can show as an image`, () => {
      const svg = fs.readFileSync(path.join(ROOT, badge), "utf8");
      assert.match(svg, /^<svg\b/, "starts with <svg");
      assert.match(svg, /<svg\b[^>]*\bxmlns="http:\/\/www\.w3\.org\/2000\/svg"/, "the xmlns attribute is what lets <img> render an SVG");
      assert.match(svg, /<svg\b[^>]*\bwidth="\d+"[^>]*\bheight="\d+"/, "has a width and a height");
      assert.match(svg, /\baria-label="[^"]+"/, "has a text label for screen readers");
      assert.match(svg, /<\/svg>\s*$/, "ends with </svg>");
      assert.doesNotMatch(svg, /<script|\bon[a-z]+\s*=/i, "contains no script");
    });
  }
});

describe("the badge checks used above really detect what they claim to", () => {
  const exists = (rel) => rel === "badges/ok.svg";

  it("flags raw.githubusercontent.com images in any letter case", () => {
    const md = "![a](https://raw.githubusercontent.com/o/r/refs/heads/main/badges/ok.svg) ![b](HTTPS://RAW.GITHUBUSERCONTENT.COM/o/r/main/x.svg)";
    assert.equal(imageProblems(md, exists).length, 2);
  });

  it("flags a relative image whose file is missing, and one that escapes the repository", () => {
    assert.equal(imageProblems("![a](badges/missing.svg)", exists).length, 1);
    assert.equal(imageProblems("![a](../outside.svg)", exists).length, 1);
    assert.equal(imageProblems("![a](/abs/path.svg)", exists).length, 1);
  });

  it("accepts an existing relative image, a title after the path, and another site's image", () => {
    assert.deepEqual(imageProblems('![a](badges/ok.svg "Coverage") ![b](https://github.com/o/r/actions/workflows/t.yml/badge.svg)', exists), []);
  });

  it("finds images inside a link, as badges are written", () => {
    assert.deepEqual(imageUrls("[![Cov](badges/ok.svg)](https://example.com/run)"), ["badges/ok.svg"]);
  });
});
