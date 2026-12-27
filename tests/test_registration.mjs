// Tests for scripts/registration.gs's running tournaments, against in-memory sheets and an in-memory
// Firebase Realtime Database: a spreadsheet from before sections (a quad mid-event), a Swiss in two
// sections, quads as sections, and the results players report.
//   node --test tests/test_registration.mjs
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const Pairing = createRequire(import.meta.url)("../pairing.js");
const { registrationTables, paymentLookup } = createRequire(import.meta.url)("../scripts/registration_migration.cjs");
// Objects from the script are of another realm, so they are compared as JSON.
const eq = (a, b, message) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), message);

function makeSheet(rows) {
  const data = rows.map((r) => r.map(String));
  const width = () => Math.max(1, ...data.map((r) => r.length));
  const sheet = {
    data,
    getDataRange: () => ({ getDisplayValues: () => (data.length ? data.map((r) => [...r, ...Array(width() - r.length).fill("")]) : [[""]]) }),
    getRange: (row, col) => {
      const range = {
        setNumberFormat: () => range,
        setValues: (values) => {
          values.forEach((vals, i) => vals.forEach((v, j) => {
            while (data.length < row + i) data.push([]);
            const r = data[row + i - 1];
            while (r.length < col + j) r.push("");
            r[col + j - 1] = String(v);
          }));
          return range;
        },
        setValue: (v) => range.setValues([[v]]),
      };
      return range;
    },
    setFrozenRows: () => {},
    getLastRow: () => data.length,
    getMaxRows: () => data.length + 100,
    insertRowAfter: () => {},
    deleteRow: (n) => data.splice(n - 1, 1),
  };
  return sheet;
}

const DATABASE = "https://lccc-test.firebaseio.com";
const FORBIDDEN = /[.$#[\]/]/;

// The database's REST API: GET (with shallow), PUT, PATCH (several paths at once), POST, and DELETE, as
// the president, whose token the script sends. Like the real one, it refuses keys with . $ # [ ] /,
// and keeps no empty objects. failing makes it answer 500.
function fakeDatabase() {
  const db = { root: {}, calls: [], failing: false };
  const parts = (path) => path.split("/").filter(Boolean);
  const clean = (value) => {
    if (value === null || typeof value !== "object") return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN.test(k) || !k) throw new Error(`invalid key ${k}`);
      const c = clean(v);
      if (c !== null && c !== undefined && !(typeof c === "object" && !Object.keys(c).length)) out[k] = c;
    }
    return Object.keys(out).length ? out : null;
  };
  const set = (path, value) => {
    const keys = parts(path);
    if (keys.some((k) => FORBIDDEN.test(k))) throw new Error(`invalid path ${path}`);
    value = clean(value);
    if (!keys.length) {
      db.root = value || {};
      return;
    }
    const trail = [];
    let node = db.root;
    for (const k of keys.slice(0, -1)) {
      if (typeof node[k] !== "object" || node[k] === null) node[k] = {};
      trail.push([node, k]);
      node = node[k];
    }
    if (value === null || value === undefined) delete node[keys.at(-1)];
    else node[keys.at(-1)] = value;
    for (const [parent, k] of trail.reverse()) if (!Object.keys(parent[k]).length) delete parent[k];
  };
  const get = (path) => parts(path).reduce((n, k) => (n && typeof n === "object" ? n[k] : undefined), db.root);
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body ?? null) });
  db.fetch = (url, options = {}) => {
    const [, path, query = ""] = url.slice(DATABASE.length).match(/^\/(.*?)\.json(?:\?(.*))?$/);
    const method = (options.method || "get").toUpperCase();
    db.calls.push({ method, path, query });
    if (!/^Bearer \S+$/.test((options.headers || {}).Authorization || "")) return reply(401, { error: "Permission denied" });
    if (db.failing) return reply(500, { error: "down" });
    const body = options.payload === undefined ? undefined : JSON.parse(options.payload);
    try {
      if (method === "GET") {
        const value = get(path) ?? null;
        return reply(200, query.includes("shallow=true") && value && typeof value === "object"
          ? Object.fromEntries(Object.keys(value).map((k) => [k, true])) : value);
      }
      if (method === "PUT") set(path, body);
      else if (method === "PATCH") for (const [k, v] of Object.entries(body)) set(`${path}/${k}`, v);
      else if (method === "POST") {
        const name = `-push${db.calls.length}`;
        set(`${path}/${name}`, body);
        return reply(200, { name });
      } else if (method === "DELETE") set(path, null);
      else return reply(405, { error: "method" });
    } catch (err) {
      return reply(400, { error: err.message });
    }
    return reply(200, method === "DELETE" ? null : body);
  };
  return db;
}

const TOURNAMENT_TABS = ["Tournaments", "Players", "Rounds", "Arena"];
const STORES = ["sheet", "firebase"];
const encodeKey = (h) => h.replace(/[.$#[\]/%]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const decodeKey = (h) => h.replace(/%(2E|24|23|5B|5D|2F|25)/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));

// US Chess as the script sees it: a member's regular floor and their regular-rated games' outcomes.
const US_CHESS = {
  11111111: { floor: 1700, outcomes: ["Win", "Loss", "Draw"] },
  55555555: { floor: 100, outcomes: ["Loss", "Loss"] },
  66666666: { first: "Ann", last: "Ash", outcomes: [] },
  77777777: { first: "Ben", last: "Birch", outcomes: [] },
};

// cache: what the script cache holds, such as this minute's count of public posts. props: the
// script properties, such as the US Chess answers kept by ID. With store "firebase", the tournament
// tabs start in the database as the migration leaves them, row IDs r000002 on, and the script uses it.
function load(tabs, cache = {}, store = "sheet") {
  const db = fakeDatabase();
  const inDatabase = (name) => store === "firebase" && TOURNAMENT_TABS.includes(name);
  for (const [name, [header, ...rows]] of Object.entries(tabs).filter(([name, rows]) => inDatabase(name) && rows.length)) {
    db.fetch(`${DATABASE}/tables/${name}.json`, { method: "put", headers: { Authorization: "Bearer seed" },
      payload: JSON.stringify(Object.fromEntries(rows.map((r, i) => [`r${String(i + 2).padStart(6, "0")}`,
        Object.fromEntries(header.map((h, j) => [encodeKey(h), String(r[j] ?? "")]))]))) });
  }
  db.calls.length = 0;
  const sheets = Object.fromEntries(Object.entries(tabs).filter(([name]) => !inDatabase(name)).map(([name, rows]) => [name, makeSheet(rows)]));
  const book = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = makeSheet([])) };
  const registration = book;
  const props = { TOURNAMENT_SHEET_ID: "sheet", USCHESS_API_KEY: "key", TD_PASSWORD: "sheet", FIREBASE_API_KEY: "web-key" };
  if (store === "firebase") props.FIREBASE_URL = DATABASE + "/";
  const fetched = [];
  // The website's ratings.json, the tournaments US Chess has rated.
  const ratings = {};
  // Firebase Authentication's accounts:lookup: the account each ID token belongs to; a token not here is invalid.
  const accounts = {};
  const lookups = [];
  const answer = (url, options) => {
    if (url.startsWith(DATABASE)) return db.fetch(url, options);
    if (url.startsWith("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=")) {
      const { idToken } = JSON.parse(options.payload);
      lookups.push(idToken);
      const user = accounts[idToken];
      return { getResponseCode: () => (user ? 200 : 400),
        getContentText: () => JSON.stringify(user ? { users: [user] } : { error: { message: "INVALID_ID_TOKEN" } }) };
    }
    fetched.push(url);
    if (url.endsWith("/ratings.json")) return { getResponseCode: () => 200, getContentText: () => JSON.stringify(ratings) };
    if (url.endsWith("/prices.json")) return { getResponseCode: () => 200, getContentText: () => readFileSync(`${ROOT}prices.json`, "utf8") };
    const [, id, games] = url.match(/members\/(\d+)(\/games)?/);
    const m = US_CHESS[id] || { outcomes: [] };
    const body = games ? { items: m.outcomes.map((outcome) => ({ player: { outcome } })) }
      : { expirationDate: "2100-01-01", ratings: m.floor ? [{ ratingSystem: "R", floor: m.floor }] : [], stateRep: m.state ?? "CO", firstName: m.first, lastName: m.last };
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
  };
  const context = {
    console,
    fetched,
    UrlFetchApp: { fetch: answer, fetchAll: (requests) => requests.map((r) => answer(r.url, r)) },
    ScriptApp: { getOAuthToken: () => "president-token", getService: () => ({ getUrl: () => "https://script.example/exec" }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); },
      deleteProperty: (k) => { delete props[k]; }, getProperties: () => ({ ...props }) }) },
    SpreadsheetApp: { openById: () => {
      if (store === "firebase") throw new Error("the tournament spreadsheet is opened with the database in use");
      return book;
    }, getActiveSpreadsheet: () => registration },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove() {}, removeAll() {},
      getAll: (keys) => Object.fromEntries(keys.filter((k) => k in cache).map((k) => [k, cache[k]])),
      putAll: (values) => Object.assign(cache, values) }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text) => ({ setMimeType: () => JSON.parse(text) }) },
    Utilities: { formatDate: (d, tz, f) => (f === "yyyy-MM-dd" ? d.toISOString().slice(0, 10) : "2026-10-10 10:00"), getUuid: () => "uuid",
      computeDigest: (_, s) => [...s].map((c) => c.charCodeAt(0)), DigestAlgorithm: {},
      base64DecodeWebSafe: (s) => [...Buffer.from(s, "base64url")], base64EncodeWebSafe: (bytes) => Buffer.from(bytes).toString("base64url"),
      newBlob: (bytes) => ({ getBytes: () => [...Buffer.from(bytes)], getDataAsString: () => Buffer.from(bytes).toString("utf8") }) },
  };
  vm.createContext(context);
  vm.runInContext(readFileSync(`${ROOT}scripts/registration.gs`, "utf8"), context);
  const headers = vm.runInContext("TOURNAMENT_HEADERS", context);
  // A tournament tab's rows in order, from either store, with every heading.
  const rows = (name) => {
    if (!inDatabase(name)) return rowsOf(sheets[name]);
    const stored = (db.root.tables || {})[name] || {};
    return Object.keys(stored).sort().map((id) => {
      const r = Object.fromEntries(Object.entries(stored[id]).map(([h, v]) => [decodeKey(h), v]));
      return { ...Object.fromEntries(headers[name].map((h) => [h, ""])), ...r };
    });
  };
  // An edit made by hand in the Sheet or the database to a tab's row (0 is the first after the
  // headings), which the script sees in its next execution: fields by heading, or null to delete it.
  const handEdit = (name, index, fields) => {
    if (!inDatabase(name)) {
      const data = sheets[name].data;
      if (!fields) data.splice(index + 1, 1);
      else for (const [h, v] of Object.entries(fields)) data[index + 1][data[0].indexOf(h)] = v;
      return;
    }
    const stored = db.root.tables[name];
    const id = Object.keys(stored).sort()[index];
    if (!fields) delete stored[id];
    else for (const [h, v] of Object.entries(fields)) stored[id][encodeKey(h)] = v;
    vm.runInContext("databaseCopy = null; databaseQueues = null;", context);
  };
  // The arena queues by tournament key, from the script property or the database.
  const queued = () => (store === "sheet" ? JSON.parse(props.arenaQueues || "{}")
    : Object.fromEntries(Object.entries(db.root.queues || {}).map(([node, text]) => [node.replace(/:/g, "/"), JSON.parse(text)])));
  return { gs: context, sheets, ratings, cache, props, db, rows, handEdit, queued, store, accounts, lookups };
}

function seedRegistration({ db, props, sheets }, indexed = true) {
  const tables = registrationTables(Object.fromEntries(Object.entries(sheets).map(([name, sheet]) => [name, sheet.data])));
  db.root.registrationData = { tables, active: true };
  db.root.changes = { ...db.root.changes, paymentBalances: "cutover" };
  props.REGISTRATION_STORAGE = "firebase";
  if (indexed) {
    db.root.registrationData.paymentLookup = paymentLookup(tables);
    props.PAYMENT_LOOKUP_VERSION = "1";
  }
}

test("legacy Firebase entries support history and ordinary writes without a House player heading", () => {
  const fixture = load({
    Entries: [["Name", "US Chess ID"], ["Ada", "11111111"]],
  }, {}, "firebase");
  const { gs, db } = fixture;
  seedRegistration(fixture);
  const table = db.root.registrationData.tables.entries;
  const headings = JSON.parse(table.headings);
  assert.equal(headings.pop(), "House player");
  table.headings = JSON.stringify(headings);
  const houseField = `c${headings.length + 1}`;
  delete table.rows.r2[houseField];

  assert.equal(gs.history("Ada")[0].id, "11111111");
  const { sheet, col, rows, legacyHousePlayer } = gs.readEntries_();
  assert.equal(legacyHousePlayer, true);
  assert.equal(rows[0][col["House player"]], "");
  gs.appendText(sheet, col, { Name: "Grace" });
  assert.equal(db.root.registrationData.tables.entries.rows.r3[`c${col.Name + 1}`], "Grace");
  assert.throws(() => gs.appendText(sheet, col, { Name: "House", "House player": "yes" }), /requires a House player heading/);
  assert.throws(() => sheet.getRange(2, col["House player"] + 1).setValue("yes"), /requires a House player heading/);
  assert.equal(db.root.registrationData.tables.entries.headings, JSON.stringify(headings));
  assert.equal(db.root.registrationData.tables.entries.rows.r3[houseField], undefined);
  assert.equal(db.root.registrationData.tables.entries.rows.r4, undefined);
});

test("registration cutover migrates the history and Pay reads new desk payments from Firebase", () => {
  const { gs, db, props, sheets } = load({
    Entries: [["Name", "US Chess ID", "Amount", "Rating fee", "Event", "Date", "Token", "Status"],
      ["Ada", "11111111", "17.50", "2.50", "classic", "2026-12-01", "private-token", "registered"]],
    Payments: [["No.", "Token", "Received", "Entry fee", "Rating fee", "Type"],
      ["1", "private-token", "5.00", "2.50", "2.50", "payment"]],
  }, {}, "firebase");
  gs.underLimit = () => true;
  gs.clubEvents = () => ({});
  let stripeConfigReads = 0;
  gs.stripeConfig = () => { stripeConfigReads++; return { livemode: true }; };
  gs.clearEntriesCache = () => {};
  let revision = 0;
  gs.Utilities.getUuid = () => `revision-${++revision}`;
  seedRegistration({ db, props, sheets });
  props.PAYMENT_PUBLIC_VIEWS = "1";
  assert.equal(gs.paymentBalances({ id: "11111111" }).totalCents, 1250);
  const initialSignal = db.root.changes.paymentBalances;
  gs.SpreadsheetApp.getActiveSpreadsheet = () => { throw Error("No Sheets access after cutover"); };
  const post = (action, fields) => gs.doPost({ parameter: { action, password: "sheet", ...fields } });
  assert.ok(post("paid", { token: "private-token", amount: "12.50", by: "cash" }).ok);
  const view = JSON.parse(db.root.paymentBalances.p11111111);
  assert.equal(view.totalCents, 0);
  assert.equal(view.revision, db.root.changes.paymentBalances);
  assert.equal(db.root.registrationData.paymentViewState.dirty, false);
  assert.equal(JSON.stringify(view).includes("private-token"), false);
  assert.ok(post("registrationMaintenance", { enabled: "1" }).ok);
  assert.equal(db.root.registrationData.paymentViewState.maintenance, true);
  assert.ok(post("registrationMaintenance", { enabled: "0" }).ok);
  assert.equal(db.root.registrationData.paymentViewState.maintenance, false);
  assert.equal(gs.paymentBalances({ id: "11111111" }).totalCents, 0);
  assert.equal(gs.paymentBalances({ id: "00000000" }).totalCents, 0);
  assert.equal(stripeConfigReads, 0);
  assert.notEqual(db.root.changes.paymentBalances, initialSignal);
  assert.equal(sheets.Payments.data.length, 2);
  assert.equal(gs.readPayments_().rows.length, 2);
  assert.equal(JSON.stringify(db.root.changes).includes("private-token"), false);

  const firebase = gs.firebase_;
  gs.firebase_ = (method, path, body, query) => {
    if (method === "patch" && path === "" && body.paymentBalances) throw Error("Could not publish views");
    return firebase(method, path, body, query);
  };
  assert.match(post("remove", { token: "private-token" }).message, /withdrawn/);
  assert.equal(db.root.registrationData.paymentViewState.dirty, true);
  assert.equal(db.root.paymentBalances.p11111111, JSON.stringify(view));
  assert.equal(gs.paymentBalances({ id: "11111111" }).entries.length, 0);
  gs.firebase_ = firebase;
  db.failing = true;
  assert.throws(() => gs.paymentBalances({ id: "11111111" }), /Firebase/);
});

test("granting assistance republishes a settled public entry and removes ordinary TD collection data", () => {
  const key = "classic/2099-12-01";
  const { gs, db, props, sheets, cache } = load({
    Entries: [["Name", "US Chess ID", "Amount", "Rating fee", "Event", "Date", "Token", "Status", "Email", "Payment review"],
      ["Ada", "11111111", "20", "2.50", "classic", "2099-12-01", "protected-future", "registered", "private@example.org", ""],
      ["Bea", "22222222", "0", "0", "classic", "2099-12-01", "already-settled", "registered", "", ""],
      ["Ada", "11111111", "20", "2.50", "classic", "2000-12-01", "protected-past", "registered", "private@example.org", "Test dispute"],
      ["Cia", "33333333", "20", "2.50", "classic", "2000-12-01", "ordinary-past", "registered", "", ""]],
    Payments: [["No.", "Token", "Received", "Entry fee", "Rating fee", "Type"],
      ["1", "protected-future", "5", "2.50", "2.50", "payment"]],
  }, {}, "firebase");
  seedRegistration({ db, props, sheets });
  props.PAYMENT_PUBLIC_VIEWS = "1";
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, remove: key => delete cache[key] });
  let revision = 0;
  gs.Utilities.getUuid = () => String(++revision).padStart(8, "0");
  gs.underLimit = () => true;
  gs.assistanceAdmin_ = () => ({ ok: true, actor: "finance@example.org" });
  gs.clubEvents = () => ({ [key]: { name: "Classic", kind: "entry", first: "2099-12-01", closes: "2099-12-01" } });
  const post = (action, fields = {}) => gs.doPost({ parameter: { action, event: "classic", date: "2099-12-01",
    token: "protected-future", id: "11111111", password: "sheet", ...fields } });
  assert.equal(gs.allEntries()[0].entries[0].entryPaid, undefined);
  assert.notEqual(post("paymentBalances").totalCents, 0);
  gs.invalidateAssistancePaymentViews_();
  gs.publishPaymentViews_();
  assert.notEqual(JSON.parse(db.root.paymentBalances.p11111111).totalCents, 0);

  assert.ok(post("assistanceGrant", { email: "private@example.org" }).ok);
  assert.equal(db.root.registrationData.paymentViewState.dirty, false);
  const published = JSON.parse(db.root.paymentBalances.p11111111);
  const { revision: _, ...publicBalance } = published;
  eq(publicBalance, post("paymentBalances"));
  eq(published.entries.map(({ balanceCents, review, pending, testPending }) => [balanceCents, review, pending, testPending]),
    [[0, false, false, false], [0, false, false, false]]);
  assert.equal(published.totalCents, 0);
  const browserEntries = JSON.parse(db.root.public.entries)[0].entries;
  assert.ok(browserEntries.every(e => e.entryPaid && e.paidUp));
  assert.ok(!JSON.stringify({ published, browserEntries }).includes("protected-future"));

  const [protectedEntry, ordinaryEntry] = post("entries").entries;
  eq(Object.keys(protectedEntry), Object.keys(ordinaryEntry));
  assert.equal(protectedEntry.settled, true);
  assert.equal(protectedEntry.balance, "0");
  eq(post("paymentManagement").entry, protectedEntry);
  assert.equal(post("paymentManagement", { password: "" }).login, true);
  eq(post("tdPlayerPayments", { operation: "list" }).entries, []);
  eq(post("outstandingPayments").players.map(e => e.name), ["Cia"]);
  assert.ok(post("paid", { amount: "15", by: "cash" }).error);
  assert.ok(post("discount", { amount: "1" }).error);
  assert.ok(post("refund", { amount: "1" }).error);
  assert.equal(gs.readPayments_().rows.length, 1);
  gs.stripeConfig = () => ({ entry: { url: "https://buy.stripe.com/example", amount: 1500 }, livemode: true });
  assert.match(post("paymentLink").error, /supports an unpaid/);
  assert.throws(() => gs.stripeCardAllocations([{ id: "11111111", event: "classic", date: "2099-12-01" }]),
    /A balance changed/);

  assert.ok(post("assistanceRemove").ok);
  assert.equal(post("paymentBalances").totalCents, 0);
});

test("only a signed-in TD can pause and resume registration and payments", () => {
  const { gs, props } = load({});
  const post = (action, fields = {}) => gs.doPost({ parameter: { action, ...fields } });
  const authenticated = { password: "sheet" };
  assert.equal(post("registrationMaintenance", { enabled: "1" }).login, true);
  assert.equal(props.REGISTRATION_MAINTENANCE, undefined);
  eq(post("registrationMaintenance", { ...authenticated, enabled: "1" }), { ok: true, maintenance: true });
  assert.equal(props.REGISTRATION_MAINTENANCE, "1");
  assert.equal(post("paymentBalances").maintenance, true);
  assert.match(gs.withdraw("private-token"), /paused for maintenance/);
  assert.equal(post("login", authenticated).maintenance, true);
  assert.equal(post("changes", authenticated).maintenance, true);
  assert.equal(post("registrationMaintenance", { enabled: "0" }).login, true);
  assert.equal(post("registrationMaintenance", { ...authenticated, enabled: "invalid" }).error.length > 0, true);
  eq(post("registrationMaintenance", { ...authenticated, enabled: "0" }), { ok: true, maintenance: false });
  assert.equal(props.REGISTRATION_MAINTENANCE, undefined);
  assert.equal(post("login", authenticated).maintenance, false);
});

test("Firebase Pay batches requested players and follows live ledger, basket and sandbox changes", () => {
  const basketRef = "test-basket";
  const allocations = JSON.stringify([
    { token: "ada-entry", amount: 1750, party: { Name: "Ada" } },
    { token: "ben-entry", amount: 1750, party: { Name: "Ben" } },
    { token: "eve-entry", amount: 1750, party: { Name: "Eve" } },
  ]);
  const { gs, db, sheets, props } = load({
    Entries: [["Name", "US Chess ID", "Amount", "Rating fee", "Event", "Date", "Token", "Status"],
      ["Ada", "11111111", "17.50", "2.50", "classic", "2026-12-01", "ada-entry", "registered"],
      ["Ben", "55555555", "17.50", "2.50", "classic", "2026-12-01", "ben-entry", "registered"],
      ["Eve", "66666666", "17.50", "2.50", "classic", "2026-12-01", "eve-entry", "registered"]],
    Payments: [["No.", "Token", "Received", "Entry fee", "Rating fee", "Type"],
      ["1", "ada-entry", "5.00", "2.50", "2.50", "payment"],
      ["2", "eve-entry", "5.00", "2.50", "2.50", "payment"]],
    "Stripe checkout baskets": [["Reference", "Mode", "Session", "Allocations", "Returned paid"],
      [basketRef, "false", "cs_test_one", allocations, "yes"]],
  }, {}, "firebase");
  gs.underLimit = () => true;
  gs.clubEvents = () => ({});
  gs.stripeConfig = () => ({ livemode: false });
  seedRegistration({ db, props, sheets }, false);
  const ids = "55555555,11111111,99999999,55555555";
  const original = gs.paymentBalances({ ids });
  db.root.registrationData.paymentLookup = paymentLookup(db.root.registrationData.tables);
  props.PAYMENT_LOOKUP_VERSION = "1";
  db.calls.length = 0;
  const indexed = gs.paymentBalances({ ids });
  eq(indexed, original);
  const index = "registrationData/paymentLookup";
  const key = (prefix, value) => prefix + Buffer.from(value).toString("base64url");
  eq(db.calls.map(({ method, path }) => [method, path]), [
    ["GET", `${index}/p55555555`], ["GET", `${index}/p11111111`], ["GET", `${index}/p99999999`],
    ["GET", `${index}/${key("t", "ada-entry")}`], ["GET", `${index}/${key("t", "ben-entry")}`],
    ["GET", `${index}/${key("s", basketRef)}`], ["GET", "registrationData/paymentAssistance/entries"],
  ]);
  assert.equal(JSON.stringify(db.root.registrationData.paymentLookup[key("t", "ada-entry")]).includes("eve-entry"), false);

  const sandbox = gs.readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
  gs.appendText(sandbox.sheet, sandbox.col, { Session: "cs_test_one", Reference: basketRef, Kind: "basket" });
  eq(gs.paymentBalances({ ids }).balances.slice(0, 2).map(player => player.entries[0].testPending), [false, false]);

  const quotes = gs.stripeCardQuotes_();
  const reference = "card-one";
  const token = "ctoken_fixture";
  const request = {
    contract: "card-intent-v1", apiVersion: "2026-10-28.endive", key: `lccc-card-intent-v1-${reference}`,
    payload: { amount: "1750", currency: "usd", confirmation_token: token, confirm: "true",
      "allowed_payment_method_types[0]": "card", "metadata[lccc_checkout]": "payment_intent_v1",
      "metadata[lccc_reference]": reference, return_url: "https://larimerchess.org/pay/?returned=1" },
  };
  gs.appendText(quotes.sheet, quotes.col, { Reference: reference, Mode: "true", Amount: "1750",
    Allocations: allocations, Token: token, Request: JSON.stringify(request), State: "processing" });
  eq(gs.paymentBalances({ ids }).balances.slice(0, 2).map(player => player.entries[0].pending), [true, true]);
  quotes.sheet.getRange(2, quotes.col.State + 1).setValue("canceled");
  eq(gs.paymentBalances({ ids }).balances.slice(0, 2).map(player => player.entries[0].pending), [false, false]);

  const entries = gs.readEntries_();
  entries.sheet.getRange(2, entries.col["US Chess ID"] + 1).setValue("55555555");
  entries.sheet.getRange(2, entries.col.Discount + 1).setValue("2.50");
  const moved = gs.paymentBalances({ ids }).balances;
  eq(moved.map(player => player.totalCents), [2750, 0, 0]);
  entries.sheet.getRange(2, entries.col.Status + 1).setValue("withdrawn");
  eq(gs.paymentBalances({ ids }).balances.map(player => player.totalCents), [1750, 0, 0]);
});

const heading = (sheet) => sheet.data[0];
const rowsOf = (sheet) => sheet.data.slice(1).map((r) => Object.fromEntries(heading(sheet).map((h, i) => [h, r[i] || ""])));

