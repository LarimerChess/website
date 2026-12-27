import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const script = readFileSync(new URL("../scripts/registration.gs", import.meta.url), "utf8");
const player = "12345678";
const admin = "finance@example.test";
const contact = "player@example.test";

function fixture() {
  const ctx = vm.createContext({ console, Date });
  vm.runInContext(script, ctx);
  const properties = new Map([["PAYMENT_ASSISTANCE_ADMINS", admin]]);
  let state = {};
  let unavailable = false;
  let today = "2026-04-01";
  let instant;
  let sequence = 0;
  let locked = false;
  let publications = 0;
  const records = [];
  const book = { rows: [] };
  const pending = new Set();
  const readPending = ctx.assistancePending_;
  const col = Object.fromEntries(vm.runInContext("HEADER", ctx).map((heading, index) => [heading, index]));
  const rows = () => records.map(record => Object.keys(col).map(heading => record[heading] ?? ""));
  ctx.readEntries_ = () => ({ col, rows: rows(), sheet: {} });
  ctx.readPayments_ = () => book;
  ctx.assistancePending_ = () => pending;
  ctx.PropertiesService = { getScriptProperties: () => ({
    getProperty: key => properties.get(key),
    setProperty: (key, value) => properties.set(key, value),
  }) };
  ctx.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [instant || today + "T18:00:00Z"])); }
  };
  ctx.Utilities = {
    getUuid: () => "uuid-" + ++sequence,
    formatDate: (date, timeZone) => new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date),
  };
  ctx.firebaseUrl = () => "https://database.example.test";
  ctx.firebase_ = (method, path, body) => {
    if (unavailable) throw new Error("offline");
    if (path === "registrationData/paymentAssistanceAdmins") return null;
    const [, , ...parts] = path.split("/");
    if (method === "get") return structuredClone(parts.reduce((node, key) => node?.[key], state));
    assert.equal(method, "patch");
    assert.equal(locked, true, "private writes hold the same lock as payment mutations");
    const next = structuredClone(state);
    for (const [relative, value] of Object.entries(body)) {
      const keys = relative.split("/");
      const parent = keys.slice(0, -1).reduce((node, key) => node[key] ??= {}, next);
      if (value === null) delete parent[keys.at(-1)];
      else parent[keys.at(-1)] = structuredClone(value);
    }
    state = next;
  };
  ctx.firebaseUser = idToken => ({
    email: idToken === "td" ? "td@example.test" : admin, emailVerified: idToken !== "unverified",
  });
  ctx.tdList = () => [{ emails: [admin], role: "finance" }, { emails: ["td@example.test"], role: "td" }];
  ctx.LockService = { getScriptLock: () => ({
    waitLock() { assert.equal(locked, false); locked = true; },
    releaseLock() { assert.equal(locked, true); locked = false; },
  }) };
  ctx.invalidateAssistancePaymentViews_ = () => { publications++; };
  ctx.clearEntriesCache = () => {};
  const add = (token, overrides = {}) => {
    const record = { Token: token, "US Chess ID": player, Name: "Test Player", Event: "classic",
      Date: "2026-01-30", Amount: "20", "Rating fee": "0", Status: "registered", ...overrides };
    records.push(record);
    return record;
  };
  const action = (action, fields = {}) => ctx.assistanceAction_({ action, idToken: "verified", id: player, ...fields });
  const grant = (fields = {}) => action("assistanceGrant", { email: contact, ...fields });
  return { ctx, properties, add, book, pending, readPending, action, grant, state: () => state, publications: () => publications,
    setToday: value => { today = value; }, setInstant: value => { instant = value; }, outage: () => { unavailable = true; } };
}

test("only verified designated finance accounts can access assistance", () => {
  const f = fixture();
  f.properties.set("PAYMENT_ASSISTANCE_ADMINS", admin + ",td@example.test");
  assert.equal(f.action("assistanceAccess").ok, true);
  for (const idToken of ["td", "unverified", ""]) {
    assert.ok(f.action("assistanceTotals", { idToken }).error);
  }
  f.properties.delete("PAYMENT_ASSISTANCE_ADMINS");
  assert.ok(f.action("assistanceAccess").error);
  assert.deepEqual(f.state(), {});
});

test("a private administrator list overrides legacy properties and still requires finance access", () => {
  const f = fixture();
  let admins = ["td@example.test"];
  f.ctx.firebase_ = (method, path) => {
    assert.equal(method, "get");
    assert.equal(path, "registrationData/paymentAssistanceAdmins");
    return admins;
  };
  assert.ok(f.action("assistanceAccess").error);
  assert.ok(f.action("assistanceAccess", { idToken: "td" }).error);
  admins = [admin];
  f.properties.clear();
  assert.equal(f.action("assistanceAccess").ok, true);
  assert.ok(f.action("assistanceAccess", { idToken: "unverified" }).error);
  admins = { admin: true };
  assert.ok(f.action("assistanceAccess").error);
});

