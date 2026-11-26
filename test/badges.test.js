"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const badges = require("../scripts/make-badges");

const JUNIT = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testsuite name="a.test.js" tests="3" failures="1" skipped="1">
		<testcase name="passes" time="0.1" classname="test"/>
		<testcase name="fails &gt; badly" time="0.1" classname="test">
			<failure type="testCodeFailure" message="boom">stack</failure>
		</testcase>
		<testcase name="is skipped" time="0" classname="test">
			<skipped type="skip" message="not yet"/>
		</testcase>
		<testsuite name="nested">
			<testcase name="nested passes" time="0.1" classname="test"/>
			<testcase name="errors" time="0.1" classname="test"><error message="x"/></testcase>
		</testsuite>
	</testsuite>
	<!-- tests 7 -->
</testsuites>
`;

describe("summarizeJunit", () => {
  it("counts leaf test cases by outcome, including nested suites and escaped names", () => {
    assert.deepEqual(badges.summarizeJunit(JUNIT), { total: 5, passed: 2, failed: 2, skipped: 1 });
  });

  it("is not confused by '>' or '/>' inside a test name (Node escapes '<' but not '>')", () => {
    const xml = [
      "<testsuites>",
      '\t<testcase name="makes /hooks/demo/&lt;32 hex> path" time="0" classname="test"/>',
      '\t<testcase name="self closing /> in the name" time="0" classname="test"/>',
      '\t<testcase name="it\'s fine > here" time="0" classname="test"><failure message="x > y"/></testcase>',
      '\t<testcase name="after" time="0" classname="test"/>',
      "</testsuites>",
    ].join("\n");
    assert.deepEqual(badges.summarizeJunit(xml), { total: 4, passed: 3, failed: 1, skipped: 0 });
  });

  it("returns zeros for a file with no tests", () => {
    assert.deepEqual(badges.summarizeJunit("<testsuites></testsuites>"), { total: 0, passed: 0, failed: 0, skipped: 0 });
  });

  it("ignores the summary comments Node appends", () => {
    assert.equal(badges.summarizeJunit('<testsuites><testcase name="x"/><!-- tests 99 --></testsuites>').total, 1);
  });
});

describe("badge text and colour", () => {
  it("tests: all passing is green and shows the count", () => {
    const b = badges.testsBadge({ total: 10, passed: 10, failed: 0, skipped: 0 });
    assert.deepEqual(b, { label: "tests", message: "10 passed", color: badges.COLORS.brightgreen });
  });

  it("tests: skipped tests are mentioned but do not turn it red", () => {
    const b = badges.testsBadge({ total: 10, passed: 8, failed: 0, skipped: 2 });
    assert.equal(b.message, "8 passed, 2 skipped");
    assert.equal(b.color, badges.COLORS.brightgreen);
  });

  it("tests: any failure is red and shows both numbers", () => {
    const b = badges.testsBadge({ total: 10, passed: 7, failed: 3, skipped: 0 });
    assert.equal(b.message, "3 failed, 7 passed");
    assert.equal(b.color, badges.COLORS.red);
  });

  it("tests: no tests at all is red, not a silent pass", () => {
    assert.equal(badges.testsBadge({ total: 0, passed: 0, failed: 0, skipped: 0 }).color, badges.COLORS.red);
  });

  it("coverage: colour steps at 90, 80, 70, 60 and 50 percent", () => {
    const at = (pct) => badges.coverageColor(pct);
    assert.equal(at(100), badges.COLORS.brightgreen);
    assert.equal(at(90), badges.COLORS.brightgreen);
    assert.equal(at(89.99), badges.COLORS.green);
    assert.equal(at(80), badges.COLORS.green);
    assert.equal(at(70), badges.COLORS.yellowgreen);
    assert.equal(at(60), badges.COLORS.yellow);
    assert.equal(at(50), badges.COLORS.orange);
    assert.equal(at(49.9), badges.COLORS.red);
  });

  it("coverage: shows line coverage with two decimals", () => {
    const b = badges.coverageBadge({ total: { lines: { pct: 98.2107 } } });
    assert.equal(b.message, "98.21%");
  });

  it("coverage: a summary without a number gives a grey 'unknown' badge", () => {
    for (const bad of [null, {}, { total: {} }, { total: { lines: { pct: "Unknown" } } }]) {
      const b = badges.coverageBadge(bad);
      assert.equal(b.message, "unknown");
      assert.equal(b.color, badges.COLORS.grey);
    }
  });
});

describe("renderBadge", () => {
  it("makes an accessible SVG with the label, message and colour", () => {
    const svg = badges.renderBadge({ label: "tests", message: "10 passed", color: "#4c1" });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="20" role="img" aria-label="tests: 10 passed">/);
    assert.match(svg, /<title>tests: 10 passed<\/title>/);
    assert.match(svg, /fill="#4c1"/);
    assert.match(svg, />10 passed<\/text>/);
  });

  it("escapes markup in the text", () => {
    const svg = badges.renderBadge({ label: "a<b", message: '"x" & y', color: "#4c1" });
    assert.ok(!svg.includes("a<b"));
    assert.match(svg, /a&lt;b/);
    assert.match(svg, /&quot;x&quot; &amp; y/);
  });

  it("gets wider for longer text", () => {
    const width = (message) => Number(/width="(\d+)"/.exec(badges.renderBadge({ label: "tests", message, color: "#4c1" }))[1]);
    assert.ok(width("1000 passed, 20 skipped") > width("5 passed"));
  });
});

describe("command line", () => {
  const script = path.join(__dirname, "..", "scripts", "make-badges.js");
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("writes both badge files from a JUnit file and a coverage summary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bwt-badges-"));
    try {
      fs.writeFileSync(path.join(dir, "junit.xml"), JUNIT);
      fs.writeFileSync(path.join(dir, "cov.json"), JSON.stringify({ total: { lines: { pct: 91.5 } } }));
      const r = run(["--junit", path.join(dir, "junit.xml"), "--coverage", path.join(dir, "cov.json"), "--out", path.join(dir, "out", "badges")]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /tests: 2 failed, 2 passed; coverage: 91\.50%/);
      assert.match(fs.readFileSync(path.join(dir, "out", "badges", "tests-badge.svg"), "utf8"), /tests: 2 failed, 2 passed/);
      assert.match(fs.readFileSync(path.join(dir, "out", "badges", "coverage-badge.svg"), "utf8"), /coverage: 91\.50%/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits 1 with a message for missing or unknown arguments", () => {
    for (const args of [[], ["--junit", "x"], ["--bogus", "x"], ["--junit", "a", "--coverage", "b", "--out"]]) {
      const r = run(args);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, /^Error: /);
    }
  });

  it("exits 1 when an input file does not exist, instead of writing a misleading badge", () => {
    const r = run(["--junit", "/nonexistent/junit.xml", "--coverage", "/nonexistent/c.json", "--out", os.tmpdir() + "/never"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^Error: /);
  });
});