test("fees: the round fee for each round an entry covers, an arena's flat fee, and the card fee", () => {
  const arena = "knightmare-arena-classical/2026-10-31";
  const { gs, sheets } = load({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Category", "Amount", "Paid", "Paid on", "Status", "Token"],
      ["", "knightmare-arena-classical", "2026-10-31", "11111111", "Ann", "Adult", "18", "", "", "registered", "t1"],
      ["", "knightmare-arena-classical", "2026-10-31", "22222222", "Ben", "Under 18", "3", "", "", "registered", "t2"]],
  });
  const night = (date) => ({ event: "monday-club-night-at-peak", kind: "night", first: date });
  gs.clubEvents = () => ({ [arena]: { event: "knightmare-arena-classical", kind: "entry", first: "2026-10-31", format: "arena" },
    "monday-club-night-at-peak/2026-10-12": night("2026-10-12"), "monday-club-night-at-peak/2026-10-19": night("2026-10-19"),
    "monday-club-night-at-peak/2026-10-26": night("2026-10-26"), "monday-club-night-at-peak/2026-11-02": night("2026-11-02") });
  const saturday = { event: "first-saturday-classic", kind: "entry", first: "2026-11-07", format: "swiss", rounds: "4" };
  eq([gs.price(saturday, "Adult"), gs.price(saturday, "Under 18"), gs.price({ ...saturday, rounds: "" }, "Adult")], [17, 2, null]);
  const month = { event: "monday-club-night-at-peak", kind: "month", first: "2026-10-12" };
  eq([gs.price(month, "Senior (65+)"), gs.price(night("2026-10-19"), "Adult"), gs.price(gs.clubEvents()[arena], "Adult"),
    gs.price(gs.clubEvents()[arena], "Under 18")], [11.5, 7.5, 18, 3]);
  eq(gs.entries(arena, true).map((e) => [e.name, e.due, e.card]), [["Ann", "18", "18.95"], ["Ben", "3", "3.58"]]);
  eq([15, 16.5, 17].map((n) => gs.cardTotal(n, { percent: 2.5, fixed: 0.5 })), [15.88, 17.42, 17.93], "any part of a cent rounds up");
  assert.equal(gs.markPaid("t1", "18.95", "card").message, "Ann paid $18.95 by card.");
  eq(rowsOf(sheets.Entries).map((r) => [r.Paid, r["Paid by"]]), [["18.95", "card"], ["", ""]]);
});

test("Monday prices from November raise entry fees and leave the rating fee and under-18 entry fee unchanged", () => {
  const { gs } = load({});
  const night = (first) => ({ event: "monday-club-night-at-peak", kind: "night", first });
  for (const date of ["2026-11-02", "2026-12-07", "2027-01-04"]) {
    eq(["Adult", "Senior (65+)", "Under 18"].map((category) => gs.price(night(date), category)), [8.5, 6.5, 0.5]);
  }
  // The live calendar drops past dates. Exercise monthly prices with fixed schedules.
  const schedules = [
    ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"],
    ["2026-12-07", "2026-12-14", "2026-12-21"],
    ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"],
  ];
  const event = "monday-club-night-at-peak";
  const prices = gs.prices();
  const months = [
    { applies: "2026-11", kind: "month", adult: 15, senior: 10, youth: 0 },
    { applies: "2026-12", kind: "month", adult: 16, senior: 11, youth: 0 },
    { applies: "2027-01", kind: "month", adult: 15.5, senior: 10.5, youth: 0 },
  ];
  gs.prices = () => ({ ...prices, [event]: [
    ...prices[event].filter(row => !months.some(month => month.applies === row.applies && row.kind === "month")),
    ...months,
  ] });
  for (const dates of schedules) {
    gs.clubEvents = () => Object.fromEntries(dates.map((date) => [date, night(date)]));
    const wholeMonth = { event: "monday-club-night-at-peak", kind: "month", first: dates[0] };
    eq(["Adult", "Senior (65+)", "Under 18"].map((category) => gs.price(wholeMonth, category)),
      [17.5, 12.5, 0.5 * dates.length]);
  }
  eq(["Adult", "Senior (65+)", "Under 18"].map((category) => gs.price(night("2026-10-26"), category)), [7.5, 5.5, 0.5]);
});

test("the script avoids syntax Apps Script can't parse, though node can", () => {
  const source = readFileSync(`${ROOT}scripts/registration.gs`, "utf8");
  assert.doesNotMatch(source, /(\|\||&&|\?\?)=/, "logical assignment, such as ||=");
});

test("the Entries page marks each registration settled independently of the player's other balances", () => {
  const { gs, cache, db } = load({
    Entries: [["Event", "Date", "US Chess ID", "Name", "Status", "Amount", "Rating fee", "Token"],
      ["classic", "2099-11-07", "11111111", "Ann", "registered", "17.50", "2.50", "ann-upcoming"],
      ["classic", "2026-10-10", "11111111", "Ann", "registered", "5", "", "ann-past"],
      ["classic", "2099-11-07", "22222222", "Ben", "registered", "", "", "ben-upcoming"],
      ["classic", "2026-10-10", "11111111", "Ann", "withdrawn", "5", "0", "ann-withdrawn"]],
  }, {}, "firebase");
  gs.clubEvents = () => ({ "classic/2099-11-07": { name: "Classic", kind: "entry", label: "Saturday", first: "2099-11-07",
    closes: "2099-11-07T10:00:00-07:00" } });
  let version = 0;
  gs.Utilities.getUuid = () => `version${++version}`;
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, remove: k => delete cache[k] });
  const flags = (entries) => entries.map(e => [e.id, e.entryPaid, e.paidUp]);
  const listed = () => flags(gs.allEntries()[0].entries);
  const published = () => flags(JSON.parse(db.root.public.entries)[0].entries);
  assert.ok(gs.markPaid("ann-upcoming", "17.50", "cash").ok);
  eq(listed(), [["11111111", true, undefined], ["22222222", undefined, undefined]]);
  assert.ok(gs.markPaid("ann-past", "5", "cash").ok);
  const historical = gs.paymentBalances({ id: "11111111" }).entries.find(entry => entry.date === "2026-10-10");
  assert.equal(historical.balanceCents, 0);
  assert.equal(historical.review, true, "a missing historical rating fee can still need review after the balance is settled");
  eq(published(), [["11111111", true, true], ["22222222", undefined, undefined]]);
  eq(listed(), published());
  assert.ok(gs.markPaid("ann-past", "", "cash").ok);
  eq(published(), [["11111111", true, undefined], ["22222222", undefined, undefined]]);
  assert.ok(gs.markPaid("ann-upcoming", "", "cash").ok);
  eq(published(), [["11111111", undefined, undefined], ["22222222", undefined, undefined]]);
});

test("the public copies last six hours, every change clears them, and Refresh rebuilds them", () => {
  const { gs, sheets, cache } = load({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Regular rating", "Token"],
      ["", "classic", "2026-11-07", "11111111", "Ann", "registered", "1900", "t1"]],
    Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status"]], Players: [["Key"]], Rounds: [["Key"]], Arena: [["Key"]],
  });
  const events = { "classic/2026-11-07": { event: "classic", name: "Classic", kind: "entry", label: "Saturday", first: "2099-11-07",
    last: "2099-11-07", closes: "2099-11-07T10:00:00-07:00" } };
  gs.clubEvents = () => events;
  let n = 0;
  gs.Utilities.getUuid = () => `version${++n}`;
  const ttl = {};
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, put: (k, v, seconds) => { cache[k] = v; ttl[k] = seconds; },
    removeAll: (keys) => keys.forEach((k) => delete cache[k]), remove: (k) => delete cache[k] });
  const names = () => gs.allEntries()[0].entries.map((e) => e.name);
  eq(names(), ["Ann"]);
  assert.equal(ttl[gs.allEntriesKey()], 21600);
  eq(gs.entries("classic/2026-11-07", false).map((e) => e.name), ["Ann"]);
  assert.equal(ttl[gs.entriesKey("classic/2026-11-07")], 21600);
  const before = gs.allEntriesKey();
  gs.withdraw("t1");
  assert.notEqual(gs.allEntriesKey(), before, "a withdrawal starts a new version");
  eq(names(), []);
  const listed = gs.allEntriesKey();
  events["classic/2026-11-14"] = { ...events["classic/2026-11-07"], label: "Another Saturday", first: "2099-11-14" };
  assert.notEqual(gs.allEntriesKey(), listed, "a new calendar event makes a new copy");
  const tournamentsBefore = gs.allEntriesKey();
  gs.clearTournamentCache("classic/2026-11-07");
  assert.notEqual(gs.allEntriesKey(), tournamentsBefore, "a tournament change clears the lists, which show sections");
  // A hand edit in the Sheet shows only after Refresh.
  names();
  sheets.Entries.data.push(["", "classic", "2026-11-07", "22222222", "Ben", "registered", "1700", "t2"]);
  eq(names(), []);
  assert.match(gs.refreshCaches().message, /Refreshed 2 entry lists and 0 tournaments/);
  eq(JSON.parse(cache[gs.allEntriesKey()])[0].entries.map((e) => e.name), ["Ben"]);
});

test("the database keeps a copy of the Entries page's lists, rebuilt on each change and on a new day's first visit", () => {
  const { gs, sheets, cache, db } = load({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Regular rating", "Token"],
      ["", "classic", "2099-11-07", "11111111", "Ann", "registered", "1900", "t1"]],
  }, {}, "firebase");
  gs.clubEvents = () => ({ "classic/2099-11-07": { event: "classic", name: "Classic", kind: "entry", label: "Saturday", first: "2099-11-07",
    last: "2099-11-07", closes: "2099-11-07T10:00:00-07:00" } });
  let n = 0;
  gs.Utilities.getUuid = () => `version${++n}`;
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, remove: (k) => delete cache[k], removeAll: (keys) => keys.forEach((k) => delete cache[k]) });
  const copied = () => JSON.parse(db.root.public.entries)[0].entries.map((e) => e.name);
  gs.allEntries();
  eq(copied(), ["Ann"]);
  const writes = () => db.calls.filter((c) => c.path === "public/entries").length;
  const before = writes();
  gs.allEntries();
  assert.equal(writes(), before, "a cached list isn't written again");
  gs.withdraw("t1");
  eq(copied(), [], "a withdrawal rewrites the copy before the next visit");
  // A hand edit shows on the next build, such as a new day's or Refresh's.
  sheets.Entries.data.push(["", "classic", "2099-11-07", "22222222", "Ben", "registered", "1700", "t2"]);
  gs.refreshCaches();
  eq(copied(), ["Ben"]);
  db.failing = true;
  gs.withdraw("t2");
  db.failing = false;
  eq(rowsOf(sheets.Entries).map((r) => r.Status), ["withdrawn", "withdrawn"], "a database that's down doesn't undo a withdrawal");
});

test("each change gives its kind a new stamp, which the desks poll to reload just that", () => {
  const { gs } = load({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Amount", "Paid", "Paid on", "Token"],
      ["", "classic", "2026-11-07", "11111111", "Ann", "registered", "15", "", "", "t1"]],
    Contacts: [["Name", "Email", "Phone", "Notes"]],
  });
  gs.clubEvents = () => ({});
  const changed = (act) => {
    const before = gs.changes();
    act();
    const after = gs.changes();
    return Object.keys(after).filter((k) => after[k] !== before[k]);
  };
  eq(gs.changes(), { entries: "", tournaments: "", contacts: "" });
  eq(changed(() => gs.markPaid("t1", "15", "cash")), ["entries"]);
  eq(changed(() => gs.withdraw("t1")), ["entries"]);
  eq(changed(() => gs.clearTournamentCache("classic/2026-11-07")), ["tournaments"]);
  eq(changed(() => gs.saveContact({ fields: JSON.stringify({ Name: "Ann Ash" }) })), ["contacts"]);
  eq(changed(() => gs.refreshCaches()), ["entries", "tournaments", "contacts"]);
  const login = gs.doPost({ parameter: { action: "login", password: "sheet", device: "d1" } });
  eq(login.changes, gs.changes(), "sign-in starts the desk from the stamps");
});

test("the desk's contacts: IDs for rows added by hand, saving by heading, formulas kept as text, and deleting", () => {
  const { gs, sheets } = load({
    Contacts: [["Name", "Email", "Phone", "Notes"], ["Ann Ash", "ann@example.com", "970-555-0100", "Board"], ["", "", "", ""],
      ["Ben Birch", "ben@example.com", "", ""]],
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Email", "Phone"],
      ["", "classic", "2026-11-07", "11111111", "Ann Ash", "registered", "", ""]],
  });
  let n = 0;
  gs.Utilities.getUuid = () => `c${++n}`;
  const book = gs.contacts();
  eq(book.headings, ["Name", "Email", "Phone", "Notes", "US Chess ID"]);
  eq(book.contacts.map((c) => [c.id, c.Name]), [["c1", "Ann Ash"], ["c2", "Ben Birch"]], "a blank row gets no ID");
  eq(heading(sheets.Contacts), ["Name", "Email", "Phone", "Notes", "US Chess ID", "ID"]);
  eq(gs.people().map((p) => [p.name, p.email, p.phone]), [["Ann Ash", "ann@example.com", "970-555-0100"]], "a registration takes its contact's email and phone");

  assert.equal(gs.saveContact({ id: "c2", fields: JSON.stringify({ Name: "Ben Birch", Phone: "+1 970 555 0101", "US Chess ID": "22222222" }) }).ok, true);
  const ben = rowsOf(sheets.Contacts).find((r) => r.ID === "c2");
  eq([ben.Email, ben.Phone, ben["US Chess ID"]], ["ben@example.com", "'+1 970 555 0101", "22222222"], "headings left out keep their values");
  assert.equal(gs.saveContact({ fields: JSON.stringify({ Name: "Cal Cedar", Notes: "=HYPERLINK(1)" }) }).id, "c3");
  eq(rowsOf(sheets.Contacts).at(-1).Notes, "'=HYPERLINK(1)");
  assert.match(gs.saveContact({ fields: JSON.stringify({ Name: " " }) }).error, /needs a name/);
  assert.match(gs.saveContact({ fields: JSON.stringify({ Name: "Dee", "US Chess ID": "123" }) }).error, /eight digits/);
  assert.match(gs.saveContact({ id: "gone", fields: JSON.stringify({ Name: "Dee" }) }).error, /no longer in the Sheet/);
  // contactFor keeps the tab it read for the rest of a request, so a fresh one sees the ID just saved.
  const fresh = load({ Contacts: sheets.Contacts.data }).gs;
  assert.equal(fresh.contactFor("Benjamin Birch", "22222222").email, "ben@example.com", "a contact's US Chess ID finds them whatever the name");
  assert.equal(gs.deleteContact("c1").ok, true);
  eq(gs.contacts().contacts.map((c) => c.Name), ["Ben Birch", "Cal Cedar"]);
});

for (const store of STORES) {
  test(`an arena's queue lives in a script property or the database, and a restart or a finished arena drops it (${store})`, () => {
    const key = "arena/2026-11-07";
    const at = { event: "arena", date: "2026-11-07" };
    const { gs, db, props, handEdit, queued } = load({
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections"],
        [key, "arena", "Arena", "arena", "", "running", "2026-11-07 10:00", "white", "", "", ""],
        ["gone/2026-10-31", "gone", "Gone", "arena", "", "running", "2026-10-31 10:00", "white", "", "", ""]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Rating"], [key, "1", "11111111", "Ann", "1900"], [key, "2", "22222222", "Ben", "1700"]],
      Arena: [["Key", "Game", "White", "Black", "White pact", "Black pact", "Result", "Started", "Ended"]],
    }, {}, store);
    const gone = [{ id: "99999999", since: "x" }];
    if (store === "sheet") props.arenaQueues = JSON.stringify({ "gone/2026-10-31": gone });
    else db.root.queues = { "gone:2026-10-31": JSON.stringify(gone) };
    handEdit("Tournaments", 1, null);
    assert.equal(gs.arenaJoin({ ...at, id: "11111111" }).ok, true);
    assert.match(gs.arenaJoin({ ...at, id: "11111111" }).message, /Ann is available/, "joining again changes nothing");
    assert.equal(gs.arenaJoin({ ...at, id: "22222222" }).ok, true);
    eq(Object.keys(queued()), [key], "a tournament no longer running loses its queue");
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111", "22222222"]);
    assert.equal(gs.arenaPair({ ...at, games: JSON.stringify([{ white: "11111111", black: "22222222" }]) }).ok, true);
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111", "22222222"], "a player stays in the queue through a game");
    eq(gs.tournament(key, true).games.map((g) => [g.game, g.section, g.white, g.black, g.result]), [[1, "", "11111111", "22222222", ""]]);
    assert.match(gs.arenaPair({ ...at, games: JSON.stringify([{ white: "11111111", black: "22222222" }]) }).message, /0 of 1/, "both are in a game");
    assert.equal(gs.arenaResult({ ...at, game: "1", result: "1-0" }).ok, true);
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111", "22222222"], "both wait again after a result");
    assert.equal(gs.arenaLeave({ ...at, id: "22222222" }).ok, true);
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111"]);
    assert.equal(gs.arenaResult({ ...at, game: "1", result: "0F-1F" }).ok, true, "a correction");
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111"], "a correction changes the queue no more");
    assert.equal(gs.restartTournament(key).ok, true);
    eq(queued(), {});
  });

  test(`an arena in sections: players available where they choose, challenges from the Pairings page, and their reports (${store})`, () => {
    // On the day the stand-in clock gives, 2026-10-10 10:00, so the cutoff can pass.
    const key = "arena/2026-10-10";
    const at = { event: "arena", date: "2026-10-10" };
    const sections = [{ name: "Classical", timeControl: "G/30;+30", rated: true }, { name: "Blood Pact", timeControl: "G/15;+15 against G/30;+30", rated: false, pact: true }];
    const { gs, handEdit, rows } = load({
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections"],
        [key, "arena", "Arena", "arena", "", "running", "2026-10-10 09:00", "white", "", "17:30", JSON.stringify(sections)]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Rating"], [key, "1", "11111111", "Ann", "1900"], [key, "2", "22222222", "Ben", "1700"],
        [key, "3", "33333333", "Cal", "1500"]],
      Arena: [["Key", "Game", "White", "Black", "White pact", "Black pact", "Result", "Started", "Ended"]],
    }, {}, store);
    const post = (fields) => gs.doPost({ parameter: fields });
    // Availability, as the Pairings page sends it, with no password.
    assert.match(post({ action: "arenaAvailable", ...at, id: "1111111", sections: "[]" }).error, /eight digits/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "99999999", sections: '["Classical"]' }).error, /not in this arena yet/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "11111111", sections: '["Blitz"]' }).error, /No section is named Blitz/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "11111111", sections: '["Classical", "Blood Pact"]' }).message, /Ann is available in Classical, Blood Pact/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "22222222", sections: '["Blood Pact"]' }).message, /Ben is available in Blood Pact/);
    assert.match(gs.arenaJoin({ ...at, id: "33333333" }).message, /Cal is available in every section/, "the desk's button names no section");
    eq(gs.tournament(key, false).queue.map((q) => [q.id, q.sections]), [["11111111", ["Classical", "Blood Pact"]], ["22222222", ["Blood Pact"]], ["33333333", []]]);
    eq(gs.tournament(key, false).sections, sections);
    // A challenge.
    assert.match(post({ action: "arenaChallenge", ...at, id: "33333333", opponent: "22222222", section: "Classical" }).error, /Ben isn't available in Classical/);
    assert.match(post({ action: "arenaChallenge", ...at, id: "33333333", opponent: "22222222", section: "Blitz" }).error, /No such section/);
    assert.match(gs.arenaChallenge({ ...at, id: "33333333", opponent: "22222222", section: "Blood Pact" }).error, /Who halves their clock/);
    assert.match(gs.arenaChallenge({ ...at, id: "33333333", opponent: "22222222", section: "Blood Pact", pact: "both" }).error, /Who halves their clock/);
    const started = post({ action: "arenaChallenge", ...at, id: "33333333", opponent: "22222222", section: "Blood Pact", pact: "me" });
    eq([started.ok, started.game, started.message], [true, 1, "Game 1, Blood Pact: Ben has white, Cal black."]);
    let t = gs.tournament(key, false);
    eq(t.games.map((g) => [g.game, g.section, g.white, g.black, g.whitePact, g.blackPact, g.result]), [[1, "Blood Pact", "22222222", "33333333", false, true, ""]]);
    assert.match(post({ action: "arenaChallenge", ...at, id: "11111111", opponent: "22222222", section: "Blood Pact" }).error, /Ben is in a game/);
    assert.match(post({ action: "arenaChallenge", ...at, id: "33333333", opponent: "11111111", section: "Classical" }).error, /You're in a game/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "33333333", sections: '["Classical"]' }).message, /Cal is in a game, and available in Classical once it ends/);
    // Reports: the first ends the game; an agreeing or lone report counts until the TD confirms it.
    assert.match(post({ action: "arenaReport", ...at, id: "11111111", game: "1", result: "0-1" }).error, /not in that game/);
    assert.match(post({ action: "arenaReport", ...at, id: "33333333", game: "1", result: "1F-0F" }).error, /Report 1–0/);
    assert.match(post({ action: "arenaReport", ...at, id: "33333333", game: "1", result: "0-1" }).message, /Game 1: 0–1 is reported. It counts unless the TD changes it/);
    t = gs.tournament(key, false);
    eq(t.games[0].reports, { white: "", black: "0-1" });
    assert.equal(t.games[0].result, "");
    assert.ok(t.games[0].ended, "a report ends the game");
    assert.match(post({ action: "arenaChallenge", ...at, id: "11111111", opponent: "33333333", section: "Classical", pact: "me" }).message, /Game 2, Classical: Cal has white, Ann black/, "free again, and Cal had black");
    eq(gs.tournament(key, false).games[1].blackPact, false, "no pact outside the Blood Pact section");
    assert.match(post({ action: "arenaReport", ...at, id: "22222222", game: "1", result: "1-0" }).message, /you reported 1–0 and your opponent 0–1. See the TD/);
    eq(gs.tournament(key, false).games[0].reports, { white: "1-0", black: "0-1" });
    assert.equal(gs.arenaResult({ ...at, game: "1", result: "0-1" }).ok, true, "the TD settles it");
    assert.match(post({ action: "arenaReport", ...at, id: "22222222", game: "1", result: "1-0" }).error, /already entered/);
    assert.equal(gs.ledgerFor(key).games, 0, "a Blood Pact section game isn't rated");
    assert.equal(gs.arenaResult({ ...at, game: "2", result: "1-0" }).ok, true);
    assert.equal(gs.ledgerFor(key).games, 1);
    // The sections change: a rename follows games and the queue, and a section with games stays.
    assert.match(gs.setArenaSections({ ...at, sections: JSON.stringify([{ from: "Classical", name: "Classical", timeControl: "G/30;+30" }]) }).error,
      /Blood Pact has games, so it can't be dropped/);
    assert.match(gs.setArenaSections({ ...at, sections: JSON.stringify([{ from: "Classical", name: "Slow", timeControl: "G/30;+30" },
      { from: "Blood Pact", name: "Pact", rated: true, pact: true }, { name: "Blitz", timeControl: "G/5;+3", rated: "no" }]) }).message, /Sections: Slow, Pact, Blitz/);
    t = gs.tournament(key, true);
    eq(t.sections, [{ name: "Slow", timeControl: "G/30;+30", rated: true }, { name: "Pact", timeControl: "", rated: false, pact: true }, { name: "Blitz", timeControl: "G/5;+3", rated: false }],
      "a Blood Pact section is never rated");
    eq(t.games.map((g) => g.section), ["Pact", "Slow"]);
    eq(t.queue.map((q) => [q.id, q.sections]), [["11111111", ["Slow", "Pact"]], ["22222222", ["Pact"]], ["33333333", ["Slow"]]]);
    assert.match(gs.setArenaSections({ ...at, sections: JSON.stringify([{ from: "Gone", name: "Gone" }]) }).error, /changed since the desk loaded them/);
    assert.match(post({ action: "arenaAvailable", ...at, id: "22222222", sections: "[]" }).message, /Ben is taking a break/);
    eq(gs.tournament(key, true).queue.map((q) => q.id), ["11111111", "33333333"]);
    if (store === "sheet") eq(rows("Arena")[0].Section, "Pact");
    // Past the cutoff, and once US Chess has rated it, nothing starts.
    assert.match(post({ action: "arenaAvailable", ...at, id: "22222222", sections: '["Slow"]' }).message, /Ben is available in Slow/);
    handEdit("Tournaments", 0, { Cutoff: "09:00" });
    assert.match(post({ action: "arenaChallenge", ...at, id: "11111111", opponent: "22222222", section: "Slow" }).error, /No new games start after 09:00/);
    assert.match(gs.arenaPair({ ...at, games: "[]" }).error, /No new games start after 09:00/);
  });

  test(`an arena is started in sections from the desk, and games keep their columns in the Sheet (${store})`, () => {
    const { gs, sheets, rows } = load({
      Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Category", "Amount", "Paid", "Paid on", "Regular rating", "Quick rating",
        "Membership expires", "Email", "Status", "Added by", "Token", "Phone", "Paid by", "Rating fee"],
        ["2026-10-01 10:00", "knightmare-arena-classical", "2026-10-31", "11111111", "Ann", "Adult", "18", "", "", "1900", "", "2027-01-01", "a@x", "", "", "t1", "", "", "3"],
        ["2026-10-01 10:00", "knightmare-arena-classical", "2026-10-31", "22222222", "Ben", "Adult", "18", "", "", "1700", "", "2027-01-01", "b@x", "", "", "t2", "", "", "3"]],
      Tournaments: [], Players: [], Rounds: [], Arena: [],
    }, { clubEvents: JSON.stringify({ "knightmare-arena-classical/2026-10-31": { event: "knightmare-arena-classical", name: "Knightmare Arena Classical",
      label: "Saturday, October 31, 2026", kind: "entry", first: "2026-10-31", last: "2026-10-31", closes: "2026-10-31T10:00:00-06:00", format: "arena" } }) }, store);
    const at = { event: "knightmare-arena-classical", date: "2026-10-31" };
    const bad = gs.startTournament({ ...at, format: "arena", cutoff: "17:30", sections: JSON.stringify([{ name: "A" }, { name: "a" }]) }, null);
    assert.match(bad.error, /Two sections are named a/);
    const started = gs.startTournament({ ...at, format: "arena", cutoff: "17:30", timeControl: "G/30;+30",
      sections: JSON.stringify([{ name: "Classical", timeControl: "G/30;+30", rated: true }, { name: "Blood Pact", timeControl: "G/15;+15 against G/30;+30", rated: true, pact: true }]) }, null);
    assert.equal(started.ok, true, JSON.stringify(started));
    const t = gs.tournament("knightmare-arena-classical/2026-10-31", true);
    eq(t.sections, [{ name: "Classical", timeControl: "G/30;+30", rated: true }, { name: "Blood Pact", timeControl: "G/15;+15 against G/30;+30", rated: false, pact: true }]);
    eq([t.format, t.cutoff, t.timeControl, t.players.length, t.games, t.queue], ["arena", "17:30", "G/30;+30", 2, [], []]);
    gs.MailApp = { sendEmail() {} };
    const entry = gs.doPost({ parameter: { ...at, id: "66666666", last: "Ash", email: "ann@example.com" } });
    assert.equal(entry.ok, true, JSON.stringify(entry));
    assert.ok(gs.tournament(`${at.event}/${at.date}`, false).players.some((player) => player.id === "66666666"));
    // A Blood Pact game by hand needs one player halving their clock; the desk can change who.
    assert.match(gs.arenaPair({ ...at, games: JSON.stringify([{ white: "11111111", black: "22222222", section: "Blood Pact" }]) }).message, /Started 0 of 1 game\(s\).*nobody halves their clock/);
    assert.equal(gs.arenaPair({ ...at, games: JSON.stringify([{ white: "11111111", black: "22222222", section: "Blood Pact", blackPact: true }]) }).ok, true);
    if (store === "sheet") eq(heading(sheets.Arena).slice(-3), ["Section", "White report", "Black report"]);
    eq([rows("Arena")[0].Section, rows("Arena")[0].Game, rows("Arena")[0]["White pact"], rows("Arena")[0]["Black pact"]], ["Blood Pact", "1", "", "yes"]);
    assert.equal(gs.arenaPact({ ...at, game: "1", who: "white" }).ok, true);
    eq([rows("Arena")[0]["White pact"], rows("Arena")[0]["Black pact"]], ["yes", ""]);
    assert.match(gs.arenaPact({ ...at, game: "1", who: "both" }).error, /Which side/);
    assert.equal(gs.arenaResult({ ...at, game: "1", result: "1-0" }).ok, true);
    assert.equal(gs.ledgerFor("knightmare-arena-classical/2026-10-31").games, 0, "a Blood Pact game isn't rated");
    assert.equal(gs.arenaPair({ ...at, games: JSON.stringify([{ white: "11111111", black: "22222222", section: "Classical", whitePact: true }]) }).ok, true);
    eq([rows("Arena")[1].Section, rows("Arena")[1].Game, rows("Arena")[1]["White pact"]], ["Classical", "2", ""], "no pact outside the Blood Pact section");
  });
}