test("grant protects active unsettled entries, trusted contact and future registrations", () => {
  const f = fixture();
  f.add("unpaid", { Email: "untrusted@example.test" });
  f.add("settled", { Amount: "0", Date: "2026-01-31" });
  f.add("withdrawn", { Status: "withdrawn" });
  f.add("other", { "US Chess ID": "87654321" });
  const preview = f.action("assistancePreview");
  assert.equal(preview.entries.length, 1);
  assert.equal(preview.entries[0].protected, false);
  assert.equal(preview.totals.eligible, 2000);
  assert.deepEqual(f.state(), {});
  assert.ok(f.grant({ email: "" }).error);
  const granted = f.grant();
  assert.equal(granted.granted, true);
  assert.equal(granted.email, contact);
  assert.equal(granted.entries[0].protected, true);
  assert.equal(f.state().entries.unpaid.contact, contact);
  assert.equal(f.properties.get("PAYMENT_ASSISTANCE_INITIALIZED"), "1");
  assert.equal(f.publications(), 1);
  f.grant();
  assert.equal(f.publications(), 1);
  assert.equal(Object.values(f.state().audit).filter(item => item.action === "grant").length, 1);
  const updated = f.action("assistanceContact", { email: "corrected@example.test" });
  assert.equal(updated.email, "corrected@example.test");
  assert.equal(f.state().entries.unpaid.contact, "corrected@example.test");
  assert.equal(f.publications(), 1);

  const { ctx } = f;
  ctx.clubEvents = () => ({ "classic/2026-08-01": { first: "2026-08-01", label: "August 1", name: "Classic" },
    "classic/2026-08-02": { first: "2026-08-02", label: "August 2", name: "Classic" } });
  ctx.lookup = () => ({ firstName: "Test", lastName: "Player", expirationDate: "2027-01-01", ratings: [] });
  ctx.barred = () => false;
  ctx.price = () => 20;
  ctx.ratingFee = () => 0;
  ctx.prices = () => ({ fees: { card: { percent: 2.9, fixed: 0.3 } } });
  ctx.noteContact = () => {};
  ctx.syncRegisteredPlayer = () => {};
  ctx.appendText = (_sheet, _col, row) => f.add(row.Token, row);
  const register = date => ctx.register({ event: "classic", date, id: player, category: "Adult" }, true);
  const protectedResult = register("2026-08-01");
  assert.equal(protectedResult.settled, true);
  assert.match(protectedResult.message, /Nothing more is due/);
  assert.equal(f.action("assistanceRemove").granted, false);
  assert.equal(ctx.assistanceContact_(player), "corrected@example.test");
  assert.equal(Object.keys(f.state().entries).length, 2);
  assert.equal(register("2026-08-02").settled, false);
  assert.equal(Object.keys(f.state().entries).length, 2);
  assert.equal(f.publications(), 2);
});

test("monthly and dated grace periods follow calendar boundaries and renewals do not reset them", () => {
  const f = fixture();
  f.add("eligible", { Date: "2026-01" });
  f.add("next-day", { Date: "2026-02-01" });
  f.add("review", { "Payment review": "dispute" });
  f.add("pending");
  f.add("ordinary", { "US Chess ID": "87654321" });
  f.grant();
  f.pending.add("pending");
  for (const receipt of ["first", "second"]) {
    f.book.rows.push({ "No.": receipt, Token: "eligible", Type: "payment", Received: "5", "Entry fee": "5" });
  }
  const ledger = structuredClone(f.book.rows);
  f.setToday("2026-03-31");
  assert.equal(f.ctx.forgivePaymentAssistance().forgiven, 0);
  f.setToday("2026-04-01");
  assert.equal(f.ctx.forgivePaymentAssistance().forgiven, 1000);
  assert.equal(f.ctx.forgivePaymentAssistance().forgiven, 0);
  assert.equal(f.state().entries.eligible.forgivenCents, 1000);
  assert.equal(f.ctx.assistanceBalance_("eligible", 1000), 0);
  assert.equal(f.state().entries["next-day"].forgivenAt, undefined);
  assert.equal(f.state().entries.pending.forgivenAt, undefined);
  assert.equal(f.state().entries.review.forgivenAt, undefined);
  assert.equal(f.state().entries.ordinary, undefined);
  assert.deepEqual(f.book.rows, ledger);
  assert.equal(f.action("assistanceTotals").totals.received, 1000);
  assert.equal(f.action("assistanceTotals").totals.held, 4000);
  assert.equal(f.ctx.assistanceEligibleOn_("2024-02", 1), "2024-03-01");
  assert.equal(f.ctx.assistanceEligibleOn_("2026-02-30", 60), "");
  assert.equal(f.ctx.assistanceEligibleOn_("2026-11-01", 60), "2026-12-31");
});

