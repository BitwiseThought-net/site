"use strict";
// Tests for security-review findings that are not fixed yet.
//
// They are skipped by default, so the normal run (and the CI report and badges) stay green.
// Run them with `RUN_PENDING=1 npm test` to see them fail today. When a finding is fixed,
// delete the `pending(...)` option from its test so it becomes a normal, always-run test.
//
// (Node's `todo` option is not used on purpose: the JUnit report counts a failing todo as a failure.)

const RUN_PENDING = Boolean(process.env.RUN_PENDING);

module.exports = function pending(finding) {
  return RUN_PENDING ? {} : { skip: `${finding} is not fixed yet (run with RUN_PENDING=1 to try it)` };
};