test("five wrong TD passwords in an hour lock out new devices, but never a device that signed in before", () => {
  const { gs, cache, props } = load({});
  props.TD_PASSWORD = "right";
  const mine = "a1b2c3d4-0000-4000-8000-000000000001";
  assert.equal(gs.checkPassword("right", mine), null, "signing in trusts the device");
  assert.deepEqual(JSON.parse(props.TD_DEVICES), [mine]);
  for (let i = 0; i < 5; i++) assert.equal(gs.checkPassword("guess", `stranger-device-${i}-0000`), "Wrong password.");
  assert.match(gs.checkPassword("right", "new-device-0000000000"), /^Too many wrong passwords/, "new devices share one count");
  assert.ok(JSON.parse(cache.failedLogins).until <= Date.now() + 3600 * 1000, "the count clears an hour after its first");
  for (let i = 0; i < 10; i++) assert.equal(gs.checkPassword("typo", mine), "Wrong password.");
  assert.equal(gs.checkPassword("right", mine), null, "a trusted device is never locked out, even by its own typos");
});

// October 2026's club nights, which the month's fee counts.
function clubNights(gs) {
  const nights = ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"];
  const event = (kind, first, label) => ({ event: "monday-club-night-at-peak", name: "Monday Club Night", kind, label, first,
    last: kind === "month" ? nights.at(-1) : first, closes: "2099-01-01T19:00:00-07:00" });
  gs.clubEvents = () => ({
    ...Object.fromEntries(nights.map((d) => [`monday-club-night-at-peak/${d}`, event("night", d, d)])),
    "monday-club-night-at-peak/2026-10": event("month", nights[0], "all Mondays in October 2026"),
  });
  let n = 0;
  gs.Utilities.getUuid = () => `token${++n}`;
}

test("a night paid by card, then the whole month: the night moves to the month and its fees, not the card fee, are credited", () => {
  const { gs, sheets } = load({ Entries: [] });
  clubNights(gs);
  const register = (date) => gs.register({ event: "monday-club-night-at-peak", date, id: "11111111", category: "Adult" }, true);
  assert.equal(register("2026-10-05").ok, true);
  assert.equal(gs.markPaid("token1", "8.19", "card").message, " paid $8.19 by card.");
  const month = register("2026-10");
  assert.match(month.message, /Entry fee due: \$9\.50 \(adult after \$7\.50 already paid for its nights\)/);
  eq(rowsOf(sheets.Entries).map((r) => [r.Date, r.Amount, r["Rating fee"], r.Status]),
    [["2026-10-05", "7.50", "0.50", "moved to month"], ["2026-10", "17", "2", "registered"]]);
  eq(gs.entries("monday-club-night-at-peak/2026-10", true).map((e) => [e.for, e.due, e.credit, e.card]), [["Whole month", "9.50", "7.50", "10.24"]]);
  eq(gs.entries("monday-club-night-at-peak/2026-10-05", false).map((e) => e.for), ["Whole month"], "listed once, for the month");
  eq(gs.entries("monday-club-night-at-peak/2026-10", true).map((e) => e.date), ["2026-10"], "the desk gets the date, to offer a night the month");
  assert.match(register("2026-10-12").error, /already registered for the whole month/);
  assert.match(gs.withdraw("token1"), /moved to the whole month/);

  assert.equal(gs.markPaid("token2", "9.50", "cash").ok, true);
  const ledger = () => rowsOf(sheets.Payments).map((r) => [r["No."], r.Token, r.Type, r.Method, r.Received, r["Entry fee"], r["Rating fee"],
    r["Card fee"], r.Reverses]);
  eq(ledger(), [
    ["1", "token1", "payment", "card", "8.19", "7", "0.50", "0.69", ""],
    ["2", "token1", "credit", "", "0", "-7", "-0.50", "0", ""],
    ["3", "token2", "credit", "", "0", "7", "0.50", "0", ""],
    ["4", "token2", "payment", "cash", "9.50", "8", "1.50", "0", ""],
  ]);
  gs.ratedGames = () => 5;
  eq(gs.ledgerFor("monday-club-night-at-peak/2026-10"), { received: { cash: "9.50", check: "0", card: "8.19", other: "0" },
    entry: "15", rating: "2", card: "0.69", donation: "0", games: 5, uschess: "3" });

  // Marking unpaid cancels the payment with a correction; the credit stays.
  assert.equal(gs.markPaid("token2", "", "").message, " is marked unpaid.");
  eq(ledger().at(-1), ["5", "token2", "correction", "cash", "-9.50", "-8", "-1.50", "0", "4"]);
  eq(gs.entries("monday-club-night-at-peak/2026-10", true).map((e) => [e.paid, e.due]), [["", "9.50"]]);
});

test("even one night requires eight days beyond the last round of the monthly Swiss", () => {
  const t = byes();
  clubNights(t.gs);
  const fields = { event: "monday-club-night-at-peak", date: "2026-10-05" };
  let expirationDate = "2026-11-02";
  t.gs.lookup = () => ({ lastName: "Ash", firstName: "Ann", ratings: [], expirationDate });
  const denied = t.register({ ...fields, membershipOverride: "OVERRIDE 66666666" });
  assert.match(denied.error, /US Chess membership.*2026-11-02.*2026-11-03.*Renew/);
  assert.equal(denied.overrideId, undefined);
  assert.equal(t.mail.length, 0);
  assert.equal(t.entryByes().length, 0);
  expirationDate = "2026-11-03T00:00:00Z";
  assert.equal(t.register(fields).ok, true);
});

test("only a TD can override a short or unverified membership for the specified player", () => {
  const t = byes();
  t.gs.lookup = () => ({ lastName: "Ash", firstName: "Ann", ratings: [] });
  assert.match(t.register({}).error, /verify.*US Chess membership/);
  const fields = { category: "Adult", house: "1" };
  const blocked = t.register({ ...fields, membershipOverride: "OVERRIDE 77777777" }, true);
  assert.equal(blocked.overrideId, "66666666");
  assert.match(blocked.error, /rating report/);
  assert.equal(t.register({ ...fields, membershipOverride: "OVERRIDE 66666666" }, true).ok, true);
  assert.match(rowsOf(t.sheets.Entries)[0]["Added by"], /membership override/);
  assert.match(t.mail[0].body, /2026-11-15/);
});

// A whole month registered by 66666666, Ash, who gave ann@example.com; mail holds what was sent.
function monthOfAsh() {
  const t = load({ Entries: [] });
  clubNights(t.gs);
  t.mail = [];
  t.gs.MailApp = { sendEmail: (m) => t.mail.push(m) };
  assert.equal(t.gs.register({ event: "monday-club-night-at-peak", date: "2026-10", id: "66666666", category: "Adult",
    email: "ann@example.com" }, true).ok, true);
  t.ledger = () => rowsOf(t.sheets.Payments).map((r) => [r.Token, r.Type, r.Method, r.Received, r["Entry fee"], r["Rating fee"], r.Reverses]);
  t.public = (fields) => t.gs.doPost({ parameter: { action: "toNight", event: "monday-club-night-at-peak", date: "2026-10-12",
    id: "66666666", last: "Ash", email: "ann@example.com", ...fields } });
  return t;
}

test("a switch to one night cannot bypass the monthly membership cutoff", () => {
  const t = monthOfAsh();
  t.gs.lookup = () => ({ lastName: "Ash", expirationDate: "2026-10-31" });
  assert.match(t.public({ membershipOverride: "OVERRIDE 66666666" }).error, /2026-11-03/);
  eq(rowsOf(t.sheets.Entries).map(r => r.Status), ["registered"]);
});

test("a player switches an unpaid whole month to one night from the Entries page, and gets the night's withdraw link", () => {
  const { gs, sheets, mail } = monthOfAsh();
  const post = (fields) => gs.doPost({ parameter: { action: "toNight", event: "monday-club-night-at-peak", date: "2026-10-12",
    id: "66666666", last: "Ash", email: "ann@example.com", ...fields } });
  assert.match(post({ last: "Birch" }).error, /last name doesn't match/);
  assert.match(post({ email: "other@example.com" }).error, /email doesn't match/);
  assert.match(post({ date: "2026-11-02" }).error, /isn't one of the month's nights/);
  const events = gs.clubEvents();
  events["monday-club-night-at-peak/2026-10-12"].closes = "2000-01-01T18:30:00Z";
  gs.clubEvents = () => events;
  const switched = post({ email: "ANN@example.com" });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.match(switched.message, /Due when you arrive: \$7\.50/);
  eq(rowsOf(sheets.Entries).map((r) => [r.Date, r.Amount, r["Rating fee"], r.Status, r.Email, r.Token]),
    [["2026-10", "17", "2", "moved to night", "ann@example.com", "token1"],
      ["2026-10-12", "7.50", "0.50", "registered", "ann@example.com", "token2"]]);
  assert.match(mail.at(-1).body, /withdraw=token2/);
  eq(gs.entries("monday-club-night-at-peak/2026-10-19", false), [], "off the month's other nights");
  assert.match(gs.withdraw("token1"), /switched to one night/);
  assert.match(post({}).error, /No whole-month registration/, "once is all");
  eq(rowsOf(sheets.Payments), [], "nothing paid, so nothing to move");
});

test("a paid month: the player is sent to the TD, who switches it, moving what was paid, and refunds the rest", () => {
  const { gs, sheets, ledger, public: post } = monthOfAsh();
  assert.equal(gs.markPaid("token1", "17", "cash").ok, true);
  assert.match(post({}).error, /has paid for the month, so the TD switches it/);
  // From the desk, which sends the entry's token and its sign-in, not the player's ID.
  const switched = gs.doPost({ parameter: { action: "toNight", event: "monday-club-night-at-peak", date: "2026-10-12", token: "token1",
    password: "sheet" } });
  assert.match(switched.message, /\$9\.50 of what was paid for the month is to be refunded/);
  eq(rowsOf(sheets.Entries).map((r) => [r.Status, r["Added by"]]), [["moved to night", "TD"], ["registered", "TD"]]);
  const night = () => gs.doPost({ parameter: { action: "paymentManagement", event: "monday-club-night-at-peak",
    date: "2026-10-12", token: "token2", password: "sheet" } }).entry;
  const refundDetails = () => [night().due, night().over, night().refundable, night().refunded];
  eq(refundDetails(), ["0", "9.50", "17", ""]);
  assert.match(gs.refund("token2", "17.01", "cash", null).error, /At most \$17 can be refunded/);
  assert.equal(gs.refund("token2", "9.50", "cash", { name: "Ben Bishop" }).message, "Ann Ash was refunded $9.50 by cash.");
  eq(refundDetails(), ["0", "", "7.50", "9.50"]);
  eq(ledger(), [
    ["token1", "payment", "cash", "17", "15", "2", ""],
    ["token1", "credit", "", "0", "-15", "-2", ""],
    ["token2", "credit", "", "0", "15", "2", ""],
    ["token2", "refund", "cash", "-9.50", "-8", "-1.50", ""],
  ], "the rating fees for the nights not played go back first");
  assert.equal(rowsOf(sheets.Payments).at(-1).Note, "By Ben Bishop");
  eq(gs.ledgerFor("monday-club-night-at-peak/2026-10").received.cash, "7.50");
});

test("what's paid over the fee can be a donation, kept out of the fees and refunds and credited to the player", () => {
  const { gs, sheets } = monthOfAsh();
  const gifts = () => rowsOf(sheets.Payments).map((r) => [r.Type, r.Received, r["Entry fee"], r["Rating fee"], r.Donation, r.Name, r["US Chess ID"]]);
  assert.equal(gs.markPaid("token1", "22", "cash", true).message, "Ann Ash paid $22 by cash, with a $5 donation.");
  eq(gifts(), [["payment", "22", "15", "2", "5", "Ann Ash", "66666666"]]);
  const details = gs.paymentManagement_({ event: "monday-club-night-at-peak", date: "2026-10", token: "token1" }).entry;
  eq([details.due, details.donation, details.over, details.refundable], ["17", "5", "", "17"]);
  eq(gs.ledgerFor("monday-club-night-at-peak/2026-10").donation, "5");
  gs.markPaid("token1", "", "");
  eq(gifts().at(-1), ["correction", "-22", "-15", "-2", "-5", "Ann Ash", "66666666"], "marking unpaid takes the donation back too");
  assert.equal(gs.markPaid("token1", "17", "cash", true).message, "Ann Ash paid $17 by cash.", "nothing over, nothing donated");
  eq(gs.ledgerFor("monday-club-night-at-peak/2026-10").donation, "0");
});

test("a payment short of the fee leaves the rest owed, which a later payment, by any method, collects", () => {
  const { gs, sheets, ledger } = monthOfAsh();
  const owed = () => {
    const e = gs.paymentManagement_({ event: "monday-club-night-at-peak", date: "2026-10", token: "token1" }).entry;
    return [[e.paid, e.paidBy, e.due, e.balance, e.card]];
  };
  assert.equal(gs.markPaid("token1", "10", "cash").message, "Ann Ash paid $10 by cash. $7 is still due.");
  eq(owed(), [["10", "cash", "17", "7", "7.68"]]);
  assert.equal(gs.markPaid("token1", "7.68", "card").message, "Ann Ash paid $7.68 by card.");
  eq(owed(), [["17.68", "cash, card", "17", "0", ""]]);
  eq(ledger(), [["token1", "payment", "cash", "10", "8", "2", ""], ["token1", "payment", "card", "7.68", "7", "0", ""]],
    "the rating fee came out of the first payment");
  assert.equal(gs.markPaid("token1", "", "").ok, true);
  eq(owed(), [["", "", "17", "17", "17.93"]], "marking unpaid cancels both");
  eq(rowsOf(sheets.Entries).map((r) => r["Paid on"]), [""]);
});

test("a donation apart from any entry, from a contact or anonymous, and each contact's total with what they gave over their fees", () => {
  const { gs, sheets } = monthOfAsh();
  gs.markPaid("token1", "22", "cash", true);
  assert.equal(gs.saveContact({ fields: JSON.stringify({ Name: "Ann Ash", "US Chess ID": "66666666" }) }).ok, true);
  const ash = () => gs.contacts().contacts.find((c) => c.Name === "Ann Ash");
  eq(ash().donated, "5", "found by US Chess ID");
  assert.equal(gs.giveDonation({ contact: ash().id, amount: "20", by: "check", note: "Check 101" }, { name: "Ben Bishop" }).message,
    "Recorded a $20 donation from Ann Ash.");
  const row = rowsOf(sheets.Payments).at(-1);
  eq([row.Type, row.Token, row.Event, row.Name, row["US Chess ID"], row.Method, row.Received, row.Donation, row["Entry fee"], row.Note],
    ["donation", ash().id, "", "Ann Ash", "66666666", "check", "20", "20", "0", "Check 101. By Ben Bishop"]);
  eq(ash().donated, "25");
  assert.match(gs.giveDonation({ amount: "17.42", by: "card" }, null).message, /^Recorded a \$16\.50 donation from Anonymous, after the card fee\.$/);
  eq(gs.contacts().anonymous, "16.50");
  assert.equal(gs.giveDonation({ contact: ash().id, amount: "-5", by: "check" }, null).message, "Took $5 off Ann Ash's donations.");
  eq(rowsOf(sheets.Payments).at(-1).Type, "correction");
  eq(ash().donated, "20");
  eq(gs.ledgerFor("monday-club-night-at-peak/2026-10").donation, "5", "an event's money leaves out donations apart from it");
  assert.match(gs.giveDonation({ amount: "0" }, null).error, /Enter the amount/);
  assert.match(gs.giveDonation({ contact: "gone", amount: "5" }, null).error, /no longer in the Sheet/);
  assert.equal(gs.doPost({ parameter: { action: "donation", password: "sheet", amount: "1" } }).ok, true, "the desk's action");
});

test("only TDs manage the linked player's Pay page balances and donations", () => {
  const { gs, sheets } = monthOfAsh();
  gs.firebaseUser = token => ({ email: `${token}@example.com`, emailVerified: token !== "unverified" });
  gs.tdList = () => [
    { emails: ["desk@example.com"], name: "Ben Bishop", role: "td" },
    { emails: ["finance@example.com"], role: "finance" },
  ];
  const post = fields => gs.doPost({ parameter: { action: "tdPlayerPayments", id: "66666666", operation: "list", ...fields } });
  const desk = fields => post({ idToken: "desk", ...fields });
  const balance = () => gs.doPost({ parameter: { action: "paymentBalances", id: "66666666" } });
  assert.equal(post({}).login, true);
  assert.equal(post({ idToken: "finance" }).login, true);
  assert.equal(post({ idToken: "unverified" }).login, true);
  assert.equal(post({ id: "bad", idToken: "desk" }).ok, undefined);
  assert.equal(post({ password: "sheet" }).ok, true);
  assert.equal(gs.markPaid("token1", "5", "cash").ok, true);
  const { token, event, date, balanceCents } = desk({}).entries[0];
  const target = { token, event, date };
  assert.equal(balanceCents, 1200);
  assert.equal(balance().entries[0].token, undefined);
  assert.equal(post({ ...target, operation: "settle", by: "cash", expected: "1200" }).login, true);
  assert.equal(post({ ...target, operation: "discount", amount: "1", expected: "0", idToken: "finance" }).login, true);
  assert.match(desk({ ...target, operation: "settle", by: "cash", expected: "1200", id: "77777777" }).error, /registration changed/);
  assert.match(desk({ ...target, operation: "settle", by: "card", expected: "1200" }).error, /cash or check/);
  assert.equal(desk({ ...target, operation: "discount", amount: "2.50", note: "Hardship", expected: "0" }).ok, true);
  assert.match(desk({ ...target, operation: "discount", amount: "3", expected: "0" }).error, /discount changed/);
  assert.match(desk({ ...target, operation: "settle", by: "cash", expected: "1200" }).error, /balance changed/);
  gs.stripeCardPendingTokens = () => new Set([token]);
  assert.equal(desk({}).entries[0].pending, true);
  assert.match(desk({ ...target, operation: "settle", by: "check", expected: "950" }).error, /pending/);
  gs.stripeCardPendingTokens = () => new Set();
  const payment = { ...target, operation: "settle", by: "check", expected: "950" };
  assert.equal(desk(payment).ok, true);
  assert.match(desk(payment).error, /balance changed/);
  assert.equal(balance().totalCents, 0);
  const gift = { operation: "donate", amount: "8.50", note: "Club gift", by: "cash", requestId: "00000000-0000-4000-8000-000000000001" };
  assert.equal(post({ ...gift, idToken: "finance" }).login, true);
  assert.match(desk({ ...gift, id: "77777777" }).error, /No registration/);
  assert.equal(desk(gift).message, "Recorded a $8.50 donation from Ann Ash.");
  assert.equal(desk(gift).ok, true);
  assert.match(desk({ ...gift, amount: "9" }).error, /already used/);
  eq(rowsOf(sheets.Payments).map(row => [row.Type, row.Method, row.Received, row.Event, row["US Chess ID"]]), [
    ["payment", "cash", "5", event, "66666666"], ["payment", "check", "9.50", event, "66666666"], ["donation", "cash", "8.50", "", "66666666"],
  ]);
  assert.equal(gs.contacts().anonymous, "0");
  assert.equal(balance().totalCents, 0);
  eq(desk({}).entries.map(entry => [entry.balanceCents, entry.discountCents]), [[0, 250]]);
});

test("waiving a balance keeps earlier payments and discounts and rejects stale or pending entries", () => {
  const { gs, sheets, ledger } = monthOfAsh();
  const request = { action: "tdPlayerPayments", operation: "waive", event: "monday-club-night-at-peak",
    date: "2026-10", token: "token1", id: "66666666", expected: "1700", note: "Registration mistake" };
  const waive = fields => gs.doPost({ parameter: { password: "sheet", ...request, ...fields } });
  assert.ok(waive({ password: "" }).login);
  assert.match(waive({ date: "2026-11" }).error, /registration changed/i);
  const pending = gs.livePendingPayments;
  gs.livePendingPayments = () => new Set(["token1"]);
  assert.match(waive().error, /pending/);
  gs.livePendingPayments = pending;
  assert.ok(gs.discount("token1", "2.50", "Previous discount", null).ok);
  assert.ok(gs.markPaid("token1", "5", "cash").ok);
  const before = ledger();
  assert.match(waive().error, /balance changed/i);
  assert.ok(waive({ expected: "950" }).ok);
  assert.match(waive({ expected: "950" }).error, /balance changed/i);
  const [entry] = rowsOf(sheets.Entries);
  assert.equal(entry.Discount, "12");
  assert.match(entry["Discount note"], /Previous discount.*9\.50.*Registration mistake/);
  eq(ledger(), before);
  assert.equal(gs.paymentBalances({ id: "66666666" }).totalCents, 0);
});

test("Pay page TD actions use the migrated Firebase ledger", () => {
  const { gs, db, sheets, props } = load({
    Entries: [["Name", "US Chess ID", "Amount", "Rating fee", "Event", "Date", "Token", "Status"],
      ["Ada", "11111111", "17.50", "2.50", "classic", "2026-12-01", "private-token", "registered"]],
  }, {}, "firebase");
  gs.clubEvents = () => ({});
  seedRegistration({ db, props, sheets });
  gs.readIncidents = () => ({ rows: [] });
  gs.SpreadsheetApp.getActiveSpreadsheet = () => { throw Error("No Sheets access after cutover"); };
  const post = fields => gs.doPost({ parameter: { action: "tdPlayerPayments", password: "sheet", id: "11111111", ...fields } });
  const { event, date, token } = post({ operation: "list" }).entries[0];
  assert.equal(post({ operation: "discount", event, date, token, amount: "2.50", expected: "0" }).ok, true);
  assert.equal(post({ operation: "settle", event, date, token, by: "cash", expected: "1500" }).ok, true);
  assert.equal(post({ operation: "donate", by: "check", amount: "10", requestId: "00000000-0000-4000-8000-000000000002" }).ok, true);
  eq(gs.readPayments_().rows.map(row => [row.Type, row.Method, row.Received]), [["payment", "cash", "15"], ["donation", "check", "10"]]);
  eq(post({ operation: "list" }).entries.map(entry => [entry.balanceCents, entry.discountCents]), [[0, 250]]);
  assert.equal(sheets.Payments, undefined);
  assert.equal(db.root.public.finance["desk-2"].lines[0].donation, 1000);
});

test("a discount lowers what's due, up to the whole fee, and a refund after one can be undone by marking unpaid", () => {
  const { gs, sheets, ledger } = monthOfAsh();
  const due = () => {
    const e = gs.paymentManagement_({ event: "monday-club-night-at-peak", date: "2026-10", token: "token1" }).entry;
    return [[e.due, e.discount, e.discountNote, e.over]];
  };
  assert.equal(gs.discount("token1", "5", "Hardship", { name: "Ben Bishop" }).message, "Ann Ash has a $5 discount.");
  eq(due(), [["12", "5", "Hardship, by Ben Bishop", ""]]);
  assert.match(gs.discount("token1", "17.50", "", null).error, /can't be more than the fee, \$17/);
  assert.equal(gs.markPaid("token1", "12", "card").ok, true);
  assert.equal(gs.discount("token1", "17", "Scholarship", null).ok, true);
  eq(due(), [["0", "17", "Scholarship", "11.21"]], "what was paid, less the card fee, is now over the fee");
  assert.equal(gs.refund("token1", "11.21", "card", null).ok, true);
  assert.equal(gs.markPaid("token1", "", "").ok, true);
  eq(ledger().slice(-2).map((x) => [x[1], x[3], x[6]]), [["correction", "-12", "1"], ["correction", "11.21", "2"]],
    "marking unpaid cancels the payment and the refund");
  assert.equal(gs.discount("token1", "0.5", "", null).message, "Ann Ash has a $0.50 discount.");
  assert.equal(gs.discount("token1", ".5", "", null).message, "Ann Ash has a $0.50 discount.");
  assert.match(gs.discount("token1", "0.505", "", null).error, /in dollars/);
  assert.equal(gs.discount("token1", "", "", null).message, "Ann Ash's discount is removed.");
  eq(rowsOf(sheets.Entries).map((r) => [r.Discount, r["Discount note"]]), [["", ""]]);
});

test("a payment covers the rating fee first, and a card payment's card fee is what the card added", () => {
  const { gs } = load({ Entries: [] });
  const card = { percent: 2.5, fixed: 0.5 };
  eq(gs.allocate(1742, "card", 150, 0, card), { "Entry fee": 1500, "Rating fee": 150, "Card fee": 92 });
  eq(gs.allocate(100, "cash", 150, 0, card), { "Entry fee": 0, "Rating fee": 100, "Card fee": 0 }, "a waiver short of the rating fee");
  eq(gs.allocate(1500, "check", null, 0, card), { "Entry fee": 1500, "Rating fee": 0, "Card fee": 0 }, "no rating fee known");
  eq(gs.allocate(40, "card", 150, 0, card), { "Entry fee": 0, "Rating fee": 0, "Card fee": 40 });
});

for (const store of STORES) {
  test(`a quad started before sections, with none of their columns, runs as before (${store})`, () => {
    const key = "alley-cat-quad/2026-10-10";
    const players = [...Array(8)].map((_, i) => [key, String(i + 1), `9000000${i + 1}`, `P${i + 1}`, String(2000 - i * 100), ""]);
    const round1 = Pairing.pairQuadRound(players.map((p) => ({ id: p[2], number: Number(p[1]) })), 1).games
      .map((g) => [key, "1", String(g.board), g.white, g.black, "1-0", "", "2026-10-10 10:05"]);
    const { gs, sheets, rows } = load({
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished"],
        [key, "alley-cat-quad", "Alley Cat Quad", "quad", "3", "running", "2026-10-10 10:00", "white", ""]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round"], ...players],
      Rounds: [["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted"], ...round1],
    }, {}, store);
    const t = gs.tournament(key, true);
    eq(t.sections, []);
    assert.ok(t.players.every((p) => p.section === ""));
    assert.equal(t.rounds[0].games.length, 4);
    // The new desk pairs round 2 as the old one did: boards 1 to 4 through both quads, no section.
    const parts = Pairing.pairSections({ ...t, rounds: t.rounds });
    const games = parts.flatMap((s) => s.games.map((g) => ({ ...g, section: s.section })));
    eq(games.map((g) => g.board), [1, 2, 3, 4]);
    eq(games, Pairing.pairQuadRound(t.players, 2).games.map((g) => ({ ...g, section: "" })));
    assert.equal(gs.saveRound({ event: "alley-cat-quad", date: "2026-10-10", number: "2", post: "yes", games: JSON.stringify(games), byes: "[]" }).ok, true);
    // The old desk sends no section; the new one sends "".
    assert.equal(gs.saveResult({ event: "alley-cat-quad", date: "2026-10-10", number: "2", board: "3", result: "0-1" }).ok, true);
    assert.equal(gs.saveResult({ event: "alley-cat-quad", date: "2026-10-10", number: "2", board: "4", section: "", result: "1-0" }).ok, true);
    const r2 = rows("Rounds").filter((r) => r.Round === "2");
    eq(r2.map((r) => [r.Board, r.Result, r.Section]), [["1", "", ""], ["2", "", ""], ["3", "0-1", ""], ["4", "1-0", ""]]);
    if (store === "sheet") {
      eq(heading(sheets.Players), ["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round", "Section", "Floor", "Prior games", "Prior sweep",
        "State", "Byes", "Zero-point byes"]);
      eq(heading(sheets.Tournaments).slice(-6), ["Cutoff", "Sections", "TD", "Round dates", "Time control", "Location"]);
    }
    // Its rows are where they were; only headings were added.
    assert.equal(rows("Players")[4]["No."], "5");
    eq(gs.sectionsByKey(), {});
  });
}

for (const store of STORES) {
  test(`a Swiss in two sections: placed by rating, moved up, paired, posted, and scored by section (${store})`, () => {
    const { gs, props, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "classic/2026-11-07": { event: "classic", name: "Classic", label: "Saturday, November 7, 2026", kind: "entry" } });
    const entrants = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1450"], ["44444444", "Dee", "1300"],
      ["55555555", "Eve", "1200P"], ["66666666", "Fay", ""]].map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    let registered = entrants.slice(0, 5);
    gs.entries = () => registered;
    const p = { event: "classic", date: "2026-11-07" };
    assert.match(gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"Open"}]' }).error, /Two sections/);
    assert.match(gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"U1400","under":"14x"}]' }).error, /rating limit/);
    const started = gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"Under 1400","under":1400}]' });
    assert.equal(started.ok, true, JSON.stringify(started));
    const sectionOf = () => Object.fromEntries(rows("Players").map((r) => [r.Name, r.Section]));
    eq(sectionOf(), { Ann: "Open", Ben: "Open", Cal: "Open", Dee: "Under 1400", Eve: "Under 1400" });
    registered = entrants;
    gs.syncPlayers("classic/2026-11-07");
    assert.equal(sectionOf().Fay, "Under 1400", "an unrated late entrant goes to the lowest section");
    // Each player's floor and prior record from US Chess, kept two weeks in the registration Sheet.
    eq(rows("Players").map((r) => [r.Name, r.Floor, r["Prior games"], r["Prior sweep"]]),
      [["Ann", "1700", "3", ""], ["Ben", "", "0", ""], ["Cal", "", "0", ""], ["Dee", "", "0", ""], ["Eve", "100", "2", "losses"], ["Fay", "", "0", ""]]);
    eq(JSON.parse(props["player:55555555"]), { Floor: "100", "Prior games": "2", "Prior sweep": "losses", State: "CO",
      "Record checked on": new Date().toISOString().slice(0, 10) });
    const usChess = () => gs.fetched.filter((url) => url.includes("/members/")).length;
    const asked = usChess();
    assert.equal(asked, 12);
    gs.priorRecords(["11111111"]);
    assert.equal(usChess(), asked, "a record checked today isn't asked for again");
    eq(gs.tournament("classic/2026-11-07", true).players.find((x) => x.id === "55555555"), { id: "55555555", number: 5, name: "Eve",
      rating: 1200, out: null, section: "Under 1400", floor: 100, games: 2, sweep: "losses", state: "CO" });
    assert.match(gs.setSection({ ...p, id: "33333333", section: "Under 1400" }).error, /play up, not down/);
    assert.equal(gs.setSection({ ...p, id: "55555555", section: "Open" }).ok, true);
    const t = gs.tournament("classic/2026-11-07", true);
    eq(t.sections, [{ name: "Open" }, { name: "Under 1400", under: 1400 }]);
    const parts = Pairing.pairSections(t, { coin: t.coin });
    const games = parts.flatMap((s) => s.games.map((g) => ({ ...g, section: s.section })));
    const byes = parts.flatMap((s) => s.byes.map((b) => ({ ...b, section: s.section })));
    // Saved, not posted: a section change deletes it, to be paired again.
    gs.saveRound({ ...p, number: "1", post: "no", games: JSON.stringify(games), byes: JSON.stringify(byes) });
    assert.equal(gs.setSection({ ...p, id: "55555555", section: "Under 1400" }).ok, true);
    assert.equal(rows("Rounds").length, 0);
    gs.setSection({ ...p, id: "55555555", section: "Open" });
    gs.saveRound({ ...p, number: "1", post: "yes", games: JSON.stringify(games), byes: JSON.stringify(byes) });
    assert.match(gs.setSection({ ...p, id: "55555555", section: "Under 1400" }).error, /has had a game or a full-point bye in Open/);
    assert.match(gs.setSections({ ...p, sections: '[{"name":"Open"}]' }).error, /posted/);
    const lines = rows("Rounds");
    eq(lines.filter((r) => r.Black).map((r) => [r.Section, r.Board]), [["Open", "1"], ["Open", "2"], ["Under 1400", "1"]]);
    eq(lines.filter((r) => !r.Black).length, 0);
    // Board 1 is in both sections; the result goes to the one named.
    assert.equal(gs.saveResult({ ...p, number: "1", board: "1", section: "Under 1400", result: "0-1" }).ok, true);
    eq(rows("Rounds").filter((r) => r.Black).map((r) => r.Result), ["", "", "0-1"]);
    const back = gs.tournament("classic/2026-11-07", false);
    eq(back.rounds[0].games.map((g) => [g.section, g.board]), [["Open", 1], ["Under 1400", 1], ["Open", 2]]);
    eq(back.rounds[0].games.filter((g) => g.section === "Open").flatMap((g) => [g.white, g.black]).sort(), ["11111111", "22222222", "33333333", "55555555"]);
    assert.equal(gs.sectionsByKey()["classic/2026-11-07"]["44444444"], "Under 1400");
  });
}

