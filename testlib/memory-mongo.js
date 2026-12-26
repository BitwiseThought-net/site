"use strict";
// A tiny in-memory stand-in for the `mongodb` package, so the tests need no database and no network.
// It implements only what this project uses: MongoClient#connect/db/close, and on collections
// find(filter) with $and, $or, $gt, $lte, $not and $type, sort({_id: -1}), limit, next, toArray and for-await iteration,
// plus insertOne, findOne, updateOne (upsert, $set, $setOnInsert), deleteOne and createIndex, and on the
// database listCollections and renameCollection.
// An operator it does not know throws, so a test never passes by accident on a query it ignored. Documents are kept in plain arrays that tests can read and write directly.
//
// install() makes require("mongodb") return this module, so the real server.js, seed.js and
// lib/*.js run unchanged. Failure switches let tests simulate a database that is down.

const Module = require("node:module");

const state = {
  dbs: new Map(),   // dbName -> Map(collectionName -> array of documents)
  counter: 0,       // source of increasing _id values, like ObjectIds
  down: false,      // every collection call throws while true
  indexes: [],      // every createIndex call: { db, collection, keys, options }
  created: new Set(), // "db/collection" of every table that was written to or indexed, as MongoDB creates tables
  queries: 0,       // number of find/findOne calls, for "does this hit the database" assertions
};

const DOWN_MESSAGE = "stub: database is down";

function rows(dbName, collName) {
  if (!state.dbs.has(dbName)) state.dbs.set(dbName, new Map());
  const db = state.dbs.get(dbName);
  if (!db.has(collName)) db.set(collName, []);
  return db.get(collName);
}

// Same comparison Mongo's sort({_id: -1}) gives for our string ids.
const byIdDescending = (a, b) => (a._id < b._id ? 1 : a._id > b._id ? -1 : 0);

// A small query matcher: equality, $or, and {$gt, $lte, $not, $type} on a field. Like MongoDB, $gt and $lte only match
// values of the same type (a Date is never greater than a string).
function fieldMatches(value, condition) {
  const isOperators = condition && typeof condition === "object" && !(condition instanceof Date) && !Buffer.isBuffer(condition);
  if (!isOperators) return value === condition;
  return Object.entries(condition).every(([operator, argument]) => {
    if (operator === "$gt") return value instanceof Date && argument instanceof Date && value.getTime() > argument.getTime();
    if (operator === "$lte") return value instanceof Date && argument instanceof Date && value.getTime() <= argument.getTime();
    if (operator === "$not") return !fieldMatches(value, argument);
    if (operator === "$type") {
      if (argument === "string") return typeof value === "string";
      if (argument === "date") return value instanceof Date;
      throw new Error(`stub: unsupported $type ${argument}`);
    }
    throw new Error(`stub: unsupported operator ${operator}`);
  });
}

function matches(doc, filter) {
  return Object.entries(filter || {}).every(([key, condition]) => {
    if (key === "$and") return condition.every((f) => matches(doc, f));
    if (key === "$or") return condition.some((f) => matches(doc, f));
    if (key.startsWith("$")) throw new Error(`stub: unsupported operator ${key}`);
    return fieldMatches(doc[key], condition);
  });
}