test("manual forgiveness holds pending entries and preserves refunds and one audit record", () => {
  const f = fixture();
  f.add("entry", { Date: "2026-06-01" });
  f.book.rows.push({ "No.": "1", Token: "entry", Type: "payment", Received: "5", "Entry fee": "5" },
    { "No.": "2", Token: "entry", Type: "refund", Received: "-2", "Entry fee": "-2" });
  f.grant();
  f.pending.add("entry");
  assert.ok(f.action("assistanceForgive", { token: "entry" }).error);
  f.pending.delete("entry");
  const settled = f.action("assistanceForgive", { token: "entry" });
  assert.equal(settled.entries[0].balance, 0);
  assert.equal(settled.totals.received, 300);
  assert.equal(settled.totals.forgiven, 1500);
  assert.equal(f.action("assistanceForgive", { token: "entry" }).ok, true);
  assert.equal(Object.values(f.state().audit).filter(item => item.action === "forgive").length, 1);
  assert.equal(f.book.rows.length, 2);
  f.outage();
  f.properties.delete("PAYMENT_ASSISTANCE_ADMINS");
  assert.throws(() => f.ctx.assistanceProtectedTokens_(), /offline/);
});

test("a hosted checkout holds forgiveness until payment import or verified unpaid expiry", () => {
  const { ctx, book, properties, readPending } = fixture();
  const headers = vm.runInContext("STRIPE_BASKET_HEADERS", ctx);
  const col = Object.fromEntries(headers.map((heading, index) => [heading, index]));
  const basket = { Reference: "checkout", Mode: "true", Session: "cs_live_123",
    Allocations: JSON.stringify([{ token: "entry", amount: 500 }]),
    "Checkout request": JSON.stringify({ created: Date.now() - 90000000 }) };
  ctx.stripeBaskets_ = () => ({ col, rows: [headers.map(heading => basket[heading] || "")] });
  ctx.livePendingPayments = () => new Set();
  properties.set("LCCC_STRIPE_SECRET_KEY", "rk_live_fixture");
  let response = { id: "cs_live_123", client_reference_id: "checkout", livemode: true,
    status: "complete", payment_status: "paid" };
  ctx.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(response) }) };
  assert.equal(readPending(book).has("entry"), true);
  response = { ...response, status: "expired", payment_status: "unpaid", client_reference_id: "different" };
  assert.equal(readPending(book).has("entry"), true);
  response.client_reference_id = "checkout";
  assert.equal(readPending(book).has("entry"), false);
  response.status = "complete";
  book.rows.push({ Token: "entry", Type: "payment", "Stripe session": "cs_live_123", Received: "5" });
  assert.equal(readPending(book).has("entry"), false);
});

test("restricted totals list active grants and use Mountain date for monthly and annual forgiveness", () => {
  const f = fixture();
  f.setInstant("2026-12-31T21:00:00Z");
  f.add("old", { Date: "2026-11-01" });
  f.add("recent", { Date: "2026-11-02" });
  f.add("upcoming", { Date: "2027-01-01" });
  f.grant();
  f.setInstant("2027-01-01T02:00:00Z");
  assert.equal(f.action("assistanceForgive", { token: "old" }).ok, true);
  f.setInstant("2027-01-02T02:00:00Z");
  assert.equal(f.action("assistanceForgive", { token: "recent" }).ok, true);
  const report = f.action("assistanceTotals");
  assert.equal(report.totals.forgiven, 4000);
  assert.equal(report.forgiven.year, 2000);
  assert.equal(report.forgiven.month, 2000);
  assert.deepEqual(JSON.parse(JSON.stringify(report.players)), [{
    id: player, name: "Test Player", grantedAt: "2026-12-31T21:00:00.000Z",
    balance: 2000, nextForgiveness: "2027-03-02",
  }]);
  f.action("assistanceRemove");
  const removed = f.action("assistanceTotals");
  assert.equal(removed.players.length, 0);
  assert.equal(removed.totals.forgiven, 4000);
  assert.equal(removed.forgiven.year, 2000);
});