for (const store of STORES) {
  test(`a late entrant gets a half-point bye for the first posted round that offers one (28K), can be moved until their first game, and can have it made unplayed (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07";
    const event = { event: "classic", name: "Classic", label: "Saturday, November 7, 2026", kind: "entry" };
    gs.clubEvents = () => ({ [key]: event });
    let registered = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1300"], ["44444444", "Dee", "1200"]]
      .map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    gs.entries = () => registered;
    const p = { event: "classic", date: "2026-11-07" };
    gs.startTournament({ ...p, format: "swiss", rounds: "4", coin: "white", sections: '[{"name":"Open"},{"name":"Under 1400","under":1400}]' });
    const game = (white, black, section, board = 1) => ({ board, white, black, section, result: "1-0" });
    for (const n of [1, 2, 3]) {
      gs.saveRound({ ...p, number: String(n), post: "yes", byes: "[]",
        games: JSON.stringify([game("11111111", "22222222", "Open"), game("33333333", "44444444", "Under 1400")]) });
    }
    const byesOf = (id) => rows("Rounds").filter((r) => r.White === id && !r.Black).map((r) => [r.Round, r.Section, r["Bye kind"], r["Bye points"]]);
    // One, as the event allows, in the first round that offers one; the others are unplayed.
    registered = [...registered, { id: "55555555", name: "Eve", rating: "1250", out: "" }];
    assert.match(gs.syncPlayers(key).message, /^Added 1 player\(s\)\. A late entrant has a half-point bye for the first round they missed that offers one \(28K\)/);
    eq(byesOf("55555555"), [["1", "Under 1400", "half", "0.5"]]);
    const eve = gs.tournament(key, true);
    eq(Pairing.standings(Pairing.sections(eve).find((s) => s.name === "Under 1400")).find((r) => r.id === "55555555").score, 0.5);
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "55555555", kind: "half", section: "Under 1400" }).ok, true);
    // The TD can excuse any missed posted round, including one that normally offers no bye.
    assert.equal(gs.saveByeKind({ ...p, number: "1", id: "55555555", kind: "unplayed", section: "Under 1400" }).ok, true);
    assert.equal(gs.saveByeKind({ ...p, number: "3", id: "55555555", kind: "half", section: "Under 1400" }).ok, true);
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "55555555", kind: "half", section: "Under 1400" }).ok, true);
    // A late entrant who asked for a bye to come has had their one.
    registered = [...registered, { id: "77777777", name: "Gus", rating: "1000", out: "", byes: ["4"] }];
    gs.clubEvents = () => ({ [key]: { ...event, page: "/events/classic/" } });
    gs.syncPlayers(key);
    eq(byesOf("77777777"), []);
    registered = [...registered, { id: "66666666", name: "Fay", rating: "1100", out: "" }];
    gs.syncPlayers(key);
    eq(byesOf("66666666").map((b) => b[0]), ["1"]);
    // Before their first game, a late entrant can play up, and their byes go with them; never down.
    assert.match(gs.setSection({ ...p, id: "11111111", section: "Under 1400" }).error, /play up, not down/);
    assert.equal(gs.setSection({ ...p, id: "66666666", section: "Open" }).ok, true);
    eq(byesOf("66666666").map((b) => b[1]), ["Open"]);
    assert.match(gs.setSection({ ...p, id: "33333333", section: "Open" }).error, /has had a game or a full-point bye in Under 1400/);
    // Revoked on request, a bye is unplayed, and scores nothing.
    assert.equal(gs.saveByeKind({ ...p, number: "1", id: "66666666", kind: "unplayed", section: "Open" }).ok, true);
    eq(byesOf("66666666"), [["1", "Open", "unplayed", "0"]]);
    // Once they've played, or had a full-point bye, they stay.
    gs.saveRound({ ...p, number: "4", post: "yes", byes: JSON.stringify([{ id: "55555555", points: 1, kind: "bye", section: "Under 1400" }]),
      games: JSON.stringify([game("11111111", "66666666", "Open"), game("22222222", "33333333", "Open", 2)]) });
    assert.match(gs.setSection({ ...p, id: "66666666", section: "Under 1400" }).error, /has had a game or a full-point bye in Open/);
    assert.match(gs.setSection({ ...p, id: "55555555", section: "Open" }).error, /has had a game or a full-point bye in Under 1400/);
    // A quad's late entrants get none: the table fixes its games.
    const quad = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    quad.gs.clubEvents = () => ({ "quad/2026-11-14": { event: "quad", name: "Quad", label: "Saturday", kind: "entry", page: "/events/quad/" } });
    let entered = registered.slice(0, 4);
    quad.gs.entries = () => entered;
    quad.gs.startTournament({ event: "quad", date: "2026-11-14", format: "quad", rounds: "3", coin: "white" });
    quad.gs.saveRound({ event: "quad", date: "2026-11-14", number: "1", post: "yes", byes: "[]", games: JSON.stringify([game("11111111", "22222222", "Quad 1")]) });
    entered = registered;
    quad.gs.syncPlayers("quad/2026-11-14");
    eq(quad.rows("Rounds").filter((r) => !r.Black), []);
  });
}

for (const store of STORES) {
  test(`a late entrant only misses rounds posted in their own section (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07", p = { event: "classic", date: "2026-11-07" };
    gs.clubEvents = () => ({ [key]: { event: "classic", name: "Classic", label: "Saturday", kind: "entry" } });
    let entrants = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1300"], ["44444444", "Dee", "1200"]]
      .map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    gs.entries = () => entrants;
    gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"Reserve","under":1400}]' });
    gs.saveRound({ ...p, number: "1", post: "yes", sections: '["Open"]', byes: "[]",
      games: '[{"board":1,"white":"11111111","black":"22222222","section":"Open"}]' });
    entrants = [...entrants, { id: "55555555", name: "Eve", rating: "1100", out: "" }, { id: "66666666", name: "Fay", rating: "1800", out: "" }];
    gs.syncPlayers(key);
    eq(rows("Rounds").filter((r) => r.White === "55555555"), [], "Reserve has not paired round one; Eve has missed nothing");
    assert.equal(rows("Rounds").filter((r) => r.White === "66666666" && r["Bye kind"] === "half").length, 1,
      "Fay joined the already posted Open and receives its missed-round bye");
  });

  test(`sections pair, save and post independently while other sections have results or private drafts (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07", p = { event: "classic", date: "2026-11-07" };
    gs.clubEvents = () => ({ [key]: { event: "classic", name: "Classic", label: "Saturday", kind: "entry" } });
    gs.entries = () => [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1300"], ["44444444", "Dee", "1200"]]
      .map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"Reserve","under":1400}]' });
    const pair = (section, number, post = "yes") => gs.doPost({ parameter: { action: "sectionRound", password: "sheet", ...p, number: String(number), post,
      sections: JSON.stringify([section]), byes: "[]", games: JSON.stringify([{ section, board: 1,
        white: section === "Reserve" ? "33333333" : "11111111", black: section === "Extra games" ? "33333333" : section === "Reserve" ? "44444444" : "22222222" }]) } });
    assert.equal(pair("Open", 1).ok, true);
    gs.saveResult({ ...p, number: "1", board: "1", section: "Open", result: "1-0" });
    const open = rows("Rounds").filter((r) => r.Section === "Open");
    assert.equal(pair("Reserve", 1, "no").ok, true, "Open's result does not block saving Reserve");
    eq(rows("Rounds").filter((r) => r.Section === "Open"), open);
    const privateDraft = rows("Rounds").filter((r) => r.Section === "Reserve");
    eq(gs.tournament(key, true).rounds[0].postedSections, ["Open"]);
    assert.equal(gs.tournament(key, false).rounds[0].games.length, 1, "Reserve remains private");
    assert.equal(pair("Open", 2).ok, true, "Open can advance past Reserve's private round one");
    eq(rows("Rounds").filter((r) => r.Section === "Reserve"), privateDraft);
    assert.match(pair("Open", 3).error, /enter its results/, "a section waits for its own results");
    assert.equal(gs.addExtraSection({ ...p, name: "Extra games", rounds: "2", players: '["11111111","33333333"]' }).ok, true);
    const before = rows("Rounds");
    assert.equal(pair("Extra games", 3, "no").ok, true, "extra games start independently while Open still plays round two");
    eq(rows("Rounds").filter((r) => r.Section !== "Extra games"), before);
    assert.equal(pair("Extra games", 3).ok, true);
    eq(gs.tournament(key, true).rounds[2].postedSections, ["Extra games"]);
    assert.equal(pair("Reserve", 1).ok, true, "an earlier section draft can still be posted");
    gs.saveResult({ ...p, number: "3", board: "1", section: "Extra games", result: "1/2-1/2" });
    assert.equal(pair("Extra games", 4).ok, true);
    assert.match(pair("Extra games", 3).error, /has results/);
    const unchanged = rows("Rounds");
    assert.match(pair("Missing", 1).error, /No such section/);
    assert.match(pair("Reserve", 4).error, /Not a round/);
    assert.match(gs.saveRound({ ...p, number: "2", sections: '["Reserve"]', games: '[{"section":"Open"}]' }).error, /another section/);
    eq(rows("Rounds"), unchanged, "invalid saves change nothing");
    gs.rated = () => true;
    assert.match(pair("Reserve", 2).error, /US Chess has rated/);
    eq(rows("Rounds"), unchanged, "rated sections cannot change");
  });

  test(`sections are renamed and reordered at any time, with each player's and pairing's section following its name (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07";
    gs.clubEvents = () => ({ [key]: { event: "classic", name: "Classic", label: "Saturday", kind: "entry", page: "/events/classic/" } });
    gs.entries = () => [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1300"], ["44444444", "Dee", "1200"]]
      .map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    const p = { event: "classic", date: "2026-11-07" };
    gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"},{"name":"Under 1400","under":1400}]' });
    gs.saveRound({ ...p, number: "1", post: "yes", byes: "[]", games: JSON.stringify([{ board: 1, white: "11111111", black: "22222222", section: "Open" },
      { board: 1, white: "33333333", black: "44444444", section: "Under 1400" }]) });
    gs.addExtraSection({ ...p, name: "Extra", rounds: "1", players: '["11111111","33333333"]' });
    const names = (list) => gs.setSectionNames({ ...p, sections: JSON.stringify(list.map(([from, name]) => ({ from, name }))) });
    assert.equal(names([["Open", "Open"], ["Under 1400", "open"], ["Extra", "Extra"]]).error, "Two sections are named open.");
    assert.equal(names([["Open", "Open"], ["Extra", "Extra"]]).error, "The sections changed since the desk loaded them. Refresh and try again.");
    assert.equal(names([["Open", ""], ["Under 1400", "U1400"], ["Extra", "Extra"]]).error, "Each section needs a name of up to 30 characters.");
    assert.equal(names([["Extra", "Blitz"], ["Under 1400", " Reserve  U1400 "], ["Open", "Championship"]]).message, "Sections: Blitz, Reserve U1400, Championship.");
    eq(JSON.parse(rows("Tournaments")[0].Sections), [{ name: "Blitz", extra: true, first: 2, last: 2, players: ["11111111", "33333333"] },
      { name: "Reserve U1400", under: 1400, last: 3 }, { name: "Championship", last: 3 }]);
    eq(rows("Players").map((r) => [r.Name, r.Section]), [["Ann", "Championship"], ["Ben", "Championship"], ["Cal", "Reserve U1400"], ["Dee", "Reserve U1400"]]);
    eq(rows("Rounds").map((r) => r.Section), ["Championship", "Reserve U1400"]);
    const t = gs.tournament(key, true);
    eq(Pairing.sections(t).map((s) => [s.name, s.players.length, s.rounds.length]), [["Blitz", 2, 0], ["Reserve U1400", 2, 1], ["Championship", 2, 1]]);
    assert.equal(gs.saveResult({ ...p, number: "1", board: "1", section: "Reserve U1400", result: "1-0" }).ok, true);
  });
}

for (const store of STORES) {
  test(`full-point byes the script refuses whoever asks: two in a section's round (28L1), a second for a player (28L3), and in a quad or an extra games section (${store})`, () => {
    const { gs } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07";
    gs.clubEvents = () => ({ [key]: { event: "classic", name: "Classic", label: "Saturday", kind: "entry", page: "/events/classic/" } });
    gs.entries = () => [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1500"]].map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    const p = { event: "classic", date: "2026-11-07" };
    gs.startTournament({ ...p, format: "swiss", rounds: "3", coin: "white", sections: '[{"name":"Open"}]' });
    const round = (number, games, byes) => gs.saveRound({ ...p, number: String(number), post: "yes",
      games: JSON.stringify(games.map(([white, black], i) => ({ board: i + 1, white, black, section: "Open", result: "" }))),
      byes: JSON.stringify(byes.map(([id, kind]) => ({ id, kind, points: 1, section: "Open" }))) });
    assert.equal(round(1, [], [["11111111", "bye"], ["22222222", "bye"], ["33333333", "unplayed"]]).error,
      "Only the odd player has a full-point bye, one in each section's round (28L1).");
    assert.equal(round(1, [["11111111", "22222222"]], [["33333333", "bye"]]).ok, true);
    assert.equal(gs.tournament(key, true).rounds[0].byes[0].points, 1);
    assert.equal(round(2, [["11111111", "22222222"]], [["33333333", "unplayed"]]).ok, true);
    assert.equal(gs.tournament(key, true).rounds[1].byes[0].points, 0, "the points follow the kind, whatever the desk sends");
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "33333333", kind: "bye", section: "Open" }).error,
      "Cal had a full-point bye in round 1, and 28L3 allows one.");
    assert.equal(gs.addExtraSection({ ...p, name: "Extra", rounds: "1", players: '["11111111","22222222","33333333"]' }).ok, true);
    assert.equal(gs.saveRound({ ...p, number: "4", post: "yes", games: "[]", byes: JSON.stringify([{ id: "11111111", kind: "bye", points: 1, section: "Extra" }]) }).error,
      "An extra games section gives no full-point bye (28M4); make the round unplayed.");
  });
}

for (const store of STORES) {
  test(`an extra games section: the tournament's players again, from the next round, with rounds of its own (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "classic/2026-11-07": { event: "classic", name: "Classic", label: "Saturday, November 7, 2026", kind: "entry",
      page: "/events/classic/" } });
    let registered = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1500"], ["44444444", "Dee", "1300"]]
      .map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    gs.entries = () => registered;
    const p = { event: "classic", date: "2026-11-07" };
    gs.startTournament({ ...p, format: "swiss", rounds: "2", coin: "white", sections: '[{"name":"Open"}]', timeControl: "G/30;d5" });
    assert.equal(gs.tournament("classic/2026-11-07", true).timeControl, "G/30;d5", "Start keeps the time control the desk read from the listing");
    const game = (round, board, white, black, section, result) => ({ board, white, black, section, result });
    for (const [n, games] of [[1, [game(1, 1, "11111111", "33333333", "Open"), game(1, 2, "44444444", "22222222", "Open")]],
      [2, [game(2, 1, "22222222", "11111111", "Open"), game(2, 2, "33333333", "44444444", "Open")]]]) {
      gs.saveRound({ ...p, number: String(n), post: "yes", games: JSON.stringify(games), byes: "[]" });
    }
    const all = JSON.stringify(["11111111", "22222222", "33333333", "44444444"]);
    assert.match(gs.addExtraSection({ ...p, name: "", rounds: "1", players: all }).error, /Name the section/);
    assert.match(gs.addExtraSection({ ...p, name: "Extra games", rounds: "x", players: all }).error, /number from 1 to 99/);
    assert.match(gs.addExtraSection({ ...p, name: "open", rounds: "1", players: all }).error, /already a section named open/);
    assert.match(gs.addExtraSection({ ...p, name: "Extra games", rounds: "1", players: '["11111111","99999999"]' }).error, /at least two/);
    const added = gs.addExtraSection({ ...p, name: "Extra games", rounds: "2", players: all });
    assert.equal(added.message, "Extra games: 4 players, 2 rounds from round 3.");
    const info = () => rows("Tournaments")[0];
    eq([JSON.parse(info().Sections), info().Rounds], [[{ name: "Open", last: 2 },
      { name: "Extra games", extra: true, first: 3, last: 4, players: JSON.parse(all) }], "4"]);
    const t = gs.tournament("classic/2026-11-07", true);
    eq(Pairing.sections(t).map((s) => [s.name, s.rounds.length, s.players.length]), [["Open", 2, 4], ["Extra games", 0, 4]]);
    // Each section's rounds change on their own, never below those paired.
    assert.match(gs.setRounds({ ...p, rounds: "3" }).error, /Which section/);
    assert.match(gs.setRounds({ ...p, section: "Open", rounds: "1" }).error, /Open has 2 rounds paired/);
    assert.equal(gs.setRounds({ ...p, section: "Extra games", rounds: "1" }).message, "Extra games plays 1 round.");
    eq([JSON.parse(info().Sections)[1].last, info().Rounds], [3, "3"]);
    const extra = Pairing.pairSections(gs.tournament("classic/2026-11-07", true));
    eq(extra.map((s) => s.section), ["Extra games"]);
    gs.saveRound({ ...p, number: "3", post: "yes", games: JSON.stringify(extra[0].games.map((g) => ({ ...g, section: "Extra games" }))), byes: "[]" });
    // Nobody is moved into it, nor placed in it when they enter late.
    assert.match(gs.setSection({ ...p, id: "11111111", section: "Extra games" }).error, /No such section/);
    registered = [...registered, { id: "55555555", name: "Eve", rating: "1200", out: "" }];
    gs.syncPlayers("classic/2026-11-07");
    assert.equal(rows("Players").find((r) => r.Name === "Eve").Section, "Open");
    eq(gs.sectionsByKey(), {}, "the Entries page doesn't name a section where there's one besides the extra");
    // A player's bye is told apart by section.
    gs.saveRound({ ...p, number: "2", post: "yes", games: JSON.stringify([game(2, 1, "22222222", "11111111", "Open")]),
      byes: JSON.stringify([{ id: "33333333", points: 0, kind: "unplayed", section: "Open" }, { id: "44444444", points: 0, kind: "unplayed", section: "Open" }]) });
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "33333333", kind: "half", section: "Extra games" }).error, "That round isn't paired yet.");
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "22222222", kind: "half", section: "Open" }).error, "That player has a game that round, not a bye.");
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "33333333", kind: "half", section: "Open" }).ok, true,
      "the TD can excuse a missed posted last round");
    assert.equal(gs.saveByeKind({ ...p, number: "2", id: "33333333", kind: "zero", section: "Open" }).ok, true);
    // One added by mistake comes off; one with posted pairings stays.
    assert.match(gs.dropExtraSection({ ...p, section: "Extra games" }).error, /posted pairings/);
    assert.equal(gs.addExtraSection({ ...p, name: "Blitz", rounds: "2", players: all }).message, "Blitz: 4 players, 2 rounds from round 4.");
    assert.equal(info().Rounds, "5");
    assert.equal(gs.dropExtraSection({ ...p, section: "Blitz" }).ok, true);
    eq([JSON.parse(info().Sections).map((s) => s.name), info().Rounds], [["Open", "Extra games"], "3"]);
    assert.match(gs.addExtraSection({ event: "nothing", date: "2026-11-07", name: "X", rounds: "1", players: all }).error, /No such/);
    // The rating report's time control: the tournament's, and a section's own where it differs.
    assert.equal(gs.setTimeControl({ ...p, value: "G/70;d10" }).ok, true);
    assert.equal(gs.setTimeControl({ ...p, section: "Extra games", value: " G/30;+30 " }).ok, true);
    const set = gs.tournament("classic/2026-11-07", true);
    eq([set.timeControl, set.sections.find((s) => s.name === "Extra games").timeControl], ["G/70;d10", "G/30;+30"]);
    gs.setTimeControl({ ...p, section: "Extra games", value: "" });
    assert.equal(gs.tournament("classic/2026-11-07", true).sections.find((s) => s.name === "Extra games").timeControl, undefined);
    assert.match(gs.setTimeControl({ ...p, value: "x".repeat(41) }).error, /40 characters/);
    assert.match(gs.setTimeControl({ ...p, section: "Blitz", value: "G/5;+3" }).error, /No such section/);
  });
}

for (const store of STORES) {
  test(`quads can add an extra games section, whose rounds change though the quads' can't (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "quad/2026-11-14": { event: "quad", name: "Quad", label: "Saturday", kind: "entry" } });
    gs.entries = () => [...Array(8)].map((_, i) => ({ id: `9000001${i}`, name: `Q${i}`, rating: String(2000 - i * 50), out: "" }));
    const p = { event: "quad", date: "2026-11-14" };
    gs.startTournament({ ...p, format: "quad" });
    assert.match(gs.setRounds({ ...p, rounds: "4" }).error, /Only a Swiss/);
    assert.equal(gs.addExtraSection({ ...p, name: "Extra games", rounds: "2", players: '["90000010","90000014"]' }).message,
      "Extra games: 2 players, 2 rounds from round 1.");
    eq(JSON.parse(rows("Tournaments")[0].Sections).map((s) => [s.name, s.last]), [["Quad 1", 3], ["Quad 2", 3], ["Extra games", 2]]);
    assert.match(gs.setRounds({ ...p, section: "Quad 1", rounds: "4" }).error, /plays everyone/);
    assert.equal(gs.setRounds({ ...p, section: "Extra games", rounds: "4" }).ok, true);
    assert.equal(rows("Tournaments")[0].Rounds, "4");
  });
}

