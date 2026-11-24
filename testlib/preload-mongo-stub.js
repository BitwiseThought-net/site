"use strict";
// Used with `node -r`: runs a script (server.js, seed.js, ...) against the in-memory MongoDB stand-in.
//   node -r ./testlib/preload-mongo-stub.js server.js
// The SIGTERM handler lets a test stop the process normally so coverage data is written.
require("./memory-mongo").install();
process.on("SIGTERM", () => process.exit(0));