function collection(dbName, collName) {
  const guard = () => { if (state.down) throw new Error(DOWN_MESSAGE); };
  return {
    find(filter) {
      guard();
      // STUB_MONGO_FAIL_FIND=mind,background makes find() fail for just those tables (the rest keep working).
      if ((process.env.STUB_MONGO_FAIL_FIND || "").split(",").includes(collName)) throw new Error(`stub: find failed on ${collName}`);
      state.queries += 1;
      let sorted = false;
      let max = Infinity;
      const materialize = () => {
        guard();
        let docs = rows(dbName, collName).filter((d) => matches(d, filter));
        if (sorted) docs = docs.slice().sort(byIdDescending);
        return docs.slice(0, max);
      };
      const cursor = {
        sort: () => { sorted = true; return cursor; },
        limit: (n) => { max = n; return cursor; },
        next: async () => materialize()[0] || null,
        toArray: async () => materialize(),
        async *[Symbol.asyncIterator]() { for (const doc of materialize()) yield doc; },
      };
      return cursor;
    },
    async insertOne(doc) {
      guard();
      const _id = doc._id !== undefined ? doc._id : String(++state.counter).padStart(12, "0");
      rows(dbName, collName).push({ ...doc, _id });
      state.created.add(`${dbName}/${collName}`);
      return { insertedId: _id };
    },
    async findOne(filter) {
      guard();
      state.queries += 1;
      return rows(dbName, collName).find((d) => matches(d, filter)) || null;
    },
    async updateOne(filter, update, options = {}) {
      guard();
      const list = rows(dbName, collName);
      let doc = list.find((d) => d._id === filter._id);
      if (!doc) {
        if (!options.upsert) return { matchedCount: 0 };
        doc = { _id: filter._id, ...(update.$setOnInsert || {}) };
        list.push(doc);
        state.created.add(`${dbName}/${collName}`);
      }
      Object.assign(doc, update.$set || {});
      return { matchedCount: 1 };
    },
    async deleteOne(filter) {
      guard();
      const list = rows(dbName, collName);
      const i = list.findIndex((d) => d._id === filter._id);
      if (i >= 0) list.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
    async createIndex(keys, options = {}) {
      guard();
      // Lets a test process simulate a database user that may not create indexes.
      if (process.env.STUB_MONGO_FAIL_INDEX) throw new Error("stub: not authorized to create an index");
      state.indexes.push({ db: dbName, collection: collName, keys, options });
      state.created.add(`${dbName}/${collName}`);
      return "stub_index";
    },
  };
}

class MongoClient {
  constructor(uri, options) {
    this.uri = uri;
    this.options = options;
  }
  async connect() {
    // Lets a test process (or a spawned child) simulate an unreachable database.
    if (process.env.STUB_MONGO_FAIL_CONNECT) throw new Error("stub: connection refused");
    return this;
  }
  db(name) {
    const guard = () => { if (state.down) throw new Error(DOWN_MESSAGE); };
    // A table exists once something was written to it or it was indexed, or a test put rows in it directly.
    const exists = (collName) => state.created.has(`${name}/${collName}`) || rows(name, collName).length > 0;
    return {
      collection: (collName) => collection(name, collName),
      // Only the filters this project uses: none, or by name. Anything else throws, like the matcher above.
      listCollections(filter = {}) {
        guard();
        if (process.env.STUB_MONGO_FAIL_LIST) throw new Error("stub: not authorized to list collections");
        for (const key of Object.keys(filter)) if (key !== "name") throw new Error(`stub: unsupported listCollections filter ${key}`);
        const names = [...(state.dbs.get(name) || new Map()).keys()].filter((n) => exists(n) && (filter.name === undefined || n === filter.name));
        return { toArray: async () => names.map((n) => ({ name: n })) };
      },
      // Like MongoDB: the source must exist and the target must not; records and indexes move with the table.
      async renameCollection(from, to) {
        guard();
        if (process.env.STUB_MONGO_FAIL_RENAME) throw new Error("stub: not authorized to rename a collection");
        if (!exists(from)) throw new Error("source namespace does not exist");
        if (exists(to)) throw new Error("target namespace exists");
        const tables = state.dbs.get(name);
        tables.set(to, tables.get(from));
        tables.delete(from);
        state.created.delete(`${name}/${from}`);
        state.created.add(`${name}/${to}`);
        for (const index of state.indexes) if (index.db === name && index.collection === from) index.collection = to;
        return { ok: 1 };
      },
    };
  }
  async close() {}
}

const memoryMongo = {
  MongoClient,
  // --- helpers for tests ---
  /** The live array behind a collection: push to it to seed data, read it to assert on storage. */
  rows,
  /** Forget everything and make the database "up" again. */
  reset() { state.dbs.clear(); state.counter = 0; state.down = false; state.indexes.length = 0; state.queries = 0; state.created.clear(); },
  /** Every createIndex call so far. */
  indexes: state.indexes,
  /** How many find/findOne calls have been made since reset(). */
  queryCount: () => state.queries,
  /** While true, every database call throws, like a lost connection. */
  setDown(value) { state.down = Boolean(value); },
  DOWN_MESSAGE,
};

let installed = false;
function install() {
  if (installed) return memoryMongo;
  installed = true;
  const originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    return request === "mongodb" ? memoryMongo : originalLoad.call(this, request, ...rest);
  };
  return memoryMongo;
}

module.exports = Object.assign(memoryMongo, { install });