for (const store of STORES) {
  test(`an entrant who isn't in a quad plays in an extra games section only, added with it or later (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "quad/2026-10-17": { event: "quad", name: "Quad", label: "Saturday", kind: "entry" } });
    let registered = [...Array(4)].map((_, i) => ({ id: `9000001${i}`, name: `Q${i}`, rating: String(2000 - i * 50), out: "" }));
    gs.entries = () => registered;
    const p = { event: "quad", date: "2026-10-17" };
    gs.startTournament({ ...p, format: "quad" });
    const quad = Pairing.sections(gs.tournament("quad/2026-10-17", true))[0];
    for (const n of [1, 2, 3]) {
      const games = Pairing.pairQuadRound(quad.players, n).games.map((g) => ({ ...g, section: "Quad 1", result: "1-0" }));
      gs.saveRound({ ...p, number: String(n), post: "yes", games: JSON.stringify(games), byes: "[]" });
    }
    registered = [...registered, { id: "13802751", name: "Cory Kohler", rating: "1882", out: "" },
      { id: "13802752", name: "Dan Ames", rating: "1500", out: "" }, { id: "13802753", name: "Out Player", rating: "1400", out: "Expelled" }];
    assert.match(gs.addExtraSection({ ...p, name: "Extra games", rounds: "2", players: '["13802753","90000010"]' }).error, /at least two/);
    assert.equal(gs.addExtraSection({ ...p, name: "Extra games", rounds: "2", players: '["90000010","13802751"]' }).message,
      "Extra games: 2 players, 2 rounds from round 4.");
    const cory = rows("Players").find((r) => r["US Chess ID"] === "13802751");
    eq([cory["No."], cory.Name, cory.Rating, cory.Section, cory["Prior games"], cory.State], ["5", "Cory Kohler", "1882", "Extra games", "0", "CO"]);
    const parts = () => Pairing.sections(gs.tournament("quad/2026-10-17", true)).map((s) => [s.name, s.players.map((x) => x.id).sort()]);
    eq(parts(), [["Quad 1", ["90000010", "90000011", "90000012", "90000013"]], ["Extra games", ["13802751", "90000010"]]]);
    eq(Pairing.pairSections(gs.tournament("quad/2026-10-17", true)).map((s) => [s.section, s.games.flatMap((g) => [g.white, g.black]).sort()]),
      [["Extra games", ["13802751", "90000010"]]]);
    // A later entrant joins it before its next round is paired, and so does a quad's player.
    assert.equal(gs.addExtraPlayer({ ...p, section: "Extra games", id: "13802752" }).message, "Dan Ames plays in Extra games from round 4.");
    assert.equal(gs.addExtraPlayer({ ...p, section: "Extra games", id: "90000011" }).message, "Q1 plays in Extra games from round 4.");
    eq(rows("Players").map((r) => [r["No."], r.Section]).slice(4), [["5", "Extra games"], ["6", "Extra games"]]);
    eq(parts(), [["Quad 1", ["90000010", "90000011", "90000012", "90000013"]],
      ["Extra games", ["13802751", "13802752", "90000010", "90000011"]]]);
    assert.match(gs.addExtraPlayer({ ...p, section: "Extra games", id: "13802751" }).error, /in Extra games already/);
    assert.match(gs.addExtraPlayer({ ...p, section: "Extra games", id: "13802753" }).error, /Not a player or a registered entrant/);
    assert.match(gs.addExtraPlayer({ ...p, section: "Quad 1", id: "90000012" }).error, /No such extra games section/);
    // Once its last round is paired, there's nothing left to join.
    const four = Pairing.pairSections(gs.tournament("quad/2026-10-17", true))[0];
    gs.saveRound({ ...p, number: "4", post: "yes", games: JSON.stringify(four.games.map((g) => ({ ...g, section: "Extra games" }))), byes: "[]" });
    assert.equal(gs.addExtraPlayer({ ...p, section: "Extra games", id: "90000012" }).message, "Q2 plays in Extra games from round 5.");
    const five = Pairing.pairSections(gs.tournament("quad/2026-10-17", true))[0];
    eq(five.games.flatMap((g) => [g.white, g.black]).length + five.byes.length, 5);
    gs.saveRound({ ...p, number: "5", post: "no", games: JSON.stringify(five.games.map((g) => ({ ...g, section: "Extra games" }))), byes: "[]" });
    assert.match(gs.addExtraPlayer({ ...p, section: "Extra games", id: "90000013" }).error, /paired all its rounds/);
    // Syncing never puts them in a quad.
    gs.syncPlayers("quad/2026-10-17");
    eq(rows("Players").filter((r) => r.Section === "Extra games").map((r) => r.Name), ["Cory Kohler", "Dan Ames"]);
  });
}

for (const store of STORES) {
  test(`quads are sections Quad 1 and Quad 2, still numbered 1 to 8 across them (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "quad/2026-11-14": { event: "quad", name: "Quad", label: "Saturday", kind: "entry" } });
    gs.entries = () => [...Array(8)].map((_, i) => ({ id: `9000001${i}`, name: `Q${i}`, rating: String(2000 - i * 50), out: "" }));
    gs.startTournament({ event: "quad", date: "2026-11-14", format: "quad" });
    const players = rows("Players");
    eq(players.map((r) => r.Section), ["Quad 1", "Quad 1", "Quad 1", "Quad 1", "Quad 2", "Quad 2", "Quad 2", "Quad 2"]);
    eq(players.slice(4).map((r) => Number(r["No."])).sort(), [5, 6, 7, 8]);
    assert.equal(rows("Tournaments")[0].Sections, '[{"name":"Quad 1"},{"name":"Quad 2"}]');
    const t = gs.tournament("quad/2026-11-14", true);
    // The old desk's pairing, from numbers across the quads, still works on these rows.
    assert.equal(Pairing.pairQuadRound(t.players, 1).games.length, 4);
    eq(Pairing.pairSections(t).map((s) => [s.section, s.games.map((g) => g.board)]), [["Quad 1", [1, 2]], ["Quad 2", [1, 2]]]);
  });
}

test("a player's contact is found by first and last name, a nickname, or not at all when unclear", () => {
  const { gs } = load({ Contacts: [
    ["Name", "Email", "Phone", "Status"],
    ["Steven Garverick", "steven@example.com", "650-555-0100", "Core member"],
    ["Anthony (Tony) Whitt", "tony@example.com", "970-555-0101", "Core member"],
    ["Sam Lee", "sam1@example.com", "", "Player"],
    ["Sam Lee", "sam2@example.com", "", "Player"],
  ] });
  assert.equal(gs.contactFor("Steven Garverick").email, "steven@example.com");
  assert.equal(gs.contactFor("STEVEN GARVERICK".toLowerCase()).phone, "650-555-0100");
  assert.equal(gs.contactFor("Tony Whitt").email, "tony@example.com");
  assert.equal(gs.contactFor("Anthony Whitt").email, "tony@example.com");
  assert.equal(gs.contactFor("Sam Lee"), null, "two contacts share the name");
  assert.equal(gs.contactFor("Steven Smith"), null);
});

test("a registration fills in its contact, adds a new one, and never overwrites or guesses", () => {
  const { gs, sheets } = load({ Contacts: [
    ["Name", "Email", "Phone", "Status", "Role", "Other emails", "Other phones", "Events", "Last event", "On email list", "Notes", "US Chess ID", "ID"],
    ["Steven Garverick", "steven@example.com", "", "Contact", "", "", "", "3", "", "yes", "", "", "c1"],
    ["Anthony (Tony) Whitt", "", "970-555-0101", "Core member", "Treasurer", "", "", "", "", "", "", "", "c2"],
    ["", "nameless@example.com", "", "Sheridan list", "", "", "", "", "", "", "", "", "c3"],
    ["", "parent@example.com", "", "Sheridan list", "", "", "", "", "", "", "", "", "c4"],
    ["Sam Lee", "sam1@example.com", "", "Player", "", "", "", "", "", "", "", "", "c5"],
    ["Sam Lee", "sam2@example.com", "", "Player", "", "", "", "", "", "", "", "", "c6"],
  ] });
  let n = 0;
  gs.Utilities.getUuid = () => `new${++n}`;
  const contacts = () => rowsOf(sheets.Contacts).map((r) => [r.Name, r.Email, r.Phone, r.Status, r["Other emails"], r["Other phones"], r["US Chess ID"]]);
  const before = contacts();
  gs.noteContact({ name: "Steven Garverick", id: "11111111", email: "STEVEN@example.com", phone: "970-555-0102", minor: false });
  gs.noteContact({ name: "Tony Whitt", id: "22222222", email: "tony@example.com", phone: "970-555-0103", minor: false });
  gs.noteContact({ name: "Dmitry Petrov", id: "33333333", email: "nameless@example.com", phone: "", minor: false });
  gs.noteContact({ name: "Kid Player", id: "44444444", email: "parent@example.com", phone: "", minor: true });
  gs.noteContact({ name: "Sam Lee", id: "55555555", email: "sam3@example.com", phone: "", minor: false });
  gs.noteContact({ name: "Steven Garverick", id: "11111111", email: "steve.g@example.com", phone: "", minor: false });
  eq(contacts(), [
    ["Steven Garverick", "steven@example.com", "970-555-0102", "Player", "steve.g@example.com", "", "11111111"],
    ["Anthony (Tony) Whitt", "tony@example.com", "970-555-0101", "Core member", "", "970-555-0103", "22222222"],
    ["Dmitry Petrov", "nameless@example.com", "", "Player", "", "", "33333333"],
    before[3],
    before[4],
    before[5],
    ["Kid Player", "parent@example.com", "", "Player", "", "", "44444444"],
  ], "found by name, then by ID; a nameless contact only by an adult's email; two Sam Lees, so neither");
  eq(rowsOf(sheets.Contacts).map((r) => [r.Events, r["On email list"], r.Role, r.ID]).slice(0, 2), [["3", "yes", "", "c1"], ["", "", "Treasurer", "c2"]]);
  assert.match(rowsOf(sheets.Contacts).at(-1).Notes, /^Added at registration, \d{4}-\d\d-\d\d; under 18, so the email is a parent's or guardian's\.$/);
  assert.equal(rowsOf(sheets.Contacts).at(-1).ID, "new1");
});

test("the registration form's phone is optional, kept as 970-555-0123, and goes to the contact", () => {
  const { gs, sheets } = load({ Entries: [], Contacts: [["Name", "Email", "Phone", "Status", "US Chess ID", "ID"]] });
  clubNights(gs);
  gs.MailApp = { sendEmail: () => {} };
  const register = (phone, td = true) => gs.register({ event: "monday-club-night-at-peak", date: "2026-10-12", id: "66666666", last: "Ash",
    category: "Adult", email: "ann@example.com", phone }, td);
  assert.match(register("555-0123", false).error, /10-digit phone number/);
  assert.match(register("970-555-0123 ext. 4").error, /10-digit phone number/);
  assert.equal(register("+1 (970) 555.0123").ok, true);
  eq(rowsOf(sheets.Entries).map((r) => r.Phone), ["970-555-0123"]);
  eq(rowsOf(sheets.Contacts).map((r) => [r.Name, r.Email, r.Phone, r.Status, r["US Chess ID"]]),
    [["Ann Ash", "ann@example.com", "970-555-0123", "Player", "66666666"]]);
  eq([gs.phoneNumber(""), gs.phoneNumber("9705550123"), gs.phoneNumber("=9705550123")], ["", "970-555-0123", null]);
});

for (const store of STORES) {
  test(`public and TD late entries update the roster as soon as they are saved (${store})`, () => {
    const { gs, rows } = load({ Entries: [], Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const event = "classic", date = "2026-10-12", key = `${event}/${date}`;
    gs.clubEvents = () => ({ [key]: { event, name: "Classic", page: "/events/classic/", kind: "entry",
      label: date, first: date, last: date, closes: `${date}T10:00:00-06:00`, capacity: 1,
      scheduledStart: `${date}T10:00:00-06:00`, location: "Chess Hall, 100 Main St", rounds: "3" } });
    const formatDate = gs.Utilities.formatDate;
    gs.Utilities.formatDate = (d, zone, pattern) =>
      pattern === "yyyy-MM-dd" ? "2026-10-13" : pattern === "h:mm a z" ? "10:00 AM MDT" : formatDate(d, zone, pattern);
    gs.PropertiesService.getScriptProperties().setProperty(`publicLimit:${key}`, "0");
    gs.noteContact = () => {};
    gs.ageCategory = () => "Adult";
    const mail = [];
    gs.MailApp = { sendEmail: (message) => mail.push(message) };

    const fields = { event, date, email: "player@example.com" };
    assert.equal(gs.register({ ...fields, id: "11111111" }, true).ok, true);
    assert.equal(gs.register({ ...fields, id: "22222222" }, true).ok, true);
    assert.equal(gs.startTournament({ ...fields, format: "swiss", rounds: "3", coin: "white" }).ok, true);
    const posted = gs.saveRound({ ...fields, number: "1", post: "yes", byes: "[]",
      games: JSON.stringify([{ board: 1, white: "11111111", black: "22222222", result: "1-0" }]) });
    assert.equal(posted.ok, true, JSON.stringify(posted));

    const board = rows("Rounds").find((r) => r.White === "11111111");
    assert.ok(board.Posted);
    const late = gs.doPost({ parameter: { ...fields, id: "66666666", last: "Ash", byes: "3", zeroByes: "1" } });
    assert.equal(late.ok, true, JSON.stringify(late));
    assert.match(mail.at(-1).body, /Round 1 is already paired/);
    assert.match(mail.at(-1).body, /expected to play rounds 1 and 2/);
    assert.match(mail.at(-1).body, /10:00 AM MDT · Chess Hall, 100 Main St/);
    assert.match(mail.at(-1).body, /Check in with the tournament director/);
    assert.match(mail.at(-1).body, /\/entries\/\?event=classic\/2026-10-12/);
    assert.match(mail.at(-1).body, /\?withdraw=uuid/);
    assert.match(mail.at(-1).body, /\/join\/first-tournament\//);
    const entrant = rows("Players").find((r) => r["US Chess ID"] === "66666666");
    eq([entrant["No."], entrant.Byes, entrant["Zero-point byes"]], ["3", "3", ""]);

    const desk = gs.doPost({ parameter: { action: "register", password: "sheet", ...fields, id: "77777777" } });
    assert.equal(desk.ok, true, JSON.stringify(desk));
    const deskEntrant = rows("Players").find((r) => r["US Chess ID"] === "77777777");
    assert.equal(deskEntrant["No."], "4");
    const lateBye = rows("Rounds").find((r) => r.White === "77777777");
    eq([lateBye.Round, lateBye["Bye kind"]], ["1", "half"]);
    eq(rows("Rounds").find((r) => r.White === "11111111"), board);
    assert.equal(gs.syncPlayers(key).added, 0, "reconciliation does not add a duplicate");

    gs.rated = () => true;
    assert.equal(gs.doPost({ parameter: { action: "register", password: "sheet", ...fields, id: "55555555" } }).ok, true);
    assert.equal(rows("Players").length, 4, "a rated tournament roster stays fixed");
  });
}

test("the reminder job rejects unrelated credentials and stale requests and defaults to preview", () => {
  const { gs } = load({});
  const post = fields => gs.doPost({ parameter: { action: "dayBeforeReminders", ...fields } });
  assert.ok(post({ password: "sheet" }).error);
  const jobKey = "a".repeat(64);
  assert.ok(post({ jobKey }).error);
  gs.Utilities.base64EncodeWebSafe = () => "XIQVPFLEHIHtIYjtbgbxrDus1A8jMef7NDDecmwEfoo=";
  gs.Utilities.formatDate = () => "2026-12-20";
  gs.sendTournamentReminders_ = (preview, day) => ({ preview, day });
  assert.ok(post({ jobKey, day: "2026-12-19" }).error);
  const day = "2026-12-20";
  eq(post({ jobKey, day }), { preview: true, day });
  eq(post({ jobKey, day, mode: "send" }), { preview: false, day });
});

test("day-before reminders only contact eligible entries and reserve each delivery once", () => {
  const today = "2026-10-31", tomorrow = "2026-11-01";
  const event = { event: "club", name: "Club Chess", first: tomorrow, label: "Sunday, November 1, 2026",
    kind: "night", page: "/events/club/", scheduledStart: tomorrow + "T18:00:00-07:00", location: "Chess Hall" };
  const { gs } = load({});
  const roundTimes = gs.publishedRoundTimes_("Format: Swiss.\n\nRound times\n• Round 1: 10:00 AM\n• Round 2: 12:15 PM\n• Round 3: 2:30 PM\n\nSome rounds may run long.", 3);
  eq(roundTimes, ["10:00 AM", "12:15 PM", "2:30 PM"]);
  eq(gs.publishedRoundTimes_("Round times\n• Round 1: 10:00 AM\n• Round 2: after lunch", 2), []);
  const classic = { ...event, kind: "entry", event: "classic", name: "Classic", rounds: "3", roundTimes };
  const props = gs.PropertiesService.getScriptProperties();
  const header = ["Event", "Date", "US Chess ID", "Name", "Status", "Email", "Token", "Added by", "Byes", "Zero-point byes"];
  const player = (id, date, status = "registered", origin = "online", byes = "", zeros = "", slug = "club") => [
    slug, date, id, "Player " + id, status, `player${id}@example.com`, "token-" + id, origin, byes, zeros,
  ];
  gs.readEntries_ = () => ({ col: Object.fromEntries(header.map((name, i) => [name, i])), rows: [
    player("1", "2026-11"), player("1", tomorrow),
    player("2", tomorrow, "withdrawn"), player("3", "2026-11", "registered", "online", tomorrow),
    player("4", "2026-11", "registered", "online", "", tomorrow), player("5", tomorrow, "registered", "TD"),
    player("6", tomorrow), player("7", tomorrow, "registered", "online", "", "", "cancelled"),
    player("8", tomorrow, "registered", "online", "", "", "private"),
    player("9", tomorrow, "registered", "online", "1", "3", "classic"),
    player("10", tomorrow, "registered", "online", "1", "2, 3", "classic"),
  ] });
  let calendarReads = 0;
  gs.clubEvents = (fresh) => {
    if (fresh) calendarReads++;
    return { [`club/${tomorrow}`]: event, "club/2026-11": { ...event, kind: "month" },
      [`classic/${tomorrow}`]: classic,
      [`private/${tomorrow}`]: { ...event, event: "private", closed: true } };
  };
  gs.Utilities.formatDate = (_d, _tz, pattern) => pattern === "yyyy-MM-dd" ? today : "6:00 PM MST";
  const attempted = [];
  gs.MailApp = { getRemainingDailyQuota: () => 10, sendEmail(message) {
    attempted.push(message);
    if (message.to === "player6@example.com") throw new Error("uncertain delivery");
  } };
  eq(gs.sendTournamentReminders_(true, today), { sent: 0, failed: 0, deferred: 0, eligible: 3, preview: true });
  assert.equal(attempted.length, 0);
  props.setProperty("tournamentReminder:2026-10-30:old", "attempted");
  eq(gs.sendTournamentReminders_(false, today), { eligible: 3, preview: false, sent: 2, failed: 1, deferred: 0 });
  eq(gs.sendTournamentReminders_(false, today), { eligible: 0, preview: false, sent: 0, failed: 0, deferred: 0 });
  assert.equal(calendarReads, 3);
  assert.equal(props.getProperty("tournamentReminder:2026-10-30:old"), null);
  eq(attempted.map(message => message.to), ["player1@example.com", "player6@example.com", "player9@example.com"]);
  assert.match(attempted[0].body, /6:00 PM MST · Chess Hall/);
  assert.match(attempted[0].body, /\?withdraw=token-1/);
  assert.match(attempted[2].body, /expected to play round 2 \(12:15 PM\)/);
  assert.match(attempted[2].body, /Your first round is round 2/);
  assert.match(attempted[2].body, /Event start:/);
});

// A running Swiss without the report columns: round 1 posted, round 2 saved but not posted.
function reporting(cache, store) {
  const key = "classic/2026-11-07";
  const players = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1700"], ["33333333", "Cal", "1500"], ["44444444", "Dee", "1300"]]
    .map(([id, name, rating], i) => [key, String(i + 1), id, name, rating, "", ""]);
  return load({
    Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections"],
      [key, "classic", "Classic", "swiss", "3", "running", "2026-11-07 10:00", "white", "", "", ""],
      ["arena/2026-11-07", "arena", "Arena", "arena", "", "running", "2026-11-07 10:00", "white", "", "17:30", ""]],
    Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round", "Section"], ...players],
    Rounds: [["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted", "Section", "Bye kind"],
      [key, "1", "1", "11111111", "33333333", "", "", "2026-11-07 10:05", "", ""],
      [key, "1", "2", "44444444", "22222222", "", "", "2026-11-07 10:05", "", ""],
      [key, "2", "1", "22222222", "11111111", "", "", "", "", ""],
      [key, "2", "2", "33333333", "44444444", "", "", "", "", ""]],
  }, cache, store);
}

for (const store of STORES) {
  test(`a player's report is checked against the posted round, kept apart from the result, and shown as reported (${store})`, () => {
    const { gs, sheets, rows, handEdit } = reporting({}, store);
    const p = { event: "classic", date: "2026-11-07", number: "1", board: "1", section: "" };
    assert.match(gs.reportResult({ ...p, id: "1111111", result: "1-0" }).error, /eight digits/);
    assert.match(gs.reportResult({ ...p, id: "11111111", result: "1F-0F" }).error, /Report 1–0/);
    assert.match(gs.reportResult({ ...p, id: "22222222", result: "1-0" }).error, /isn't on board 1 in round 1/);
    assert.match(gs.reportResult({ ...p, board: "2", id: "11111111", result: "1-0" }).error, /isn't on board 2/);
    assert.match(gs.reportResult({ ...p, number: "2", id: "22222222", result: "1-0" }).error, /isn't on board 1 in round 2/, "round 2 isn't posted");
    assert.match(gs.reportResult({ ...p, event: "arena", id: "11111111", result: "1-0" }).error, /isn't taking results/);
    assert.match(gs.reportResult({ ...p, event: "nothing", id: "11111111", result: "1-0" }).error, /isn't taking results/);
    // Sent as the Pairings page sends it, with no password.
    const sent = gs.doPost({ parameter: { action: "report", ...p, id: "11111111", result: "1-0" } });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.match(sent.message, /1–0 is reported/);
    assert.equal(gs.reportResult({ ...p, id: "33333333", result: "0-1" }).ok, true);
    if (store === "sheet") eq(heading(sheets.Rounds).slice(-2), ["White report", "Black report"]);
    const row = rows("Rounds")[0];
    eq([row.Result, row["White report"], row["Black report"]], ["", "1-0", "0-1"]);
    const t = gs.tournament("classic/2026-11-07", false);
    eq(t.rounds[0].games[0].reports, { white: "1-0", black: "0-1" });
    assert.equal(t.rounds[0].games[0].result, "");
    assert.equal(t.rounds[0].games[1].reports, undefined);
    eq(Pairing.standings(t).map((r) => r.score), [0, 0, 0, 0], "reports don't count in the standings");
    // A board with the TD's result takes no more reports.
    assert.equal(gs.saveResult({ ...p, board: "2", result: "1/2-1/2" }).ok, true);
    assert.match(gs.reportResult({ ...p, board: "2", id: "22222222", result: "0-1" }).error, /already entered/);
    handEdit("Tournaments", 0, { Status: "finished" });
    assert.match(gs.reportResult({ ...p, id: "11111111", result: "1-0" }).error, /isn't taking results/);
  });
}

for (const store of STORES) {
  test(`reports are limited like public registrations (${store})`, () => {
    const minute = Math.floor(Date.now() / 60000);
    const { gs } = reporting({ [`posts:${minute}`]: "20", [`posts:${minute + 1}`]: "20" }, store);
    assert.match(gs.reportResult({ event: "classic", date: "2026-11-07", number: "1", board: "1", section: "", id: "11111111", result: "1-0" }).error,
      /Too many/);
  });
}

for (const store of STORES) {
  test(`the TD confirms agreed reports together, and re-pairing a round clears its reports (${store})`, () => {
    const { gs, rows, ratings, cache } = reporting({}, store);
    const p = { event: "classic", date: "2026-11-07", number: "1" };
    gs.reportResult({ ...p, board: "1", section: "", id: "11111111", result: "1-0" });
    gs.reportResult({ ...p, board: "2", section: "", id: "22222222", result: "0-1" });
    // Reports aren't results, so a posted round with only reports can be paired again.
    const games = [{ board: 1, white: "11111111", black: "22222222", section: "" }, { board: 2, white: "33333333", black: "44444444", section: "" }];
    const again = gs.saveRound({ ...p, post: "yes", games: JSON.stringify(games), byes: "[]" });
    assert.equal(again.ok, true, JSON.stringify(again));
    const round1 = () => rows("Rounds").filter((r) => r.Round === "1");
    eq(round1().map((r) => [r.Board, r.White, r.Black, r["White report"], r["Black report"], Boolean(r.Posted)]),
      [["1", "11111111", "22222222", "", "", true], ["2", "33333333", "44444444", "", "", true]]);
    assert.equal(gs.tournament("classic/2026-11-07", false).rounds[0].games.some((g) => g.reports), false);
    // A list with a bad board or result changes nothing.
    assert.match(gs.saveResults({ ...p, results: JSON.stringify([{ board: 1, section: "", result: "1-0" }, { board: 9, section: "", result: "1-0" }]) }).error,
      /No such board/);
    assert.match(gs.saveResults({ ...p, results: JSON.stringify([{ board: 1, section: "", result: "2-0" }]) }).error, /Not a result/);
    eq(round1().map((r) => r.Result), ["", ""]);
    const both = gs.doPost({ parameter: { action: "results", password: "sheet", ...p,
      results: JSON.stringify([{ board: 1, section: "", result: "1-0" }, { board: 2, section: "", result: "1/2-1/2" }]) } });
    assert.equal(both.ok, true, JSON.stringify(both));
    eq(round1().map((r) => r.Result), ["1-0", "1/2-1/2"]);
    // Once a posted round has a confirmed result, it can't be paired again (29G).
    assert.match(gs.saveRound({ ...p, post: "yes", games: JSON.stringify(games), byes: "[]" }).error, /has results/);
    // Once ratings.json lists it, the desk can't change it, and the public JSON names the rated event.
    ratings["classic/2026-11-07"] = "202611070123";
    delete cache.rated;
    const late = gs.doPost({ parameter: { action: "result", password: "sheet", ...p, board: "1", section: "", result: "0-1" } });
    assert.match(late.error, /US Chess has rated/);
    eq(round1().map((r) => r.Result), ["1-0", "1/2-1/2"]);
    const shown = gs.tournament("classic/2026-11-07", false);
    eq([shown.status, shown.usChessEvent], ["rated", "202611070123"]);
  });
}

for (const store of STORES) {
  test(`a Swiss can add rounds or stop early, but not below the rounds paired, and a restart deletes its rows (${store})`, () => {
    const { gs, rows } = reporting({}, store);
    const p = { event: "classic", date: "2026-11-07" };
    assert.match(gs.setRounds({ ...p, rounds: "1" }).error, /2 rounds are paired already/);
    assert.match(gs.setRounds({ ...p, rounds: "x" }).error, /number from 1 to 99/);
    assert.match(gs.setRounds({ event: "arena", date: "2026-11-07", rounds: "4" }).error, /Only a Swiss/);
    assert.equal(gs.setRounds({ ...p, rounds: "5" }).ok, true);
    assert.equal(rows("Tournaments")[0].Rounds, "5");
    assert.equal(gs.setRounds({ ...p, rounds: "2" }).ok, true);
    assert.equal(gs.tournament("classic/2026-11-07", true).plannedRounds, 2);
    assert.equal(gs.restartTournament("classic/2026-11-07").ok, true);
    for (const tab of ["Tournaments", "Players", "Rounds"]) assert.equal(rows(tab).filter((r) => r.Key === "classic/2026-11-07").length, 0, tab);
    eq(rows("Tournaments").map((r) => r.Key), ["arena/2026-11-07"]);
    assert.match(gs.restartTournament("classic/2026-11-07").error, /No such/);
  });
}

test("the database keeps rows by encoded heading, adds them in order after migrated rows, and costs one read an action", () => {
  const { gs, db, rows } = reporting({}, "firebase");
  assert.equal(db.root.tables.Players.r000002["No%2E"], "1", "No. is stored as No%2E");
  const p = { event: "classic", date: "2026-11-07", number: "3", post: "no", byes: "[]" };
  const games = [{ board: 1, white: "11111111", black: "44444444", section: "" }, { board: 2, white: "33333333", black: "22222222", section: "" }];
  db.calls.length = 0;
  assert.equal(gs.saveRound({ ...p, games: JSON.stringify(games) }).ok, true);
  eq(db.calls.filter((c) => c.method === "GET").map((c) => c.path), ["tables"]);
  const ids = Object.keys(db.root.tables.Rounds).sort();
  assert.ok(ids.slice(-2).every((id) => /^s[0-9a-z]{11}$/.test(id)), ids.join());
  eq(rows("Rounds").slice(-2).map((r) => [r.Round, r.Board, r.Black, r["White report"]]), [["3", "1", "44444444", ""], ["3", "2", "22222222", ""]],
    "each row has every heading, in the order added");
  // Pairing it again replaces the rows.
  assert.equal(gs.saveRound({ ...p, games: JSON.stringify(games.slice(0, 1)) }).ok, true);
  eq(rows("Rounds").filter((r) => r.Round === "3").map((r) => r.Board), ["1"]);
  db.calls.length = 0;
  const results = [{ board: 1, section: "", result: "1-0" }, { board: 2, section: "", result: "1/2-1/2" }];
  assert.equal(gs.saveResults({ event: "classic", date: "2026-11-07", number: "1", results: JSON.stringify(results) }).ok, true);
  eq(db.calls.map((c) => [c.method, c.path]), [["GET", "tables"], ["PATCH", "tables/Rounds"], ["PATCH", ""]],
    "results are one read, one write of the cells, and one of the public copy with the stamp");
  eq(rows("Rounds").slice(0, 2).map((r) => r.Result), ["1-0", "1/2-1/2"]);
});

test("the database's public copy of a tournament shows posted rounds only, follows each change, and goes with a restart", () => {
  const { gs, db } = reporting({}, "firebase");
  const key = "classic/2026-11-07";
  const copy = () => JSON.parse((db.root.public?.tournaments || {})["classic:2026-11-07"] ?? "null");
  assert.equal(copy(), null);
  const p = { event: "classic", date: "2026-11-07" };
  gs.saveResult({ ...p, number: "1", board: "2", section: "", result: "0-1" });
  eq(copy(), gs.tournament(key, false));
  eq(copy().rounds.map((r) => r.games.map((g) => g.result)), [["", "0-1"]], "round 2 is saved, not posted");
  eq(gs.currentTournaments().map((t) => t.key), [key, "arena/2026-11-07"], "?tournaments=current still answers");
  const games = [{ board: 1, white: "22222222", black: "11111111", section: "" }, { board: 2, white: "33333333", black: "44444444", section: "" }];
  gs.saveRound({ ...p, number: "2", post: "yes", games: JSON.stringify(games), byes: "[]" });
  assert.equal(copy().rounds.length, 2);
  assert.ok(copy().rounds[1].posted);
  gs.setOut({ ...p, id: "44444444", from: "3" });
  eq(copy().players.find((x) => x.id === "44444444").out, 3);
  assert.equal(gs.restartTournament(key).ok, true);
  assert.equal(copy(), null);
  eq(Object.keys(db.root.tables.Tournaments).length, 1, "the arena is still there");
});

test("the database keeps an arena's queue as a JSON string, and the public copy shows it", () => {
  const { gs, db } = reporting({}, "firebase");
  const at = { event: "arena", date: "2026-11-07" };
  db.root.tables.Players.r000010 = { Key: "arena/2026-11-07", "No%2E": "1", "US Chess ID": "11111111", Name: "Ann", Rating: "1900" };
  assert.equal(gs.arenaJoin({ ...at, id: "11111111" }).ok, true);
  assert.equal(typeof db.root.queues["arena:2026-11-07"], "string");
  eq(JSON.parse(db.root.queues["arena:2026-11-07"]).map((q) => q.id), ["11111111"]);
  eq(JSON.parse(db.root.public.tournaments["arena:2026-11-07"]).queue.map((q) => q.id), ["11111111"]);
  assert.equal(gs.arenaLeave({ ...at, id: "11111111" }).ok, true);
  assert.equal(db.root.queues, undefined, "an empty queue is removed");
  eq(JSON.parse(db.root.public.tournaments["arena:2026-11-07"]).queue, []);
});

test("change stamps go to the database's /changes too, and the sheet store never calls it", () => {
  const tabs = () => ({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Amount", "Paid", "Paid on", "Token"],
      ["", "classic", "2026-11-07", "11111111", "Ann", "registered", "15", "", "", "t1"]],
    Contacts: [["Name", "Email", "Phone", "Notes"]],
  });
  const { gs, cache, db } = load(tabs(), {}, "firebase");
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, removeAll: keys => keys.forEach(k => delete cache[k]) });
  let version = 0;
  gs.Utilities.getUuid = () => `version${++version}`;
  gs.clubEvents = () => ({});
  gs.markPaid("t1", "15", "cash");
  eq(db.root.changes, { entries: gs.changes().entries });
  gs.saveContact({ fields: JSON.stringify({ Name: "Ann Ash" }) });
  gs.clearTournamentCache("classic/2026-11-07");
  db.calls.length = 0;
  gs.refreshCaches();
  eq(db.root.changes, gs.changes());
  eq(db.calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.path]), [["PATCH", ""], ["PUT", "public/entries"]],
    "one write for every scope, then the Entries page's copy");

  const sheet = load(tabs());
  sheet.gs.clubEvents = () => ({});
  sheet.gs.markPaid("t1", "15", "cash");
  sheet.gs.refreshCaches();
  eq(sheet.db.calls, []);
});

test("Refresh rebuilds the database's public copies from its tables and removes those of tournaments gone", () => {
  const { gs, db, handEdit } = reporting({}, "firebase");
  gs.clubEvents = () => ({});
  db.root.public = { tournaments: { "gone:2026-01-01": JSON.stringify({ key: "gone/2026-01-01" }) } };
  handEdit("Tournaments", 0, { Status: "finished" });
  assert.match(gs.refreshCaches().message, /2 tournaments/);
  eq(Object.keys(db.root.public.tournaments).sort(), ["arena:2026-11-07", "classic:2026-11-07"]);
  assert.equal(JSON.parse(db.root.public.tournaments["classic:2026-11-07"]).status, "finished");
});

test("a database that's down never turns a registration, payment, or withdrawal into an error", () => {
  const { gs, db, sheets } = load({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Amount", "Paid", "Paid on", "Token"],
      ["", "classic", "2026-11-07", "11111111", "Ann", "registered", "15", "", "", "t1"]],
  }, {}, "firebase");
  gs.clubEvents = () => ({});
  db.failing = true;
  assert.equal(gs.markPaid("t1", "15", "cash").ok, true);
  assert.match(gs.withdraw("t1"), /withdrawn|no longer/i);
  eq(rowsOf(sheets.Entries).map((r) => r.Paid), ["15"]);
});

test("a database that refuses a write fails the action with the desk's usual error", () => {
  const { gs, db } = reporting({}, "firebase");
  db.failing = true;
  const sent = gs.doPost({ parameter: { action: "result", password: "sheet", event: "classic", date: "2026-11-07", number: "1", board: "1",
    section: "", result: "1-0" } });
  assert.match(sent.error, /Something went wrong/);
  assert.throws(() => gs.tournament("classic/2026-11-07", true), /Firebase GET \/tables: 500/);
});

// An ID token as Firebase makes one: only its payload's exp matters to the script, which leaves the signature to Google.
const idToken = (name, seconds = 3600) => ["header", Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds }))
  .toString("base64url"), name].join(".");

