"use strict";
// POST <API_ENDPOINT> (default /api/mind): add a record to the "mind" table, which fills the brain on the
// page. Authenticated with a bearer token. Everything is in lib/record-api.js, shared with
// endpoints/background.js.
// Settings (.env): API_ENDPOINT (the path), API_TOKEN, DEFAULT_EXPIRY.

const { registerRecordApi } = require("../lib/record-api");

module.exports = {
  register(router, ctx) {
    registerRecordApi(router, ctx, { label: "Mind", pathVar: "API_ENDPOINT", defaultPath: "/api/mind", collection: () => ctx.mind() });
  },
};
