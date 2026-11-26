#!/usr/bin/env node
"use strict";
// Writes two small SVG badges (same style as shields.io's "flat") from the test run:
//   badges/tests-badge.svg     "tests | 175 passed"            (from the JUnit XML)
//   badges/coverage-badge.svg  "coverage | 98.21%"             (from c8's coverage-summary.json)
// No dependencies, so the CI job needs nothing beyond Node.
//
//   node scripts/make-badges.js --junit junit.xml --coverage coverage/coverage-summary.json --out badges

const fs = require("node:fs");
const path = require("node:path");

const COLORS = { brightgreen: "#4c1", green: "#97ca00", yellowgreen: "#a4a61d", yellow: "#dfb317", orange: "#fe7d37", red: "#e05d44", grey: "#9f9f9f" };

/** Count leaf tests in a JUnit XML file written by `node --test --test-reporter=junit`. */
function summarizeJunit(xml) {
  const result = { total: 0, passed: 0, failed: 0, skipped: 0 };
  // Quoted attribute values are matched as units because Node escapes "<" but not ">" in test names,
  // so a name like "a /hooks/<id> b" can contain a bare ">" (or even "/>") inside its quotes.
  const cases = /<testcase\b(?:"[^"]*"|'[^']*'|[^>"'])*?(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m; (m = cases.exec(xml)); ) {
    const body = m[1] || "";
    result.total += 1;
    if (/<(?:failure|error)\b/.test(body)) result.failed += 1;
    else if (/<skipped\b/.test(body)) result.skipped += 1;
    else result.passed += 1;
  }
  return result;
}

function testsBadge({ total, passed, failed, skipped }) {
  if (total === 0) return { label: "tests", message: "none found", color: COLORS.red };
  if (failed > 0) {
    return { label: "tests", message: `${failed} failed, ${passed} passed`, color: COLORS.red };
  }
  const message = skipped > 0 ? `${passed} passed, ${skipped} skipped` : `${passed} passed`;
  return { label: "tests", message, color: COLORS.brightgreen };
}

function coverageColor(pct) {
  if (pct >= 90) return COLORS.brightgreen;
  if (pct >= 80) return COLORS.green;
  if (pct >= 70) return COLORS.yellowgreen;
  if (pct >= 60) return COLORS.yellow;
  if (pct >= 50) return COLORS.orange;
  return COLORS.red;
}

function coverageBadge(summary) {
  const pct = summary && summary.total && summary.total.lines && summary.total.lines.pct;
  if (typeof pct !== "number" || !Number.isFinite(pct)) return { label: "coverage", message: "unknown", color: COLORS.grey };
  return { label: "coverage", message: `${pct.toFixed(2)}%`, color: coverageColor(pct) };
}

// Rough text width in px for Verdana 11px, which is what the flat style is drawn in.
function textWidth(text) {
  let w = 0;
  for (const ch of text) {
    if ("ijl.,:;!|'` ".includes(ch)) w += 3.6;
    else if ("ftr()-[]/".includes(ch)) w += 4.6;
    else if ("mwMW%@".includes(ch)) w += 9.4;
    else if (/[A-Z]/.test(ch)) w += 7.3;
    else w += 6.5;
  }
  return Math.ceil(w);
}

const escapeXml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function renderBadge({ label, message, color }) {
  const labelW = textWidth(label) + 10;
  const messageW = textWidth(message) + 10;
  const width = labelW + messageW;
  const text = `${label}: ${message}`;
  const lx = labelW / 2;
  const mx = labelW + messageW / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escapeXml(text)}">
<title>${escapeXml(text)}</title>
<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${labelW}" height="20" fill="#555"/><rect x="${labelW}" width="${messageW}" height="20" fill="${color}"/><rect width="${width}" height="20" fill="url(#s)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
<text x="${lx}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(label)}</text><text x="${lx}" y="14">${escapeXml(label)}</text>
<text x="${mx}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(message)}</text><text x="${mx}" y="14">${escapeXml(message)}</text>
</g>
</svg>
`;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!/^--(junit|coverage|out)$/.test(key) || argv[i + 1] === undefined) throw new Error(`unexpected argument: ${key}`);
    args[key.slice(2)] = argv[i + 1];
  }
  for (const required of ["junit", "coverage", "out"]) {
    if (!args[required]) throw new Error(`missing --${required}`);
  }
  return args;
}

function main(argv) {
  const { junit, coverage, out } = parseArgs(argv);
  const counts = summarizeJunit(fs.readFileSync(junit, "utf8"));
  const summary = JSON.parse(fs.readFileSync(coverage, "utf8"));
  fs.mkdirSync(out, { recursive: true });
  const tests = testsBadge(counts);
  const cov = coverageBadge(summary);
  fs.writeFileSync(path.join(out, "tests-badge.svg"), renderBadge(tests));
  fs.writeFileSync(path.join(out, "coverage-badge.svg"), renderBadge(cov));
  console.log(`tests: ${tests.message}; coverage: ${cov.message}`);
}

module.exports = { summarizeJunit, testsBadge, coverageBadge, coverageColor, renderBadge, textWidth, parseArgs, COLORS };

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