function signIn(tabs = {}) {
  const t = load({ Entries: [HEADER_ROW], ...tabs });
  const account = (email, emailVerified = true) => ({ localId: email, email, emailVerified, displayName: "Google Name", providerUserInfo: [] });
  Object.assign(t.accounts, {
    [idToken("ann")]: account("Ann@Example.org"),
    [idToken("second")]: account("ann.work@example.com"),
    [idToken("rowtwo")]: account("ann@school.edu"),
    [idToken("stranger")]: account("stranger@example.org"),
    [idToken("unverified")]: account("ann@example.org", false),
    [idToken("player")]: account("pat@example.org"),
  });
  const post = (fields) => t.gs.doPost({ parameter: fields });
  return { ...t, post };
}
const HEADER_ROW = ["Registered", "Event", "Date", "US Chess ID", "Name", "Status", "Added by", "Token"];
const TDS = [["Email", "Name", "US Chess ID", "Role"],
  ["ann@example.org; ann.work@example.com", "Ann Ash", "11111111", ""],
  ["ann@school.edu", "Ann Ash", "11111111", "TD"],
  ["pat@example.org", "Pat Pawn", "22222222", "player"]];
const ANN = { email: "Ann@Example.org", name: "Ann Ash", usChessId: "11111111" };

test("a TD signs in with a Firebase ID token from any of their addresses, and the token is checked once", () => {
  const { post, lookups, cache, gs } = signIn({ TDs: TDS });
  const login = post({ action: "login", idToken: idToken("ann"), password: "wrong" });
  eq(login, { ok: true, changes: gs.changes(), maintenance: false, td: ANN }, "the password is ignored");
  eq(post({ action: "whoami", idToken: idToken("ann") }), { td: ANN });
  eq(lookups, [idToken("ann")], "one lookup for two requests");
  assert.ok(Object.keys(cache).some((k) => k.startsWith("idToken:")));
  eq(post({ action: "whoami", idToken: idToken("second") }).td, { ...ANN, email: "ann.work@example.com" }, "two addresses in one cell");
  eq(post({ action: "whoami", idToken: idToken("rowtwo") }).td, { ...ANN, email: "ann@school.edu" }, "one person on two rows");
});

test("Firebase sign-ins that aren't a TD's are refused, with what to do", () => {
  const { post } = signIn({ TDs: TDS });
  eq(post({ action: "login", idToken: idToken("stranger") }),
    { error: "stranger@example.org isn't on the club's list of TDs. Ask the president to add you.", login: true });
  eq(post({ action: "login", idToken: idToken("unverified") }),
    { error: "Confirm your email address first; we've sent you a link.", login: true, verify: true });
  eq(post({ action: "login", idToken: idToken("forged") }), { error: "Your sign-in has expired. Sign in again.", login: true });
  eq(post({ action: "login", idToken: "not a token" }), { error: "Your sign-in has expired. Sign in again.", login: true });
  eq(post({ action: "login", idToken: idToken("ann", -60) }), { error: "Your sign-in has expired. Sign in again.", login: true });
  const player = post({ action: "entries", idToken: idToken("player"), event: "classic", date: "2026-11-07" });
  assert.equal(player.login, true);
  assert.match(player.error, /^pat@example\.org is on the club's list, but not as a TD/);
});

test("a token's check is kept no longer than the token lasts, and an unverified one not at all", () => {
  const { gs, post, cache, lookups, accounts } = signIn({ TDs: TDS });
  const ttl = {};
  const store = gs.CacheService.getScriptCache();
  gs.CacheService.getScriptCache = () => ({ ...store, put: (k, v, seconds) => { cache[k] = v; ttl[k] = seconds; } });
  post({ action: "whoami", idToken: idToken("ann") });
  const short = idToken("ann", 600);
  accounts[short] = accounts[idToken("ann")];
  post({ action: "whoami", idToken: short });
  const kept = Object.entries(ttl).filter(([k]) => k.startsWith("idToken:")).map(([, s]) => s);
  assert.ok(kept[0] <= 3600 && kept[0] > 3590, "an hour at most");
  assert.ok(kept[1] <= 600 && kept[1] > 590, "no longer than the token");
  lookups.length = 0;
  post({ action: "whoami", idToken: idToken("unverified") });
  post({ action: "whoami", idToken: idToken("unverified") });
  assert.equal(lookups.length, 2);
  assert.equal(ttl.tds, 300);
});

test("the TDs tab is added when it's missing, and a TD added since it was read is let in", () => {
  const { post, sheets, accounts } = signIn();
  assert.match(post({ action: "login", idToken: idToken("ann") }).error, /isn't on the club's list of TDs/);
  eq(sheets.TDs.data, [["Email", "Name", "US Chess ID", "Role"]]);
  sheets.TDs.data.push(["ANN@example.org", "Ann Ash", "11111111", ""]);
  accounts[idToken("again")] = accounts[idToken("ann")];
  eq(post({ action: "login", idToken: idToken("again") }).td, ANN, "the cached tab is read again before refusing");
});

test("the signed-in TD is recorded where the desk doesn't name one, and the password still signs in without a token", () => {
  const { post, gs, sheets } = signIn({ TDs: TDS });
  gs.clubEvents = () => ({ "classic/2026-11-07": { event: "classic", name: "Classic", kind: "entry", label: "Saturday", first: "2099-11-07",
    last: "2099-11-07", closes: "2099-11-07T10:00:00-07:00" } });
  gs.MailApp = { sendEmail: () => {} };
  const p = { event: "classic", date: "2026-11-07", id: "33333333", action_taken: "Warning", reason: "Phone rang" };
  assert.equal(post({ action: "incident", idToken: idToken("ann"), ...p }).ok, true);
  assert.equal(post({ action: "incident", idToken: idToken("ann"), ...p, td: "Ben Bishop" }).ok, true);
  eq(rowsOf(sheets.Incidents).map((r) => r.TD), ["Ann Ash", "Ben Bishop"]);
  assert.equal(post({ action: "register", idToken: idToken("ann"), event: "classic", date: "2026-11-07", id: "44444444" }).ok, true);
  eq(rowsOf(sheets.Entries).map((r) => r["Added by"]), ["TD (Ann Ash)"]);

  eq(post({ action: "login", password: "sheet", device: "device-0000000000" }), { ok: true, changes: gs.changes(), maintenance: false });
  eq(post({ action: "whoami", password: "sheet", device: "device-0000000000" }), { td: null });
  assert.equal(post({ action: "incident", password: "sheet", ...p }).error, "Say what happened and who you are.");
  eq(post({ action: "login", password: "wrong", device: "device-0000000000" }), { error: "Wrong password.", login: true });
});

// Half-point byes asked for in advance. classic/2026-11-07 is a four-round Swiss; quad, arena, and open (a Swiss whose
// format and rounds aren't set) are other tournament dates; October 2099's club nights fall on the dates in NIGHTS, all
// still to come. Ann Ash, 66666666, and Ben Birch, 77777777, register online, their ages already checked.
const NIGHTS = ["2099-10-05", "2099-10-12", "2099-10-19", "2099-10-26"];

function byes(tabs = {}, store = "sheet") {
  const t = load({ Entries: [], ...tabs }, {}, store);
  const day = (event, date, label, fields) => ({ event, name: event, page: `/events/${event}/`, kind: "entry", label, first: date, last: date,
    closes: "2099-01-01T10:00:00-07:00", format: "swiss", rounds: "4", ...fields });
  const club = (kind, first, label) => ({ event: "monday-club-night-at-peak", name: "Monday Club Night", page: "/events/monday-club-night-at-peak/", kind, label, first,
    last: kind === "month" ? NIGHTS.at(-1) : first, closes: "2099-10-26T18:30:00-06:00", format: "swiss", rounds: "" });
  t.events = {
    "classic/2026-11-07": day("classic", "2026-11-07", "Saturday, November 7, 2026"),
    "quad/2026-11-14": day("quad", "2026-11-14", "Saturday, November 14, 2026", { format: "quad", rounds: "" }),
    "arena/2026-10-31": day("arena", "2026-10-31", "Saturday, October 31, 2026", { format: "arena", rounds: "" }),
    "open/2026-11-21": day("open", "2026-11-21", "Saturday, November 21, 2026", { format: "", rounds: "" }),
    ...Object.fromEntries(NIGHTS.map((d) => [`monday-club-night-at-peak/${d}`, club("night", d, d)])),
    "monday-club-night-at-peak/2099-10": club("month", NIGHTS[0], "all Mondays in October 2099"),
  };
  t.gs.clubEvents = () => t.events;
  const cache = t.gs.CacheService.getScriptCache();
  t.gs.CacheService.getScriptCache = () => ({ ...cache, remove: (k) => delete t.cache[k], removeAll: (keys) => keys.forEach((k) => delete t.cache[k]) });
  t.mail = [];
  t.gs.MailApp = { sendEmail: (m) => t.mail.push(m) };
  for (const id of ["66666666", "77777777"]) {
    t.props[`player:${id}`] = JSON.stringify({ Category: "Adult", "Checked on": new Date().toISOString().slice(0, 10) });
  }
  let n = 0;
  t.gs.Utilities.getUuid = () => `token${++n}`;
  // The patterns the messages name dates with. Each date is noon UTC, the same day in Denver.
  const words = { "EEEE, MMMM d": { weekday: "long", month: "long", day: "numeric" }, "MMMM d": { month: "long", day: "numeric" },
    MMMM: { month: "long" } };
  const plain = t.gs.Utilities.formatDate;
  t.gs.Utilities.formatDate = (d, tz, f) => (words[f] ? d.toLocaleDateString("en-US", { timeZone: "UTC", ...words[f] }) : plain(d, tz, f));
  t.register = (fields, td = false) => t.gs.register({ event: "classic", date: "2026-11-07", id: "66666666", last: "Ash",
    email: "ann@example.com", ...fields }, td);
  // As the Entries page sends it, without a sign-in, and as the desk does, by the entry's token.
  t.post = (fields) => t.gs.doPost({ parameter: { action: "byes", event: "classic", date: "2026-11-07", id: "66666666", last: "Ash",
    email: "ann@example.com", ...fields } });
  t.desk = (fields) => t.gs.doPost({ parameter: { action: "byes", password: "sheet", ...fields } });
  t.entryByes = () => rowsOf(t.sheets.Entries).map((r) => r.Byes);
  t.playerByes = () => t.rows("Players").map((r) => r.Byes);
  return t;
}

test("byes asked for when registering: one, online or on the desk, a month's by night, and none for a night, a quad, or an arena", () => {
  const { gs, sheets, mail, register, events } = byes();
  const refused = (fields, td) => register(fields, td).error;
  assert.equal(refused({ byes: "2, 4" }), "One half-point bye per player, as the event's page announces.");
  assert.match(byes().register({ byes: "2, 4" }, true).message, /Warning: One half-point bye per player/);
  // Without a page announcing them, only the first half's rounds offer byes (22C1).
  delete events["classic/2026-11-07"].page;
  assert.equal(refused({ byes: "3" }), "The event's page offers no half-point byes, so only the first half's rounds have them (22C1), and round 3 isn't one.");
  events["classic/2026-11-07"].page = "/events/classic/";
  assert.equal(refused({ byes: "5" }), "Not a round of this tournament.");
  assert.equal(refused({ byes: "two" }), "Not a round of this tournament.");
  assert.equal(refused({ event: "open", date: "2026-11-21", byes: "2" }), "The number of rounds isn't set yet; tell the TD.");
  assert.equal(refused({ event: "quad", date: "2026-11-14", byes: "2" }), "This tournament has no byes; a game a player misses is forfeited.");
  assert.equal(refused({ event: "arena", date: "2026-10-31", byes: "2" }), "An arena has no byes.");
  assert.equal(refused({ event: "monday-club-night-at-peak", date: "2099-10-12", byes: "2099-10-12" }),
    "A single night has no byes; register for the whole month to miss a night.");
  assert.equal(refused({ event: "monday-club-night-at-peak", date: "2099-10", byes: "2" }), "Not a night of this month.");
  eq(rowsOf(sheets.Entries), [], "nothing refused is saved");

  assert.equal(register({ byes: "3" }).message, "Ann Ash is registered for Saturday, November 7, 2026. Byes asked for: round 3."
    + " The TD will confirm the fee when you arrive. A confirmation is on its way to ann@example.com.");
  assert.ok(mail[0].body.split("\n\n").includes("Byes asked for: round 3."));
  assert.match(mail[0].body, /To change your entry, use .*\/entries\/\?event=classic\/2026-11-07 on the device you registered from/);
  assert.match(mail[0].body, /View balances and pay online: https:\/\/larimerchess\.org\/pay\/\?uscfid=66666666\n/);
  const desk = gs.register({ event: "classic", date: "2026-11-07", id: "77777777", category: "Adult", email: "ben@example.com", byes: "4, 4" }, true);
  assert.match(desk.message, /^Ben Birch is registered for Saturday, November 7, 2026\. Byes asked for: round 4\. /);
  assert.ok(mail[1].body.split("\n\n").includes("Byes asked for: round 4."));
  assert.match(mail[1].body, /To change your entry, reply to this email/);
  const month = register({ event: "monday-club-night-at-peak", date: "2099-10", byes: "2099-10-26" }, true);
  assert.match(month.message, /^Ann Ash is registered for all Mondays in October 2099\. Nights you'll miss: Monday, October 26\. /);
  assert.ok(mail[2].body.split("\n\n").includes("Nights you'll miss: Monday, October 26."));
  assert.match(mail[2].body, /To change your entry, reply to this email/);
  assert.doesNotMatch(mail[2].body, /\/entries\/\?event=/);
  assert.equal(gs.register({ event: "classic", date: "2026-11-07", id: "33333333", category: "Adult" }, true).ok, true, "byes are optional");
  eq(rowsOf(sheets.Entries).map((r) => [r.Date, r["US Chess ID"], r.Byes]), [["2026-11-07", "66666666", "3"], ["2026-11-07", "77777777", "4"],
    ["2099-10", "66666666", "2099-10-26"], ["2026-11-07", "33333333", ""]]);
  eq(gs.entries("classic/2026-11-07", false).map((e) => [e.id, e.byes]), [["33333333", undefined], ["66666666", ["3"]], ["77777777", ["4"]]]);
  eq(gs.entries("monday-club-night-at-peak/2099-10-19", false).map((e) => [e.for, e.byes]), [["Whole month", ["2099-10-26"]]]);
  assert.ok(!("byes" in gs.entries("classic/2026-11-07", true)[0]), "a list without byes has none to show");
});

test("only the desk can register a house player, with neither entry nor rating fees", () => {
  const t = byes();
  const fields = { action: "registerHouse", event: "classic", date: "2026-11-07", id: "66666666",
    category: "Under 18", email: "ann@example.com" };
  const refused = t.gs.doPost({ parameter: fields });
  assert.ok(refused.error);
  const arena = t.gs.doPost({ parameter: { ...fields, password: "sheet", event: "arena", date: "2026-10-31" } });
  assert.match(arena.error, /needs Swiss pairings/);
  const result = t.gs.doPost({ parameter: { ...fields, password: "sheet" } });
  assert.equal(result.settled, true);
  assert.match(t.mail[0].body, /No fee.*house player/);
  assert.doesNotMatch(t.mail[0].body, /pay online/);
  const key = "classic/2026-11-07";
  const [row] = rowsOf(t.sheets.Entries);
  eq([row.Amount, row["Rating fee"], row.Category], ["0", "0", "Under 18"]);
  assert.equal(t.gs.entries(key, true)[0].house, true);
  assert.equal(t.gs.entries(key, false)[0].house, undefined);
  assert.equal(t.gs.checkinDefaults(key, {})["66666666"].house, true);
  const online = byes();
  assert.equal(online.register({ house: "1", event: "monday-club-night-at-peak", date: NIGHTS[0] }).ok, true);
  assert.ok(Number(rowsOf(online.sheets.Entries)[0].Amount) > 0);
});

// A four-round Swiss under way. Ann and Ben registered online; Cal and Dee on the desk, without an email.
function classicRunning(store) {
  const key = "classic/2026-11-07";
  const t = byes({
    Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Email", "Status", "Added by", "Token", "Regular rating", "Byes"],
      ["", "classic", "2026-11-07", "66666666", "Ann Ash", "ann@example.com", "registered", "online", "t1", "1900", ""],
      ["", "classic", "2026-11-07", "77777777", "Ben Birch", "ben@example.com", "registered", "online", "t2", "1700", ""],
      ["", "classic", "2026-11-07", "33333333", "Cal", "", "registered", "TD", "t3", "1500", ""],
      ["", "classic", "2026-11-07", "44444444", "Dee", "", "registered", "TD", "t4", "1300", ""]],
    Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections", "TD", "Round dates"],
      [key, "classic", "Classic", "swiss", "4", "running", "2026-11-07 10:00", "white", "", "", "", "", ""]],
    Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round", "Section", "Byes"],
      [key, "1", "66666666", "Ann Ash", "1900", "", "", ""], [key, "2", "77777777", "Ben Birch", "1700", "", "", ""],
      [key, "3", "33333333", "Cal", "1500", "", "", ""], [key, "4", "44444444", "Dee", "1300", "", "", ""]],
    Rounds: [["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted", "Section", "Bye kind"]],
  }, store);
  t.pair = (number, post) => t.gs.saveRound({ event: "classic", date: "2026-11-07", number: String(number), post: post ? "yes" : "no",
    byes: "[]", games: JSON.stringify([{ board: 1, white: "66666666", black: "33333333" }, { board: 2, white: "44444444", black: "77777777" }]) });
  return t;
}

