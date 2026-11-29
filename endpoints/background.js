"use strict";
// POST <API_BACKGROUND_ENDPOINT> (default /api/background): add a record to the "background" table, which
// fills the area inside the white border and outside the white head (not rotated). Authenticated with a
// bearer token. Everything is in lib/record-api.js, shared with endpoints/mind.js.
// Settings (.env): API_BACKGROUND_ENDPOINT (the path), API_TOKEN, DEFAULT_EXPIRY.

const { registerRecordApi } = require("../lib/record-api");

module.exports = {
  register(router, ctx) {
    registerRecordApi(router, ctx, { label: "Background", pathVar: "API_BACKGROUND_ENDPOINT", defaultPath: "/api/background", collection: () => ctx.background() });
  },
};
