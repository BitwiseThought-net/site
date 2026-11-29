"use strict";
// One-time table renames, so existing data follows a rename of a table in this project.
//
// The "mind" table used to be called "logo_overrides". On startup, if the old table exists and the new one
// does not, it is renamed: the records (and the expiry index) move with it, nothing is copied or lost. It is
// harmless to run on every start: once renamed there is nothing left to do.

const LEGACY_MIND_TABLE = "logo_overrides";

/**
 * @param {object} db the MongoDB database
 * @param {string} from the old table name
 * @param {string} to the new table name
 * @param {{log: Function, warn: Function, error: Function}} [out] where to report (the console by default)
 * @returns {Promise<"none" | "renamed" | "both" | "failed" | "unchecked">} what happened
 */
async function renameTable(db, from, to, out = console) {
  let names;
  try {
    names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  } catch (err) {
    out.warn(`Could not check whether the old "${from}" table exists: ${err.message}`);
    return "unchecked";
  }
  if (!names.has(from)) return "none";
  if (names.has(to)) {
    out.warn(`Both the old "${from}" table and the new "${to}" table exist. "${from}" is left as it is and is no longer read; merge or drop it by hand.`);
    return "both";
  }
  try {
    await db.renameCollection(from, to);
  } catch (err) {
    out.error(`Could not rename the "${from}" table to "${to}": ${err.message}. Records in "${from}" are not shown until it is renamed.`);
    return "failed";
  }
  out.log(`Renamed the "${from}" table to "${to}" (one-time migration; your records are kept).`);
  return "renamed";
}

module.exports = { renameTable, LEGACY_MIND_TABLE };