for (const store of STORES) {
  test(`remove a no-show after the last round even if their registration was already withdrawn (${store})`, () => {
    const event = "monday-club-night-at-peak", date = "2099-10", key = `${event}/${date}`, id = "22222222";
    const others = ["11111111", "33333333"];
    const sections = [{ name: "Open" }, { name: "Extra", extra: true, first: 3, last: 3, players: [...others, id] }];
    const { gs, rows, desk, db } = byes({
      Entries: [["Event", "Date", "US Chess ID", "Status", "Token"], [event, date, id, "withdrawn", "t1"]],
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Sections"],
        [key, event, "Club Night", "swiss", "3", "running", JSON.stringify(sections)]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Section", "Out from round"],
        [key, "1", others[0], "A", "Open", ""], [key, "2", id, "B", "Open", "3"], [key, "3", others[1], "C", "Open", ""],
        ["other/2099-10", "1", id, "B", "", ""]],
      Rounds: [["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted", "Section", "Bye kind"],
        ...["half", "half", "unplayed"].flatMap((kind, i) => [
          [key, i + 1, "1", ...others, "1-0", "", NIGHTS[i], "Open", ""],
          [key, i + 1, "", id, "", "", i < 2 ? "0.5" : "0", NIGHTS[i], "Open", kind]]),
        [key, "3", "", id, "", "", "0", NIGHTS[2], "Extra", "zero"],
        ["other/2099-10", "1", "1", id, others[0], "0-1", "", NIGHTS[0], "", ""]],
    }, store);
    const fields = { action: "removePlayer", event, date, id };
    assert.equal(gs.currentTournaments()[0].players.length, 3);
    const keep = rows("Rounds").filter(r => r.Black);
    assert.equal(desk(fields).ok, true);
    eq(rows("Rounds"), keep);
    eq(rows("Players").map(r => r.Key), [key, key, "other/2099-10"]);
    const shown = gs.currentTournaments()[0];
    eq(shown.players.map(p => p.id), others);
    eq(shown.sections[1].players, others);
    assert.ok(shown.rounds.every(r => !r.byes.length && !r.out.length));
    assert.ok(!JSON.stringify(shown).includes(id));
    if (store === "firebase") eq(JSON.parse(db.root.public.tournaments[`${event}:${date}`]), shown);
    assert.match(desk(fields).error, /Not a player/);
  });

  test(`removal withdraws only this tournament's entries and a stale desk cannot restore the player (${store})`, () => {
    const event = "monday-club-night-at-peak", date = "2099-10", key = `${event}/${date}`, id = "66666666";
    const t = byes({
      Entries: [["Event", "Date", "US Chess ID", "Name", "Status", "Token", "Paid"],
        [event, NIGHTS[0], id, "Ann", "registered", "t1", "5"], [event, NIGHTS[2], id, "Ann", "registered", "t2", ""],
        [event, "2099-11", id, "Ann", "registered", "t3", ""], ["other", date, id, "Ann", "registered", "t4", ""]],
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status"], [key, event, "Club Night", "swiss", "4", "running"]],
      Players: [["Key", "No.", "US Chess ID", "Name"], [key, "1", id, "Ann"]],
      Rounds: [],
    }, store);
    const { gs, desk, rows } = t;
    const fields = { event, date, id };
    gs.readEntries_();
    gs.readPayments_();
    if (store === "firebase") seedRegistration(t);
    assert.equal(desk({ ...fields, action: "removePlayer" }).ok, true);
    const entries = gs.readEntries_();
    eq(entries.rows.map(r => r[entries.col.Status]), ["withdrawn", "withdrawn", "registered", "registered"]);
    assert.equal(entries.rows[0][entries.col.Paid], "5");
    assert.equal(gs.syncPlayers(key).added, 0);
    eq(rows("Players"), []);
    assert.match(desk({ ...fields, action: "round", number: "1", byes: JSON.stringify([{ id, kind: "bye" }]) }).error, /roster/);
    assert.match(desk({ ...fields, action: "round", number: "1", games: JSON.stringify([{ white: id, black: "77777777" }]) }).error, /roster/);
    eq(rows("Rounds"), []);
  });

  test(`removing a no-show keeps the remaining round robin schedule and gives the export consecutive numbers (${store})`, () => {
    const key = "classic/2026-11-07", order = ["11111111", "22222222", "33333333", "44444444", "55555555"];
    const { gs, desk } = byes({
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Sections"],
        [key, "classic", "Classic", "swiss", "5", "running", JSON.stringify([{ name: "Open", format: "rr", order, last: 5 }])]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Section"],
        ...order.map((id, i) => [key, i + 1, id, `Player ${i}`, "Open"])],
      Rounds: [["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted", "Section", "Bye kind"],
        [key, "1", "1", order[1], order[4], "1-0", "", "posted", "Open", ""],
        [key, "1", "2", order[2], order[3], "0-1", "", "posted", "Open", ""],
        [key, "1", "", order[0], "", "", "0", "posted", "Open", "unplayed"]],
    }, store);
    const [before] = Pairing.sections(gs.tournament(key, true));
    assert.ok(desk({ action: "removePlayer", event: "classic", date: "2026-11-07", id: order[0] }).ok);
    const shown = gs.tournament(key, true);
    assert.ok(!JSON.stringify(shown).includes(order[0]));
    const [after] = Pairing.sections(shown);
    eq(after.players.map(p => p.number), [1, 2, 3, 4]);
    for (let n = 2; n <= 5; n++) {
      eq(Pairing.pairRoundRobin(after, n), Pairing.pairRoundRobin(before, n, { out: [order[0]] }), `round ${n}`);
    }
  });

  test(`arena removal clears the queue for the no-show alone and protects both players in a game (${store})`, () => {
    const key = "arena/2026-10-31", at = { event: "arena", date: "2026-10-31" };
    const ids = ["11111111", "22222222", "33333333"];
    const { gs, desk } = byes({
      Tournaments: [["Key", "Event", "Name", "Format", "Status"], [key, "arena", "Arena", "arena", "running"]],
      Players: [["Key", "No.", "US Chess ID", "Name"], ...ids.map((id, i) => [key, i + 1, id, `Player ${i}`])],
      Arena: [["Key", "Game", "White", "Black"], [key, "1", ids[1], ids[2]]],
    }, store);
    gs.setQueue(key, ids.map(id => ({ id, sections: [] })));
    for (const id of ids.slice(1)) assert.match(desk({ ...at, action: "removePlayer", id }).error, /game/);
    assert.ok(desk({ ...at, action: "removePlayer", id: ids[0] }).ok);
    eq(gs.tournament(key, true).queue.map(q => q.id), ids.slice(1));
  });

  test(`only a TD can remove a player and every pairing and rated event stays protected (${store})`, () => {
    const { gs, desk, pair, rows, handEdit, ratings, cache } = classicRunning(store);
    const fields = { event: "classic", date: "2026-11-07", action: "removePlayer", id: "66666666" };
    assert.ok(gs.doPost({ parameter: fields }).login);
    ratings["classic/2026-11-07"] = "202611070123";
    assert.match(desk(fields).error, /US Chess has rated/);
    delete ratings["classic/2026-11-07"];
    delete cache.rated;
    assert.equal(pair(1, false).ok, true);
    for (const result of ["", "1-0", "0F-1F"]) {
      handEdit("Rounds", 0, { Result: result, Posted: result ? "2026-11-07" : "", Section: "Extra" });
      for (const id of ["66666666", "33333333"]) assert.match(desk({ ...fields, id }).error, /game/);
    }
    assert.equal(rows("Players").length, 4);
    assert.equal(rows("Rounds").length, 2);
    assert.ok(rows("Entries").every(r => r.Status === "registered"));
  });

  test(`TD half-point byes excuse missed rounds, warn on exceptions, and preserve games (${store})`, () => {
    const { gs, rows, desk } = classicRunning(store);
    const key = "classic/2026-11-07";
    const p = { event: "classic", date: "2026-11-07", section: "" };
    const round = (n, post, byes = []) => gs.saveRound({ ...p, number: String(n), post,
      games: JSON.stringify([{ board: 1, white: "66666666", black: "33333333" }]), byes: JSON.stringify(byes) });
    assert.equal(desk({ token: "t2", byes: "2" }).ok, true);
    assert.equal(round(1, "yes", [{ id: "77777777", kind: "unplayed" }]).ok, true);
    assert.equal(round(3, "yes").ok, true);
    assert.equal(round(4, "yes").ok, true);
    const give = (number, id = "77777777") => gs.saveByeKind({ ...p, number: String(number), id, kind: "half" });
    for (const n of [1, 3, 4]) assert.equal(give(n).ok, true, `missed round ${n}`);
    eq(rows("Rounds").filter((r) => r.White === "77777777").map((r) => [r.Round, r["Bye kind"], r["Bye points"]]),
      [["1", "half", "0.5"], ["3", "half", "0.5"], ["4", "half", "0.5"]]);
    assert.equal(Pairing.standings(gs.tournament(key, true)).find((r) => r.id === "77777777").score, 1.5);
    for (const result of ["1-0", "0-1", "1/2-1/2"]) {
      assert.equal(gs.saveResult({ ...p, number: "1", board: "1", result }).ok, true);
      const before = rows("Rounds");
      for (const id of ["66666666", "33333333"]) assert.match(give(1, id).error, /has a game that round/);
      eq(rows("Rounds"), before, `${result} is preserved for both players`);
    }
    assert.equal(give(5).error, "That round isn't paired yet.");
    assert.equal(round(2, "no", [{ id: "77777777", kind: "unplayed" }]).ok, true);
    assert.match(give(2).warning, /already has or asked for a half-point bye/, "an unposted round warns about the usual limit");
  });

  test(`zero-point byes: any rounds not yet paired, the last too, never one that's also a half-point bye, kept apart and shown with them (${store})`, () => {
    const { gs, post, desk, pair, rows } = classicRunning(store);
    assert.equal(post({ byes: "2", zeroByes: "3, 4" }).message, "Ann Ash's byes: half-point, round 2; zero-point, rounds 3 and 4.");
    eq(rows("Players").map((r) => [r.Byes, r["Zero-point byes"]])[0], ["2", "3, 4"]);
    eq(gs.entries("classic/2026-11-07", false).find((e) => e.id === "66666666").zeroByes, ["3", "4"]);
    eq(gs.tournament("classic/2026-11-07", true).players[0].zeroByes, [3, 4]);
    assert.equal(post({ byes: "2", zeroByes: "2" }).error, "A round can be a half-point bye or a zero-point bye, not both.");
    assert.equal(post({ zeroByes: "5" }).error, "Not a round of this tournament.");
    assert.equal(post({ byes: "" }).message, "Ann Ash's byes: zero-point, rounds 3 and 4.", "a page that sends no zero-point byes leaves them");
    assert.equal(desk({ token: "t3", zeroByes: "1, 2, 3, 4" }).message, "Cal's byes: zero-point, rounds 1, 2, 3, and 4.", "as many as they like");
    pair(1, true);
    assert.equal(post({ zeroByes: "1" }).error, "Round 1 is already paired, so only the TD can change it.");
    assert.equal(desk({ token: "t3", zeroByes: "2, 3, 4" }).error, "Round 1 is already paired, so change it under Standings and byes, in Give a bye.");
    assert.equal(post({ zeroByes: "4" }).message, "Ann Ash's byes: zero-point, round 4.", "the last round, after round 1 (22C4 is for half-point byes)");
  });
}

test("zero-point byes asked for when registering, by night for a month, and none for a single night", () => {
  const { gs, sheets, register } = byes();
  assert.equal(register({ byes: "2", zeroByes: "4" }).ok, true);
  eq(rowsOf(sheets.Entries).map((r) => [r.Byes, r["Zero-point byes"]]), [["2", "4"]]);
  assert.equal(register({ event: "monday-club-night-at-peak", date: "2099-10", zeroByes: "2099-10-19, 2099-10-26" }).ok, true);
  assert.equal(register({ event: "monday-club-night-at-peak", date: "2099-10-12", id: "77777777", last: "Birch", zeroByes: "2099-10-12" }).error,
    "A single night has no byes; register for the whole month to miss a night.");
  eq(gs.entries("monday-club-night-at-peak/2099-10", false).map((e) => e.zeroByes), [["2099-10-19", "2099-10-26"]]);
});

for (const store of STORES) {
  test(`a player changes their byes on the Entries page by last name and email, in the entry and the running tournament, until the round is paired (${store})`, () => {
    const { gs, post, pair, entryByes, playerByes } = classicRunning(store);
    const ben = (fields) => post({ id: "77777777", last: "Birch", email: "ben@example.com", ...fields });
    assert.equal(post({ last: "Birch", byes: "3" }).error, "That last name doesn't match the US Chess ID.");
    assert.equal(post({ email: "ben@example.com", byes: "3" }).error, "That email doesn't match the registration.");
    assert.equal(post({ id: "33333333", last: "", email: "", byes: "3" }).error, "That email doesn't match the registration.",
      "an entry without an email can't be changed online");
    assert.equal(post({ date: "2026-11-14", byes: "3" }).error, "No registration matches.");
    assert.equal(post({ email: " ANN@example.com ", byes: "3" }).message, "Ann Ash's byes: round 3.");
    eq([entryByes(), playerByes()], [["3", "", "", ""], ["3", "", "", ""]]);
    eq(gs.entries("classic/2026-11-07", false).map((e) => e.byes || []), [["3"], [], [], []]);
    const shown = gs.tournament("classic/2026-11-07", false);
    eq(shown.players.map((p) => p.byes || []), [[3], [], [], []]);
    assert.ok(!("roundDates" in shown), "only a month has round dates");
    assert.equal(post({ byes: "2" }).message, "Ann Ash's byes: round 2.", "the new list replaces the old");
    eq([entryByes()[0], playerByes()[0]], ["2", "2"]);

    pair(1, true);
    pair(2, false);
    assert.equal(post({ byes: "" }).error, "Round 2 is already paired, so only the TD can change it.", "saved but not posted counts");
    assert.equal(ben({ byes: "1" }).error, "Round 1 is already paired, so only the TD can change it.");
    assert.equal(ben({ byes: "4" }).message, "Ben Birch's byes: round 4.");
    assert.equal(ben({ byes: "3" }).message, "Ben Birch's byes: round 3.");
    assert.equal(ben({ byes: "" }).message, "Ben Birch's byes: none.");
    pair(3, false);
    assert.equal(ben({ byes: "4" }).ok, true, "a draft of round 3 doesn't start it");
    assert.equal(ben({ byes: "" }).ok, true);
    pair(3, true);
    assert.match(ben({ byes: "4" }).error, /before the second-to-last round starts/);
    eq([entryByes(), playerByes()], [["2", "", "", ""], ["2", "", "", ""]]);
  });
}

for (const store of STORES) {
  test(`the TD changes an entry's byes by its token, with warnings for extra and late byes, but not a round paired, nor once rated (${store})`, () => {
    const { gs, post, desk, pair, playerByes, ratings, cache } = classicRunning(store);
    assert.equal(desk({ token: "t1", byes: "4" }).message, "Ann Ash's byes: round 4.");
    pair(1, true);
    assert.equal(desk({ token: "t3", byes: "4, 3, 3" }).warning, "One half-point bye per player, as the event's page announces.");
    assert.equal(desk({ token: "t3", byes: "3" }).message, "Cal's byes: round 3.");
    assert.equal(desk({ token: "t3", byes: "1, 3" }).error, "Round 1 is already paired, so change it under Standings and byes, in Give a bye.");
    assert.equal(desk({ token: "gone", byes: "3" }).error, "No registration matches.");
    // A half-point bye given at check-in counts toward the player's limit.
    const round = (number, byes) => gs.saveRound({ event: "classic", date: "2026-11-07", number: String(number), post: "yes",
      games: "[]", byes: JSON.stringify(byes) });
    assert.equal(round(2, [{ id: "33333333", points: 0.5, kind: "half" }]).message,
      "Round 2 is posted. Warning: Cal already has or asked for a half-point bye, in round 3, and the event allows one per player.");
    assert.equal(round(2, [{ id: "44444444", points: 0.5, kind: "half" }]).ok, true);
    assert.equal(desk({ token: "t4", byes: "3" }).warning, "There's a half-point bye in round 2 already, and the event allows one per player.");
    assert.equal(round(3, [{ id: "66666666", kind: "unplayed" }]).ok, true);
    const deskOverride = desk({ token: "t2", byes: "4" });
    assert.equal(deskOverride.ok, true);
    assert.match(deskOverride.warning, /after the second-to-last round started/);
    assert.match(post({ byes: "" }).error, /Only the TD can cancel/);
    assert.equal(desk({ token: "t1", byes: "" }).message, "Ann Ash's byes: none.");
    const lastBye = round(4, [{ id: "66666666", points: 0.5, kind: "half" }]);
    assert.equal(lastBye.ok, true);
    assert.match(lastBye.message, /Warning: Ann Ash didn't request a half-point bye before the second-to-last round started/);
    const saved = gs.tournament("classic/2026-11-07", true).rounds[3].byes;
    assert.ok(saved.some((b) => b.id === "66666666" && b.kind === "half" && b.points === 0.5));
    eq(playerByes(), ["", "4", "3", "3"]);
    ratings["classic/2026-11-07"] = "202611070123";
    delete cache.rated;
    assert.equal(desk({ token: "t3", byes: "3" }).error, "US Chess has rated this tournament, so its byes can't change.");
    assert.equal(desk({ token: "t3", event: "classic", date: "2026-11-07", byes: "3" }).error,
      "US Chess has rated this tournament, so it can't change on the desk.");
    assert.equal(post({ byes: "2, 3, 4" }).error, "US Chess has rated this tournament, so its byes can't change.");
    eq(playerByes(), ["", "4", "3", "3"]);
  });
}

for (const store of STORES) {
  test(`the last club night keeps its half-point bye until the second-to-last night starts (${store})`, () => {
    const event = "monday-club-night-at-peak", date = "2099-10", key = `${event}/${date}`;
    const { gs, post, register, rows, mail } = byes({
      Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Email", "Status", "Token", "Byes"],
        ["", event, date, "66666666", "Ann Ash", "ann@example.com", "registered", "t1", ""]],
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Round dates"],
        [key, event, "Monday Club Night", "swiss", "4", "running", JSON.stringify(NIGHTS)]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Byes"], [key, "1", "66666666", "Ann Ash", "1900", ""]],
    }, store);
    const publish = (number) => gs.saveRound({ event, date, number, post: "yes", games: "[]",
      byes: JSON.stringify([{ id: "66666666", kind: "unplayed" }]) });
    const finalNight = NIGHTS.at(-1);
    assert.equal(publish("2").ok, true);
    assert.equal(post({ event, date, byes: finalNight }).ok, true);
    assert.equal(post({ event, date, byes: "" }).ok, true);
    assert.equal(publish("3").ok, true);
    assert.match(post({ event, date, byes: finalNight }).error, /before the second-to-last round starts/);
    const late = register({ event, date, id: "77777777", last: "Birch", email: "ben@example.com", byes: finalNight });
    assert.equal(late.ok, true, JSON.stringify(late));
    const entry = rows("Entries").find((r) => r["US Chess ID"] === "77777777");
    eq([entry.Byes, entry["Zero-point byes"]], ["", finalNight]);
    assert.match(mail.at(-1).body, /recorded as a zero-point bye/);
  });

  test(`a month's byes are its nights, which its Round dates make rounds, leaving out a night added since Start (${store})`, () => {
    const key = "monday-club-night-at-peak/2099-10";
    const t = byes({
      Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Email", "Status", "Token", "Byes"],
        ["", "monday-club-night-at-peak", "2099-10", "66666666", "Ann Ash", "ann@example.com", "registered", "t1", ""]],
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Round dates"],
        [key, "monday-club-night-at-peak", "Monday Club Night", "swiss", "3", "running", JSON.stringify(NIGHTS.slice(0, 3))]],
      Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Byes"], [key, "1", "66666666", "Ann Ash", "1900", ""]],
    }, store);
    const post = (byes) => t.post({ event: "monday-club-night-at-peak", date: "2099-10", byes });
    assert.equal(post("2099-10-19").message, "Ann Ash's byes: October 19.");
    eq(t.playerByes(), ["3"]);
    assert.equal(post("2099-10-26, 2099-10-12").error, "One half-point bye per player, as the event's page announces.");
    assert.equal(t.desk({ token: "t1", byes: "2099-10-26, 2099-10-12" }).warning, "One half-point bye per player, as the event's page announces.",
      "on the desk too");
    assert.equal(t.desk({ token: "t1", byes: "2099-10-12" }).ok, true);
    eq([t.entryByes(), t.playerByes()], [["2099-10-12"], ["2"]]);
    assert.equal(post("2099-11-02").error, "Not a night of this month.");
    assert.equal(post("3").error, "Not a night of this month.");
    const shown = t.gs.tournament(key, false);
    eq([shown.roundDates, shown.players[0].byes], [NIGHTS.slice(0, 3), [2]]);
    eq(t.gs.entries("monday-club-night-at-peak/2099-10-19", false).map((e) => e.byes), [["2099-10-12"]]);
    // The TD gives the half-point bye she asked for in round 2.
    t.gs.saveRound({ event: "monday-club-night-at-peak", date: "2099-10", number: "2", post: "yes", games: "[]",
      byes: JSON.stringify([{ id: "66666666", points: 0.5, kind: "half" }]) });
    assert.equal(post("2099-10-26").error, "October 12 is already paired, so only the TD can change it.");
    t.gs.saveRound({ event: "monday-club-night-at-peak", date: "2099-10", number: "1", post: "yes", games: "[]",
      byes: JSON.stringify([{ id: "66666666", points: 0, kind: "unplayed" }]) });
    assert.equal(t.desk({ token: "t1", byes: `2099-10-12, ${NIGHTS.at(-1)}` }).warning, "One half-point bye per player, as the event's page announces.");
    // Switched to just one night, she plays no other, so asks for no byes on them.
    const switched = t.gs.doPost({ parameter: { action: "toNight", event: "monday-club-night-at-peak", date: "2099-10-19", id: "66666666",
      last: "Ash", email: "ann@example.com" } });
    assert.equal(switched.ok, true, JSON.stringify(switched));
    eq(t.playerByes(), [""]);
    assert.ok(!("byes" in t.gs.tournament(key, false).players[0]));
  });
}

for (const store of STORES) {
  test(`a late house player can fill in on selected nights or for the whole month (${store})`, () => {
    const t = byes({}, store);
    const event = "monday-club-night-at-peak";
    const date = "2099-10";
    const key = `${event}/${date}`;
    const enter = (id, when, house) => t.register({ event, date: when, id, category: "Adult", house }, true);
    assert.equal(enter("66666666", date).ok, true);
    assert.equal(enter("77777777", date).ok, true);
    assert.equal(t.gs.startTournament({ event, date, format: "swiss", rounds: "4", coin: "white" }).ok, true);
    assert.equal(t.gs.saveRound({ event, date, number: "1", post: "yes", byes: "[]",
      games: JSON.stringify([{ board: 1, white: "66666666", black: "77777777" }]) }).ok, true);

    assert.equal(enter("33333333", NIGHTS[3], "1").settled, true);
    assert.equal(enter("33333333", NIGHTS[2]).settled, false);
    assert.equal(enter("44444444", date, "1").settled, true);
    const player = (id) => t.gs.tournament(key, true).players.find((p) => p.id === id);
    const mixed = player("33333333");
    eq([mixed.nights, mixed.houseNights, mixed.house], [[3, 4], [4], undefined]);
    assert.equal(player("44444444").house, true);
    assert.ok(t.rows("Rounds").every((r) => r.White !== "33333333" && r.White !== "44444444"));

    assert.equal(enter("33333333", date).ok, true);
    const promoted = player("33333333");
    eq([promoted.nights, promoted.houseNights, promoted.house], [undefined, undefined, undefined]);
    assert.ok(t.gs.tournament(key, false).players.every((p) => !("house" in p) && !("houseNights" in p)));
  });

  test(`Start writes a month's Round dates and gives new players the byes they asked for as rounds, as sync does later, but not in a quad (${store})`, () => {
    const t = byes({
      Entries: [["Registered", "Event", "Date", "US Chess ID", "Name", "Email", "Status", "Token", "Regular rating", "Byes"],
        ["", "monday-club-night-at-peak", "2099-10", "66666666", "Ann Ash", "ann@example.com", "registered", "t1", "1900", "2099-10-19, 2099-10-26"],
        ["", "monday-club-night-at-peak", "2099-10-05", "77777777", "Ben Birch", "ben@example.com", "registered", "t2", "1700", ""],
        ["", "classic", "2026-11-07", "66666666", "Ann Ash", "ann@example.com", "registered", "t3", "1900", "2, 4"],
        ["", "open", "2026-11-21", "66666666", "Ann Ash", "ann@example.com", "registered", "t4", "1900", "2"]],
      Tournaments: [], Players: [], Rounds: [],
    }, store);
    const month = "monday-club-night-at-peak/2099-10";
    const start = (event, date, format) => t.gs.startTournament({ event, date, format, rounds: "4", coin: "white" });
    const players = (key) => t.rows("Players").filter((r) => r.Key === key).map((r) => [r.Name, r.Byes]);
    assert.equal(start("monday-club-night-at-peak", "2099-10", "swiss").ok, true);
    eq(t.rows("Tournaments").map((r) => [r.Key, r["Round dates"]]), [[month, JSON.stringify(NIGHTS)]]);
    eq(players(month), [["Ann Ash", "3, 4"], ["Ben Birch", ""]]);
    // A late entrant, added by hand with the nights out of order; Ann's change by hand isn't copied again.
    t.sheets.Entries.data.push(["", "monday-club-night-at-peak", "2099-10", "33333333", "Cal", "", "registered", "t5", "1500", "2099-10-26, 2099-10-05"]);
    t.handEdit("Entries", 0, { Byes: "2099-10-05" });
    t.gs.syncPlayers(month);
    eq(players(month), [["Ann Ash", "3, 4"], ["Ben Birch", ""], ["Cal", "1, 4"]]);
    eq(t.gs.tournament(month, true).players.map((p) => p.nights), [undefined, [1], undefined], "the desk gets the nights of one who entered night by night");
    // Ben, a player from the night he registered for, moves to the whole month with a bye.
    const ben = t.register({ event: "monday-club-night-at-peak", date: "2099-10", id: "77777777", last: "Birch", email: "ben@example.com",
      byes: "2099-10-26" });
    assert.equal(ben.ok, true, JSON.stringify(ben));
    eq(players(month), [["Ann Ash", "3, 4"], ["Ben Birch", "4"], ["Cal", "1, 4"]]);
    eq(t.gs.tournament(month, false).players.map((p) => p.byes || []), [[3, 4], [4], [1, 4]]);
    // Dee enters October 19 and 26 alone after the first night is posted: she plays only those, and has no late bye for it.
    t.gs.saveRound({ event: "monday-club-night-at-peak", date: "2099-10", number: "1", post: "yes", byes: "[]",
      games: JSON.stringify([{ board: 1, white: "66666666", black: "77777777" }]) });
    for (const night of ["2099-10-19", "2099-10-26"]) {
      const entry = t.register({ event: "monday-club-night-at-peak", date: night, id: "44444444" }, true);
      assert.equal(entry.ok, true, JSON.stringify(entry));
    }
    eq(t.rows("Rounds").filter((r) => r.White === "44444444"), [], "no late bye");
    eq(t.gs.tournament(month, true).players.map((p) => p.nights), [undefined, undefined, undefined, [3, 4]], "the month is every night");
    assert.ok(t.gs.tournament(month, false).players.every((p) => !("nights" in p)), "the public copy has no nights");
    assert.equal(start("classic", "2026-11-07", "swiss").ok, true);
    eq(players("classic/2026-11-07"), [["Ann Ash", "2, 4"]]);
    eq(t.rows("Tournaments").map((r) => r["Round dates"]), [JSON.stringify(NIGHTS), ""], "a tournament date has none");
    assert.equal(start("open", "2026-11-21", "quad").ok, true);
    eq(players("open/2026-11-21"), [["Ann Ash", ""]], "a quad's missing player forfeits by the table");
    assert.equal(t.register({ event: "open", date: "2026-11-21", id: "77777777", last: "Birch" }).ok, true);
    eq(players("open/2026-11-21"), [["Ann Ash", ""]], "late entrants do not change a started quad");
  });
}

test("an Entries tab and a month's tournament from before byes get their columns, and still register and list, with no rounds for its nights", () => {
  const month = "monday-club-night-at-peak/2099-10";
  const old = ["Registered", "Event", "Date", "US Chess ID", "Name", "Category", "Amount", "Paid", "Paid on", "Regular rating", "Quick rating",
    "Membership expires", "Email", "Status", "Added by", "Token", "Phone", "Paid by", "Rating fee", "Discount", "Discount note"];
  const t = byes({
    Entries: [old, ["2026-10-01 09:00", "monday-club-night-at-peak", "2099-10", "66666666", "Ann Ash", "Adult", "", "", "", "1900", "", "",
      "ann@example.com", "registered", "online", "t1"]],
    Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections", "TD"],
      [month, "monday-club-night-at-peak", "Monday Club Night", "swiss", "4", "running", "2099-10-05 18:30", "white", "", "", "", ""]],
    Players: [["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round", "Section", "Floor", "Prior games", "Prior sweep", "State"],
      [month, "1", "66666666", "Ann Ash", "1900", "", "", "", "", "", "CO"]],
  });
  eq(t.gs.entries("monday-club-night-at-peak/2099-10-05", false).map((e) => [e.name, "byes" in e]), [["Ann Ash", false]]);
  eq(heading(t.sheets.Entries).slice(-6), ["Discount note", "Byes", "Zero-point byes", "Payment reference", "Payment review", "House player"]);
  assert.equal(t.register({}).ok, true);
  assert.equal(t.register({ event: "open", date: "2026-11-21" }).ok, true);
  eq(rowsOf(t.sheets.Entries).map((r) => [r.Date, r.Email, r.Byes]), [["2099-10", "ann@example.com", ""], ["2026-11-07", "ann@example.com", ""],
    ["2026-11-21", "ann@example.com", ""]]);
  assert.equal(t.post({ event: "monday-club-night-at-peak", date: "2099-10", byes: "2099-10-19" }).message, "Ann Ash's byes: October 19.");
  eq([t.entryByes()[0], t.playerByes()], ["2099-10-19", [""]], "without Round dates, a night has no round");
  const shown = t.gs.tournament(month, false);
  eq(["roundDates" in shown, "byes" in shown.players[0]], [false, false]);
});

test("the desk's New tournament adds a Closed events row by heading, which the desk then lists, and refuses a name taken that day", () => {
  const { gs, sheets, cache } = load({ "Closed events": [["Fee", "Event", "Start", "Name"]] });
  const scriptCache = gs.CacheService.getScriptCache();
  gs.CacheService = { getScriptCache: () => ({ ...scriptCache, remove: (k) => { delete cache[k]; } }) };
  const formatDate = gs.Utilities.formatDate;
  gs.Utilities = { ...gs.Utilities, formatDate: (d, tz, f) => (f === "yyyy-MM-dd'T'HH:mm:ssXXX" ? "2026-10-16T18:05:00-06:00"
    : f === "yyyy-MM-dd" ? "2026-10-16" : formatDate(d, tz, f)) };
  const fetch = gs.UrlFetchApp.fetch;
  gs.UrlFetchApp = { ...gs.UrlFetchApp, fetch: (url, o) => (url.endsWith("/events.json")
    ? { getResponseCode: () => 200, getContentText: () => "[]" } : fetch(url, o)) };
  const made = gs.createEvent({ name: "Friday Blitz: Café Quad!", format: "quad", fee: "$10", location: "Alleycat Coffee House" });
  eq([made.ok, made.key], [true, "friday-blitz-cafe-quad/2026-10-16"]);
  eq(heading(sheets["Closed events"]), ["Fee", "Event", "Start", "Name", "Format", "Rounds", "Location"]);
  eq(rowsOf(sheets["Closed events"]), [{ Fee: "10", Event: "friday-blitz-cafe-quad", Start: "2026-10-16T18:05:00-06:00",
    Name: "Friday Blitz: Café Quad!", Format: "quad", Rounds: "", Location: "Alleycat Coffee House" }]);
  assert.equal(gs.clubEvents()[made.key].location, "Alleycat Coffee House");
  const listed = gs.choices().find((c) => c.key === made.key);
  eq([listed.name, listed.format, listed.closed], ["Friday Blitz: Café Quad!", "quad", true]);
  eq(gs.createEvent({ name: "friday blitz cafe quad", format: "swiss" }), { error: "That name is taken today; choose another." });
  assert.ok(gs.createEvent({ name: " !! ", format: "quad" }).error);
  assert.ok(gs.createEvent({ name: "Blitz", format: "blitz" }).error);
  assert.ok(gs.createEvent({ name: "Blitz", format: "arena", fee: "ten" }).error);
  assert.equal(sheets["Closed events"].data.length, 2);
});

test("the desk lists a past tournament, though the calendar has dropped it, until US Chess has rated it", () => {
  const { gs, ratings, cache } = load({
    "Closed events": [["Fee", "Event", "Start", "Name", "Format", "Rounds"],
      ["10", "alley-cat-quad-2", "2026-10-17T09:00:00-06:00", "Alley Cat Quad 2", "quad", ""],
      ["10", "never-started", "2026-10-17T09:00:00-06:00", "Never Started", "quad", ""]],
    Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Round dates"],
      ["alley-cat-quad-2/2026-10-17", "alley-cat-quad-2", "Alley Cat Quad 2, Saturday, October 17, 2026", "quad", "3", "running", ""],
      ["first-saturday-classic/2026-10-03", "first-saturday-classic", "First Saturday Classic, Saturday, October 3, 2026", "swiss", "4", "running", ""],
      ["monday-club-night-at-peak/2026-09", "monday-club-night-at-peak", "Monday Club Night at Peak, all Mondays in September 2026", "swiss", "4",
        "running", '["2026-09-07","2026-09-14","2026-09-21","2026-09-28"]']],
  });
  const formatDate = gs.Utilities.formatDate;
  gs.Utilities = { ...gs.Utilities, formatDate: (d, tz, f) => (f === "yyyy-MM-dd" ? "2026-10-18"
    : f === "EEEE, MMMM d, yyyy" ? d.toLocaleDateString("en-US", { timeZone: "America/Denver", dateStyle: "full" })
    : f === "EEEE" ? d.toLocaleDateString("en-US", { timeZone: "America/Denver", weekday: "long" })
    : f === "MMMM yyyy" ? d.toLocaleDateString("en-US", { timeZone: "America/Denver", month: "long", year: "numeric" }) : formatDate(d, tz, f)) };
  const fetch = gs.UrlFetchApp.fetch;
  gs.UrlFetchApp = { ...gs.UrlFetchApp, fetch: (url, o) => (url.endsWith("/events.json")
    ? { getResponseCode: () => 200, getContentText: () => "[]" } : fetch(url, o)) };
  const listed = () => gs.choices().map((c) => [c.key, c.name, c.label, c.kind]);
  eq(listed(), [
    ["monday-club-night-at-peak/2026-09", "Monday Club Night at Peak", "all Mondays in September 2026", "month"],
    ["first-saturday-classic/2026-10-03", "First Saturday Classic", "Saturday, October 3, 2026", "entry"],
    ["alley-cat-quad-2/2026-10-17", "Alley Cat Quad 2", "Saturday, October 17, 2026", "entry"]]);
  ratings["first-saturday-classic/2026-10-03"] = "202610030001";
  delete cache.rated;
  eq(listed().map(([key]) => key), ["monday-club-night-at-peak/2026-09", "alley-cat-quad-2/2026-10-17"]);
});

for (const store of STORES) {
  test(`the desk keeps October Mondays for payment follow-up after rating and archiving (${store})`, () => {
    const key = "monday-club-night-at-peak/2026-10";
    const { gs, ratings, cache, handEdit } = load({
      Entries: [["Event", "Date", "US Chess ID", "Name", "Status", "Amount", "Rating fee", "Token"],
        ["monday-club-night-at-peak", "2026-10", "11111111", "Ann", "registered", "17", "2", "t1"],
        ["monday-club-night-at-peak", "2026-10-26", "22222222", "Ben", "registered", "7.5", "0.5", "t2"]],
      Tournaments: [["Key", "Event", "Name", "Format", "Rounds", "Status", "Round dates"],
        [key, "monday-club-night-at-peak", "Monday Club Night at Peak", "swiss", "4", "running",
          '["2026-10-05","2026-10-12","2026-10-19","2026-10-26"]']],
    }, {}, store);
    const formatDate = gs.Utilities.formatDate;
    gs.Utilities.formatDate = (d, tz, f) => f === "yyyy-MM-dd" ? "2026-11-02"
      : f === "MMMM yyyy" ? d.toLocaleDateString("en-US", { timeZone: tz, month: "long", year: "numeric" })
      : f === "EEEE, MMMM d, yyyy" ? d.toLocaleDateString("en-US", { timeZone: tz, dateStyle: "full" })
      : formatDate(d, tz, f);
    const fetch = gs.UrlFetchApp.fetch;
    gs.UrlFetchApp.fetch = (url, options) => url.endsWith("/events.json")
      ? { getContentText: () => "[]" } : fetch(url, options);
    ratings[key] = "202610260001";
    const listed = () => gs.doPost({ parameter: { action: "choices", password: "sheet" } }).choices;
    assert.ok(listed().some((c) => c.key === key), "a rated month with unpaid registrations stays on the desk");
    assert.equal(gs.entries(key, true).find((e) => e.token === "t1").balance, "17");
    handEdit("Tournaments", 0, null);
    delete cache.clubEvents;
    assert.ok(listed().some((c) => c.key === key), "archiving the tournament keeps its registrations accessible");
    assert.ok(listed().some((c) => c.key === `${key}-26`), "a single-night registration is accessible too");
    assert.equal(gs.doPost({ parameter: { action: "paid", password: "sheet", token: "t1", amount: "5", by: "cash" } }).ok, true);
    assert.equal(gs.entries(key, true).find((e) => e.token === "t1").balance, "12");
    assert.ok(listed().some((c) => c.key === key), "a partial payment leaves the month accessible");
    assert.equal(gs.markPaid("t1", "12", "cash").ok, true);
    assert.equal(gs.entries(key, true).find((e) => e.token === "t1").balance, "0");
    assert.ok(listed().some((c) => c.key === key), "the TD can still review or correct a completed payment");
    eq(gs.allEntries(), [], "historical registrations don't return to the public upcoming list");
    assert.match(gs.doPost({ parameter: { action: "rounds", password: "sheet", event: "monday-club-night-at-peak",
      date: "2026-10", rounds: "5" } }).error, /US Chess has rated/);
  });
}

test("historical desk choices use the event's name and exclude withdrawn or moved registrations", () => {
  const { gs } = load({ Entries: [["Event", "Date", "Status"],
    ["monday-club-night-at-peak", "2026-10", "registered"],
    ["old-swiss", "2026-10-03", "registered"],
    ["withdrawn-event", "2026-10-04", "withdrawn"],
    ["moved-month", "2026-10", "moved to night"],
    ["moved-night", "2026-10-05", "moved to month"]] });
  gs.Utilities.formatDate = (d, tz, f) => f === "yyyy-MM-dd" ? "2026-11-02"
    : d.toLocaleDateString("en-US", { timeZone: tz, ...(f === "MMMM yyyy" ? { month: "long", year: "numeric" } : { dateStyle: "full" }) });
  gs.clubEvents = () => ({ "monday-club-night-at-peak/2026-11": { event: "monday-club-night-at-peak", name: "Monday Club Night at Peak",
    kind: "month", label: "all Mondays in November 2026", first: "2026-11-02", last: "2026-11-30" } });
  eq(gs.choices().map((c) => [c.key, c.name, c.label, c.kind]), [
    ["monday-club-night-at-peak/2026-10", "Monday Club Night at Peak", "October 2026 (whole month)", "month"],
    ["old-swiss/2026-10-03", "Old Swiss", "Saturday, October 3, 2026", "entry"],
    ["monday-club-night-at-peak/2026-11", "Monday Club Night at Peak", "all Mondays in November 2026", "month"]]);
});

test("New tournament makes the Closed events tab when it's missing", () => {
  const { gs, sheets } = load({});
  gs.clubEvents = () => ({});
  const made = gs.createEvent({ name: "Snow Day Swiss", format: "swiss", fee: "", location: "Peak Community Church" });
  assert.equal(made.ok, true);
  eq(heading(sheets["Closed events"]), ["Event", "Name", "Start", "Format", "Rounds", "Fee", "Location"]);
  eq(rowsOf(sheets["Closed events"]).map((r) => [r.Event, r.Format, r.Fee, r.Location]),
    [["snow-day-swiss", "swiss", "", "Peak Community Church"]]);
});

test("Peak accounting requires authorization and exposes only monthly amounts", () => {
  const { gs } = load({});
  const updated = "2026-12-11T14:23:00-07:00";
  let reads = 0;
  gs.SpreadsheetApp.getActiveSpreadsheet = () => ({
    getSheetByName: name => {
      assert.equal(name, "Peak summary");
      reads++;
      return { getDataRange: () => ({ getValues: () => [
        ["Updated", updated],
        ["Period", "Status", "Balance due Peak", "Available to remit", "Peak debt awaiting player payment",
          "Other or unverified Peak debt", "Paid to Peak", "Private note"],
        ["2026-11", "Review required", 256, 219, 36.5, 0.5, 10, "Private text"],
      ] }) };
    },
  });
  assert.equal(gs.doPost({ parameter: { action: "peakAccounting" } }).login, true);
  assert.equal(reads, 0);
  gs.signedInTd = (token, roles) => token === "finance" && roles.includes(token) ? { td: {} } : { error: "Not authorized" };
  assert.equal(gs.doPost({ parameter: { action: "peakAccounting", idToken: "visitor" } }).error, "Not authorized");
  assert.equal(reads, 0);
  eq(gs.doPost({ parameter: { action: "peakAccounting", idToken: "finance" } }), {
    ok: true, updated, months: [{ period: "2026-11", review: true, outstanding: 25600, remittable: 21900,
      awaiting: 3650, other: 50, paid: 1000 }],
  });
  assert.equal(reads, 1);
});

test("TD accounting combines unpaid entries by player without exposing addresses", () => {
  const { gs } = load({});
  const headings = ["Event", "Date", "Status", "Token", "US Chess ID", "Name", "Email",
    "Amount", "Paid", "Rating fee", "Discount", "Payment review"];
  const col = Object.fromEntries(headings.map((field, index) => [field, index]));
  gs.Utilities.formatDate = () => "2026-12-11";
  const entry = (token, date, email, amount, id = "11111111", name = "Player One") =>
    ["classic", date, "registered", token, id, name, email, amount, "", "1.50", "", ""];
  let reads = 0;
  gs.readEntries_ = () => {
    reads++;
    return { col, rows: [
      entry("first", "2026-10-17", "private@example.com", "16.50"),
      entry("second", "2026-11-21", "", "11.50"),
      entry("future", "2026-12-19", "private@example.com", "16.50"),
      entry("another", "2026-11-21", "", "3.50", "22222222", "Player Two"),
    ] };
  };
  gs.readPayments_ = () => ({ rows: [{ Token: "first", Received: "6.50", "Entry fee": "5.00", "Rating fee": "1.50" }] });
  gs.livePendingPayments = () => new Set(["second"]);
  assert.equal(gs.doPost({ parameter: { action: "outstandingPayments" } }).login, true);
  assert.equal(reads, 0);
  gs.signedInTd = (token, roles) => token === "td" && roles.includes("td") ? { td: {} } : { error: "Not authorized" };
  eq(gs.doPost({ parameter: { action: "outstandingPayments", idToken: "td" } }), {
    ok: true, players: [
      { name: "Player One", due: 2150, emailEntries: 1, missingEmail: 1, pending: 1, review: 0 },
      { name: "Player Two", due: 350, emailEntries: 0, missingEmail: 1, pending: 0, review: 0 },
    ],
  });
});

for (const store of STORES) {
  test(`any section's format changes until its first round is posted, a round robin drawing its numbers by lot and its rounds from its players (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    const key = "classic/2026-11-07";
    const location = "Peak Community Church, 500 Mathews St";
    gs.clubEvents = () => ({ [key]: { event: "classic", name: "Classic", label: "Saturday, November 7, 2026", kind: "entry", location } });
    let registered = [["11111111", "Ann", "1900"], ["22222222", "Ben", "1800"], ["33333333", "Cal", "1700"], ["44444444", "Dee", "1600"],
      ["55555555", "Eve", "1500"], ["66666666", "Fay", "1300"], ["77777777", "Gus", "1200"]].map(([id, name, rating]) => ({ id, name, rating, out: "" }));
    gs.entries = () => registered;
    const p = { event: "classic", date: "2026-11-07" };
    const open = ["11111111", "22222222", "33333333", "44444444", "55555555"];
    assert.equal(gs.startTournament({ ...p, format: "swiss", rounds: "4", coin: "white",
      sections: '[{"name":"Open","format":"rr"},{"name":"Under 1400","under":1400}]' }).ok, true);
    assert.equal(rows("Tournaments")[0].Location, location);
    const defs = () => JSON.parse(rows("Tournaments")[0].Sections);
    eq([...defs()[0].order].sort(), open, "the Open's players, in an order drawn by lot");
    eq(defs().map((d) => [d.name, d.format ?? "swiss", d.last]), [["Open", "rr", 5], ["Under 1400", "swiss", 4]]);
    assert.equal(rows("Tournaments")[0].Rounds, "5");
    const t = gs.tournament(key, true);
    eq(Pairing.sections(t).map((s) => [s.format, s.size]), [["rr", 5], ["swiss", null]]);
    // A new entrant before round 1 is drawn into the round robin, which plays one more round.
    registered = [...registered, { id: "88888888", name: "Hal", rating: "1450", out: "" }];
    gs.syncPlayers(key);
    eq([defs()[0].order.length, defs()[0].last, rows("Tournaments")[0].Rounds], [6, 5, "5"]);
    // Twice round, and the Under 1400 a round robin too.
    const names = (formats) => JSON.stringify(defs().map((d, i) => ({ from: d.name, name: d.name, format: formats[i] })));
    assert.equal(gs.setSectionNames({ ...p, sections: names(["drr", "rr"]) }).message,
      "Sections: Open (a double round robin), Under 1400 (a round robin).");
    eq(defs().map((d) => [d.format, d.order.length, d.last]), [["drr", 6, 10], ["rr", 2, 1]]);
    assert.equal(rows("Tournaments")[0].Rounds, "10");
    // Once a section has posted a round, it keeps its format, and its table has no room for anyone else.
    const order = defs()[0].order;
    gs.saveRound({ ...p, number: "1", post: "yes", byes: "[]", games: JSON.stringify([
      { board: 1, white: order[0], black: order[5], section: "Open", result: "" }, { board: 1, white: "66666666", black: "77777777", section: "Under 1400", result: "" }]) });
    assert.equal(gs.setSectionNames({ ...p, sections: names(["swiss", "rr"]) }).error, "Open has a posted round, so it stays a double round robin.");
    assert.match(gs.setSection({ ...p, id: "66666666", section: "Open" }).error, /has begun, so its table has no place for another player/);
    assert.match(gs.setRounds({ ...p, section: "Open", rounds: "4" }).error, /plays everyone/);
    // No byes in a round robin: its table pairs everyone.
    assert.equal(gs.saveRound({ ...p, number: "2", post: "no", games: "[]",
      byes: JSON.stringify([{ id: "66666666", kind: "half", points: 0.5, section: "Under 1400" }]) }).message,
      "Round 2 is saved, not posted. Warning: A round robin has no half-point byes; make the round unplayed.");
  });
}

for (const store of STORES) {
  test(`a quad can become a Swiss, and an extra games section a round robin, which takes no one once it begins (${store})`, () => {
    const { gs, rows } = load({ Tournaments: [], Players: [], Rounds: [] }, {}, store);
    gs.clubEvents = () => ({ "quad/2026-11-14": { event: "quad", name: "Quad", label: "Saturday", kind: "entry" } });
    gs.entries = () => [...Array(8)].map((_, i) => ({ id: `9000001${i}`, name: `Q${i}`, rating: String(2000 - i * 50), out: "" }));
    const p = { event: "quad", date: "2026-11-14" };
    gs.startTournament({ ...p, format: "quad" });
    const defs = () => JSON.parse(rows("Tournaments")[0].Sections);
    const quadOrder = Pairing.sections(gs.tournament("quad/2026-11-14", true))[0].players.map((x) => x.id);
    assert.equal(gs.setSectionNames({ ...p, sections: '[{"from":"Quad 1","name":"Quad 1"},{"from":"Quad 2","name":"Quad 2","format":"swiss"}]' }).ok, true);
    eq(defs().map((d) => [d.name, d.format ?? "", d.last]), [["Quad 1", "", 3], ["Quad 2", "swiss", 3]]);
    eq(defs()[0].order, quadOrder, "Quad 1 keeps the numbers drawn when the quads were made");
    eq(Pairing.sections(gs.tournament("quad/2026-11-14", true)).map((s) => s.format), ["rr", "swiss"]);
    assert.equal(gs.setRounds({ ...p, section: "Quad 2", rounds: "4" }).ok, true);
    assert.equal(gs.addExtraSection({ ...p, name: "Extra games", format: "rr", players: '["90000010","90000014","90000015"]' }).message,
      "Extra games: 3 players, a round robin of 3 rounds from round 1.");
    const extra = defs().find((d) => d.extra);
    eq([extra.format, [...extra.order].sort(), extra.first, extra.last], ["rr", ["90000010", "90000014", "90000015"], 1, 3]);
    assert.equal(gs.addExtraPlayer({ ...p, section: "Extra games", id: "90000016" }).ok, true);
    eq([defs().find((d) => d.extra).order.length, defs().find((d) => d.extra).last], [4, 3]);
    gs.saveRound({ ...p, number: "1", post: "no", byes: "[]", games: JSON.stringify([{ board: 1, white: "90000010", black: "90000014", section: "Extra games" }]) });
    assert.match(gs.addExtraPlayer({ ...p, section: "Extra games", id: "90000017" }).error, /has begun/);
  });
}

test("the desk's messages: Voice's texts, voicemail, and missed calls from Gmail, newest first, with the caller's contact", () => {
  const { gs } = load({ Contacts: [["Name", "Email", "Phone", "Other phones"], ["Cora", "", "970-555-0103", ""], ["Dan", "", "", "(970) 555-0104, 303-555-0000"]] });
  const encoded = (text) => Buffer.from(text).toString("base64url");
  const mail = (id, at, subject, from, body) => ({ id, internalDate: String(Date.parse(at)),
    payload: { mimeType: "multipart/alternative", headers: [{ name: "Subject", value: subject }, { name: "From", value: from }],
      parts: [{ mimeType: "text/html", body: { data: encoded("<p>html</p>") } }, { mimeType: "text/plain", body: { data: encoded(body) } }] } });
  const mails = {
    m1: mail("m1", "2026-10-18T15:00:00Z", "New text message from Cora", "\"Cora (SMS)\" <19702867339.19705550103.abc@txt.voice.google.com>",
      "Running late, save me a board\r\n<https://voice.google.com/>\r\nTo respond to this text message, reply to this email or visit Google Voice.\r\nYOUR ACCOUNT HELP CENTER"),
    m2: mail("m2", "2026-10-19T09:30:00Z", "New voicemail from (970) 555-0104 at 3:30 AM", "Google Voice <voice-noreply@google.com>",
      "Hi, is there a tournament Saturday?\r\nPlay message\r\nhttps://voice.google.com/u/0/voicemail"),
    m3: mail("m3", "2026-10-17T20:00:00Z", "New missed call from (720) 555-0199", "Google Voice <voice-noreply@google.com>", "YOUR ACCOUNT"),
    m4: mail("m4", "2026-10-16T20:00:00Z", "Your Google Voice number is about to expire", "Google Voice <voice-noreply@google.com>", "Use it"),
  };
  const asked = [];
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
  const gmail = (url, options) => {
    asked.push([url, options.headers.Authorization]);
    const id = url.match(/messages\/(\w+)\?format=full$/);
    return id ? reply(200, mails[id[1]]) : reply(200, { messages: Object.keys(mails).map((m) => ({ id: m })) });
  };
  gs.UrlFetchApp = { fetch: gmail, fetchAll: (requests) => requests.map((r) => gmail(r.url, r)) };
  const { messages } = gs.voiceMessages();
  eq(messages.map(({ id, kind, phone, from, name, text }) => [id, kind, phone, from, name, text]), [
    ["m2", "Voicemail", "9705550104", "(970) 555-0104", "Dan", "Hi, is there a tournament Saturday?"],
    ["m1", "Text", "9705550103", "(970) 555-0103", "Cora", "Running late, save me a board"],
    ["m3", "Missed call", "7205550199", "(720) 555-0199", "", ""]]);
  assert.equal(messages[0].at, "2026-10-19T09:30:00.000Z");
  assert.ok(decodeURIComponent(asked[0][0]).includes("q=from:(txt.voice.google.com OR voice-noreply@google.com)"), asked[0][0]);
  assert.ok(asked.every(([, auth]) => auth === "Bearer president-token"));
  gs.UrlFetchApp = { fetch: () => reply(403, { error: { message: "Insufficient Permission" } }) };
  const realError = console.error;
  console.error = () => {};
  assert.match(gs.voiceMessages().error, /Gmail didn't answer/);
  console.error = realError;
});
