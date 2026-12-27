/**
 * Online registration for club events: the Apps Script behind the Register form on each
 * club event's page (register.js) and the TD desk (td/). It lives in the registration
 * Sheet's Extensions → Apps Script; this file is its source. See README.md, The registration script.
 *
 * What players register for, by key "<page name>/<date>":
 *   a tournament date (2026-11-07), a club night (2026-10-12), or a club night's whole month (2026-10).
 *
 * GET  ?entries=<key>     the public entry list, as JSON
 * GET  ?entries=all       every upcoming tournament date's and club night's list, for /entries/, which also
 *                         keeps a copy in the database's public/entries
 * GET  ?tournaments=current  the tournaments in progress, with posted pairings and results, for /pairings/
 * GET  ?withdraw=<token>  a page with a button that withdraws one entry
 * POST event, date, id, last, email, phone and byes (both optional; and the trap field website)
 *                         registers a player, notes them in the Contacts tab, then emails the amount due and a withdraw link
 * POST action=toNight, event, date, id, last, email
 *                         switches a player's unpaid whole month to the one night on date
 * POST action=byes, event, date, id, last, email, byes
 *                         replaces the half-point byes a player has asked for
 * POST action=report, event, date, number, board, section, id, result
 *                         a player's report of their game's result, which the TD confirms on the desk
 * POST action=arenaAvailable, event, date, id, sections
 *                         an arena player's sections to play in, a JSON list of names, [] to take a break
 * POST action=arenaChallenge, event, date, id, opponent, section, pact
 *                         starts the player's game against a player available in the section; in a Blood Pact
 *                         section, pact says who halves their clock: me or opponent
 * POST action=arenaReport, event, date, id, game, result
 *                         the player's report of an arena game's result, which counts until the TD confirms or corrects it
 * POST action=..., idToken=...  the TD desk: login, whoami, refresh, choices, createEvent, history, people, search, contacts, contactSave, contactDelete, messages,
 *                               register, entries, remove, paid, refund, discount, toNight, byes, ledger,
 *                               incident, incidents, and for running tournaments: tournament, start,
 *                               sync, sections, sectionNames, section, extraSection, extraPlayer, dropSection, timeControl, round, result, results, byeKind,
 *                               out, removePlayer, rounds, restart, and for arenas:
 *                               arenaJoin, arenaLeave, arenaPair, arenaResult, arenaPact, arenaCancel, arenaSections
 *
 * A TD signs in to the desk with Firebase Authentication (Google, or a link by email), and the
 * desk sends the account's ID token. Only verified addresses in the registration Sheet's TDs tab (Email,
 * Name, US Chess ID, Role) whose Role is td, or blank, may use the desk. A request without a token is
 * checked against the TD password instead, until every desk signs in this way.
 *
 * The Incidents tab logs TD actions under the Safe Play policy, §8. Expelled or removed from
 * the venue takes a player off that date's entries, so they aren't paired again; barred keeps
 * them from registering for any club event until the date in Until, or until the row is
 * deleted. Those three email the President, who needs a written account within two days.
 *
 * Deploy as a web app that executes as the club account, with access for anyone; its manifest,
 * with the permissions it needs, is appsscript.json. Script
 * properties (Project Settings → Script properties): FIREBASE_API_KEY, the Firebase web app's public API
 * key, which checks the desk's sign-ins; TD_PASSWORD, for a desk that sends no token; and
 * TOURNAMENT_SHEET_ID, the "Tournaments in progress" spreadsheet that running tournaments
 * keep their players, pairings, and results in until US Chess has rated them and the archive
 * Action clears them; FIREBASE_URL, when set, the Firebase Realtime Database that keeps them
 * instead, with a public copy of each tournament and the desks' change stamps, which the pages
 * listen to; and
 * USCHESS_API_KEY, the club's US Chess API key, which tells whether a player is under 18 or
 * 65 or older on the event's date. Fees for each come from the website's prices.json: the entry
 * fee, plus its round fee for each rated round (an arena, a flat rating fee), plus the card fee
 * when paid by card. Players pay when they arrive, all at once or in parts: a payment short of what's
 * due leaves the rest owed, for the TD to collect with another payment.
 *
 * A player who registers for a club night's whole month after registering for some of its nights
 * moves to the month: those nights' rows get the status "moved to month", and what was paid for
 * them, less any card fee, is credited to the month, up to its fee. The other way, a whole month
 * becomes one of its nights: the month's row gets "moved to night", and all it holds, less any
 * card fee, is credited to the night; what that leaves over the night's fee is for the TD to refund.
 *
 * A player in a Swiss can ask in advance for half-point byes (22C), when registering or later on the Entries
 * page, and the TD can set them on the desk. The Byes column holds a tournament date's rounds, "2, 4", or a
 * month's nights, "2026-10-19, 2026-10-26"; the running tournament's Players row holds them as rounds. Quads
 * and arenas take none, and a round already paired changes only under the desk's Byes and unplayed rounds.
 * A player has one, as each event's page announces. Players can change a last-round half-point bye until the
 * second-to-last round is posted. The TD can make exceptions. All the rules the script holds
 * byes to are in the comment above HALF_BYE_LIMIT. A player who won't come, or would rather not have the half
 * point, can instead ask for zero-point byes, in the Zero-point byes columns: any round not yet paired, as many
 * as they like.
 *
 * The club turns no one away: a TD can give a discount, which lowers what an entry owes (the
 * Discount column, with its reason and TD in Discount note), and refund what was paid, less any
 * card fee, which the processor keeps.
 *
 * The Payments tab is the ledger, and rows are only ever added to it: each payment, each
 * correction (marking a player unpaid adds one that cancels their payments, named in Reverses),
 * and each credit (a pair: out of a night, into its month). Each row splits what changed hands
 * into the entry fee (Peak's facility donation), the rating fee (US Chess and the club's
 * margin), and the card fee (the processor's), from the fees as they stood when the row was
 * added, so a later price change never rewrites it. A payment covers the rating fee first. What a
 * player pays over the fee, the TD can make a donation to the club: the payment's Donation, kept out of
 * the entry fee and never refunded, and credited to the player by their name and US Chess ID on the row.
 * A donation apart from any entry, from a contact or anonymous, is a row of its own (giveDonation).
 *
 * Invitational club events (calendar metadata access=invitational) and events in the registration
 * Sheet's "Closed events" tab (Event, Name, Start, Format, Rounds, Fee) take registrations only from the TD
 * desk; their entries and pairings are public like any other event's. The tab can also hold an
 * event that isn't on the calendar, as the desk's New tournament adds (createEvent), and gives a calendar
 * event its format and fee.
 */

const SITE = "https://larimerchess.org";
const MEMBERS = "https://ratings-api.uschess.org/api/v1/members";
const MEMBERS_KEYED = "https://ratings-api.uschess.org/api/v2/members";
const TZ = "America/Denver";
// Dollars as a TD types them: 5, 5.5, 5.50, or .50.
const DOLLARS = /^(\d+(\.\d\d?)?|\.\d\d?)$/;
const HEADER = ["Registered", "Event", "Date", "US Chess ID", "Name", "Category", "Amount", "Paid", "Paid on", "Regular rating",
  "Quick rating", "Membership expires", "Email", "Status", "Added by", "Token", "Phone", "Paid by", "Rating fee",
  "Discount", "Discount note", "Byes", "Zero-point byes", "Payment reference", "Payment review", "House player"];
const MOVED = "moved to month";
const TO_NIGHT = "moved to night";
const PAYMENT_HEADER = ["No.", "Recorded", "Token", "Event", "Date", "US Chess ID", "Name", "Type", "Method", "Received",
  "Entry fee", "Rating fee", "Card fee", "Reverses", "Note", "Donation", "Stripe session", "Stripe intent"];
const METHODS = ["cash", "check", "card", "other"];
const CATEGORIES = ["Adult", "Senior (65+)", "Under 18"];
const INCIDENT_HEADER = ["Logged", "Event", "Date", "US Chess ID", "Name", "Action", "Round", "Reason", "TD", "Until"];
const ACTIONS = ["Warning", "Time penalty", "Game loss", "Expelled from the tournament", "Removed from the venue",
  "Barred from club events"];
const OUT_FOR_THE_DATE = ["Expelled from the tournament", "Removed from the venue"];
const ARENA_RESULTS = ["1-0", "0-1", "1/2-1/2", "1F-0F", "0F-1F", "0F-0F"];
// Tabs and headings the script adds to the tournament spreadsheet when they're missing.
const TOURNAMENT_HEADERS = {
  Tournaments: ["Key", "Event", "Name", "Format", "Rounds", "Status", "Started", "Coin", "Finished", "Cutoff", "Sections", "TD",
    "Round dates", "Time control", "Location"],
  Players: ["Key", "No.", "US Chess ID", "Name", "Rating", "Out from round", "Section", "Floor", "Prior games", "Prior sweep", "State",
    "Byes", "Zero-point byes"],
  Rounds: ["Key", "Round", "Board", "White", "Black", "Result", "Bye points", "Posted", "Section", "Bye kind", "White report",
    "Black report"],
  Arena: ["Key", "Game", "White", "Black", "White pact", "Black pact", "Result", "Started", "Ended", "Section", "White report",
    "Black report"],
};
// TD desk actions that change a tournament, refused once US Chess has rated it.
const TOURNAMENT_WRITES = ["sync", "sections", "sectionNames", "section", "extraSection", "extraPlayer", "dropSection", "timeControl", "round", "sectionRound", "result", "results", "byeKind", "out", "rounds", "restart", "byes",
  "removePlayer", "arenaJoin", "arenaLeave", "arenaPair", "arenaResult", "arenaPact", "arenaCancel", "arenaSections"];
const POSTS_PER_MINUTE = 20;
// Wrong TD passwords allowed in an hour, counted from the first, from all devices that haven't
// signed in before.
const FAILED_LOGINS = 5;
const IDENTITY_LOOKUP = "https://identitytoolkit.googleapis.com/v1/accounts:lookup";
const TD_HEADINGS = ["Email", "Name", "US Chess ID", "Role"];
// Roles in the TDs tab that may use the desk; a blank Role is "td".
const DESK_ROLES = ["td"];

/**
 * The club contact, from the Sheet's Contacts tab (the club's contact list), with the player's US
 * Chess ID, or else whose first and last names match the player's; null if none or several.
 * A nickname in parentheses, as in "Anthony (Tony) Whitt", matches as a first name too. Only the
 * TD desk reads contacts.
 */
let contactRows = null;

// Headings the desk's Contacts section needs; the tab's others are its own, and the desk shows them all.
const CONTACT_HEADINGS = ["Name", "Email", "Phone", "US Chess ID", "ID"];

// Google Voice emails the club number's texts, voicemail, and missed calls to the club's Gmail account,
// which forwards them to the president's inbox; the desk's Messages section reads them there.
// The Gmail advanced service in appsscript.json is there only because adding it turns the Gmail API on
// in the script's own Cloud project, which the Cloud console can't open. The script calls the API itself,
// so it can fetch every message at once.
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const VOICE_SEARCH = "from:(txt.voice.google.com OR voice-noreply@google.com) newer_than:90d";
const VOICE_KINDS = { "text message": "Text", "group message": "Text", voicemail: "Voicemail", "missed call": "Missed call" };
const MESSAGES_SHOWN = 50;

const phoneDigits = (text) => String(text || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

// Running tournaments. A tournament's key is a registration key: a tournament date, or a club
// night's month, whose Mondays are one Swiss with a round a night. Its players are the
// registered entrants when it starts, and later ones added with sync. The TD desk pairs each
// round with pairing.js and posts it here; results are entered board by board. An arena has no
// rounds: its games (Arena tab) start when a player challenges one available (queues()) from the
// Pairings page, or when the desk pairs the players waiting with arena.js, and they're public as
// soon as they start; see the comment above runningArena.
//
// A Swiss may have sections, such as Open and Under 1400, each paired and ranked on its own (28A,
// 29). Tournaments' Sections cell holds them as JSON, [{"name":"Open"},{"name":"Under 1400",
// "under":1400}], and each Players and Rounds row names its section; boards are numbered within
// each. Quads are sections Quad 1, Quad 2, and so on. A tournament started before sections has
// none of these, and runs as one section, or as quads by number, as it always did.
//
// Each section, an extra games one too, has a format until its first round is posted: a Swiss, a
// round robin (30), or a double round robin (30F), as pairing.js's header describes; a round robin
// draws its order by lot (30A) and plays as many rounds as its players need (fitSections).

// The database (FIREBASE_URL) keeps the tables' rows at /tables/{tab}/{row ID}, read once and then kept
// here, and the arena queues at /queues. Its keys can't hold . $ # [ ] /, so a tournament key's slash
// is a colon in a node name, and headings such as No. are stored percent-encoded.
let firebaseBase = null;
let databaseCopy = null;
let databaseQueues = null;
let rowsAdded = 0;

const nodeOf = (key) => key.replace(/\//g, ":");
const keyOf = (node) => node.replace(/:/g, "/");

const lastRound = (defs) => defs.reduce((m, s) => Math.max(m, Number(s.last) || 0), 0);

const ROUND_ROBINS = ["rr", "drr"];
const FORMAT_NAMES = { swiss: "a Swiss", rr: "a round robin", drr: "a double round robin" };

/** Whether a section has a posted round or a result, after which its players and format stay. */
const sectionStarted = (def, rounds) => rounds.some((r) => r.Section === def.name && (r.Posted || r.Result));

/** Saves a round's pairings and byes; posted makes them public. Replaces the round if it was saved before. */
const FORFEITS = ["1F-0F", "0F-1F", "0F-0F"];
// A round without a game: a full-point bye, a half-point bye, a zero-point bye asked for in
// advance, or unplayed (such as a no-show), with the points each scores. pairing.js has the same.
const BYE_KINDS = { bye: 1, half: 0.5, zero: 0, unplayed: 0 };

// Advance byes by the rule book. The TD can excuse any missed posted round in saveByeKind.
// Half-point byes (22C): in a Swiss only, one per player as
// each event's page announces, in the rounds that offer them (offersHalfBye), and in the last round only
// when asked for before the second-to-last round starts, as the page announces. Full-point byes (28L): one
// in a section's round, never a second for a player (28L3), and none in a round robin or an extra games section
// (28M4). Which player gets the full point by the scores (28L2, 28L4) is the TD's choice (29E7), which the desk
// notes from pairing.js before saving.
const HALF_BYE_LIMIT = 1;
const halfRow = (r) => !r.Black && (r["Bye kind"] ? r["Bye kind"] === "half" : Number(r["Bye points"]) === BYE_KINDS.half);
const fullRow = (r) => !r.Black && (r["Bye kind"] ? r["Bye kind"] === "bye" : Number(r["Bye points"]) === BYE_KINDS.bye);
const extraNames = (info) => sectionsOf(info).filter((d) => d.extra).map((d) => d.name);

const REPORTS = { "1-0": "1–0", "0-1": "0–1", "1/2-1/2": "½–½" };

// Arenas. Every write rereads the tabs under the lock, so two desks can't put a player in two games.
// An arena's sections are its time controls, [{ name, timeControl, rated }] in Tournaments' Sections, rated
// false for one whose games US Chess won't rate, and each game's is in the Arena tab's Section; an arena
// without any plays as one section, "". Its queue (queues()) holds the players available for a game,
// [{ id, since, sections }], sections the names they play in, every one when empty. A player stays in the
// queue through a game, busy until it has a result or a report, and since is reset when it ends. Players
// challenge from the Pairings page (arenaByPlayer), checked as arena.js's challenge checks them, and the desk
// pairs the players waiting with arena.js's pair.

const stamp = (pattern) => Utilities.formatDate(new Date(), TZ, pattern || "yyyy-MM-dd HH:mm:ss");
const ARENA_REPORTS = ["1-0", "0-1", "1/2-1/2"];

const arenaInProgress = (g) => !g.result && !(g.reports && (ARENA_REPORTS.includes(g.reports.white) || ARENA_REPORTS.includes(g.reports.black)));
const arenaBusy = (arena) => new Set(arena.games.filter(arenaInProgress).flatMap((g) => [g.white, g.black]));
const byGame = (games) => [...games].sort((a, b) => a.game - b.game);

const inSections = (entry, name) => !(entry.sections && entry.sections.length) || entry.sections.includes(name || "");

const nextGame = (arena, key) => arena.rows.filter((r) => r.Key === key).reduce((m, r) => Math.max(m, Number(r.Game) || 0), 0) + 1;

// The public pages' copies of the entry lists and tournaments last six hours, the longest Apps Script
// keeps anything: every change the script makes clears them, so they're only ever stale after an edit
// made in the Sheet by hand, which the TD desk's Refresh clears.
const PUBLIC_CACHE = 21600;

// The TD desk asks for these every few seconds and reloads whatever has a new stamp, so a change made
// on another desk or on the website shows without a reload. A stamp the cache has dropped reads as
// "", which costs the desks one reload.
const CHANGE_SCOPES = ["entries", "tournaments", "contacts"];

const REGISTRATION_TABLES = {
  Entries: "entries", Payments: "payments", "Stripe checkout baskets": "baskets", "Stripe card quotes": "quotes",
  "Stripe test payments": "testPayments", "Stripe review": "review", "Stripe test review": "testReview",
};
const REGISTRATION_TABLE_PATH = "registrationData/tables";
const REGISTRATION_STORAGE = "REGISTRATION_STORAGE";
const PAYMENT_LOOKUP_PATH = "registrationData/paymentLookup";
const PAYMENT_LOOKUP_VERSION = "PAYMENT_LOOKUP_VERSION";
const PAYMENT_VIEW_STATE = "registrationData/paymentViewState";
const PAYMENT_ASSISTANCE_PATH = "registrationData/paymentAssistance";
const PAYMENT_ASSISTANCE_INITIALIZED = "PAYMENT_ASSISTANCE_INITIALIZED";
const ASSISTANCE_ACTIONS = ["assistanceAccess", "assistanceSearch", "assistancePreview", "assistanceGrant",
  "assistanceRemove", "assistanceContact", "assistanceTotals", "assistanceForgive"];
let paymentViewDirty_ = false;
let paymentReadTables_ = null;

const STRIPE_BASKET_HEADERS = ["Reference", "Mode", "Amount", "Allocations", "Session", "URL", "Checkout request", "Returned paid"];

const STRIPE_CARD_HEADERS = ["Reference", "Mode", "Subtotal", "Card fee", "Amount", "Allocations", "Token", "Funding", "Cover", "Created", "Intent", "Request", "State"];

const FINANCE_FUNDS = ["filing", "general", "marketing", "equipment"];

function active(status) {
  return status !== "withdrawn" && status !== MOVED && status !== TO_NIGHT;
}

/** Players rows for entrants who play in an extra games section only, numbered after the others (28B). */
function addEntrants(key, entrants, section) {
  if (!entrants.length) return;
  const t = table("Players");
  let number = t.rows.filter((r) => r.Key === key).reduce((m, r) => Math.max(m, Number(r["No."]) || 0), 0);
  const records = priorRecords(entrants.map((e) => e.id));
  addRows(t, entrants.map((e) => ({ Key: key, "No.": String(++number), "US Chess ID": e.id, Name: e.name, Rating: e.rating || "",
    "Out from round": "", Section: section, Byes: "", "Zero-point byes": "", ...records[e.id] })));
}

/** Adds p.id, a player or a registered entrant who isn't one yet, to the extra games section p.section
 *  from its next round to be paired; a round already paired, even if not posted, goes on without them. */
function addExtraPlayer(p) {
  const key = `${p.event}/${p.date}`;
  const id = String(p.id || "");
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    const line = t.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    const defs = sectionsOf(line);
    const def = defs.find((s) => s.extra && s.name === p.section);
    if (!def) return { error: "No such extra games section." };
    if ((def.players || []).includes(id)) return { error: `That player is in ${def.name} already.` };
    const paired = table("Rounds").rows.filter((r) => r.Key === key && r.Section === def.name).reduce((m, r) => Math.max(m, Number(r.Round)), 0);
    const from = Math.max(paired + 1, Number(def.first) || 1);
    if (from > Number(def.last)) return { error: `${def.name} has paired all its rounds; give it more first.` };
    const row = table("Players").rows.find((r) => r.Key === key && r["US Chess ID"] === id);
    const entrant = row ? null : newEntrants(key, [id])[0];
    if (!row && !entrant) return { error: "Not a player or a registered entrant of this tournament." };
    if (row && row["Out from round"]) return { error: `${row.Name} has withdrawn.` };
    if (ROUND_ROBINS.includes(formatOf(line, def)) && paired) return { error: `${def.name} is ${FORMAT_NAMES[formatOf(line, def)]} that has begun, so its table has no place for another player.` };
    if (entrant) addEntrants(key, [entrant], def.name);
    def.players = [...(def.players || []), id];
    saveSections(t, key, line, defs);
    clearTournamentCache(key);
    return { ok: true, message: `${row ? row.Name : entrant.name} plays in ${def.name} from round ${from}.` };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Adds an extra rated games section (28M4) to a Swiss or quads, of p.format, a Swiss unless it names another: p.players, a JSON
 * list of its players' IDs, play p.rounds rounds in it (a round robin, the rounds its players need) from the next round, apart from their own section's standings and alongside any
 * rounds it has left, and the rating report has it as a section of its own. The other sections keep the
 * rounds they had, as their last. A registered entrant who isn't a player yet plays in it only.
 */
function addExtraSection(p) {
  const key = `${p.event}/${p.date}`;
  const name = String(p.name || "").trim().replace(/\s+/g, " ");
  const rounds = String(p.rounds || "").trim();
  let ids;
  try {
    ids = JSON.parse(p.players || "[]");
  } catch (err) {
    ids = null;
  }
  // US Chess's rating report keeps 30 characters of a section's name.
  if (!name || name.length > 30) return { error: "Name the section, in up to 30 characters." };
  const format = FORMAT_NAMES[p.format] ? p.format : "swiss";
  if (format === "swiss" && !/^[1-9]\d?$/.test(rounds)) return { error: "Rounds is a number from 1 to 99." };
  if (!Array.isArray(ids)) return { error: "Choose the section's players." };
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    const line = t.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    if (!["swiss", "quad"].includes(line.Format)) return { error: "Only a Swiss or quads can add an extra games section." };
    const defs = sectionsOf(line);
    if (!defs.length) return { error: "This tournament started before sections, so it can't add one." };
    if (defs.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { error: `There's already a section named ${name}.` };
    const have = new Set(table("Players").rows.filter((r) => r.Key === key).map((r) => r["US Chess ID"]));
    const wanted = [...new Set(ids.map(String))];
    const entrants = newEntrants(key, wanted.filter((id) => !have.has(id)));
    const players = wanted.filter((id) => have.has(id) || entrants.some((e) => e.id === id));
    if (players.length < 2) return { error: "Choose at least two of the tournament's players." };
    addEntrants(key, entrants, name);
    const paired = table("Rounds").rows.filter((r) => r.Key === key).reduce((m, r) => Math.max(m, Number(r.Round)), 0);
    const planned = Math.max(Number(line.Rounds) || 0, paired);
    for (const s of defs) if (!s.last) s.last = planned;
    const first = paired + 1;
    const def = { name, extra: true, first, last: first + (Number(rounds) || 1) - 1, players };
    if (format !== "swiss") Object.assign(def, { format, order: byLot(players.slice()) });
    defs.push(def);
    saveSections(t, key, line, defs);
    clearTournamentCache(key);
    const count = def.last - first + 1;
    const length = `${count} ${count === 1 ? "round" : "rounds"}`;
    return { ok: true, message: `${name}: ${players.length} players, ${format === "swiss" ? length : `${FORMAT_NAMES[format]} of ${length}`} from round ${first}.` };
  } finally {
    lock.releaseLock();
  }
}

/** Adds a ledger row; amounts are in cents. */
function addPayment_(book, token, party, fields) {
  const row = { "No.": String(book.rows.length + 1), Recorded: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"), Token: token,
    Event: party.Event, Date: party.Date, "US Chess ID": party["US Chess ID"], Name: party.Name, Method: "", Reverses: "", Note: "" };
  for (const [h, v] of Object.entries(fields)) row[h] = typeof v === "number" ? money(v / 100) : v;
  for (const h of ["Received", "Entry fee", "Rating fee", "Card fee", "Donation"]) if (row[h] === undefined) row[h] = "0";
  appendText(book.sheet, book.col, row);
  book.rows.push(row);
  const financial = financeDeskEntry(row);
  if (financial && firebaseUrl()) {
    try { firebase_("put","public/finance/desk-"+row["No."],financial); }
    catch { console.warn("Finance copy pending historical sync for payment row " + row["No."]); }
  }
}

/** Adds rows, objects by heading; headings the tab lacks are left out. */
function addRows(t, list) {
  if (t.sheet) {
    for (const fields of list) appendText(t.sheet, t.col, fields);
    return;
  }
  if (!list.length) return;
  const added = Object.fromEntries(list.map((fields) => [newRowId(),
    Object.fromEntries(Object.keys(t.col).map((h) => [h, fields[h] === undefined ? "" : String(fields[h])]))]));
  firebase_("PATCH", `tables/${t.name}`, Object.fromEntries(Object.entries(added).map(([id, r]) => [id, encodeFields(r)])));
  const stored = databaseTables();
  stored[t.name] = { ...stored[t.name], ...added };
}

/**
 * Adult, Senior (65+), or Under 18 on the date, from US Chess's age filters, which need the
 * API key; US Chess doesn't give out birth dates. A member with no birth date on file counts
 * as an adult. "" when it can't be told.
 *
 * The script keeps each answer with the day it was checked (knownPlayer), and US Chess is asked again
 * only after a year, or three months for a player under 18, so a birthday in between can leave
 * a player in the old category until then.
 */
function ageCategory(id, date) {
  const saved = knownPlayer(id);
  const daysAgo = (days) => Utilities.formatDate(new Date(Date.now() - days * 86400000), TZ, "yyyy-MM-dd");
  if (saved.Category && saved["Checked on"] > daysAgo(saved.Category === "Under 18" ? 91 : 365)) return saved.Category;

  const key = PropertiesService.getScriptProperties().getProperty("USCHESS_API_KEY");
  if (!key) return "";
  const matches = (filter) => {
    const response = UrlFetchApp.fetch(`${MEMBERS_KEYED}?Fuzzy=${id}&${filter}&AgeDate=${date}`,
      { headers: { "X-Api-Key": key }, muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) throw new Error("US Chess age check: " + response.getResponseCode());
    return (JSON.parse(response.getContentText()).items || []).some((m) => m.id === id);
  };
  let category;
  try {
    category = matches("MaxAge=17") ? "Under 18" : matches("MinAge=65") ? "Senior (65+)" : "Adult";
  } catch (err) {
    console.error(err);
    return "";
  }
  rememberPlayer(id, { Category: category, "Checked on": Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"), "For the date": date });
  return category;
}

/** The public lists for every tournament date and club night still to come, in date order. */
function allEntries() {
  const cache = CacheService.getScriptCache();
  const cacheKey = allEntriesKey();
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const read = { ...readEntries_(), logged: readIncidents().rows, placed: sectionsByKey() };
  read.paymentStatus = entryPaymentStatus(read);
  const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  const list = Object.entries(clubEvents())
    .filter(([, e]) => e.kind !== "month" && e.first >= today)
    .sort(([, a], [, b]) => a.closes.localeCompare(b.closes))
    .map(([key, e]) => ({ key, name: e.name, label: e.label, page: e.page, closed: Boolean(e.closed), start: e.closes,
      entries: entries(key, false, read) }));
  if (cacheKey === allEntriesKey()) {
    cachePut(cacheKey, JSON.stringify(list));
    publishEntries(list);
  }
  return list;
}

/** The Entries page's list: by day, since a day's events drop off it at midnight, and by the events
 *  themselves, so one added to or moved on the calendar shows without waiting for the copy to expire. */
function allEntriesKey() {
  const events = JSON.stringify(Object.entries(clubEvents()).map(([key, e]) => [key, e.label, e.closes, e.closed]));
  let hash = 0;
  for (let i = 0; i < events.length; i++) hash = (hash * 31 + events.charCodeAt(i)) | 0;
  return entriesKey(`all:paid-status-v4:${Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd")}:${(hash >>> 0).toString(36)}`);
}

/** Splits a payment, in cents: the card fee is what paying by card added to the base, the
 *  largest amount whose card total fits in what was received; of the base, the rating fee
 *  still unpaid comes first, and the rest is entry fee. */
function allocate(received, method, ratingDue, ratingPaid, card) {
  let base = received;
  if (method === "card") {
    base = Math.max(0, Math.floor((received - card.fixed * 100) / (1 + card.percent / 100)));
    while (Math.round(cardTotal((base + 1) / 100, card) * 100) <= received) base++;
  }
  const rating = ratingDue === null ? 0 : Math.min(base, Math.max(0, ratingDue - ratingPaid));
  return { "Entry fee": base - rating, "Rating fee": rating, "Card fee": received - base };
}

function andList(items) {
  return items.length > 2 ? `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}` : items.join(" and ");
}

/** Adds a row as plain text, so the Sheet doesn't turn dates and IDs into numbers. */
function appendText(sheet, col, row) {
  const values = new Array(Object.keys(col).length).fill("");
  for (const [h, i] of Object.entries(col)) values[i] = row[h] === undefined ? "" : row[h];
  const last = sheet.getLastRow();
  if (last === sheet.getMaxRows()) sheet.insertRowAfter(last);
  sheet.getRange(last + 1, 1, 1, values.length).setNumberFormat("@").setValues([values]);
}

/** The Pairings page's arena actions, from a player with no sign-in: nothing proves who they are, so each is
 *  checked as the desk's would be, counted against POSTS_PER_MINUTE, and open to the TD's correction. */
function arenaByPlayer(p) {
  if (!underLimit()) return { error: "Too many requests right now. Try again in a minute." };
  const id = String(p.id || "").trim();
  if (!/^\d{8}$/.test(id)) return { error: "A US Chess ID is eight digits." };
  if (p.action === "arenaAvailable") return arenaJoin({ ...p, id }, true);
  if (p.action === "arenaChallenge") return arenaChallenge({ ...p, id });
  return arenaReport({ ...p, id });
}

/** Takes back a game started by mistake, before the TD has entered its result; both players can play again. */
function arenaCancel(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const arena = table("Arena");
    const line = arena.rows.find((r) => r.Key === key && Number(r.Game) === Number(p.game));
    if (!line) return { error: "No such game." };
    if (line.Result) return { error: "That game has a result." };
    deleteRows(arena, [line]);
    freePlayers(key, [line.White, line.Black]);
    clearTournamentCache(key);
    return { ok: true, message: `Game ${p.game} is taken back.` };
  } finally {
    lock.releaseLock();
  }
}

/** A player's challenge from the Pairings page: starts their game against a player available in the section,
 *  with the colors arena.js gives; in a Blood Pact section, p.pact says who halves their clock: me or opponent. */
function arenaChallenge(p) {
  const key = `${p.event}/${p.date}`;
  const opponent = String(p.opponent || "").trim();
  const lock = lockTournaments();
  try {
    const { info, error } = runningArena(key);
    if (error) return { error };
    if (pastCutoff(info, p.date)) return { error: `No new games start after ${info.Cutoff}.` };
    const arena = arenaOf(key, info);
    const game = arenaChallengeOf(arena, p.id, opponent, String(p.section || ""), p.pact);
    if (game.error) return { error: game.error };
    const t = table("Arena");
    const number = nextGame(t, key);
    addRows(t, [arenaRow(key, number, game)]);
    clearTournamentCache(key);
    const name = (id) => arena.players.find((x) => x.id === id).name;
    return { ok: true, game: number, message: `Game ${number}${game.section ? `, ${game.section}` : ""}: ${name(game.white)} has white, ${name(game.black)} black.` };
  } finally {
    lock.releaseLock();
  }
}

function arenaChallengeOf(arena, challenger, opponent, section, who) {
  const defs = arena.sections.length ? arena.sections : [{ name: "" }];
  const def = defs.find((s) => s.name === (section || ""));
  const name = (id) => (arena.players.find((p) => p.id === id) || { name: id }).name;
  if (!def) return { error: "No such section." };
  if (!arena.players.some((p) => p.id === challenger)) return { error: "You're not in this arena yet. See the TD." };
  if (!arena.players.some((p) => p.id === opponent)) return { error: "That player isn't in this arena." };
  if (challenger === opponent) return { error: "You can't challenge yourself." };
  const playing = arenaBusy(arena);
  if (playing.has(challenger)) return { error: "You're in a game. Report its result first." };
  if (playing.has(opponent)) return { error: `${name(opponent)} is in a game.` };
  const entry = arena.queue.find((q) => q.id === opponent);
  if (!entry || !inSections(entry, def.name)) return { error: `${name(opponent)} isn't available${def.name ? ` in ${def.name}` : ""} right now.` };
  if (arenaLastOpponent(arena.games, challenger) === opponent || arenaLastOpponent(arena.games, opponent) === challenger) {
    return { error: `You and ${name(opponent)} just played each other. Play someone else first.` };
  }
  if (def.pact && who !== "me" && who !== "opponent") return { error: "Who halves their clock?" };
  const [white, black] = arenaColors(arena.games, opponent, challenger);
  const halves = def.pact ? (who === "me" ? challenger : opponent) : null;
  return { white, black, section: def.name, whitePact: white === halves, blackPact: black === halves };
}

/** [white, black] for two players, a having waited longer. */
function arenaColors(games, a, b) {
  const colors = (id) => byGame(games).filter((g) => arenaResultOf(g) && !/F/.test(arenaResultOf(g)) && (g.white === id || g.black === id))
    .map((g) => (g.white === id ? "W" : "B"));
  const ca = colors(a), cb = colors(b);
  const whites = (c) => c.filter((x) => x === "W").length;
  if (whites(ca) !== whites(cb)) return whites(ca) < whites(cb) ? [a, b] : [b, a];
  const blackLast = (c) => c[c.length - 1] === "B";
  if (blackLast(ca) !== blackLast(cb)) return blackLast(ca) ? [a, b] : [b, a];
  return [a, b];
}

/** An Arena row in arena.js's shape. */
function arenaGame(r) {
  const game = { game: Number(r.Game), section: r.Section || "", white: r.White, black: r.Black, whitePact: r["White pact"] === "yes",
    blackPact: r["Black pact"] === "yes", result: r.Result, started: r.Started, ended: r.Ended };
  if (r["White report"] || r["Black report"]) game.reports = { white: r["White report"], black: r["Black report"] };
  return game;
}

/** Makes a player available for a game, in the sections p.sections names (a JSON list; none, every section), or
 *  takes them out with []. A player in a game is available once it ends. */
function arenaJoin(p, byPlayer) {
  const key = `${p.event}/${p.date}`;
  let names;
  try {
    names = p.sections === undefined ? [] : JSON.parse(p.sections);
  } catch (err) {
    names = null;
  }
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) return { error: "Which sections?" };
  const lock = lockTournaments();
  try {
    const { info, error } = runningArena(key);
    if (error) return { error };
    const player = table("Players").rows.find((r) => r.Key === key && r["US Chess ID"] === p.id);
    if (!player) return { error: byPlayer ? "You're not in this arena yet. See the TD." : "Register this player for the arena first." };
    const defs = sectionsOf(info);
    const unknown = names.find((n) => !defs.some((s) => s.name === n) && !(n === "" && !defs.length));
    if (unknown !== undefined) return { error: `No section is named ${unknown}.` };
    const queue = queues()[key] || [];
    if (p.sections !== undefined && !names.length) {
      setQueue(key, queue.filter((q) => q.id !== p.id));
      clearTournamentCache(key);
      return { ok: true, message: `${player.Name} is taking a break.` };
    }
    const sections = defs.length ? names : [];
    const was = queue.find((q) => q.id === p.id);
    const entry = { id: p.id, since: was ? was.since : stamp(), sections };
    setQueue(key, was ? queue.map((q) => (q.id === p.id ? entry : q)) : [...queue, entry]);
    clearTournamentCache(key);
    const where = defs.length ? (sections.length ? ` in ${sections.join(", ")}` : " in every section") : "";
    const busy = arenaBusy(arenaOf(key, info)).has(p.id);
    return { ok: true, message: busy ? `${player.Name} is in a game, and available${where} once it ends.` : `${player.Name} is available${where}.` };
  } finally {
    lock.releaseLock();
  }
}

function arenaLastOpponent(games, id) {
  const mine = byGame(games).filter((g) => g.white === id || g.black === id);
  const last = mine[mine.length - 1];
  return last ? (last.white === id ? last.black : last.white) : null;
}

function arenaLeave(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    setQueue(key, (queues()[key] || []).filter((q) => q.id !== p.id));
    clearTournamentCache(key);
    const player = table("Players").rows.find((r) => r.Key === key && r["US Chess ID"] === p.id);
    return { ok: true, message: `${player ? player.Name : p.id} is taking a break.` };
  } finally {
    lock.releaseLock();
  }
}

/** An arena's sections, players, games, and queue in arena.js's shape. */
function arenaOf(key, info) {
  return { sections: sectionsOf(info),
    players: table("Players").rows.filter((r) => r.Key === key).map((r) => ({ id: r["US Chess ID"], name: r.Name })),
    games: table("Arena").rows.filter((r) => r.Key === key).map(arenaGame), queue: queues()[key] || [] };
}

/** Records who halved their clock in a game, p.who: white, black, or "" for neither. */
function arenaPact(p) {
  const key = `${p.event}/${p.date}`;
  const who = String(p.who || "");
  if (!["white", "black", ""].includes(who)) return { error: "Which side?" };
  const lock = lockTournaments();
  try {
    const arena = table("Arena");
    const line = arena.rows.find((r) => r.Key === key && Number(r.Game) === Number(p.game));
    if (!line) return { error: "No such game." };
    setCells(arena, { [line.row]: { "White pact": who === "white" ? "yes" : "", "Black pact": who === "black" ? "yes" : "" } });
    clearTournamentCache(key);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/** Starts the games the desk paired, [{ white, black, section, whitePact, blackPact }], skipping any whose players are
 *  in a game by now, paired on another desk first, and a Blood Pact section's game unless one player, and only one,
 *  halves their clock. The players needn't be waiting: the desk can start any game by hand. */
function arenaPair(p) {
  const key = `${p.event}/${p.date}`;
  let games;
  try {
    games = JSON.parse(p.games || "[]");
  } catch (err) {
    games = null;
  }
  if (!Array.isArray(games)) return { error: "Which games?" };
  const lock = lockTournaments();
  try {
    const { info, error } = runningArena(key);
    if (error) return { error };
    if (pastCutoff(info, p.date)) return { error: `No new games start after ${info.Cutoff}.` };
    const arena = arenaOf(key, info);
    const playing = arenaBusy(arena);
    const ids = new Set(arena.players.map((x) => x.id));
    const defs = sectionsOf(info);
    const t = table("Arena");
    let number = nextGame(t, key);
    const added = [];
    for (const g of games) {
      const section = String(g.section || "");
      const def = defs.find((s) => s.name === section);
      if (g.white === g.black || !ids.has(g.white) || !ids.has(g.black) || playing.has(g.white) || playing.has(g.black)) continue;
      if (defs.length ? !def : section) continue;
      const pact = Boolean(def && def.pact);
      const whitePact = pact && Boolean(g.whitePact), blackPact = pact && Boolean(g.blackPact);
      if (pact && whitePact === blackPact) continue;
      playing.add(g.white);
      playing.add(g.black);
      added.push(arenaRow(key, number++, { white: g.white, black: g.black, section, whitePact, blackPact }));
    }
    addRows(t, added);
    clearTournamentCache(key);
    const count = added.length;
    return { ok: true, message: count === games.length ? `Started ${count} game(s).`
      : `Started ${count} of ${games.length} game(s); the others' players are in a game already, their section is gone, or nobody halves their clock in a Blood Pact game.` };
  } finally {
    lock.releaseLock();
  }
}

/** A player's report of their arena game's result from the Pairings page: it counts, with the other player's if they
 *  agree, until the TD confirms or corrects it. The first report ends the game, and both players can play again. */
function arenaReport(p) {
  const key = `${p.event}/${p.date}`;
  if (!ARENA_REPORTS.includes(p.result)) return { error: "Report 1–0, 0–1, or ½–½." };
  const lock = lockTournaments();
  try {
    const { error } = runningArena(key);
    if (error) return { error };
    const t = table("Arena");
    const line = t.rows.find((r) => r.Key === key && Number(r.Game) === Number(p.game));
    if (!line) return { error: "No such game. Reload the page." };
    if (line.White !== p.id && line.Black !== p.id) return { error: "You're not in that game." };
    if (line.Result) return { error: "The TD has already entered this game's result." };
    const first = !line["White report"] && !line["Black report"];
    setCells(t, { [line.row]: { [line.White === p.id ? "White report" : "Black report"]: p.result, ...(first ? { Ended: stamp() } : {}) } });
    if (first) freePlayers(key, [line.White, line.Black]);
    clearTournamentCache(key);
    const other = line.White === p.id ? line["Black report"] : line["White report"];
    return { ok: true, message: other && other !== p.result
      ? `Game ${line.Game}: you reported ${REPORTS[p.result]} and your opponent ${REPORTS[other]}. See the TD.`
      : `Game ${line.Game}: ${REPORTS[p.result]} is reported. It counts unless the TD changes it.` };
  } finally {
    lock.releaseLock();
  }
}

/** Records a game's result. The first result ends the game, if the players' reports hadn't, and a player who
 *  forfeited is out of the queue; a later one only corrects it. */
function arenaResult(p) {
  const key = `${p.event}/${p.date}`;
  if (!ARENA_RESULTS.includes(p.result)) return { error: "Not a result." };
  const lock = lockTournaments();
  try {
    const arena = table("Arena");
    const line = arena.rows.find((r) => r.Key === key && Number(r.Game) === Number(p.game));
    if (!line) return { error: "No such game." };
    if (line.Result) {
      setCell(arena, line.row, "Result", p.result);
      clearTournamentCache(key);
      return { ok: true, message: `Game ${p.game} is corrected.` };
    }
    setCells(arena, { [line.row]: { Result: p.result, Ended: line.Ended || stamp() } });
    const forfeited = [/^0F/.test(p.result) && line.White, /0F$/.test(p.result) && line.Black].filter(Boolean);
    if (forfeited.length) setQueue(key, (queues()[key] || []).filter((q) => !forfeited.includes(q.id)));
    if (!line["White report"] && !line["Black report"]) freePlayers(key, [line.White, line.Black]);
    clearTournamentCache(key);
    return { ok: true, message: `Game ${p.game} is recorded.` };
  } finally {
    lock.releaseLock();
  }
}

// These do as arena.js's resultOf, inProgress, busy, lastOpponent, assignColors, availableIn, and challenge, which
// the script can't load.
function arenaResultOf(g) {
  if (g.result) return g.result;
  const sent = [g.reports && g.reports.white, g.reports && g.reports.black].filter((r) => ARENA_REPORTS.includes(r));
  return sent.length && sent.every((r) => r === sent[0]) ? sent[0] : "";
}

function arenaRow(key, number, game) {
  return { Key: key, Game: String(number), White: game.white, Black: game.black, "White pact": game.whitePact ? "yes" : "",
    "Black pact": game.blackPact ? "yes" : "", Result: "", Started: stamp(), Ended: "", Section: game.section || "",
    "White report": "", "Black report": "" };
}

/** The bar in force on the date for a player, if any. */
function barred(id, date, logged) {
  return (logged || readIncidents().rows).find((i) => i["us chess id"] === id
    && i.action === "Barred from club events" && (!i.until || i.until >= date)) || null;
}

/** Sections can change until round 1 is posted or has a result; a saved round 1 is deleted, to be paired again. */
function beforeRoundOne(key) {
  const t = table("Rounds");
  const mine = t.rows.filter((r) => r.Key === key);
  if (mine.some((r) => r.Posted || r.Result)) return "Round 1 is posted, so sections can't change now: a player plays in one section.";
  deleteRows(t, mine);
  return "";
}

/** A board's Rounds row. A desk from before sections sends no section and saves rounds without
 *  one, with boards unique in the round. */
function boardLine(t, key, number, board, section) {
  const here = t.rows.filter((r) => r.Key === key && Number(r.Round) === Number(number) && r.Black && Number(r.Board) === Number(board));
  return here.find((r) => section === undefined || r.Section === section) || here.find((r) => !r.Section);
}

/** A Byes cell or request, "2, 4", as a list. */
function byeList(text) {
  return String(text || "").split(",").map((x) => x.trim()).filter(Boolean);
}

/** Why a round without a game can't be the kind, or "". */
function byeProblem(key, info, player, n, section, kind, rows) {
  if (kind === "half") {
    if (extraNames(info).includes(section)) return "An extra games section has no half-point byes; make the round unplayed.";
    if (roundRobinSection(info, section)) return "A round robin has no half-point byes; make the round unplayed.";
    return halfByeProblem(key, info, player, n, rows, byeRounds(byeList(player.Byes), info));
  }
  return kind === "bye" ? fullByeProblem(key, info, player, n, section, rows) : "";
}

/** A bye's round: a round number, or a month's night by its place in dates (roundDates); 0 for neither. */
function byeRound(x, dates) {
  return /^\d{4}-\d\d-\d\d$/.test(x) ? dates.indexOf(x) + 1 : /^\d+$/.test(x) ? Number(x) : 0;
}

/** Byes as the tournament's round numbers, in order, leaving out a night its Round dates don't have. */
function byeRounds(list, info) {
  const dates = roundDates(info);
  return [...new Set(list.map((x) => byeRound(x, dates)))].filter(Boolean).sort((a, b) => a - b);
}

/** Byes as messages name them: "round 3", "rounds 2 and 4", a month's nights as "October 19 and 26", or "none"; with
 *  zeros, the zero-point byes, "half-point, round 2; zero-point, round 4". */
function byesText(list, zeros = []) {
  if (zeros.length) return [list.length && `half-point, ${byesText(list)}`, `zero-point, ${byesText(zeros)}`].filter(Boolean).join("; ");
  if (!list.length) return "none";
  if (!/^\d{4}-/.test(list[0])) return `${list.length > 1 ? "rounds" : "round"} ${andList(list)}`;
  return `${Utilities.formatDate(new Date(list[0] + "T12:00:00Z"), TZ, "MMMM")} ${andList(list.map((d) => String(Number(d.slice(8)))))}`;
}

/** Shuffles a list in place, for numbers by lot (30A). */
function byLot(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/** Caches a public copy. Apps Script refuses a value over 100 KB; then the pages read the Sheet each time. */
function cachePut(key, value) {
  try {
    CacheService.getScriptCache().put(key, value, PUBLIC_CACHE);
  } catch (err) {
    console.error(`not cached: ${key}, ${value.length} characters`);
  }
}

function calculatePaymentBalances_(ids, { entries: { col, rows }, book, baskets, quotes, sandbox }, events,
    protectedTokens = assistanceProtectedTokens_()) {
  const pending = stripeCardPendingTokens(book, undefined, true, quotes);
  for (const token of stripeBasketPendingTokens(baskets, book, true)) pending.add(token);
  let testPending = new Set();
  if (sandbox) {
    testPending = stripeCardPendingTokens(book, undefined, false, quotes, sandbox);
    for (const token of stripeBasketPendingTokens(baskets, book, false, sandbox)) testPending.add(token);
  }
  const ledger = ledgerByToken(book), payments = new Map(), players = {};
  for (const payment of book.rows) {
    if (!payments.has(payment.Token)) payments.set(payment.Token, []);
    payments.get(payment.Token).push(payment);
  }
  for (const row of rows) {
    const id = row[col["US Chess ID"]];
    if (!/^\d{8}$/.test(id) || (ids && !ids.has(id)) || !active(row[col.Status])) continue;
    const event = row[col.Event], date = row[col.Date], token = row[col.Token];
    if (!players[id]) players[id] = { ok: true, id, name: row[col.Name], currency: "usd", entries: [], totalCents: 0, unknownCount: 0 };
    const player = players[id];
    const protectedEntry = protectedTokens.has(token);
    const balance = protectedEntry ? { balanceCents: 0, review: false }
      : stripeBalance(row, col, book, payments.get(token) || [], ledger);
    player.entries.push({ event, date, name: events[`${event}/${date}`]?.name || event.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
      ...balance, pending: !protectedEntry && pending.has(token), testPending: !protectedEntry && testPending.has(token) });
    player.totalCents += balance.balanceCents || 0;
    if (balance.balanceCents === null) player.unknownCount++;
  }
  for (const player of Object.values(players)) player.entries.sort((a, b) => a.date.localeCompare(b.date) || a.event.localeCompare(b.event));
  return players;
}

/** What paying an amount by card comes to, with the processor's percentage and fixed fee, rounded up to
 *  the cent so the club never comes out short. It works in cents, since 15 * 1.025 is 15.374999… in
 *  floating point. */
function cardTotal(amount, card) {
  const cents = Math.round(amount * 100);
  return Math.ceil(cents + cents * card.percent / 100 + card.fixed * 100) / 100;
}

function cents(amount) {
  return Math.round(Number(amount || 0) * 100);
}

function changes() {
  const stamps = CacheService.getScriptCache().getAll(CHANGE_SCOPES.map((s) => `changed:${s}`));
  return Object.fromEntries(CHANGE_SCOPES.map((s) => [s, stamps[`changed:${s}`] || ""]));
}

/** Checks the byes asked for, a list as byeList makes it, for the event with the key: against old, the entry's
 *  list before, and run (runOf), its tournament's rows once it has started. online is the player's own change,
 *  not the TD's. Returns { list }, as the Byes column keeps it, or { error }. */
function checkByes(asked, old, key, event, run, online, id, registrationWarnings) {
  if (event.kind === "night") {
    return asked.length ? { error: "A single night has no byes; register for the whole month to miss a night." } : { list: [] };
  }
  const { info, lines } = run;
  const format = info ? info.Format : event.format || "";
  if (asked.length && format === "quad") return { error: "This tournament has no byes; a game a player misses is forfeited." };
  if (asked.length && format === "arena") return { error: "An arena has no byes." };
  const month = event.kind === "month";
  const dates = roundDates(info);
  const rounds = Number(info && info.Rounds) || Number(event.rounds) || 0;
  const nights = month ? [...new Set([...monthNights(key), ...dates])].sort() : [];
  let list;
  if (month) {
    if (asked.some((d) => !nights.includes(d))) return { error: "Not a night of this month." };
    list = [...new Set(asked)].sort();
  } else {
    if (asked.length && !rounds) return { error: "The number of rounds isn't set yet; tell the TD." };
    if (asked.some((n) => !/^\d+$/.test(n) || Number(n) < 1 || Number(n) > rounds)) return { error: "Not a round of this tournament." };
    list = [...new Set(asked.map(Number))].sort((a, b) => a - b).map(String);
  }
  const locked = pairedChange(list, old, run, online, registrationWarnings);
  if (locked) return { error: locked };
  const last = month ? nights.at(-1) : String(rounds);
  const penultimate = month && dates.length ? byeRound(nights.at(-2), dates) : (rounds || nights.length) - 1;
  const deadlinePassed = penultimate > 0 && lines.some((r) => Number(r.Round) >= penultimate && r.Posted);
  const newLastBye = deadlinePassed && list.includes(last) && !old.includes(last);
  const lastByeAsZero = newLastBye && Boolean(registrationWarnings);
  if (lastByeAsZero) {
    list.splice(list.indexOf(last), 1);
    registrationWarnings.push("The last round was recorded as a zero-point bye. Its half-point bye deadline is the start of the second-to-last round.");
  }
  // A tournament date's rounds are its own; a month's are only known once it starts.
  const unoffered = !month && list.find((x) => !old.includes(x) && !offersHalfBye(event, Number(x), rounds));
  const policy = (warning) => online ? { error: warning } : { list, warning };
  if (unoffered) return policy(`The event's page offers no half-point byes, so only the first half's rounds have them (22C1), and round ${unoffered} isn't one.`);
  const given = lines.filter((r) => r.White === id && halfRow(r) && !extraNames(info).includes(r.Section)
    && !list.some((x) => byeRound(x, dates) === Number(r.Round)));
  if (list.length + new Set(given.map((r) => r.Round)).size > HALF_BYE_LIMIT) {
    return policy(given.length ? `There's a half-point bye in ${roundName(info, Number(given[0].Round))} already, and the event allows one per player.`
      : "One half-point bye per player, as the event's page announces.");
  }
  if (newLastBye && !lastByeAsZero) {
    return policy(online ? "A last-round half-point bye must be requested before the second-to-last round starts. You can still request a zero-point bye."
      : "The last-round half-point bye was requested after the second-to-last round started.");
  }
  if (deadlinePassed && online && old.includes(last) && !list.includes(last)) {
    return { error: "Only the TD can cancel a last-round half-point bye after the second-to-last round starts." };
  }
  return lastByeAsZero ? { list, zero: last } : { list };
}

/** Null when the TD password is right; otherwise why not. Repeated failures lock the desk for 15 minutes. */
/**
 * Checks the TD password. Apps Script can't see a visitor's IP address, so the desk sends a random ID
 * it keeps on the device, and a device that has signed in before is trusted and never locked out.
 * Every other device shares one count of wrong passwords, which limits guessing.
 */
function checkPassword(password, device) {
  const cache = CacheService.getScriptCache();
  device = /^[\w-]{16,64}$/.test(device || "") ? device : "";
  const trusted = device && trustedDevices().includes(device);
  const fails = JSON.parse(cache.get("failedLogins") || "null") || { count: 0, until: Date.now() + 3600 * 1000 };
  if (!trusted && fails.count >= FAILED_LOGINS) {
    return `Too many wrong passwords. Try again after ${Utilities.formatDate(new Date(fails.until), TZ, "h:mm a")}.`;
  }
  const expected = PropertiesService.getScriptProperties().getProperty("TD_PASSWORD");
  const digest = (s) => Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s || ""));
  if (expected && String(digest(password)) === String(digest(expected))) {
    if (device && !trusted) trustDevice(device);
    return null;
  }
  if (!trusted) {
    fails.count += 1;
    cache.put("failedLogins", JSON.stringify(fails), Math.max(1, Math.ceil((fails.until - Date.now()) / 1000)));
  }
  return expected ? "Wrong password." : "The TD password isn't set up yet.";
}

/** Checks the zero-point byes asked for, as checkByes does the half-point byes, half: any round or night not yet
 *  paired, and not one of the half-point byes. Returns { list } or { error }. */
function checkZeroByes(asked, old, half, key, event, run, online, registrationWarnings) {
  if (!asked.length && !old.length) return { list: [] };
  if (event.kind === "night") return { error: "A single night has no byes; register for the whole month to miss a night." };
  const format = run.info ? run.info.Format : event.format || "";
  if (asked.length && format === "quad") return { error: "This tournament has no byes; a game a player misses is forfeited." };
  if (asked.length && format === "arena") return { error: "An arena has no byes." };
  let list;
  if (event.kind === "month") {
    const nights = [...monthNights(key), ...roundDates(run.info)];
    if (asked.some((d) => !nights.includes(d))) return { error: "Not a night of this month." };
    list = [...new Set(asked)].sort();
  } else {
    const rounds = Number(run.info && run.info.Rounds) || Number(event.rounds) || 0;
    if (asked.length && !rounds) return { error: "The number of rounds isn't set yet; tell the TD." };
    if (asked.some((n) => !/^\d+$/.test(n) || Number(n) < 1 || Number(n) > rounds)) return { error: "Not a round of this tournament." };
    list = [...new Set(asked.map(Number))].sort((a, b) => a - b).map(String);
  }
  if (list.some((x) => half.includes(x))) return { error: "A round can be a half-point bye or a zero-point bye, not both." };
  const locked = pairedChange(list, old, run, online, registrationWarnings);
  return locked ? { error: locked } : { list };
}

/** Events on the TD desk: upcoming dates, tournaments still to report, and past registrations
 *  whose payments the TD may need to collect or correct, even after their tournament is archived. */
function choices() {
  const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  const started = new Set(table("Tournaments").rows.map((r) => r.Key));
  const events = { ...clubEvents() };
  const registered = new Set();
  const { col, rows } = readEntries_();
  for (const r of rows) {
    const event = r[col.Event], date = r[col.Date];
    if (!event || !/^\d{4}-\d{2}(-\d{2})?$/.test(date) || !active(r[col.Status])) continue;
    const key = `${event}/${date}`;
    registered.add(key);
    if (events[key]) continue;
    const related = Object.values(events).find((e) => e.event === event);
    const month = date.length === 7;
    const first = month ? `${date}-01` : date;
    const noon = new Date(`${first}T12:00:00Z`);
    events[key] = { name: related ? related.name : event.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      event, kind: month ? "month" : related && ["month", "night"].includes(related.kind) ? "night" : "entry",
      label: month ? `${Utilities.formatDate(noon, TZ, "MMMM yyyy")} (whole month)`
        : Utilities.formatDate(noon, TZ, "EEEE, MMMM d, yyyy"), first, last: first, closed: true };
  }
  return Object.entries(events)
    .filter(([key, e]) => e.last >= today || registered.has(key) || (started.has(key) && !rated(key)))
    .map(([key, e]) => ({ key, name: e.name, label: e.label, kind: e.kind, first: e.first, format: e.format || "",
      membershipThrough: membershipThrough_(key, events), rounds: e.rounds || "", closed: Boolean(e.closed) }))
    .sort((a, b) => a.first.localeCompare(b.first) || (a.kind === "month" ? -1 : 1));
}

function clearEntriesCache() {
  CacheService.getScriptCache().remove("entriesVersion");
  touch("entries");
  // Rebuilt now, not at the next visit, so the database's copy has the change.
  if (!firebaseUrl()) return;
  try {
    allEntries();
  } catch (err) {
    console.error(err);
  }
}

/** After a change to the tournament with the key: clears the Pairings and Standings pages' copy, and the
 *  entry lists, which show each player's section, and rewrites the database's public copy. */
function clearTournamentCache(key) {
  CacheService.getScriptCache().removeAll(["tournaments", "entriesVersion"]);
  stampChanges_(["tournaments"], firebaseUrl() ? publicCopies([key]) : {});
}

/**
 * Everything players can register for, by key, from the website's events.json, cached ten
 * minutes. A tournament date is kind "entry"; a club night is "night", and its month "month".
 * closes: when the last date starts. first and last: the dates it covers, for the membership
 * check and the TD desk.
 */
function clubEvents(fresh = false) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("clubEvents");
  if (!fresh && cached) return JSON.parse(cached);
  const events = JSON.parse(UrlFetchApp.fetch(SITE + "/events.json").getContentText());
  const out = {};
  const add = (key, e, kind, label) => {
    let last = e.start.slice(0, 10);
    if (kind === "entry" && e.end && e.end.slice(0, 10) > last) {
      // The end date of an all-day calendar event is exclusive.
      last = e.allDay ? new Date(Date.parse(e.end.slice(0, 10)) - 86400000).toISOString().slice(0, 10) : e.end.slice(0, 10);
    }
    out[key] = {
      event: key.split("/")[0], name: e.title.replace(/^Larimer County Chess Club\s*/, ""), page: e.page, kind,
      label, closes: e.start, first: out[key] ? out[key].first : e.start.slice(0, 10), last,
      closed: e.tags.includes("invitational"), format: e.pairing || "", rounds: e.rounds || "", location: e.location || "",
      scheduledStart: e.allDay ? "" : e.start,
      roundTimes: kind === "entry" && !e.allDay && e.start.slice(0, 10) === e.end?.slice(0, 10)
        ? publishedRoundTimes_(e.description, Number(e.rounds)) : [],
    };
  };
  for (const e of events.sort((a, b) => a.start.localeCompare(b.start))) {
    // An unrated club event, such as a class, takes no registration.
    if (!e.page || !e.tags.includes("rated")) continue;
    const name = e.page.split("/").filter(Boolean).pop();
    const start = new Date(e.start);
    const day = Utilities.formatDate(start, TZ, "EEEE, MMMM d, yyyy");
    if (e.tags.includes("tournament")) {
      add(`${name}/${e.start.slice(0, 10)}`, e, "entry", day);
    } else {
      add(`${name}/${e.start.slice(0, 10)}`, e, "night", day);
      add(`${name}/${e.start.slice(0, 7)}`, e, "month",
        `all ${Utilities.formatDate(start, TZ, "EEEE")}s in ${Utilities.formatDate(start, TZ, "MMMM yyyy")}`);
    }
  }
  const closed = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Closed events");
  if (closed) {
    const [header, ...rows] = closed.getDataRange().getDisplayValues();
    const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
    for (const r of rows) {
      const name = r[col.Event], start = r[col.Start];
      if (!name || !start) continue;
      const key = `${name}/${start.slice(0, 10)}`;
      const extra = { closed: true, fee: r[col.Fee] === "" || r[col.Fee] === undefined ? null : Number(r[col.Fee]) };
      if (r[col.Format]) extra.format = r[col.Format];
      if (r[col.Rounds]) extra.rounds = r[col.Rounds];
      if (r[col.Location] && !out[key]?.location) extra.location = r[col.Location];
      // An event on the calendar too keeps its page and dates; the tab adds the format and fee.
      out[key] = out[key] ? { ...out[key], ...extra } : {
        event: name, name: r[col.Name] || name, page: "", kind: "entry", format: "", rounds: "", ...extra,
        label: Utilities.formatDate(new Date(start), TZ, "EEEE, MMMM d, yyyy"),
        closes: start, scheduledStart: start, first: start.slice(0, 10), last: start.slice(0, 10),
      };
    }
  }
  // The calendar drops an event once its day is over, but the desk still has to report its tournament.
  for (const r of table("Tournaments").rows) {
    if (!r.Key) continue;
    if (out[r.Key]) {
      const final = roundDates(r).filter(Boolean).sort().pop();
      if (final > out[r.Key].last) out[r.Key].last = final;
      continue;
    }
    const [name, date] = r.Key.split("/");
    const dates = r["Round dates"] ? JSON.parse(r["Round dates"]) : [date.length === 7 ? `${date}-01` : date];
    const noon = new Date(`${dates[0]}T12:00:00Z`);
    const label = date.length === 7
      ? `all ${Utilities.formatDate(noon, TZ, "EEEE")}s in ${Utilities.formatDate(noon, TZ, "MMMM yyyy")}`
      : Utilities.formatDate(noon, TZ, "EEEE, MMMM d, yyyy");
    out[r.Key] = { event: r.Event || name, name: r.Name.endsWith(`, ${label}`) ? r.Name.slice(0, -label.length - 2) : r.Name || name,
      page: "", kind: date.length === 7 ? "month" : "entry", label, closes: `${dates[dates.length - 1]}T23:59:00Z`,
      first: dates[0], last: dates[dates.length - 1], closed: true, format: r.Format, rounds: r.Rounds };
  }
  cache.put("clubEvents", JSON.stringify(out), 600);
  return out;
}

function confirmCardPayment(p) {
  let lock;
  try {
    if (!underLimit()) return {error:"Too many requests. Try again in a minute."};
    const config = stripeConfig();
    if (!stripeCardEnabled(config)) return {error:"Card checkout is unavailable."};
    const secret = stripeCardSecret(config), reference = String(p.quoteId || "");
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(reference)) return {error:"Invalid payment quote."};
    lock = LockService.getScriptLock(); lock.waitLock(20000);
    const tab = stripeCardQuotes_(), matches = tab.rows.filter(r => r[tab.col.Reference] === reference);
    if (matches.length !== 1) return {error:"Payment quote not found. Reload balances and try again."};
    const row = matches[0], c = tab.col, allocations = JSON.parse(row[c.Allocations]);
    if (row[c.Mode] !== String(config.livemode)) return {error:"Payment mode changed. Reload this page."};
    const amount = Number(row[c.Amount]), subtotal = Number(row[c.Subtotal]), fee = Number(row[c["Card fee"]]);
    if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(subtotal) || !Number.isSafeInteger(fee) || fee < 0 || fee > Math.floor(subtotal*3/100) || amount !== subtotal+fee || allocations.reduce((n,a)=>n+a.amount,0) !== subtotal || (row[c.Funding] !== "credit" && row[c.Cover] !== "true" && fee)) return {error:"Payment quote could not be verified."};
    if (fee && !row[c.Intent] && !row[c.Request]) return {error:"Payment quote expired. Reload balances and try again."};
    let intent;
    if (row[c.Intent]) intent = stripeCardRequest("payment_intents/" + row[c.Intent],secret);
    else {
      if (row[c.Request]) {
        const token = stripeCardRequest("confirmation_tokens/" + row[c.Token],secret);
        if (token.livemode !== config.livemode || token.id !== row[c.Token]) return {error:"Payment token could not be verified."};
        if (token.payment_intent) intent = stripeCardRequest("payment_intents/" + token.payment_intent,secret);
      }
      if (!intent) {
      // Recheck every allocation before the first attempt. A durable request retries unchanged.
      {
        if (!row[c.Request] && Number(row[c.Created]) < Math.floor(Date.now()/1000)-900) return {error:"Payment quote expired. Reload balances and try again."};
        const current = stripeCardAllocations(allocations.map(a => ({id:a.party["US Chess ID"],event:a.party.Event,date:a.party.Date})),reference,config.livemode);
        if (JSON.stringify(current) !== JSON.stringify(allocations)) return {error:"Balances changed. Reload balances before paying."};
        stripeCardCheckPending(tab,reference,allocations,secret);
      }
      const payload = {amount:String(amount),currency:"usd",confirmation_token:row[c.Token],confirm:"true","allowed_payment_method_types[0]":"card","metadata[lccc_checkout]":"payment_intent_v1","metadata[lccc_reference]":reference,return_url:SITE+"/pay/?returned=1"};
      const request = row[c.Request] ? JSON.parse(row[c.Request]) : {contract:"card-intent-v1",apiVersion:"2026-10-28.endive",key:"lccc-card-intent-v1-"+reference,payload};
      if (!stripeCardDescriptor(request,reference,amount,row[c.Token])) return {error:"Stored payment request could not be verified."};
      const index = tab.rows.indexOf(row)+2;
      if (!row[c.Request]) tab.sheet.getRange(index,c.Request+1).setNumberFormat("@").setValue(JSON.stringify(request));
      intent = stripeCardRequest("payment_intents",secret,request.payload,request.key,request.apiVersion);
      if (intent.id && /^pi_[A-Za-z0-9_]+$/.test(intent.id)) tab.sheet.getRange(index,c.Intent+1).setNumberFormat("@").setValue(intent.id);
      }
    }
    if (!/^pi_[A-Za-z0-9_]+$/.test(intent.id || "") || intent.livemode !== config.livemode || intent.amount !== amount || intent.currency !== "usd" || intent.metadata?.lccc_reference !== reference || intent.metadata?.lccc_checkout !== "payment_intent_v1" || !["succeeded","requires_action","processing","requires_payment_method","canceled"].includes(intent.status)) return {error:"Payment could not be verified. Check your Stripe receipt before retrying."};
    tab.sheet.getRange(tab.rows.indexOf(row)+2,c.State+1).setNumberFormat("@").setValue(intent.status);
    return {ok:true,paymentIntentId:intent.id,clientSecret:intent.status === "requires_action" ? intent.client_secret : null,status:intent.status,amount,currency:"usd",livemode:config.livemode};
  } catch(error) { return {error:/^(Stripe checkout|Checkout permission|This checkout|A payment for these entries)/.test(error.message || "") ? error.message : "Payment could not be confirmed. Check your Stripe receipt before retrying. (CARD_CONFIRM)"}; }
  finally { if(lock) lock.releaseLock(); }
}

function contactFor(name, id) {
  if (!name) return null;
  if (!contactRows) {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Contacts");
    contactRows = sheet ? sheet.getDataRange().getDisplayValues() : [[]];
  }
  const [header, ...rows] = contactRows;
  const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  if (col.Name === undefined) return null;
  const byId = id && col["US Chess ID"] !== undefined && rows.filter((r) => r[col["US Chess ID"]] === id);
  if (byId && byId.length === 1) return { email: byId[0][col.Email], phone: byId[0][col.Phone] };
  const matches = rows.filter((r) => namesMatch(r[col.Name], name));
  return matches.length === 1 ? { email: matches[0][col.Email], phone: matches[0][col.Phone] } : null;
}

/** The Contacts tab for the desk's Contacts section: its headings but ID, and each contact with what
 *  they have donated, by their ID or their US Chess ID; and what was donated anonymously. A contact
 *  added in the Sheet by hand gets its ID here. */
function contacts() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
    const headings = Object.keys(col).filter((h) => h && h !== "ID");
    const gifts = readPayments_().rows.filter((x) => cents(x.Donation));
    const given = (keep) => money(gifts.filter(keep).reduce((n, x) => n + cents(x.Donation), 0) / 100);
    const list = [];
    rows.forEach((r, i) => {
      if (!r.some(Boolean)) return;
      if (!r[col.ID]) {
        r[col.ID] = Utilities.getUuid();
        sheet.getRange(i + 2, col.ID + 1).setNumberFormat("@").setValue(r[col.ID]);
      }
      const id = r[col.ID], uschess = r[col["US Chess ID"]];
      list.push({ id, ...Object.fromEntries(headings.map((h) => [h, r[col[h]]])),
        donated: given((x) => x.Token === id || (uschess && x["US Chess ID"] === uschess)) });
    });
    return { headings, contacts: list, anonymous: given((x) => x.Type === "donation" && !x.Token) };
  } finally {
    lock.releaseLock();
  }
}

/** Contacts' names by each of their phones' ten digits. */
function contactsByPhone() {
  const { col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
  const names = {};
  for (const r of rows) {
    const others = col["Other phones"] === undefined ? [] : r[col["Other phones"]].split(/[,;]\s*/);
    for (const phone of [r[col.Phone], ...others].map(phoneDigits)) if (phone && r[col.Name]) names[phone] = r[col.Name];
  }
  return names;
}

/** The desk's New tournament: a Closed events row for a tournament that starts now, keyed by a page-style
 *  name made from its name. A blank fee is one the TD will confirm. */
function createEvent(p) {
  const name = String(p.name || "").trim();
  const slug = name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) return { error: "Give the tournament a name with letters or digits." };
  if (name.length > 100) return { error: "Keep the name to 100 characters." };
  const format = ["quad", "swiss", "arena"].includes(p.format) ? p.format : null;
  if (!format) return { error: "Choose quad, Swiss, or arena." };
  const fee = String(p.fee || "").trim().replace(/^\$/, "");
  if (fee && !DOLLARS.test(fee)) return { error: "Enter the fee in dollars, such as 15, or leave it blank." };
  const location = String(p.location || "").trim();
  if (location.length > 200) return { error: "Keep the venue to 200 characters." };
  const now = new Date();
  const start = Utilities.formatDate(now, TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
  const key = `${slug}/${start.slice(0, 10)}`;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    CacheService.getScriptCache().remove("clubEvents");
    if (clubEvents()[key]) return { error: "That name is taken today; choose another." };
    const { sheet, col } = readTab_("Closed events", ["Event", "Name", "Start", "Format", "Rounds", "Fee", "Location"]);
    appendText(sheet, col, { Event: slug, Name: name, Start: start, Format: format, Fee: fee, Location: location });
    CacheService.getScriptCache().remove("clubEvents");
  } finally {
    lock.releaseLock();
  }
  clearEntriesCache();
  return { ok: true, key, message: `${name} is on the desk. Register its players, then start it under Run the tournament.` };
}

function createPaymentCheckout(p) {
  let stage = "configuration", validationError;
  const reject = (message, code) => { validationError = code ? { error: message, code } : { error: message }; throw validationError; };
  try {
    if (!underLimit()) return { error: "Too many requests. Try again in a minute." };
    const config = stripeConfig();
    if (!config.dynamicCheckout?.enabled) return { error: "Combined checkout is not enabled." };
    const secret = PropertiesService.getScriptProperties().getProperty("LCCC_STRIPE_SECRET_KEY") || "";
    if (!(config.livemode ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/).test(secret)) return { error: "Checkout credentials are not configured for this payment mode." };
    stage = "selection";
    let requested;
    try { requested = JSON.parse(p.entries || "[]"); }
    catch { return { error: "Select valid entries and try again." }; }
    const gifts = JSON.parse(p.donations || "[]");
    if (!validGifts(gifts)) return { error: "Check your donation amounts." };
    if (!Array.isArray(requested) || (!requested.length && !gifts.length) || requested.length > 50) return { error: "Select between one and 50 entries." };
    stage = "lock";
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      stage = "basket-storage";
      const tab = stripeBaskets_();
      const reference = String(p.requestId || "");
      if (!/^[a-zA-Z0-9_-]{16,100}$/.test(reference)) reject("Invalid checkout request. Reload the page.");
      const old = tab.rows.find((r) => r[tab.col.Reference] === reference);
      stage = "balances";
      const { rows, col } = readEntries_(), book = readPayments_(), seen = new Set(), tokens = new Set(), pendingTokens = stripeCardPendingTokens(book);
      const assistance = assistanceState_();
      for (const token of stripeBasketPendingTokens(tab, book, config.livemode)) pendingTokens.add(token);
      if (!config.livemode) for (const token of stripeCardPendingTokens(book, undefined, false)) pendingTokens.add(token);
      const ledger = ledgerByToken(book);
      const allocations = requested.map((item) => {
        if (!item || typeof item !== "object") reject("Invalid entry selection.");
        const key = JSON.stringify([item.id, item.event, item.date]);
        if (seen.has(key) || !/^\d{8}$/.test(String(item.id || ""))) reject("Invalid or duplicate entry selection.");
        seen.add(key);
        const matches = rows.filter((r) => r[col["US Chess ID"]] === item.id && r[col.Event] === item.event && r[col.Date] === item.date && active(r[col.Status]));
        if (matches.length !== 1) reject("A selected registration changed. Reload balances.");
        const r = matches[0], balance = stripeBalance(r, col, book, undefined, ledger);
        if (!r[col.Token] || tokens.has(r[col.Token])) reject("Invalid or duplicate entry selection.");
        tokens.add(r[col.Token]);
        const protectedEntry = Boolean(assistanceEntry_(r[col.Token], assistance));
        if (protectedEntry) {
          if (!privateContributionAllowed_(p, r[col.Token])) reject("A selected balance changed. Reload balances.");
          balance.balanceCents = assistanceBalance_(r[col.Token], balance.balanceCents, assistance);
        } else if (p.contributionSession) reject("A selected balance changed. Reload balances.");
        if (balance.balanceCents === 0) reject("A selected balance changed. Reload balances.");
        if (pendingTokens.has(r[col.Token])) reject("A payment for these entries is pending verification. Check your Stripe receipt before trying again.");
        if (balance.review || !Number.isSafeInteger(balance.balanceCents)) reject("A selected balance needs review. Reload balances.");
        const hasChoice = Object.prototype.hasOwnProperty.call(item, "amountCents")
          || Object.prototype.hasOwnProperty.call(item, "expectedBalanceCents");
        const amount = hasChoice ? item.amountCents : balance.balanceCents;
        if (hasChoice) {
          if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(item.expectedBalanceCents)
              || amount <= 0 || item.expectedBalanceCents <= 0) reject("Enter a valid payment amount in whole cents.");
          if (item.expectedBalanceCents !== balance.balanceCents) reject("A selected balance changed. Reload balances and review the payment amount.", "stale_balance");
          const remainder = balance.balanceCents - amount;
          if (remainder < 0) reject("A payment cannot exceed the current balance.");
          if (remainder > 0 && !protectedEntry && (config.dynamicCheckout.partialPayments !== true
              || config.dynamicCheckout.partialPaymentEvent && config.dynamicCheckout.partialPaymentEvent !== item.event)) reject("Partial payments are not enabled for this event.");
          if (remainder > 0 && !protectedEntry && (amount < 50 || remainder < 50)) reject("A partial payment and the remaining balance must each be at least $0.50.");
        }
        if (amount <= 0) reject("A selected balance changed. Reload balances.");
        const held = ledger[r[col.Token]] || { rating: 0 };
        return { token: r[col.Token], party: partyOf(r, col), amount,
          rating: Math.min(amount, Math.max(0, cents(r[col["Rating fee"]]) - held.rating)),
          ...(hasChoice ? { startingBalance: balance.balanceCents } : {}) };
      });
      allocations.push(...gifts);
      const amount = allocations.reduce((n, a) => n + a.amount, 0);
      if (!Number.isSafeInteger(amount) || amount < 50 || amount > 99999999) reject("The selected total is outside the supported checkout range.");
      stage = "basket-storage";
      if (old && (old[tab.col.Mode] !== String(config.livemode) || old[tab.col.Allocations] !== JSON.stringify(allocations))) reject("Balances changed. Reload the page before checkout.");
      if (old && old[tab.col.URL]) return { ok: true, checkoutUrl: old[tab.col.URL], amount, currency: "usd", livemode: config.livemode, count: allocations.length };
      if (old && !old[tab.col["Checkout request"]]) reject("This checkout started before an update. Reload this page and try again.");
      const product = gifts.length ? "LCCC donations and selected entry fees" : "LCCC selected entry fees";
      const payload = { mode: "payment", client_reference_id: reference, "metadata[lccc_checkout]": "basket_v1",
        "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": String(amount),
        "line_items[0][price_data][product_data][name]": product, "line_items[0][quantity]": "1",
        "allowed_payment_method_types[0]": "card", "automatic_tax[enabled]": "false", "adaptive_pricing[enabled]": "false",
        success_url: SITE + "/pay/?returned=1&checkout=" + reference, cancel_url: SITE + "/pay/" };
      const request = old ? JSON.parse(old[tab.col["Checkout request"]]) : { contract: "entry-usd-card-v3",
        apiVersion: "2026-10-28.endive", key: "lccc-entry-usd-card-v3-" + reference, payload, created:Date.now() };
      if (gifts.length && old && (!request.created || Date.now()-request.created >= 86400000)) reject("Checkout expired. Reload to start again.");
      const requestPayload = request.payload;
      const previousContract = request.contract === "entry-usd-card-v2";
      if ((!previousContract && request.contract !== "entry-usd-card-v3") || request.apiVersion !== "2026-10-28.endive"
          || request.key !== "lccc-" + request.contract + "-" + reference || !requestPayload
          || requestPayload.mode !== "payment" || requestPayload.client_reference_id !== reference
          || requestPayload["line_items[0][price_data][unit_amount]"] !== String(amount)
          || requestPayload["line_items[0][price_data][currency]"] !== "usd" || requestPayload["line_items[0][quantity]"] !== "1"
          || requestPayload["metadata[lccc_checkout]"] !== "basket_v1"
          || requestPayload["allowed_payment_method_types[0]"] !== "card"
          || requestPayload["line_items[0][price_data][product_data][name]"] !== product
          || requestPayload["automatic_tax[enabled]"] !== "false" || requestPayload["adaptive_pricing[enabled]"] !== "false"
          || requestPayload.success_url !== (previousContract ? SITE + "/pay/?returned=1" : payload.success_url) || requestPayload.cancel_url !== payload.cancel_url
          || Object.keys(requestPayload).length !== Object.keys(payload).length) reject("Stored checkout could not be verified. Contact the tournament director.");
      const index = old ? tab.rows.indexOf(old) + 2 : tab.rows.length + 2;
      // Persist the exact nonsecret request before Stripe; retries replay it unchanged.
      if (!old) appendText(tab.sheet, tab.col, { Reference: reference, Mode: String(config.livemode), Amount: String(amount),
        Allocations: JSON.stringify(allocations), Session: "", URL: "", "Checkout request": JSON.stringify(request) });
      const filing = gifts.find(g => g.fund === "filing");
      if (filing) reserveFiling(reference, filing, config, tab, reject);
      stage = "stripe-request";
      const response = UrlFetchApp.fetch("https://api.stripe.com/v1/checkout/sessions", { method: "post", payload: request.payload,
        headers: { Authorization: "Bearer " + secret, "Idempotency-Key": request.key, "Stripe-Version": request.apiVersion }, muteHttpExceptions: true });
      stage = "stripe-response";
      const http = response.getResponseCode();
      if (http !== 200) {
        if (filing && http === 400) firebase_("put", financePaths(config.livemode).holds + "/" + reference, null);
        return stripeCheckoutHttpError(response, http);
      }
      const session = JSON.parse(response.getContentText());
      if (session.livemode !== config.livemode || session.amount_total !== amount || session.client_reference_id !== reference
          || !/^https:\/\/checkout\.stripe\.com\//.test(session.url || "")) reject("Stripe checkout could not be verified.");
      stage = "basket-save";
      tab.sheet.getRange(index, tab.col.Session + 1).setNumberFormat("@").setValue(session.id);
      tab.sheet.getRange(index, tab.col.URL + 1).setNumberFormat("@").setValue(session.url);
      return { ok: true, checkoutUrl: session.url, amount, currency: "usd", livemode: config.livemode, count: allocations.length };
    } finally { lock.releaseLock(); }
  } catch (error) {
    if (validationError && error === validationError) return validationError;
    return { error: "Checkout could not be prepared. Please retry or contact the tournament director. (CHECKOUT_" + stage.toUpperCase().replace(/-/g, "_") + ")" };
  }
}

/** Every running tournament, with only posted rounds, for the public Pairings page. */
function currentTournaments() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("tournaments");
  if (cached) return JSON.parse(cached);
  const list = table("Tournaments").rows.map((r) => tournament(r.Key, false)).filter(Boolean);
  cachePut("tournaments", JSON.stringify(list));
  return list;
}

function databaseTable(name) {
  const stored = databaseTables()[name] || {};
  const header = [...TOURNAMENT_HEADERS[name]];
  for (const r of Object.values(stored)) for (const h of Object.keys(r)) if (!header.includes(h)) header.push(h);
  return { name, col: Object.fromEntries(header.map((h, i) => [h, i])),
    rows: Object.keys(stored).sort().map((id) => ({ ...Object.fromEntries(header.map((h) => [h, stored[id][h] || ""])), row: id })) };
}

function databaseTables() {
  if (!databaseCopy) {
    const stored = firebase_("GET", "tables") || {};
    databaseCopy = Object.fromEntries(Object.entries(stored).map(([name, rows]) => [name,
      Object.fromEntries(Object.entries(rows || {}).map(([id, r]) => [id,
        Object.fromEntries(Object.entries(r || {}).map(([h, v]) => [decodeField(h), String(v)]))]))]));
  }
  return databaseCopy;
}

function decodeField(h) {
  return h.replace(/%(2E|24|23|5B|5D|2F|25)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function deleteContact(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
    const index = id ? rows.findIndex((r) => r[col.ID] === id) : -1;
    if (index < 0) return { error: "That contact is no longer in the Sheet. Reload the contacts." };
    sheet.deleteRow(index + 2);
    touch("contacts");
    return { ok: true, message: `${rows[index][col.Name]} is deleted.` };
  } finally {
    lock.releaseLock();
  }
}

/** Deletes rows from table(t.name). */
function deleteRows(t, rows) {
  if (t.sheet) {
    for (const r of rows.slice().sort((a, b) => b.row - a.row)) t.sheet.deleteRow(r.row);
    return;
  }
  if (!rows.length) return;
  firebase_("PATCH", `tables/${t.name}`, Object.fromEntries(rows.map((r) => [r.row, null])));
  for (const r of rows) delete databaseTables()[t.name][r.row];
}

/** Sets what's taken off an entry's fee, up to all of it; an empty amount or 0 removes it. */
function discount(token, amount, note, td, payPage) {
  amount = String(amount || "").trim().replace(/^\$/, "");
  if (amount && !DOLLARS.test(amount)) return { error: "Enter the discount in dollars, such as 5." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readEntries_();
    const found = findToken(token, { col, rows });
    if (!found) return { error: "No registration matches this." };
    const r = rows[found.index];
    if (assistanceEntry_(token)) return { error: "This registration changed. Check the current entries before trying again." };
    let off = cents(amount);
    let waived = 0;
    if (payPage) {
      const book = readPayments_();
      const error = tdPaymentEntryError(payPage, r, col, book);
      if (error) return { error };
      if (payPage.operation === "waive") {
        const { balanceCents, review } = stripeBalance(r, col, book);
        if (review || balanceCents === null) return { error: "Review this entry's payments before waiving the balance." };
        if (!balanceCents || String(balanceCents) !== payPage.expected) return { error: "The balance changed. Check the entry again." };
        waived = balanceCents;
        off = cents(r[col.Discount]) + waived;
        note = [r[col["Discount note"]], `Waived $${money(waived / 100)}`, String(note || "").trim()].filter(Boolean).join(" - ");
      } else if (String(cents(r[col.Discount])) !== payPage.expected) {
        return { error: "The discount changed. Check the current discount before saving." };
      }
    }
    if (r[col.Amount] !== "" && off > cents(r[col.Amount])) return { error: `A discount can't be more than the fee, $${r[col.Amount]}.` };
    const why = [String(note || "").trim(), td && td.name ? `by ${td.name}` : ""].filter(Boolean).join(", ");
    sheet.getRange(found.index + 2, col.Discount + 1).setNumberFormat("@").setValue(off ? money(off / 100) : "");
    sheet.getRange(found.index + 2, col["Discount note"] + 1).setNumberFormat("@").setValue(off ? why : "");
    clearEntriesCache();
    if (waived) return { ok: true, message: `Waived $${money(waived / 100)} for ${found.name}. No balance remains on this entry.` };
    return { ok: true, message: off ? `${found.name} has a $${money(off / 100)} discount.` : `${found.name}'s discount is removed.` };
  } finally {
    lock.releaseLock();
  }
}

/** US Chess keeps some names in capitals; those are shown with only their first letters capitalized. */
function displayName(member) {
  const name = `${member.firstName || ""} ${member.lastName || ""}`.trim();
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase()) : name;
}

function doGet(e) {
  if (e.parameter.tournaments === "current") return json({ tournaments: currentTournaments() });
  if (e.parameter.entries === "all") return json({ events: allEntries() });
  if (e.parameter.entries) return json({ entries: entries(e.parameter.entries, false) });
  if (e.parameter.withdraw) return withdrawPage(e.parameter.withdraw);
  return ContentService.createTextOutput("Larimer County Chess Club registration. See " + SITE + "/events/");
}

function doPost(e) {
  try {
    const p = e.parameter;
    const maintenance = registrationMaintenance_();
    if (maintenance && !["login", "changes", "registrationMaintenance"].includes(p.action)) {
      return json({ error: "Registration and payments are paused for maintenance.", maintenance: true,
        publishedPaymentViews: paymentViewsEnabled_() && registrationInFirebase_() && paymentLookupReady_() });
    }
    if (p.action === "sendContributionLink") return json(sendContributionLink_(p));
    if (p.action === "openContribution") return json(openContribution_(p));
    if (p.action === "paymentPlayers") return json(paymentPlayers(p));
    if (p.action === "paymentBalances") return json(paymentBalances(p));
    if (p.action === "createPaymentCheckout") return json(createPaymentCheckout(p));
    if (p.action === "returnPaymentCheckout") return json(returnPaymentCheckout(p));
    if (p.action === "quoteCardPayment") return json(quoteCardPayment(p));
    if (p.action === "confirmCardPayment") return json(confirmCardPayment(p));
    if (p.action === "paymentLink") return json(stripePaymentLink(p));
    if (p.action === "dayBeforeReminders") return json(reminderJob_(p));
    if (p.action === "stripeSync") return json(stripeSync(p));
    if (ASSISTANCE_ACTIONS.includes(p.action)) return json(assistanceAction_(p));
    if (!p.action) return json(register(p, false));
    if (p.action === "report") return json(reportResult(p));
    // The Entries page's switch and byes; the desk's carry its sign-in and come through below.
    if (p.action === "toNight" && !p.idToken && !p.password) return json(toNight(p, null));
    if (p.action === "byes" && !p.idToken && !p.password) return json(setByes(p, null));
    if (["arenaAvailable", "arenaChallenge", "arenaReport"].includes(p.action) && !p.idToken && !p.password) return json(arenaByPlayer(p));
    if (p.action === "tdPlayerPayments" && !p.idToken && !p.password) return json({ login: true });
    let td = null;
    if (p.idToken) {
      const finance = ["financePost","financeHistory","financeAccess","peakAccounting","outstandingPayments"].includes(p.action);
      const signedIn = signedInTd(p.idToken, finance ? ["td","finance"] : DESK_ROLES);
      if (signedIn.error) return json(signedIn);
      td = signedIn.td;
    } else {
      const denied = checkPassword(p.password, p.device);
      if (denied) return json({ error: denied, login: true });
    }
    if (TOURNAMENT_WRITES.includes(p.action) && rated(`${p.event}/${p.date}`)) {
      return json({ error: "US Chess has rated this tournament, so it can't change on the desk." });
    }
    switch (p.action) {
      case "financeAccess": return json({ok:true});
      case "financeHistory": return json(financeHistory());
      case "financePost": return json(financePost(p));
      case "peakAccounting": return json(peakAccounting());
      case "outstandingPayments": return json(outstandingPayments());
      case "login": return json(td ? { ok: true, changes: changes(), maintenance, td } : { ok: true, changes: changes(), maintenance });
      case "whoami": return json({ td });
      case "changes": return json({ changes: changes(), maintenance });
      case "refresh": return json(refreshCaches());
      case "choices": return json({ choices: choices() });
      case "createEvent": return json(createEvent(p));
      case "history": return json({ players: history(p.q) });
      case "tdPlayerPayments": return json(tdPlayerPayments(p, td));
      case "people": return json({ players: people() });
      case "contacts": return json(contacts());
      case "donation": return json(giveDonation(p, td));
      case "contactSave": return json(saveContact(p));
      case "contactDelete": return json(deleteContact(p.id));
      case "messages": return json(voiceMessages());
      case "search": return json({ players: search(p.q) });
      case "register": return json(register(p, true, td));
      case "registerHouse": return json(register({ ...p, house: "1" }, true, td));
      case "registrationMaintenance": return json(setRegistrationMaintenance_(p.enabled));
      case "entries": return json({ entries: entries(`${p.event}/${p.date}`, true) });
      case "paymentManagement": return json(paymentManagement_(p));
      case "remove": return json({ message: withdraw(p.token) });
      case "paid": return json(markPaid(p.token, p.amount, p.by, p.donate === "1"));
      case "refund": return json(refund(p.token, p.amount, p.by, td));
      case "discount": return json(discount(p.token, p.amount, p.note, td));
      case "toNight": return json(toNight(p, td || { name: "" }));
      case "byes": return json(setByes(p, td || { name: "" }));
      case "ledger": return json({ ledger: ledgerFor(`${p.event}/${p.date}`) });
      case "incident": return json(logIncident(p, td));
      case "incidents": return json({ incidents: incidentsFor(p.event, p.date) });
      case "tournament": return json({ tournament: tournament(`${p.event}/${p.date}`, true) });
      case "start": return json(startTournament(p, td));
      case "sync": return json(syncPlayers(`${p.event}/${p.date}`));
      case "sections": return json(setSections(p));
      case "section": return json(setSection(p));
      case "extraSection": return json(addExtraSection(p));
      case "extraPlayer": return json(addExtraPlayer(p));
      case "dropSection": return json(dropExtraSection(p));
      case "sectionNames": return json(setSectionNames(p));
      case "timeControl": return json(setTimeControl(p));
      case "round": return json(saveRound(p));
      case "sectionRound": return json(p.sections === undefined ? { error: "Which sections?" } : saveRound(p));
      case "result": return json(saveResult(p));
      case "results": return json(saveResults(p));
      case "byeKind": return json(saveByeKind(p));
      case "out": return json(setOut(p));
      case "removePlayer": return json(removePlayer_(p));
      case "rounds": return json(setRounds(p));
      case "restart": return json(restartTournament(`${p.event}/${p.date}`));
      case "arenaJoin": return json(arenaJoin(p));
      case "arenaLeave": return json(arenaLeave(p));
      case "arenaPair": return json(arenaPair(p));
      case "arenaResult": return json(arenaResult(p));
      case "arenaPact": return json(arenaPact(p));
      case "arenaCancel": return json(arenaCancel(p));
      case "arenaSections": return json(setArenaSections(p));
      default: return json({ error: "Unknown action." });
    }
  } catch (err) {
    console.error(err);
    return json({ error: "Something went wrong. Try again later, or email president@larimerchess.org." });
  } finally {
    publishPaymentViews_();
  }
}

/** Takes off an extra rated games section added by mistake, with any of its rounds saved but not posted. */
function dropExtraSection(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    const line = t.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    const defs = sectionsOf(line);
    const def = defs.find((s) => s.extra && s.name === p.section);
    if (!def) return { error: "No such extra games section." };
    const rows = table("Rounds");
    const mine = rows.rows.filter((r) => r.Key === key && r.Section === def.name);
    if (mine.some((r) => r.Posted)) return { error: `${def.name} has posted pairings, so it stays; lower its rounds to stop it.` };
    deleteRows(rows, mine);
    saveSections(t, key, line, defs.filter((s) => s !== def));
    clearTournamentCache(key);
    return { ok: true, message: `${def.name} is taken off.` };
  } finally {
    lock.releaseLock();
  }
}

function encodeFields(fields) {
  const encode = (h) => h.replace(/[.$#[\]/%]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return Object.fromEntries(Object.entries(fields).map(([h, v]) => [encode(h), v]));
}

/** The entry list for a key. A club night's list includes the month's registrations; a month's
 *  includes each night's. The TD desk also gets what only the Sheet should show. */
function entries(key, td, read, paymentToken) {
  const cache = CacheService.getScriptCache();
  const useCache = !td && !read;
  const cacheKey = useCache && entriesKey(key);
  const cached = useCache && cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const [event, date] = String(key).split("/");
  const data = read || readEntries_();
  const { col, rows } = data;
  const protectedTokens = td ? assistanceProtectedTokens_() : null;
  const book = td ? readPayments_() : null;
  const paymentStatus = td ? null : read?.paymentStatus || entryPaymentStatus(data);
  const logged = read ? read.logged : readIncidents().rows;
  const placed = read ? read.placed : sectionsByKey();
  const sectionOf = placed[key] || (date.length === 10 && placed[`${event}/${date.slice(0, 7)}`]) || {};
  const outReason = (id) => {
    const out = logged.find((i) => i.event === event && i.date === date && i["us chess id"] === id
      && OUT_FOR_THE_DATE.includes(i.action));
    if (out) return out.action;
    const bar = barred(id, date.length === 7 ? date + "-01" : date, logged);
    return bar ? "Barred from club events" : "";
  };
  const card = td && prices().fees.card;
  const ledger = td && ledgerByToken(book);
  const list = rows
    .filter((r) => (!paymentToken || r[col.Token] === paymentToken) && r[col.Event] === event && active(r[col.Status]) && (r[col.Date] === date
      || (date.length === 7 && r[col.Date].startsWith(date + "-"))
      || (date.length === 10 && r[col.Date] === date.slice(0, 7))))
    .map((r) => ({ r, out: outReason(r[col["US Chess ID"]]) }))
    .filter(({ out }) => td || !out)
    .map(({ r, out }) => {
      const entry = { name: r[col.Name], id: r[col["US Chess ID"]], rating: r[col["Regular rating"]],
        for: r[col.Date].length === 7 ? "Whole month" : nightLabel(r[col.Date]) };
      if (paymentStatus?.settled.has(r)) {
        entry.entryPaid = true;
        if (!paymentStatus.unsettledPlayers.has(entry.id)) entry.paidUp = true;
      }
      if (sectionOf[entry.id]) entry.section = sectionOf[entry.id];
      const byes = byeList(r[col.Byes]);
      if (byes.length) entry.byes = byes;
      const zeros = byeList(r[col["Zero-point byes"]]);
      if (zeros.length) entry.zeroByes = zeros;
      if (td) {
        const token = r[col.Token];
        if (r[col["House player"]] === "yes") entry.house = true;
        Object.assign(entry, { out, category: r[col.Category], email: r[col.Email], expires: r[col["Membership expires"]],
          addedBy: r[col["Added by"]], token, date: r[col.Date], phone: r[col.Phone] });
        if (protectedTokens.has(token) || (!paymentToken && stripeBalance(r, col, book, undefined, ledger).balanceCents === 0)) {
          return { ...entry, settled: true, balance: "0", card: "" };
        }
        const held = ledger[token] || { entry: 0, rating: 0, donation: 0, credit: 0, refunded: 0 };
        const credit = held.credit / 100;
        const off = cents(r[col.Discount]);
        const fee = r[col.Amount] === "" ? null : cents(r[col.Amount]) - off;
        const due = fee === null ? "" : money(Math.max(0, fee - held.credit) / 100);
        const kept = held.entry + held.rating;
        // A refund gives back what's over the fee, so it never adds to what's still owed.
        const balance = fee === null ? "" : money(Math.max(0, fee - kept - held.refunded) / 100);
        Object.assign(entry, { amount: r[col.Amount], paid: r[col.Paid],
          paidOn: r[col["Paid on"]], paidBy: r[col["Paid by"]] || "", paymentReview: r[col["Payment review"]] || "",
          credit: credit ? money(credit) : "", due, balance,
          card: balance === "" || balance === "0" ? "" : money(cardTotal(Number(balance), card)),
          discount: off ? money(off / 100) : "", discountNote: r[col["Discount note"]] || "",
          refunded: held.refunded ? money(held.refunded / 100) : "", donation: held.donation ? money(held.donation / 100) : "", refundable: kept > 0 ? money(kept / 100) : "",
          over: fee !== null && kept > fee ? money((kept - fee) / 100) : "" });
      }
      return entry;
    })
    .sort((a, b) => (parseInt(b.rating) || 0) - (parseInt(a.rating) || 0) || a.name.localeCompare(b.name));
  if (useCache) cachePut(cacheKey, JSON.stringify(list));
  return list;
}

function paymentManagement_(p) {
  if (!p.token) return { error: "No registration matches this." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const [entry] = entries(`${p.event}/${p.date}`, true, null, p.token);
    return entry ? { ok: true, entry } : { error: "No registration matches this." };
  } finally {
    lock.releaseLock();
  }
}

/** The entry lists' copies are kept under a version, so one change clears them all: a new version. */
function entriesKey(key) {
  const cache = CacheService.getScriptCache();
  let version = cache.get("entriesVersion");
  if (!version) {
    version = Utilities.getUuid().slice(0, 8);
    cache.put("entriesVersion", version, PUBLIC_CACHE);
  }
  return `entries:v4:${version}:${key}`;
}

/** The Entries page open on an entry's list. It lists a month's entries under each night, so a month opens on
 *  its first still to come. */
function entriesLink(key, event) {
  const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  const night = event.kind === "month" && monthNights(key).find((d) => d >= today);
  return `${SITE}/entries/?event=${night ? `${event.event}/${night}` : key}`;
}

function entryPaymentStatus({ col, rows }) {
  const protectedTokens = assistanceProtectedTokens_();
  const book = readPayments_(), ledger = ledgerByToken(book), payments = new Map();
  for (const row of book.rows) {
    if (!payments.has(row.Token)) payments.set(row.Token, []);
    payments.get(row.Token).push(row);
  }
  const settled = new Set();
  const unsettledPlayers = new Set();
  for (const row of rows) {
    if (!active(row[col.Status])) continue;
    const token = row[col.Token];
    if (protectedTokens.has(token) || stripeBalance(row, col, book, payments.get(token) || [], ledger).balanceCents === 0) settled.add(row);
    else unsettledPlayers.add(row[col["US Chess ID"]]);
  }
  return { settled, unsettledPlayers };
}

function fetchPaymentLookupGroups_(keys) {
  if (!keys.length) return [];
  const headers = { Authorization: "Bearer " + ScriptApp.getOAuthToken() };
  const requests = keys.map(key => ({
    url: `${firebaseUrl()}/${PAYMENT_LOOKUP_PATH}/${key}.json`, headers, muteHttpExceptions: true,
  }));
  const groups = [];
  for (let start = 0; start < requests.length; start += 50) {
    for (const response of UrlFetchApp.fetchAll(requests.slice(start, start + 50))) {
      if (response.getResponseCode() !== 200) throw new Error("Firebase payment lookup failed");
      groups.push(JSON.parse(response.getContentText()));
    }
  }
  return groups;
}

// All journal and reservation writers share the Apps Script lock with checkout.
function filingAvailable(paths) {
  const journal = firebase_("get", paths.journal) || {}, holds = firebase_("get", paths.holds) || {};
  const raised = Object.values(journal).flatMap(tx => tx.lines).filter(l => l.fund === "filing").reduce((n,l) => n + Math.max(0,l.raised ?? l.donation ?? 0), 0);
  return 27500 - raised - Object.values(holds).reduce((n,h) => n + h.amount, 0);
}

function financeDeskEntry(row) {
  if (row["Stripe intent"] || row["Stripe session"]) return null;
  const gross = cents(row.Received), gift = cents(row.Donation);
  if (!gross && !gift) return null;
  const lines = [];
  let purpose = [row.Event,row.Method,row.Type].filter(Boolean).join(" ");
  if (row.Method === "card") {
    lines.push({fund:"reconciliation",gross});
    purpose += " (historical card receipt awaiting actual fee and allocation)";
  } else {
    if (gift) lines.push({fund:"general",gross:gift,donation:gift});
    if (gross !== gift) lines.push({fund:"tournaments",gross:gross-gift});
  }
  return {date:row.Recorded.slice(0,10),purpose,lines};
}

function peakAccounting() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Peak summary");
  const [stamp = [], headings = [], ...rows] = sheet?.getDataRange().getValues() || [];
  const fields = {
    outstanding: "Balance due Peak",
    remittable: "Available to remit",
    awaiting: "Peak debt awaiting player payment",
    other: "Other or unverified Peak debt",
    paid: "Paid to Peak",
  };
  const index = name => headings.indexOf(name);
  if (stamp[0] !== "Updated" || !Number.isFinite(Date.parse(stamp[1])) ||
      ["Period", "Status", ...Object.values(fields)].some(name => index(name) === -1)) {
    return { error: "The Peak report is unavailable. Contact the Treasurer." };
  }
  const months = [];
  for (const row of rows) {
    const period = row[index("Period")];
    if (period === "") continue;
    const status = row[index("Status")];
    const amounts = Object.entries(fields).map(([key, name]) => [key, row[index(name)]]);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || !["Calculated", "Review required"].includes(status) ||
        amounts.some(([, value]) => typeof value !== "number" || !Number.isSafeInteger(cents(value)))) {
      return { error: "The Peak report contains an incomplete month. Contact the Treasurer." };
    }
    months.push({ period, review: status === "Review required",
      ...Object.fromEntries(amounts.map(([key, value]) => [key, cents(value)])) });
  }
  return { ok: true, updated: stamp[1], months };
}

function financeHistory() {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const patch = {};
    for (const row of readPayments_().rows) {
      const entry = financeDeskEntry(row);
      if (entry) patch["desk-"+row["No."]] = entry;
    }
    const sheets = SpreadsheetApp.getActiveSpreadsheet();
    const summary = sheets.getSheetByName("Peak summary")?.getDataRange().getValues() || [];
    const payments = sheets.getSheetByName("Peak payments")?.getDataRange().getValues() || [];
    for (const [period,status,due] of summary.slice(2)) {
      if (!due) continue;
      const month = period instanceof Date ? Utilities.formatDate(period,TZ,"yyyy-MM") : String(period);
      if (!/^\d{4}-\d{2}$/.test(month) || !Number.isFinite(Number(due))) throw Error("Check the Peak summary before importing.");
      patch["peak-due-"+month] = {date:month, purpose:"Peak venue charges ("+status+")", lines:[{fund:"tournaments",owed:cents(due)}]};
    }
    payments.slice(1).forEach(([period,date,amount],index) => {
      if (!amount) return;
      if (!Number.isFinite(Number(amount))) throw Error("Check the Peak payment amount.");
      const day = date instanceof Date ? Utilities.formatDate(date,TZ,"yyyy-MM-dd") : String(date);
      patch["peak-paid-"+index] = {date:day,purpose:"Payment to Peak",lines:[{fund:"tournaments",spent:cents(amount),owed:-cents(amount)}]};
    });
    const oldKeys = Object.keys(firebase_("get","public/finance",undefined,"shallow=true") || {});
    for (const key of oldKeys) if (key.startsWith("peak-") && !(key in patch)) patch[key] = null;
    const obligations = [
      ["2026-10-08","US Chess affiliation",4000],["2026-10-11","Colorado incorporation",5000],
      ["2026-11-01","Google services",311],["2026-11-02","October US Chess rating fees",525]
    ];
    for (const [date,purpose,owed] of obligations) patch["owed-"+date] = {date,purpose:purpose+" paid by Jared Hall",lines:[{fund:"general",owed}]};
    firebase_("patch","public/finance",patch);
    return {ok:true,count:Object.keys(patch).length};
  } finally { lock.releaseLock(); }
}

function financeKey(record) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,record.paymentIntentId).map(b => ("0"+(b&255).toString(16)).slice(-2)).join("");
}

function financeLines(gifts, gross, fee, reserved) {
  const giftTotal = gifts.reduce((n,g) => n + g.amount, 0);
  const giftFee = Math.min(fee, giftTotal);
  const shares = gifts.map(g => ({...g, fee: Math.floor(g.amount * giftFee / giftTotal), remainder: g.amount * giftFee % giftTotal}));
  let pennies = giftFee - shares.reduce((n,g) => n + g.fee, 0);
  for (const g of shares.slice().sort((a,b) => b.remainder - a.remainder)) if (pennies-- > 0) g.fee++;
  const lines = [];
  if (gross > giftTotal || fee > giftFee) lines.push({fund:"tournaments", gross:gross-giftTotal, fee:fee-giftFee});
  for (const g of shares) {
    const net = g.amount - g.fee;
    const excess = g.fund === "filing" ? Math.max(0, net - reserved) : 0;
    if (excess && !g.overflow) throw Error("Filing allocation exceeds reservation");
    lines.push({fund:g.fund, gross:g.amount-excess, fee:g.fee, donation:net-excess});
    if (excess) lines.push({fund:"general", gross:excess, donation:excess});
  }
  return lines;
}

function financePaths(live) {
  return { journal: live ? "public/finance" : "financeTest/journal", holds: live ? "financeHolds" : "financeTest/holds" };
}

function financePost(p) {
  const amount = Number(p.cents);
  if (![...FINANCE_FUNDS,"tournaments","reconciliation"].includes(p.fund) || !["expense","donation","income","liability","reimbursement","refund","transfer","allocateGift","fee"].includes(p.kind) ||
      !Number.isSafeInteger(amount) || amount <= 0 || amount > 99999999 || !/^\d{4}-\d\d-\d\d$/.test(p.date) ||
      !String(p.purpose || "").trim() || p.purpose.length > 240 || !/^[a-z0-9-]{36}$/.test(p.requestId)) return {error:"Check the entry details."};
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const paths = financePaths(true), path = paths.journal + "/" + p.requestId;
    const line = {fund:p.fund};
    const lines = [line];
    if (["donation","income"].includes(p.kind)) line.gross = amount;
    if (["refund","expense","reimbursement"].includes(p.kind)) line.spent = amount;
    if (p.kind === "liability") line.owed = amount;
    if (p.kind === "reimbursement") line.owed = -amount;
    if (p.kind === "donation") line.donation = amount;
    if (p.kind === "fee") line.fee = amount;
    if (["transfer","allocateGift"].includes(p.kind)) {
      if (![...FINANCE_FUNDS,"tournaments","reconciliation"].includes(p.destination) || p.destination === p.fund) return {error:"Choose a different destination fund."};
      line.transfer = -amount;
      const credit = {fund:p.destination,transfer:amount};
      if (p.kind === "allocateGift") credit.donation = amount;
      lines.push(credit);
    }
    const entry = {date:p.date, purpose:p.purpose.trim(), lines};
    const previous = firebase_("get",path);
    if (previous) return previous.date === entry.date && previous.purpose === entry.purpose && previous.lines.length === lines.length && lines.every((l,i) => Object.keys({...previous.lines[i],...l}).every(k => previous.lines[i][k] === l[k])) ? {ok:true} : {error:"Request already recorded with different details."};
    if (lines.some(l => l.fund === "filing" && (l.gross > 0 || l.transfer > 0) && !l.donation))
      return {error:"Record incoming filing contributions as donations so they count toward the cap."};
    if (lines.some(l => l.fund === "filing" && l.donation) && amount > filingAvailable(paths)) return {error:"Amount exceeds available filing fund capacity."};
    firebase_("put",path,entry);
    return {ok:true};
  } finally { lock.releaseLock(); }
}

function findToken(token, { col, rows } = readEntries_()) {
  const index = token ? rows.findIndex((r) => r[col.Token] === token) : -1;
  if (index < 0) return null;
  const r = rows[index];
  return { index, name: r[col.Name], event: r[col.Event], date: r[col.Date], status: r[col.Status] };
}

/** Calls the database's REST API at a path ("" for the root) as the account the script runs as. */
function firebase_(method, path, body, query) {
  const options = { method: method.toLowerCase(), headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true };
  if (body !== undefined) {
    options.contentType = "application/json";
    options.payload = JSON.stringify(body);
  }
  const response = UrlFetchApp.fetch(`${firebaseUrl()}/${path}.json${query ? "?" + query : ""}`, options);
  if (response.getResponseCode() !== 200) {
    throw new Error(`Firebase ${method} /${path}: ${response.getResponseCode()} ${response.getContentText().slice(0, 200)}`);
  }
  return JSON.parse(response.getContentText());
}

function firebaseUrl() {
  if (firebaseBase === null) {
    firebaseBase = (PropertiesService.getScriptProperties().getProperty("FIREBASE_URL") || "").trim().replace(/\/+$/, "");
  }
  return firebaseBase;
}

/** The Firebase account an ID token belongs to, { email, emailVerified, name }, or { error, login }. Google's
 *  answer is kept under the token's hash until the token expires, or an hour at most; an unverified one isn't,
 *  so confirming the address takes effect at once. */
function firebaseUser(idToken) {
  const expired = { error: "Your sign-in has expired. Sign in again.", login: true };
  let exp = 0;
  try {
    const part = String(idToken).split(".")[1];
    const bytes = Utilities.base64DecodeWebSafe(part + "===".slice((part.length + 3) % 4));
    exp = Number(JSON.parse(Utilities.newBlob(bytes).getDataAsString()).exp) || 0;
  } catch (err) {
    return expired;
  }
  const seconds = Math.min(3600, Math.floor(exp - Date.now() / 1000));
  if (seconds < 1) return expired;
  const cache = CacheService.getScriptCache();
  const key = "idToken:" + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(idToken)));
  const kept = cache.get(key);
  if (kept) return JSON.parse(kept);
  const apiKey = PropertiesService.getScriptProperties().getProperty("FIREBASE_API_KEY");
  if (!apiKey) return { error: "Sign-in isn't set up yet.", login: true };
  const response = UrlFetchApp.fetch(`${IDENTITY_LOOKUP}?key=${encodeURIComponent(apiKey)}`, { method: "post",
    contentType: "application/json", payload: JSON.stringify({ idToken }), muteHttpExceptions: true });
  const code = response.getResponseCode();
  if (code !== 200 && code !== 400) {
    console.error(`Firebase sign-in check: ${code} ${response.getContentText()}`);
    return { error: "Your sign-in couldn't be checked just now. Try again in a minute." };
  }
  const user = code === 200 && (JSON.parse(response.getContentText()).users || [])[0];
  const outcome = user && user.email ? { email: user.email, emailVerified: user.emailVerified === true, name: user.displayName || "" }
    : expired;
  if (outcome.emailVerified || outcome === expired) cache.put(key, JSON.stringify(outcome), seconds);
  return outcome;
}

/**
 * Fits a tournament's sections, defs, to their players after either changes, and returns its rounds: a round robin
 * that hasn't started keeps its order by lot (30A), a new player drawn into it and one who left taken out (one without
 * an order, a quad's, starts from their numbers, drawn when the quads were made), and plays the rounds its players
 * need. Once a section has rounds of its own, every section carries its last round; without, they share the tournament's.
 */
function fitSections(key, line, defs) {
  const players = table("Players").rows.filter((r) => r.Key === key);
  const rounds = table("Rounds").rows.filter((r) => r.Key === key);
  const paired = rounds.reduce((m, r) => Math.max(m, Number(r.Round)), 0);
  const planned = Number(line.Rounds) || 0;
  for (const d of defs) {
    const format = formatOf(line, d);
    if (!ROUND_ROBINS.includes(format)) {
      delete d.order;
      continue;
    }
    if (sectionStarted(d, rounds)) continue;
    const ids = membersOf(d, players);
    const order = d.order ? d.order.filter((id) => ids.includes(id)) : ids.slice();
    for (const id of ids) if (!order.includes(id)) order.splice(Math.floor(Math.random() * (order.length + 1)), 0, id);
    d.order = order;
    d.last = (Number(d.first) || 1) + Math.max(roundRobinRounds(order.length, format), 1) - 1;
  }
  if (!defs.some((d) => d.extra || ROUND_ROBINS.includes(formatOf(line, d)))) {
    const shared = Math.max(lastRound(defs) || planned, paired);
    for (const d of defs) delete d.last;
    return shared;
  }
  for (const d of defs) if (!d.last) d.last = Math.max(planned, paired, 1);
  return lastRound(defs);
}

/** A section's format: its own, or as pairing.js's sections() gives one without, a quad's a round robin. */
function formatOf(info, def) {
  if (def && FORMAT_NAMES[def.format]) return def.format;
  return def && !def.extra && info.Format === "quad" ? "rr" : "swiss";
}

/** The players' wait starts again once their game ends. Callers hold the script lock. */
function freePlayers(key, ids) {
  const queue = queues()[key] || [];
  if (queue.some((q) => ids.includes(q.id))) setQueue(key, queue.map((q) => (ids.includes(q.id) ? { ...q, since: stamp() } : q)));
}

/** Why the player (their Players row) can't have a full-point bye in round n of the section, or "". */
function fullByeProblem(key, info, player, n, section, rows) {
  if (extraNames(info).includes(section)) return "An extra games section gives no full-point bye (28M4); make the round unplayed.";
  if (roundRobinSection(info, section)) return "A round robin gives no full-point bye: its table pairs everyone.";
  const id = player["US Chess ID"];
  const here = rows.filter((r) => r.Key === key && fullRow(r) && r.Section === section);
  if (here.some((r) => Number(r.Round) === n && r.White !== id)) return "Only the odd player has a full-point bye, one in each section's round (28L1).";
  const before = here.find((r) => r.White === id && Number(r.Round) !== n);
  if (before) return `${player.Name} had a full-point bye in ${roundName(info, Number(before.Round))}, and 28L3 allows one.`;
  return "";
}

/** Records a donation to the club apart from any entry, from the contact p.contact or, with none,
 *  anonymous: the ledger row's Token is the contact's ID and its Event blank. A negative amount
 *  corrects a mistake. By card, the card fee comes out of what was given. */
function giveDonation(p, td, playerId) {
  const amount = String(p.amount || "").trim().replace(/^\$/, "");
  if (!DOLLARS.test(amount.replace(/^-/, "")) || !cents(amount)) return { error: "Enter the amount given, such as 20." };
  const method = p.by || "cash";
  if (!METHODS.includes(method)) return { error: "Choose how it was given." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    let party = { Event: "", Date: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"), "US Chess ID": "", Name: "Anonymous" };
    let book;
    let token = p.contact || "";
    if (playerId) {
      book = readPayments_();
      token = `pay-donation-${p.requestId}`;
      const previous = book.rows.find(row => row.Token === token);
      if (previous) {
        if (previous["US Chess ID"] !== playerId || cents(previous.Received) !== cents(amount) || previous.Method !== method) {
          return { error: "That donation request was already used." };
        }
        return { ok: true, message: `Recorded a $${previous.Donation} donation from ${previous.Name}.` };
      }
      const { col, rows } = readEntries_();
      const player = tdPaymentPlayerRows(playerId, col, rows)[0];
      if (!player) return { error: "No registration matches this US Chess ID." };
      party = { ...party, "US Chess ID": playerId, Name: player[col.Name] };
    } else if (p.contact) {
      const { col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
      const r = rows.find((x) => x[col.ID] === p.contact);
      if (!r) return { error: "That contact is no longer in the Sheet. Reload the contacts." };
      party = { ...party, "US Chess ID": r[col["US Chess ID"]], Name: r[col.Name] };
    }
    const received = cents(amount);
    const split = allocate(Math.abs(received), method, 0, 0, prices().fees.card);
    const sign = Math.sign(received);
    const note = [String(p.note || "").trim(), td && td.name ? `By ${td.name}` : ""].filter(Boolean).join(". ");
    addPayment_(book || readPayments_(), token, party, { Type: sign > 0 ? "donation" : "correction", Method: method, Received: received,
      "Card fee": sign * split["Card fee"], Donation: sign * split["Entry fee"], Note: note });
    touch("contacts");
    const gift = money(split["Entry fee"] / 100);
    return { ok: true, message: sign > 0 ? `Recorded a $${gift} donation from ${party.Name}${split["Card fee"] ? ", after the card fee" : ""}.`
      : `Took $${gift} off ${party.Name}'s donations.` };
  } finally {
    lock.releaseLock();
  }
}

/** Why the player (their Players row) can't have a half-point bye in round n, or "": rows are the
 *  tournament's Rounds rows, and asked the rounds the player asked for. */
function halfByeProblem(key, info, player, n, rows, asked) {
  if (info.Format !== "swiss") return "This tournament has no half-point byes.";
  const last = lastRoundOf(info, player.Section);
  if (!offersHalfBye(clubEvents()[key], n, last)) {
    return `The event's page offers no half-point byes, so only the first half's rounds have them (22C1), and ${roundName(info, n)} isn't one.`;
  }
  const extras = extraNames(info);
  const others = [...new Set([...rows.filter((r) => r.Key === key && r.White === player["US Chess ID"] && halfRow(r) && !extras.includes(r.Section))
    .map((r) => Number(r.Round)), ...asked])].filter((x) => x !== n).sort((a, b) => a - b);
  if (others.length >= HALF_BYE_LIMIT) {
    return `${player.Name} already has or asked for a half-point bye, in ${roundName(info, others[0])}, and the event allows one per player.`;
  }
  if (n === last && n > 1 && !asked.includes(n)) return `${player.Name} didn't request a half-point bye before the second-to-last round started.`;
  return "";
}

/** Players who have registered before, by US Chess ID or by every word of a name. The desk before it
 *  searched as you type asked this on each keystroke. */
function history(q) {
  q = String(q || "").trim().toLowerCase();
  if (q.length < 2) return [];
  const words = q.split(/\s+/);
  return people().filter((p) => (/^\d+$/.test(q) ? p.id.startsWith(q) : words.every((w) => p.name.toLowerCase().includes(w))))
    .slice(0, 12);
}

/** The TD desk's list of what was logged for a key, newest first; a night's includes bars in force. */
function incidentsFor(event, date) {
  return readIncidents().rows
    .filter((i) => (i.event === event && (i.date === date || i.date.startsWith(date + "-")))
      || (i.action === "Barred from club events" && (!i.until || i.until >= (date.length === 7 ? date + "-01" : date))))
    .map((i) => ({ logged: i.logged, name: i.name, id: i["us chess id"], action: i.action, round: i.round,
      reason: i.reason, td: i.td, until: i.until, date: i.date }))
    .reverse();
}

function indexedPaymentTab_(key, groups) {
  const headings = paymentLookupFields_(key);
  const col = Object.fromEntries(headings.map((heading, index) => [heading, index]));
  const rows = groups.flatMap(group => Object.entries(group?.[key] || {}))
    .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
    .map(([, fields]) => headings.map((_, index) => fields[`c${index + 1}`] ?? ""));
  return { col, rows };
}

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

/** What the script last heard from US Chess about a player, from the script property player:<id>:
 *  Category, Checked on, and For the date from ageCategory; Floor, Prior games, Prior sweep, State,
 *  and Record checked on from priorRecords. {} for a player not heard about, or deleted to be asked again. */
function knownPlayer(id) {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty("player:" + id) || "{}");
  } catch (err) {
    return {};
  }
}

/** A section's last round: the tournament's, or the section's own once it has an extra games section. */
function lastRoundOf(info, section) {
  const def = sectionsOf(info).find((d) => d.name === section && !d.extra);
  return Number(def && def.last) || Number(info.Rounds) || 0;
}

/** 28K: a late entrant's Rounds rows for the rounds of their section posted before they joined: a half-point
 *  bye in the first that offers one (offersHalfBye), unless the byes they asked for already take the one a
 *  player may have. A round with no row is unplayed. */
function lateByes(key, info, player) {
  const id = player["US Chess ID"], section = player.Section || "";
  const last = lastRoundOf(info, section);
  const event = clubEvents()[key];
  const posted = {};
  for (const r of table("Rounds").rows) if (r.Key === key && r.Posted && (r.Section || "") === section) posted[r.Round] = r.Posted;
  const room = HALF_BYE_LIMIT - byeList(player.Byes).length;
  return Object.keys(posted).map(Number).filter((n) => n <= last && offersHalfBye(event, n, last))
    .sort((a, b) => a - b).slice(0, Math.max(0, room))
    .map((n) => ({ Key: key, Round: String(n), Board: "", White: id, Black: "", Result: "", "Bye points": String(BYE_KINDS.half),
      Posted: posted[n], Section: section || "", "Bye kind": "half" }));
}

/** What each registration holds in the ledger, in cents: received, entry, rating, card, donation, credit
 *  (what credits moved in, or out when negative), and refunded. */
function ledgerByToken(book) {
  const held = {};
  const rows = (book || readPayments_()).rows;
  const reversed = new Set(rows.map((x) => x.Reverses).filter(Boolean));
  for (const x of rows) {
    if (!held[x.Token]) held[x.Token] = { received: 0, entry: 0, rating: 0, card: 0, donation: 0, credit: 0, refunded: 0 };
    const h = held[x.Token];
    h.received += cents(x.Received);
    h.entry += cents(x["Entry fee"]);
    h.rating += cents(x["Rating fee"]);
    h.card += cents(x["Card fee"]);
    h.donation += cents(x.Donation);
    if (x.Type === "credit") h.credit += cents(x["Entry fee"]) + cents(x["Rating fee"]);
    if (x.Type === "refund" && !reversed.has(x["No."])) h.refunded -= cents(x.Received);
  }
  return held;
}

/** The ledger's totals for a key, for the TD desk: received by method, and how it splits. A month
 *  includes its nights. For a tournament, US Chess's charge for the rated games played so far,
 *  while the tournament spreadsheet still has them. */
function ledgerFor(key) {
  const [event, date] = String(key).split("/");
  const rows = readPayments_().rows.filter((x) => x.Event === event
    && (x.Date === date || (date.length === 7 && x.Date.startsWith(date + "-"))));
  const total = (field, keep) => money(rows.filter(keep || (() => true)).reduce((n, x) => n + cents(x[field]), 0) / 100);
  const received = Object.fromEntries(METHODS.map((m) => [m, total("Received", (x) => x.Method === m)]));
  const games = ratedGames(key);
  const uschess = prices().fees.uschess;
  return { received, entry: total("Entry fee"), rating: total("Rating fee"), card: total("Card fee"), donation: total("Donation"), games,
    uschess: games === null ? "" : money(Math.max(uschess.minimum, Math.round(games * uschess.game * 100) / 100)) };
}

function letters(s) {
  return String(s || "").normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase();
}

function livePendingPayments(book, baskets = stripeBaskets_(), quotes = stripeCardQuotes_()) {
  const pending = stripeCardPendingTokens(book, undefined, true, quotes);
  for (const token of stripeBasketPendingTokens(baskets, book, true)) pending.add(token);
  return pending;
}

/** Takes the script lock for a tournament change. The database is read again under it, since another
 *  execution may have changed it while this one waited. */
function lockTournaments() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  databaseCopy = null;
  databaseQueues = null;
  return lock;
}

/** Logs a TD action from the desk. Taking a player off a date needs that date, not a whole month.
 *  The TD named is the one the desk sends, or else the TD signed in. */
function logIncident(p, signedIn) {
  const key = `${p.event}/${p.date}`;
  const event = clubEvents()[key];
  if (!event) return { error: "That event isn't open." };
  if (!ACTIONS.includes(p.action_taken)) return { error: "Choose what happened." };
  if (event.kind === "month" && p.action_taken !== "Barred from club events") {
    return { error: "Choose the night it happened, not the whole month." };
  }
  const reason = String(p.reason || "").trim();
  const tdName = String(p.td || "").trim() || (signedIn ? signedIn.name : "");
  if (!reason || !tdName) return { error: "Say what happened and who you are." };
  const until = String(p.until || "").trim();
  if (until && !/^\d{4}-\d\d-\d\d$/.test(until)) return { error: "Until is a date, such as 2027-01-31." };
  const id = String(p.id || "").trim();
  const member = /^\d{8}$/.test(id) && lookup(id);
  if (!member) return { error: "Pick the player from the entries." };
  const name = displayName(member);
  const row = { Logged: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"), Event: p.event, Date: p.date,
    "US Chess ID": id, Name: name, Action: p.action_taken, Round: String(p.round || "").trim(), Reason: reason,
    TD: tdName, Until: p.action_taken === "Barred from club events" ? until : "" };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col } = readIncidents();
    appendText(sheet, col, row);
    clearEntriesCache();
  } finally {
    lock.releaseLock();
  }
  if (OUT_FOR_THE_DATE.includes(row.Action) || row.Action === "Barred from club events") {
    MailApp.sendEmail({
      to: "president@larimerchess.org",
      name: "Larimer County Chess Club",
      subject: `${row.Action}: ${name}, ${event.name}, ${event.label}`,
      body: [
        `${tdName} logged on the TD desk: ${row.Action}.`,
        `Player: ${name}, US Chess ID ${id}`,
        `Event: ${event.name}, ${event.label}${row.Round ? ", round " + row.Round : ""}`,
        row.Until ? `Until: ${row.Until}` : "",
        `What happened: ${reason}`,
        "The Safe Play policy, §8, needs the Senior Authority's written account within two days, and conduct the "
          + "US Chess Safe Play Policy prohibits must also be reported to US Chess (§7). A bar from club events is "
          + "the President's to impose, pending Board review.",
      ].filter(Boolean).join("\n\n"),
    });
  }
  return { ok: true, message: `Logged: ${row.Action}, ${name}.` };
}

/** A member from US Chess; null if there is none, undefined if US Chess didn't answer. */
function lookup(id) {
  const response = UrlFetchApp.fetch(`${MEMBERS}/${id}`, { muteHttpExceptions: true });
  if (response.getResponseCode() === 404) return null;
  if (response.getResponseCode() !== 200) return undefined;
  return JSON.parse(response.getContentText());
}

/** Records what a player paid at the door and how, or, when amount is empty, marks them unpaid with
 *  corrections that cancel their payments. Paid is the total of their payments, and Paid by each way they paid. */
function markPaid(token, amount, by, donate, payPage) {
  amount = String(amount || "").trim().replace(/^\$/, "");
  if (amount && !DOLLARS.test(amount)) return { error: "Enter the amount paid, such as 15." };
  // The desk before payment methods sent nothing for a payment that wasn't by card.
  const method = by || "cash";
  if (!METHODS.includes(method)) return { error: "Choose how they paid." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readEntries_();
    const row = findToken(token, { col, rows });
    if (!row) return { error: "No registration matches this." };
    const r = rows[row.index];
    if (assistanceEntry_(token)) return { error: "This registration changed. Check the current entries before trying again." };
    const book = readPayments_();
    const mine = book.rows.filter((x) => x.Token === token);
    if (payPage) {
      const error = tdPaymentEntryError(payPage, r, col, book);
      if (error) return { error };
      if (stripeBalance(r, col, book, mine).balanceCents !== cents(amount)) {
        return { error: "The balance changed. Check the current balance before recording a payment." };
      }
    }
    let donation = 0;
    if (amount) {
      const event = clubEvents()[`${row.event}/${row.date}`];
      const listed = r[col["Rating fee"]];
      const fee = listed !== "" ? Number(listed) : event ? ratingFee(event, prices().fees) : null;
      const split = allocate(cents(amount), method, fee === null ? null : cents(fee), sum(mine, "Rating fee"), prices().fees.card);
      if (donate) {
        if (r[col.Amount] === "") return { error: "The fee isn't known, so what's over it can't be told. Set the category first." };
        const owed = Math.max(0, cents(r[col.Amount]) - cents(r[col.Discount]) - sum(mine, "Entry fee") - sum(mine, "Rating fee"));
        donation = Math.max(0, split["Entry fee"] + split["Rating fee"] - owed);
        // The rating fee is covered first, so what's over the fee is in the entry fee unless that is short.
        const fromEntry = Math.min(donation, split["Entry fee"]);
        split["Entry fee"] -= fromEntry;
        split["Rating fee"] -= donation - fromEntry;
        split.Donation = donation;
      }
      addPayment_(book, token, partyOf(r, col), { Type: "payment", Method: method, Received: cents(amount), ...split,
        Note: fee === null ? "Rating fee unknown, so all of it counted as entry fee." : "" });
    } else {
      const reversed = new Set(mine.map((x) => x.Reverses).filter(Boolean));
      for (const x of mine.filter((x) => (x.Type === "payment" || x.Type === "refund") && !reversed.has(x["No."]))) {
        addPayment_(book, token, partyOf(r, col), { Type: "correction", Method: x.Method, Received: -cents(x.Received),
          "Entry fee": -cents(x["Entry fee"]), "Rating fee": -cents(x["Rating fee"]), "Card fee": -cents(x["Card fee"]),
          Donation: -cents(x.Donation), Reverses: x["No."], Note: "Marked unpaid" });
      }
    }
    const when = amount ? Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm") : "";
    const paid = amount ? money((cents(r[col.Paid]) + cents(amount)) / 100) : "";
    const before = String(r[col["Paid by"]] || "").split(", ").filter(Boolean);
    const by = amount ? [...new Set([...before, method])].join(", ") : "";
    sheet.getRange(row.index + 2, col.Paid + 1).setNumberFormat("@").setValue(paid);
    sheet.getRange(row.index + 2, col["Paid on"] + 1).setNumberFormat("@").setValue(when);
    sheet.getRange(row.index + 2, col["Paid by"] + 1).setNumberFormat("@").setValue(by);
    // A contact's Donated total counts donations made with entries too.
    if (donation || mine.some(x => cents(x.Donation))) touch("contacts");
    clearEntriesCache();
    if (!amount) return { ok: true, message: `${row.name} is marked unpaid.` };
    const gift = donation ? `, with a $${money(donation / 100)} donation` : "";
    const held = ledgerByToken(book)[token];
    const short = r[col.Amount] === "" ? 0 : cents(r[col.Amount]) - cents(r[col.Discount]) - held.entry - held.rating - held.refunded;
    const rest = short > 0 ? ` $${money(short / 100)} is still due.` : "";
    return { ok: true, message: `${row.name} paid $${amount} by ${method}${gift}.${rest}` };
  } finally {
    lock.releaseLock();
  }
}

/** The IDs of a section's players, not withdrawn, by number: an extra games section's own list, or those whose Section is its name. */
function membersOf(def, players) {
  const ids = def.extra ? def.players || [] : players.filter((r) => r.Section === def.name).map((r) => r["US Chess ID"]);
  return players.filter((r) => ids.includes(r["US Chess ID"]) && !r["Out from round"])
    .sort((a, b) => Number(a["No."]) - Number(b["No."])).map((r) => r["US Chess ID"]);
}

/** An amount as the Sheet and messages show it: 17, or 16.50. */
function money(n) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** The dates of a month's club nights that clubEvents() still lists, in order. */
function monthNights(key) {
  const events = clubEvents();
  return Object.keys(events).filter((k) => k.startsWith(key + "-") && events[k].kind === "night").map((k) => k.split("/")[1]).sort();
}

/** Moves a player's nights to the month they just registered for: marks them moved and credits
 *  their entry and rating fees, never a card fee, to the month, up to its amount. Returns the
 *  credit in dollars. */
function moveToMonth(sheet, col, rows, nights, month, amount) {
  const book = readPayments_();
  const held = ledgerByToken(book);
  let room = amount === null ? Infinity : cents(amount);
  let total = 0;
  for (const r of nights) {
    sheet.getRange(rows.indexOf(r) + 2, col.Status + 1).setNumberFormat("@").setValue(MOVED);
    const h = held[r[col.Token]];
    if (!h) continue;
    const rating = Math.max(0, Math.min(h.rating, room));
    room -= rating;
    const entry = Math.max(0, Math.min(h.entry, room));
    room -= entry;
    if (!rating && !entry) continue;
    addPayment_(book, r[col.Token], partyOf(r, col), { Type: "credit", "Entry fee": -entry, "Rating fee": -rating,
      Note: `To the whole month, ${month.Token}` });
    addPayment_(book, month.Token, month, { Type: "credit", "Entry fee": entry, "Rating fee": rating,
      Note: `From ${nightLabel(r[col.Date])}, ${r[col.Token]}` });
    total += rating + entry;
  }
  return total / 100;
}

/** Whether a contact's name is the player's: the same last name, and the first name or a nickname in
 *  parentheses the same as the player's first. Never for a name of one word. */
function namesMatch(contact, player) {
  const words = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[^a-z\s()-]/g, "").split(/\s+/).filter(Boolean);
  const theirs = words(String(player || "").replace(/\(.*?\)/g, " "));
  const all = words(contact);
  const plain = all.filter((w) => !w.startsWith("("));
  const firsts = [plain[0], ...all.filter((w) => w.startsWith("(")).map((w) => w.replace(/[()]/g, ""))];
  return theirs.length >= 2 && plain.length >= 2 && plain.at(-1) === theirs.at(-1) && firsts.includes(theirs[0]);
}

/** The registered entrants among ids, once each, leaving out the expelled and barred. */
function newEntrants(key, ids) {
  if (!ids.length) return [];
  const found = new Map();
  for (const e of entries(key, true)) if (!e.out && ids.includes(e.id) && !found.has(e.id)) found.set(e.id, e);
  return [...found.values()];
}

/** A row ID that sorts after the migrated rows' r000002 and the rows added before it. */
function newRowId() {
  return "s" + Date.now().toString(36).padStart(8, "0") + (rowsAdded++).toString(36).padStart(3, "0");
}

function nightLabel(date) {
  return Utilities.formatDate(new Date(date + "T12:00:00Z"), TZ, "EEEE, MMMM d");
}

/** A club night's tournament covers both whole-month and individual night registrations. */
function tournamentEntry(row, col, event, date) {
  return row[col.Event] === event && active(row[col.Status])
    && (row[col.Date] === date || (date.length === 7 && row[col.Date].startsWith(date + "-")));
}

/** TD check-in defaults by player. A player can fill in one night and pay normally on another. */
function checkinDefaults(key, info) {
  const dates = roundDates(info);
  const [event, month] = key.split("/");
  const { col, rows } = readEntries_();
  const mine = rows.filter((r) => tournamentEntry(r, col, event, month));
  const whole = new Set(mine.filter((r) => r[col.Date] === month).map((r) => r[col["US Chess ID"]]));
  const out = {};
  for (const r of mine) {
    const id = r[col["US Chess ID"]];
    const house = r[col["House player"]] === "yes";
    if (r[col.Date] === month) {
      if (house) out[id] = { house: true };
      continue;
    }
    if (whole.has(id) || !dates.length) continue;
    const round = dates.indexOf(r[col.Date]) + 1;
    if (!round) continue;
    const player = out[id] || (out[id] = { nights: [] });
    player.nights.push(round);
    player.nights.sort((a, b) => a - b);
    if (house) player.houseNights = [...(player.houseNights || []), round];
  }
  for (const player of Object.values(out)) player.houseNights?.sort((a, b) => a - b);
  return out;
}

/**
 * Keeps the Contacts tab up with a registration: the contact with the player's US Chess ID, or else
 * the one whose name matches, gets whatever it was missing (name, email, phone, ID), an email or phone
 * it didn't have goes in Other emails or Other phones, and a Contact, Sheridan list, or Prospective
 * becomes a Player. With no such contact, a nameless one with the email is taken, except for a player
 * under 18, whose email is a parent's or guardian's; with none of those, the player is added. Nothing
 * a contact already has is overwritten, and with several matches nothing changes. Registration never
 * fails over it, and a Sheet without a Contacts tab doesn't get one.
 */
function noteContact(player) {
  try {
    if (!SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Contacts")) return;
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const { sheet, col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
      const live = rows.map((r, index) => ({ r, index })).filter(({ r }) => r.some(Boolean));
      const email = String(player.email || "").toLowerCase();
      const emailsOf = (r) => [r[col.Email], ...(col["Other emails"] === undefined ? [] : r[col["Other emails"]].split(/[,;]\s*/))]
        .map((e) => e.trim().toLowerCase()).filter(Boolean);
      const digits = (t) => String(t || "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
      const phonesOf = (r) => [r[col.Phone], ...(col["Other phones"] === undefined ? [] : r[col["Other phones"]].split(/[,;]\s*/))]
        .map(digits).filter(Boolean);
      const tries = [
        live.filter(({ r }) => r[col["US Chess ID"]] === player.id),
        live.filter(({ r }) => namesMatch(r[col.Name], player.name)),
        player.minor || !email ? [] : live.filter(({ r }) => !r[col.Name].trim() && emailsOf(r).includes(email)),
      ];
      const found = tries.find((matches) => matches.length);
      if (found && found.length > 1) {
        console.warn(`Contacts: ${found.length} contacts could be ${player.id}; none changed.`);
        return;
      }
      if (!found) {
        appendText(sheet, col, { Name: player.name, Email: player.email, Phone: player.phone, Status: "Player", "US Chess ID": player.id,
          ID: Utilities.getUuid(), Notes: `Added at registration, ${Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd")}`
            + (player.minor ? "; under 18, so the email is a parent's or guardian's" : "") + "." });
        touch("contacts");
        return;
      }
      const { r, index } = found[0];
      const changes = {};
      const fill = (heading, value) => {
        if (col[heading] !== undefined && value && !r[col[heading]].trim()) changes[heading] = value;
      };
      fill("Name", player.name);
      fill("Email", player.email);
      fill("Phone", player.phone);
      fill("US Chess ID", player.id);
      if (col.ID !== undefined && !r[col.ID].trim()) changes.ID = Utilities.getUuid();
      const add = (heading, value) => {
        if (col[heading] !== undefined) changes[heading] = [r[col[heading]].trim(), value].filter(Boolean).join(", ");
      };
      if (email && !changes.Email && !emailsOf(r).includes(email)) add("Other emails", player.email);
      if (player.phone && !changes.Phone && !phonesOf(r).includes(digits(player.phone))) add("Other phones", player.phone);
      if (col.Status !== undefined && ["", "Contact", "Sheridan list", "Prospective"].includes(r[col.Status].trim())) changes.Status = "Player";
      for (const [heading, value] of Object.entries(changes)) {
        sheet.getRange(index + 2, col[heading] + 1).setNumberFormat("@").setValue(value);
      }
      if (Object.keys(changes).length) touch("contacts");
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error(err);
  }
}

/** 30G and 30A: quads are groups of four by rating, and within each the table numbers are drawn by
 *  lot. Each quad is a section; numbers 5 to 8 are still the second quad's. */
function numberQuads(key) {
  const lock = lockTournaments();
  try {
    const t = table("Players");
    const mine = t.rows.filter((r) => r.Key === key).sort((a, b) => (parseInt(b.Rating) || 0) - (parseInt(a.Rating) || 0));
    const quads = [];
    for (let g = 0; g < mine.length; g += 4) {
      const group = mine.slice(g, g + 4);
      const numbers = group.map((_, i) => g + i + 1);
      for (let i = numbers.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [numbers[i], numbers[j]] = [numbers[j], numbers[i]];
      }
      const name = `Quad ${g / 4 + 1}`;
      quads.push({ name });
      setCells(t, Object.fromEntries(group.map((r, i) => [r.row, { "No.": String(numbers[i]), Section: name }])));
    }
    const info = table("Tournaments");
    const line = info.rows.find((r) => r.Key === key);
    if (line && quads.length) setCell(info, line.row, "Sections", JSON.stringify(quads));
    clearTournamentCache(key);
  } finally {
    lock.releaseLock();
  }
}

/** Whether round n of a section whose last round is last offers half-point byes: every round when the
 *  event's page takes registrations, as its Register form offers them; otherwise the first half and an odd
 *  count's middle round, which need no notice (22C1). pairing.js's offersHalfBye is the same. */
function offersHalfBye(event, n, last) {
  return Boolean(event && event.page && !event.closed) || n <= Math.ceil(last / 2);
}

/** Why a change touches an already paired round. New public entries drop those bye requests with a warning. */
function pairedChange(list, old, run, online, registrationWarnings) {
  const dates = roundDates(run.info);
  const paired = run.lines.reduce((m, r) => Math.max(m, Number(r.Round) || 0), 0);
  const locked = [...list.filter((x) => !old.includes(x)), ...old.filter((x) => !list.includes(x))]
    .filter((x) => byeRound(x, dates) && byeRound(x, dates) <= paired)
    .sort((a, b) => byeRound(a, dates) - byeRound(b, dates));
  const label = (x) => /-/.test(x) ? Utilities.formatDate(new Date(x + "T12:00:00Z"), TZ, "MMMM d") : `Round ${x}`;
  if (!locked.length) return "";
  if (registrationWarnings) {
    for (const x of locked) {
      list.splice(list.indexOf(x), 1);
      registrationWarnings.push(`${label(x)} is already paired. Your requested bye for it wasn't added.`);
    }
    return "";
  }
  return `${label(locked[0])} is already paired, so ${online ? "only the TD can change it" : "change it under Standings and byes, in Give a bye"}.`;
}

/** The arena sections the desk sent, [{ name, timeControl, rated, pact }], or an error; with from, each carries the name it
 *  had. A Blood Pact section's games are time odds, so it's never rated. */
function parseArenaSections(text, withFrom) {
  let list;
  try {
    list = JSON.parse(text || "[]");
  } catch (err) {
    list = null;
  }
  if (!Array.isArray(list)) return { error: "Which sections?" };
  const sections = [];
  for (const s of list) {
    const name = String((s && s.name) || "").trim().replace(/\s+/g, " ");
    // US Chess's rating report keeps 30 characters of a section's name.
    if (!name || name.length > 30) return { error: "Each section needs a name of up to 30 characters." };
    if (sections.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: `Two sections are named ${name}.` };
    const pact = Boolean(s && (s.pact === true || s.pact === "yes"));
    const def = { name, timeControl: String((s && s.timeControl) || "").trim().slice(0, 40), rated: !pact && !(s && (s.rated === false || s.rated === "no")) };
    if (pact) def.pact = true;
    if (withFrom) def.from = String((s && s.from) || "");
    sections.push(def);
  }
  return { sections };
}

/** The sections the desk sent, [{ name, under, format }], or an error; a Swiss leaves out its format. */
function parseSections(text) {
  let list;
  try {
    list = JSON.parse(text || "[]");
  } catch (err) {
    list = null;
  }
  if (!Array.isArray(list) || !list.length) return { error: "Give the tournament at least one section, such as Open." };
  const sections = [];
  for (const s of list) {
    const name = String((s && s.name) || "").trim().replace(/\s+/g, " ");
    const under = String(s && s.under != null ? s.under : "").trim();
    // US Chess's rating report keeps 30 characters of a section's name.
    if (!name || name.length > 30) return { error: "Each section needs a name of up to 30 characters." };
    if (sections.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: `Two sections are named ${name}.` };
    if (under && !/^\d{3,4}$/.test(under)) return { error: `${name}: the rating limit is a number, such as 1400, or empty for none.` };
    const format = s && s.format ? String(s.format) : "swiss";
    if (!FORMAT_NAMES[format]) return { error: `${name}: the format is a Swiss, a round robin, or a double round robin.` };
    sections.push({ name, ...(under ? { under: Number(under) } : {}), ...(format === "swiss" ? {} : { format }) });
  }
  return { sections };
}

function partyOf(r, col) {
  return Object.fromEntries(["Event", "Date", "US Chess ID", "Name"].map((h) => [h, r[col[h]]]));
}

/** Whether no new games may start: on or after the cutoff on the date, or for a month, after it on any day. */
function pastCutoff(info, date) {
  if (!info.Cutoff) return false;
  const local = stamp("yyyy-MM-dd HH:mm");
  return date.length === 7 ? local.slice(11) >= info.Cutoff : local >= `${date} ${info.Cutoff}`;
}

function assistanceRead_(suffix = "", query) {
  if (!firebaseUrl()) return null;
  try {
    return firebase_("get", PAYMENT_ASSISTANCE_PATH + suffix, undefined, query);
  } catch (error) {
    const properties = PropertiesService.getScriptProperties();
    if (properties.getProperty(PAYMENT_ASSISTANCE_INITIALIZED) === "1"
        || properties.getProperty("PAYMENT_ASSISTANCE_ADMINS")) throw error;
    // The optional database may be down for a Sheets installation that has never enabled assistance.
    return null;
  }
}

function assistanceState_() {
  const state = assistanceRead_() || {};
  return { grants: state.grants || {}, entries: state.entries || {}, audit: state.audit || {} };
}

function assistanceEntry_(token, state) {
  if (!/^[a-zA-Z0-9_-]+$/.test(token || "")) return null;
  if (!state) return assistanceRead_("/entries/" + token);
  return Object.prototype.hasOwnProperty.call(state.entries, token) ? state.entries[token] : null;
}

function assistanceProtectedTokens_(state) {
  const entries = state ? state.entries : assistanceRead_("/entries", "shallow=true");
  return new Set(Object.keys(entries || {}));
}

function assistanceBalance_(token, balanceCents, state) {
  if (balanceCents === null) return null;
  return Math.max(0, balanceCents - (assistanceEntry_(token, state)?.forgivenCents || 0));
}

function assistanceAdmin_(idToken) {
  const denied = { error: "Payment assistance access is restricted." };
  if (!idToken) return { ...denied, login: true };
  const user = firebaseUser(idToken);
  if (user.error) return user;
  if (!user.emailVerified) return { ...denied, login: true, verify: true };
  const actor = user.email.trim().toLowerCase();
  const configured = firebaseUrl() ? firebase_("get", "registrationData/paymentAssistanceAdmins") : null;
  const admins = configured === null
    ? (PropertiesService.getScriptProperties().getProperty("PAYMENT_ASSISTANCE_ADMINS") || "").toLowerCase().split(/[\s,;]+/)
    : configured;
  if (!actor || !Array.isArray(admins) || !admins.includes(actor)) return denied;
  if (!tdList(true).some(td => td.role === "finance" && td.emails.includes(actor))) return denied;
  return { ok: true, actor };
}

function assistancePeriod_() {
  const raw = (PropertiesService.getScriptProperties().getProperty("PAYMENT_ASSISTANCE_DAYS") || "").trim();
  const days = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(days) && days <= 3650 ? days : 60;
}

function assistanceEligibleOn_(date, days) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/.test(date)) return "";
  const calendar = new Date((date.length === 7 ? date + "-01" : date) + "T00:00:00.000Z");
  if (!Number.isFinite(calendar.getTime()) || !calendar.toISOString().startsWith(date)) return "";
  // Use UTC only for calendar arithmetic on the local event date, never for today's date.
  if (date.length === 7) {
    calendar.setUTCMonth(calendar.getUTCMonth() + 1);
    calendar.setUTCDate(0);
  }
  calendar.setUTCDate(calendar.getUTCDate() + days);
  return calendar.toISOString().slice(0, 10);
}

/** Hold in-flight card payments and any hosted session that might still be paid or awaiting import. */
function assistancePending_(book, tokens = null) {
  const baskets = stripeBaskets_();
  const pending = livePendingPayments(book, baskets);
  const { col, rows } = baskets;
  let secret;
  for (const r of rows) {
    const session = r[col.Session], reference = r[col.Reference];
    if (r[col.Mode] !== "true" || (!session && !r[col["Checkout request"]])) continue;
    let allocations, request;
    try {
      allocations = JSON.parse(r[col.Allocations]);
      request = JSON.parse(r[col["Checkout request"]] || "{}");
    } catch { continue; }
    if (!Array.isArray(allocations)) continue;
    const unresolved = allocations.filter(a => a?.token && (!tokens || tokens.has(a.token))
      && !(session && book.rows.some(p => p.Token === a.token && p["Stripe session"] === session && p.Type === "payment"
        && cents(p.Received) === a.amount)));
    if (!unresolved.length) continue;
    const created = Number(request.created);
    if (!session && Number.isFinite(created) && Date.now() >= created + 2 * 86400000) continue;
    if (session && (!Number.isFinite(created) || Date.now() >= created + 86400000)) {
      if (secret === undefined) secret = PropertiesService.getScriptProperties().getProperty("LCCC_STRIPE_SECRET_KEY") || "";
      if (/^(?:sk|rk)_live_/.test(secret) && /^cs_(?:live|test)_[A-Za-z0-9_]+$/.test(session)) {
        try {
          const response = UrlFetchApp.fetch("https://api.stripe.com/v1/checkout/sessions/" + session, {
            headers: { Authorization: "Bearer " + secret }, muteHttpExceptions: true,
          });
          if (response.getResponseCode() === 200) {
            const stripe = JSON.parse(response.getContentText());
            if (stripe.id === session && stripe.client_reference_id === reference && stripe.livemode === true
                && stripe.status === "expired" && stripe.payment_status === "unpaid") continue;
          }
        } catch {
          // An unavailable status keeps the entry on hold for the next reconciliation.
        }
      }
    }
    for (const a of unresolved) pending.add(a.token);
  }
  return pending;
}

function assistanceEntries_(source, book, state, tokens) {
  const { col, rows } = source;
  const today = stamp("yyyy-MM-dd"), days = assistancePeriod_();
  const ledger = ledgerByToken(book), payments = new Map(), counts = new Map();
  const party = row => JSON.stringify([row[col["US Chess ID"]], row[col.Event], row[col.Date]]);
  for (const payment of book.rows) {
    if (!payments.has(payment.Token)) payments.set(payment.Token, []);
    payments.get(payment.Token).push(payment);
  }
  for (const row of rows) {
    if (active(row[col.Status])) counts.set(party(row), (counts.get(party(row)) || 0) + 1);
  }
  const pending = tokens.size ? assistancePending_(book, tokens) : new Set();
  return rows.filter(row => tokens.has(row[col.Token])).map(row => {
    const token = row[col.Token], record = assistanceEntry_(token, state);
    const balance = stripeBalance(row, col, book, payments.get(token) || [], ledger);
    const eligibleOn = assistanceEligibleOn_(row[col.Date], days);
    return {
      id: row[col["US Chess ID"]], event: row[col.Event], date: row[col.Date], token,
      balance: assistanceBalance_(token, balance.balanceCents, state),
      received: ledger[token]?.received || 0, forgiven: record?.forgivenCents || 0,
      forgivenAt: record?.forgivenAt || "", protected: !!record, active: active(row[col.Status]),
      pending: pending.has(token), review: balance.review || !eligibleOn || counts.get(party(row)) > 1,
      eligibleOn, eligible: !!eligibleOn && today >= eligibleOn,
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

function assistanceTotals_(entries) {
  const totals = { balance: 0, forgiven: 0, received: 0, eligible: 0, held: 0 };
  for (const item of entries) {
    totals.forgiven += item.forgiven;
    totals.received += item.received;
    if (!item.active) continue;
    const balance = item.balance ?? 0;
    totals.balance += balance;
    if (item.pending || item.review) totals.held += balance;
    else if (item.eligible && !item.forgivenAt) totals.eligible += balance;
  }
  return totals;
}

function assistanceClubTotals_(entries, state, names) {
  const today = stamp("yyyy-MM-dd");
  const forgiven = { month: 0, year: 0 };
  const players = Object.entries(state.grants).map(([id, grant]) => ({
    id, name: names.get(id) || grant.name, grantedAt: grant.grantedAt, balance: 0, nextForgiveness: "",
  }));
  const roster = new Map(players.map(player => [player.id, player]));
  for (const item of entries) {
    if (item.forgivenAt) {
      const date = Utilities.formatDate(new Date(item.forgivenAt), TZ, "yyyy-MM-dd");
      if (date <= today && date.slice(0, 4) === today.slice(0, 4)) {
        forgiven.year += item.forgiven;
        if (date.slice(0, 7) === today.slice(0, 7)) forgiven.month += item.forgiven;
      }
    }
    const player = roster.get(item.id);
    if (!player || !item.active) continue;
    player.balance += item.balance ?? 0;
    if (assistanceCanForgive_(item) && (!player.nextForgiveness || item.eligibleOn < player.nextForgiveness)) {
      player.nextForgiveness = item.eligibleOn;
    }
  }
  players.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { ok: true, totals: assistanceTotals_(entries), players, forgiven };
}

function assistanceAudit_(changes, action, id, actor, details) {
  const at = new Date().toISOString();
  changes[`audit/${Utilities.getUuid()}`] = { action, id, actor, at, ...details };
}

function assistanceProtect_(changes, token, id, contact, actor) {
  changes[`entries/${token}`] = { id, contact, grantedAt: new Date().toISOString() };
  assistanceAudit_(changes, "protect", id, actor, { token });
}

function assistanceSave_(changes) {
  if (Object.keys(changes).length) firebase_("patch", PAYMENT_ASSISTANCE_PATH, changes);
}

function assistanceProtectRegistration_(token, id, grant) {
  if (!grant) return;
  const changes = {};
  assistanceProtect_(changes, token, id, grant.contact, grant.actor);
  invalidateAssistancePaymentViews_();
  // In Sheets mode the private record must exist before the entry is visible to readers.
  assistanceSave_(changes);
}

function assistanceContact_(id, state = assistanceState_()) {
  if (state.grants[id]?.contact) return state.grants[id].contact;
  let latest;
  for (const item of Object.values(state.entries)) {
    if (item.id === id && item.contact && (!latest || item.grantedAt > latest.grantedAt)) latest = item;
  }
  return latest?.contact || "";
}

function assistanceView_(id, names, entries, state) {
  const relevant = entries.filter(item => item.protected || item.active && (item.balance !== 0 || item.review));
  const history = Object.values(state.audit).filter(record => record.id === id).sort((a, b) => b.at.localeCompare(a.at));
  const grant = state.grants[id];
  return { ok: true, id, name: names.get(id), granted: !!grant,
    email: assistanceContact_(id, state),
    entries: relevant, history, totals: assistanceTotals_(relevant) };
}

function assistanceCanForgive_(item) {
  return item.protected && item.active && !item.review && !item.pending && !item.forgivenAt && item.balance > 0;
}

function assistanceForgive_(changes, item, actor, action) {
  changes[`entries/${item.token}/forgivenCents`] = item.balance;
  changes[`entries/${item.token}/forgivenAt`] = new Date().toISOString();
  assistanceAudit_(changes, action, item.id, actor, { token: item.token, amount: item.balance });
}

function assistanceAction_(p) {
  const admin = assistanceAdmin_(p.idToken);
  if (admin.error || p.action === "assistanceAccess") return admin.error ? admin : { ok: true };
  if (!firebaseUrl()) return { error: "Payment assistance storage is unavailable." };
  const id = String(p.id || "").trim();
  if (!["assistanceSearch", "assistanceTotals"].includes(p.action) && !/^\d{8}$/.test(id)) {
    return { error: "Enter an eight-digit US Chess ID." };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const state = assistanceState_(), source = readEntries_(), { col, rows } = source;
    const names = new Map(rows.filter(row => /^\d{8}$/.test(row[col["US Chess ID"]]))
      .map(row => [row[col["US Chess ID"]], row[col.Name] || "Name unavailable"]));
    for (const [player, grant] of Object.entries(state.grants)) if (!names.has(player)) names.set(player, grant.name);
    if (p.action === "assistanceSearch") {
      const query = String(p.q || "").trim().toLowerCase();
      if (query.length < 2) return { ok: true, players: [] };
      const matches = [...names.entries()].filter(([player, name]) => player.includes(query) || name.toLowerCase().includes(query));
      if (!matches.length) matches.push(...search(query).map(player => [String(player.id), player.name]));
      return { ok: true, players: matches.slice(0, 12).map(([player, name]) => ({ id: player, name, granted: !!state.grants[player] })) };
    }
    const book = readPayments_();
    if (p.action === "assistanceTotals") {
      const entries = assistanceEntries_(source, book, state, assistanceProtectedTokens_(state));
      return assistanceClubTotals_(entries, state, names);
    }
    if (!names.has(id)) {
      const member = lookup(id);
      if (!member) return { error: "No player matches that US Chess ID." };
      names.set(id, displayName(member));
    }
    const tokens = new Set(rows.filter(row => row[col["US Chess ID"]] === id && row[col.Token]).map(row => row[col.Token]));
    const entries = assistanceEntries_(source, book, state, tokens);
    const changes = {};
    if (p.action === "assistanceGrant" || p.action === "assistanceContact") {
      const grant = state.grants[id];
      if (p.action === "assistanceContact" && !grant) return { error: "This player has no active assistance grant." };
      const contact = String(p.email || "").trim().toLowerCase();
      if (contact.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(contact)) {
        return { error: "Enter the player's confirmed email address." };
      }
      if (!grant) {
        changes[`grants/${id}`] = { actor: admin.actor, contact, name: names.get(id), grantedAt: new Date().toISOString() };
        assistanceAudit_(changes, "grant", id, admin.actor);
      } else if (grant.contact !== contact) {
        changes[`grants/${id}/contact`] = contact;
        assistanceAudit_(changes, "contact", id, admin.actor);
      }
      for (const item of entries) {
        if (p.action === "assistanceGrant" && !item.protected && item.active && (item.balance !== 0 || item.review)) {
          assistanceProtect_(changes, item.token, id, contact, admin.actor);
        } else if (item.protected && state.entries[item.token].contact !== contact) {
          changes[`entries/${item.token}/contact`] = contact;
        }
      }
      if (Object.keys(changes).some(path => /^entries\/[^/]+$/.test(path))) invalidateAssistancePaymentViews_();
    } else if (p.action === "assistanceRemove" && state.grants[id]) {
      changes[`grants/${id}`] = null;
      assistanceAudit_(changes, "remove", id, admin.actor);
    } else if (p.action === "assistanceForgive") {
      const item = entries.find(entry => entry.token === p.token);
      if (!item?.protected) return { error: "Select a protected registration." };
      if (!item.forgivenAt && !assistanceCanForgive_(item)) return { error: "This balance is unavailable for forgiveness." };
      if (!item.forgivenAt) assistanceForgive_(changes, item, admin.actor, "forgive");
    }
    if (!Object.keys(changes).length) return assistanceView_(id, names, entries, state);
    if (p.action === "assistanceGrant") {
      PropertiesService.getScriptProperties().setProperty(PAYMENT_ASSISTANCE_INITIALIZED, "1");
    }
    assistanceSave_(changes);
    if (Object.keys(changes).some(path => /^entries\/[^/]+$/.test(path))) clearEntriesCache();
    const saved = assistanceState_();
    return assistanceView_(id, names, assistanceEntries_(source, book, saved, tokens), saved);
  } finally {
    lock.releaseLock();
  }
}

/** Runs from the time-driven trigger. Each private write includes its corresponding audit record. */
function forgivePaymentAssistance() {
  if (registrationMaintenance_() || !firebaseUrl()) return { ok: true, forgiven: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const state = assistanceState_(), tokens = assistanceProtectedTokens_(state);
    if (!tokens.size) return { ok: true, forgiven: 0 };
    const entries = assistanceEntries_(readEntries_(), readPayments_(), state, tokens);
    const changes = {};
    let forgiven = 0;
    for (const item of entries) {
      if (!item.eligible || !assistanceCanForgive_(item)) continue;
      assistanceForgive_(changes, item, "scheduled", "forgive");
      forgiven += item.balance;
    }
    assistanceSave_(changes);
    return { ok: true, forgiven };
  } finally {
    lock.releaseLock();
  }
}

/** Run once in the Apps Script editor under the account that owns registration processing. */
function installPaymentAssistanceTrigger() {
  const handler = "forgivePaymentAssistance";
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === handler)) {
    ScriptApp.newTrigger(handler).timeBased().atHour(5).everyDays(1).inTimezone(TZ).create();
  }
}

// Only a finance administrator can initiate delivery. A public registration can
// contain someone else's address, so use the contact confirmed at grant time.
function sendContributionLink_(p) {
  const admin = assistanceAdmin_(p.idToken);
  if (!admin.ok) return admin;
  if (!/^\d{8}$/.test(p.id || "") || !underLimit("private-links", 10)) return { error: "Check the player and try again later." };
  const contact = assistanceContact_(p.id);
  if (p.expectedContact !== contact) return { error: "The contact changed. Reopen the player and confirm the address." };
  if (!/^[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+$/.test(contact)) return { error: "Confirm the player's email first." };
  const code = Utilities.getUuid();
  CacheService.getScriptCache().put("private-link:" + code, JSON.stringify({ id: p.id, contact }), 1800);
  MailApp.sendEmail({ to: contact, subject: "Your Larimer County Chess Club link",
    body: "Use this private link once within 30 minutes to view your entries. Please keep it private.\n\n" + SITE + "/pay/#private=" + code });
  return { ok: true, message: "Private link sent. It expires in 30 minutes." };
}

function privateContributionAllowed_(p, token) {
  if (!/^[a-f0-9-]{36}$/i.test(p.contributionSession || "")) return false;
  const raw = CacheService.getScriptCache().get("private-session:" + p.contributionSession);
  if (!raw) return false;
  const session = JSON.parse(raw), entry = assistanceEntry_(token);
  return entry && entry.id === session.id && entry.contact === session.contact && session.tokens.includes(token);
}

function openContribution_(p) {
  const expired = { error: "This private link is invalid or expired. Request a new link from the club." };
  if (!/^[a-f0-9-]{36}$/i.test(p.code || "") || !underLimit("open-private", 60)) return expired;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const cache = CacheService.getScriptCache(), key = "private-link:" + p.code;
    const raw = cache.get(key);
    if (!raw) return expired;
    const { id, contact } = JSON.parse(raw);
    const state = assistanceState_();
    if (assistanceContact_(id, state) !== contact) return expired;
    const { rows, col } = readEntries_(), book = readPayments_();
    const scoped = new Set(Object.keys(state.entries).filter(token => state.entries[token].id === id));
    const pending = assistancePending_(book, scoped), ledger = ledgerByToken(book);
    const data = { ok: true, id, currency: "usd", entries: [], totalCents: 0, unknownCount: 0 };
    const tokens = [];
    for (const row of rows) {
      if (row[col["US Chess ID"]] !== id || !active(row[col.Status])) continue;
      const token = row[col.Token], entry = assistanceEntry_(token, state);
      if (!entry || entry.id !== id || entry.contact !== contact) continue;
      const balance = stripeBalance(row, col, book, undefined, ledger);
      const balanceCents = assistanceBalance_(token, balance.balanceCents, state);
      if (balanceCents === 0) continue;
      const event = row[col.Event];
      data.name = row[col.Name];
      data.entries.push({ event, name: event.replace(/-/g, " "), date: row[col.Date], balanceCents,
        review: balance.review, pending: pending.has(token) });
      if (balanceCents === null) data.unknownCount++;
      else data.totalCents += balanceCents;
      tokens.push(token);
    }
    const session = Utilities.getUuid();
    cache.put("private-session:" + session, JSON.stringify({ id, contact, tokens }), 900);
    cache.remove(key);
    return { ...data, session };
  } finally { lock.releaseLock(); }
}

function paymentBalances(p) {
  if (!underLimit("payment-balances", 120)) return { error: "Too many requests. Try again in a minute." };
  const ids = p.ids ? [...new Set(String(p.ids).split(","))] : [String(p.id || "").trim()];
  if (ids.length > 50 || ids.some(id => !/^\d{8}$/.test(id))) return { error: "Enter an eight-digit US Chess ID." };
  const inFirebase = registrationInFirebase_();
  const indexed = inFirebase && paymentLookupReady_();
  let snapshot;
  if (inFirebase) {
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (indexed) {
        snapshot = readIndexedPaymentRows_(ids);
      } else {
        paymentReadTables_ = firebase_("get", REGISTRATION_TABLE_PATH);
        if (!paymentReadTables_?.entries || !paymentReadTables_?.payments) throw new Error("Registration database missing");
      }
    } finally {
      lock.releaseLock();
    }
  }
  try {
    const testMode = snapshot ? Boolean(snapshot.sandbox) : testBalanceMode_();
    const players = readPaymentBalanceSnapshot_(new Set(ids), testMode, snapshot);
    const balances = ids.map(id => players[id] || { ok: true, id, name: "", currency: "usd", entries: [], totalCents: 0, unknownCount: 0 });
    return p.ids ? { ok: true, balances } : balances[0];
  } finally {
    paymentReadTables_ = null;
  }
}

function paymentBook_({ sheet, col, rows }) {
  return { sheet, col, rows: rows.map((r) => Object.fromEntries(Object.entries(col).map(([h, i]) => [h, r[i]]))) };
}

function paymentLookupFields_(key) {
  switch (key) {
    case "entries": return ["US Chess ID", "Name", "Status", "Event", "Date", "Token", "Amount", "Discount", "Paid", "Rating fee", "Payment review"];
    case "payments": return ["No.", "Token", "Reverses", "Type", "Received", "Entry fee", "Rating fee", "Card fee", "Donation", "Stripe session", "Stripe intent"];
    case "baskets": return ["Session", "Mode", "Returned paid", "Reference", "Allocations"];
    case "quotes": return ["Mode", "Reference", "Request", "State", "Allocations", "Amount", "Token", "Intent"];
    case "testPayments": return ["Reference", "Session", "Intent", "Amount"];
  }
}

function paymentLookupKey_(prefix, value) {
  return prefix + Utilities.base64EncodeWebSafe(Utilities.newBlob(String(value)).getBytes()).replace(/=+$/, "");
}

function paymentLookupMemberships_(key, row, col) {
  if (!row) return [];
  const value = heading => row[`c${col[heading] + 1}`] || "";
  if (key === "entries") {
    const id = value("US Chess ID");
    return /^\d{8}$/.test(id) && active(value("Status")) ? [[`p${id}`]] : [];
  }
  if (key === "payments") return [[paymentLookupKey_("t", value("Token"))]];
  if (key === "testPayments") return [[paymentLookupKey_("s", value("Reference"))]];
  if (key === "baskets" && (!value("Session") || value("Returned paid") !== "yes")) return [];
  if (key === "quotes" && (!value("Request") || ["requires_payment_method", "canceled"].includes(value("State")))) return [];
  let allocations;
  try { allocations = JSON.parse(value("Allocations")); } catch { return []; }
  if (!Array.isArray(allocations)) return [];
  const byToken = new Map();
  for (const allocation of allocations) {
    if (!allocation?.token) continue;
    const group = paymentLookupKey_("t", allocation.token);
    if (!byToken.has(group)) byToken.set(group, []);
    byToken.get(group).push({ token: allocation.token, amount: allocation.amount });
  }
  return [...byToken];
}

function paymentLookupReady_() {
  return PropertiesService.getScriptProperties().getProperty(PAYMENT_LOOKUP_VERSION) === "1";
}

function paymentLookupRow_(key, row, col) {
  const memberships = paymentLookupMemberships_(key, row, col);
  if (!memberships.length) return [];
  const headings = paymentLookupFields_(key);
  return memberships.map(([group, allocations]) => [
    group, registrationRow_(headings.map(heading => heading === "Allocations"
      ? JSON.stringify(allocations)
      : row[`c${col[heading] + 1}`] || "")),
  ]);
}

/** Public player search uses registration names and IDs only, never private contacts or US Chess. */
function paymentPlayers(p) {
  if (!underLimit()) return { error: "Too many requests. Try again in a minute." };
  const raw = String(p.q || "");
  if (raw.length > 80) return { error: "Enter a name or US Chess ID using at most 80 characters." };
  const q = raw.trim().toLowerCase();
  if (q.length < 2) return { ok: true, players: [] };
  const { col, rows } = readEntries_(), latest = new Map();
  for (const r of rows) {
    const id = r[col["US Chess ID"]];
    if (/^\d{8}$/.test(id) && r[col.Name]) latest.set(id, { id, name: r[col.Name] });
  }
  const words = q.split(/\s+/), numeric = /^\d+$/.test(q);
  const players = [...latest.values()].filter((player) => numeric ? player.id.startsWith(q)
    : words.every((word) => player.name.toLowerCase().includes(word))).slice(0, 12);
  return { ok: true, players };
}

function paymentViewsEnabled_() {
  return PropertiesService.getScriptProperties().getProperty("PAYMENT_PUBLIC_VIEWS") === "1";
}

function paymentViewsFromLookup_(lookup, events, revision, protectedTokens) {
  const groups = Object.values(lookup);
  const entries = indexedPaymentTab_("entries", groups);
  const book = paymentBook_(indexedPaymentTab_("payments", groups));
  const baskets = indexedPaymentTab_("baskets", groups);
  const quotes = indexedPaymentTab_("quotes", groups);
  const sandbox = indexedPaymentTab_("testPayments", groups);
  const players = calculatePaymentBalances_(null, { entries, book, baskets, quotes, sandbox }, events, protectedTokens);
  // JSON strings preserve null balances and empty arrays in Realtime Database.
  return Object.fromEntries(Object.entries(players).map(([id, player]) => [`p${id}`, JSON.stringify({ revision, ...player })]));
}

/** Everyone who has registered, each as of their latest registration, with their contact's email and
 *  phone when the registration has none: the TD desk loads these once and searches them as the TD
 *  types, so most searches never reach US Chess. */
function people() {
  const { col, rows } = readEntries_();
  const latest = new Map();
  for (const r of rows) {
    if (r[col["US Chess ID"]]) latest.set(r[col["US Chess ID"]], r);
  }
  return [...latest.values()].map((r) => {
    const contact = contactFor(r[col.Name], r[col["US Chess ID"]]);
    return { id: r[col["US Chess ID"]], name: r[col.Name], state: "", rating: r[col["Regular rating"]],
      expires: r[col["Membership expires"]], known: true, email: r[col.Email] || contact?.email || "",
      phone: r[col.Phone] || contact?.phone || "" };
  });
}

/** A phone number as the Contacts tab writes them, 970-555-0123: "" for none, null for one that
 *  isn't ten digits (after a leading 1). */
function phoneNumber(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return /^\d{10}$/.test(digits) && !/[^\d\s().+-]/.test(raw) ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : null;
}

/** pairing.js's placeIn: the section with the lowest limit the rating is under, or else one without a limit. */
function placeIn(defs, rating) {
  const r = parseInt(rating, 10);
  const allowed = defs.filter((s) => !s.under || isNaN(r) || r < Number(s.under));
  const limited = allowed.filter((s) => s.under).sort((a, b) => a.under - b.under);
  const best = limited[0] || allowed[0] || defs.slice().sort((a, b) => (b.under || Infinity) - (a.under || Infinity))[0];
  return best ? best.name : "";
}

function plainPart(part) {
  if (part.mimeType === "text/plain" && part.body && part.body.data) {
    return Utilities.newBlob(Utilities.base64DecodeWebSafe(part.body.data)).getDataAsString();
  }
  for (const inner of part.parts || []) {
    const text = plainPart(inner);
    if (text) return text;
  }
  return "";
}

/** The fee: the entry fee from the prices.json row for the event and kind whose "applies" is the
 *  most specific match (the date, its month, or all), plus the round fee for each round the entry
 *  covers. null when no row applies or the rounds aren't known. */
function price(event, category) {
  const list = prices();
  let entry = event.closed ? event.fee : null;
  if (!event.closed) {
    const date = event.kind === "month" ? event.first.slice(0, 7) : event.first;
    const rank = (applies) => applies === date ? 3 : applies === date.slice(0, 7) ? 2 : applies === "all" ? 1 : 0;
    const best = (list[event.event] || [])
      .filter((r) => r.kind === event.kind && rank(r.applies))
      .sort((a, b) => rank(b.applies) - rank(a.applies))[0];
    const field = { "Adult": "adult", "Senior (65+)": "senior", "Under 18": "youth" }[category];
    entry = best && typeof best[field] === "number" ? best[field] : null;
  }
  const rating = ratingFee(event, list.fees);
  if (entry === null || entry === undefined || rating === null) return null;
  return Math.round((entry + rating) * 100) / 100;
}

/** The website's prices.json, cached ten minutes. */
function prices() {
  const cache = CacheService.getScriptCache();
  let text = cache.get("prices");
  if (!text) {
    text = UrlFetchApp.fetch(SITE + "/prices.json").getContentText();
    cache.put("prices", text, 600);
  }
  return JSON.parse(text);
}

/**
 * For pairing.js's rating estimates: each player's regular-rating floor and their regular-rated
 * games before now, counted to 50 (the formula never needs more), with "wins" or "losses" if they
 * were all one; and for the rating report, the state they represent. The script keeps each for two
 * weeks (knownPlayer), so US Chess is asked again only after that, or sooner for
 * a record kept before it had the state; anyone it doesn't answer for is left blank.
 */
function priorRecords(ids) {
  const fresh = Utilities.formatDate(new Date(Date.now() - 14 * 86400000), TZ, "yyyy-MM-dd");
  const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  const records = {};
  const stale = [];
  for (const id of [...new Set(ids)]) {
    const saved = knownPlayer(id);
    if (saved["Record checked on"] > fresh && saved.State) {
      records[id] = { Floor: saved.Floor || "", "Prior games": saved["Prior games"] || "", "Prior sweep": saved["Prior sweep"] || "",
        State: saved.State };
    } else stale.push(id);
  }
  if (!stale.length) return records;
  const responses = UrlFetchApp.fetchAll(stale.flatMap((id) => [
    { url: `${MEMBERS}/${id}`, muteHttpExceptions: true },
    { url: `${MEMBERS}/${id}/games?RatingSource=R&Size=50`, muteHttpExceptions: true }]));
  stale.forEach((id, i) => {
    const [member, games] = responses.slice(2 * i, 2 * i + 2)
      .map((r) => (r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null));
    if (!member || !games) return;
    const regular = (member.ratings || []).find((x) => x.ratingSystem === "R") || {};
    const outcomes = [...new Set((games.items || []).map((g) => g.player && g.player.outcome))];
    records[id] = { Floor: regular.floor ? String(regular.floor) : "", "Prior games": String((games.items || []).length),
      "Prior sweep": outcomes.length === 1 ? { Win: "wins", Loss: "losses" }[outcomes[0]] || "" : "", State: member.stateRep || "" };
    rememberPlayer(id, { ...records[id], "Record checked on": today });
  });
  return records;
}

/** The database's public copies of tournaments, { path: JSON or null for one that's gone }, for stampChanges. */
function publicCopies(keys) {
  return Object.fromEntries(keys.map((key) => {
    const shown = tournament(key, false);
    return [`public/tournaments/${nodeOf(key)}`, shown ? JSON.stringify(shown) : null];
  }));
}

/** Copies the lists to the database's public/entries, which the Entries page reads before it hears from
 *  the script, since a call to the script takes a second or more. A copy built just before a change can
 *  land just after it; the page then corrects it from the script, whose next build here replaces it. */
function publishEntries(list) {
  if (!firebaseUrl()) return;
  try {
    firebase_("PUT", "public/entries", JSON.stringify(list));
  } catch (err) {
    console.error(err);
  }
}

function publishPaymentViews_() {
  if (!paymentViewDirty_) return;
  paymentViewDirty_ = false;
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    try {
      const lookup = firebase_("get", PAYMENT_LOOKUP_PATH) || {};
      const revision = Utilities.getUuid();
      const views = paymentViewsFromLookup_(lookup, clubEvents(), revision);
      firebase_("patch", "", {
        paymentBalances: views,
        [`${PAYMENT_VIEW_STATE}/dirty`]: false,
        "changes/paymentBalances": revision,
      });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    // The dirty flag keeps the previous view private until a later publication succeeds.
    console.error(err);
  }
}

/** Called before creating protection, under the same lock as payment publication. */
function invalidateAssistancePaymentViews_() {
  if (!paymentViewsEnabled_() || !registrationInFirebase_() || !paymentLookupReady_()) return;
  firebase_("patch", "", {
    [`${PAYMENT_VIEW_STATE}/dirty`]: true,
    "changes/paymentBalances": Utilities.getUuid(),
  });
  paymentViewDirty_ = true;
}

/** Each running arena's queue, [{ id, since, sections }] by tournament key, from the script property
 *  arenaQueues, or the database's /queues: the script alone uses them, and only while the arena runs. */
function queues() {
  if (firebaseUrl()) {
    if (!databaseQueues) {
      const stored = firebase_("GET", "queues") || {};
      databaseQueues = {};
      for (const [node, text] of Object.entries(stored)) {
        try {
          databaseQueues[keyOf(node)] = JSON.parse(text);
        } catch (err) {
          console.error(`queue ${node}: ${err}`);
        }
      }
    }
    return { ...databaseQueues };
  }
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty("arenaQueues") || "{}");
  } catch (err) {
    return {};
  }
}

function quoteCardPayment(p) {
  let lock;
  try {
    if (!underLimit()) return {error:"Too many requests. Try again in a minute."};
    const config = stripeConfig();
    if (!stripeCardEnabled(config)) return {error:"Card checkout is unavailable."};
    const secret = stripeCardSecret(config), reference = String(p.requestId || ""), tokenId = String(p.confirmationToken || "");
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(reference) || !/^ctoken_[A-Za-z0-9_]{4,150}$/.test(tokenId) || !["true","false"].includes(p.coverCosts)) return {error:"Invalid card payment request."};
    lock = LockService.getScriptLock(); lock.waitLock(20000);
    const allocations = stripeCardAllocations(JSON.parse(p.entries || "[]"),undefined,config.livemode);
    const subtotal = allocations.reduce((n,a) => n+a.amount,0), tab = stripeCardQuotes_();
    const old = tab.rows.find(row => row[tab.col.Reference] === reference);
    if (old) {
      if (old[tab.col.Mode] !== String(config.livemode) || old[tab.col.Allocations] !== JSON.stringify(allocations) || old[tab.col.Token] !== tokenId || old[tab.col.Cover] !== p.coverCosts) return {error:"Payment selection changed. Review it again."};
      return stripeCardView(old,tab.col,config);
    }
    const token = stripeCardRequest("confirmation_tokens/" + tokenId,secret);
    if (token.id !== tokenId || token.livemode !== config.livemode || token.payment_intent || token.expires_at <= Math.floor(Date.now()/1000)+60 || token.payment_method_preview?.type !== "card") return {error:"Card details expired or could not be verified. Enter them again."};
    const funding = ["credit","debit","prepaid"].includes(token.payment_method_preview.card?.funding) ? token.payment_method_preview.card.funding : "unknown";
    const fee = 0;
    const row = {Reference:reference,Mode:String(config.livemode),Subtotal:String(subtotal),"Card fee":String(fee),Amount:String(subtotal+fee),Allocations:JSON.stringify(allocations),Token:tokenId,Funding:funding,Cover:p.coverCosts,Created:String(Math.floor(Date.now()/1000)),Intent:"",Request:"",State:""};
    appendText(tab.sheet,tab.col,row);
    const saved = []; Object.keys(tab.col).forEach(k => { saved[tab.col[k]] = row[k]; });
    return stripeCardView(saved,tab.col,config);
  } catch(error) { return {error:/^(Select|Invalid or duplicate|A registration|A balance|A payment for these entries|Unsupported|Stripe checkout|Checkout permission|This checkout)/.test(error.message || "") ? error.message : "Card payment could not be prepared. Please try again. (CARD_QUOTE)"}; }
  finally { if (lock) lock.releaseLock(); }
}

function rated(key) {
  return Boolean(ratedEvents()[key]);
}

/** { key: US Chess event ID } for each tournament US Chess has rated with the desk's results, from the
 *  website's ratings.json, which its Results Action keeps. None when the site doesn't answer. */
function ratedEvents() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("rated");
  if (cached) return JSON.parse(cached);
  try {
    const response = UrlFetchApp.fetch(SITE + "/ratings.json", { muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) return {};
    const rated = JSON.parse(response.getContentText());
    cache.put("rated", JSON.stringify(rated), 300);
    return rated;
  } catch (err) {
    console.error(err);
    return {};
  }
}

/** Games played over the board in a tournament, which US Chess rates: not an arena's in a section it doesn't
 *  rate, or with time odds (5C1); null when there's no tournament. */
function ratedGames(key) {
  const info = table("Tournaments").rows.find((r) => r.Key === key);
  if (!info) return null;
  const played = (r) => r.Key === key && r.White && r.Black && ["1-0", "0-1", "1/2-1/2"].includes(r.Result);
  const unrated = new Set(sectionsOf(info).filter((s) => s.rated === false || s.pact).map((s) => s.name));
  const ratable = (r) => played(r) && !unrated.has(r.Section || "") && (r["White pact"] === "yes") === (r["Black pact"] === "yes");
  return table("Rounds").rows.filter(played).length + table("Arena").rows.filter(ratable).length;
}

function rating(member, system) {
  const r = (member.ratings || []).find((x) => x.ratingSystem === system);
  return r && r.rating ? String(r.rating) + (r.isProvisional ? "P" : "") : "";
}

/** What an entry adds for US Chess rating: the round fee for each rated round it covers (a night one, a
 *  month its nights, a tournament date its planned rounds, a quad's three), or an arena's flat fee, since
 *  no one knows ahead how many games each player will play. null when the rounds aren't known. */
function ratingFee(event, fees) {
  if (event.format === "arena" && event.kind === "entry") return fees.arena;
  let rounds = Number(event.rounds) || null;
  if (event.kind === "night") rounds = 1;
  if (event.kind === "month") {
    rounds = Object.values(clubEvents()).filter((e) => e.kind === "night" && e.event === event.event
      && e.first.startsWith(event.first.slice(0, 7))).length;
  }
  if (event.kind === "entry" && event.format === "quad") rounds = 3;
  return rounds === null ? null : fees.round * rounds;
}

/** The Entries tab, its columns by heading (so TDs can reorder them), and its rows. */
function readEntries_() {
  return readTab_("Entries", HEADER);
}

/** The Incidents tab, with each row as an object keyed by its lowercased headings. */
function readIncidents() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName("Incidents");
  if (!sheet) {
    sheet = book.insertSheet("Incidents");
    sheet.getRange(1, 1, 1, INCIDENT_HEADER.length).setNumberFormat("@").setValues([INCIDENT_HEADER]);
    sheet.setFrozenRows(1);
  }
  const [header, ...rows] = sheet.getDataRange().getDisplayValues();
  const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  return { sheet, col, rows: rows.map((r) => Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), r[i] || ""]))) };
}

function readIndexedPaymentRows_(ids) {
  const entries = indexedPaymentTab_("entries", fetchPaymentLookupGroups_(ids.map(id => `p${id}`)));
  const tokens = [...new Set(entries.rows.map(row => paymentLookupKey_("t", row[entries.col.Token])))];
  const groups = fetchPaymentLookupGroups_(tokens);
  const baskets = indexedPaymentTab_("baskets", groups);
  const quotes = indexedPaymentTab_("quotes", groups);
  const references = new Set();
  for (const { col, rows } of [baskets, quotes]) {
    for (const row of rows) if (row[col.Mode] === "false") references.add(paymentLookupKey_("s", row[col.Reference]));
  }
  let sandbox;
  if (references.size && testBalanceMode_()) {
    sandbox = indexedPaymentTab_("testPayments", fetchPaymentLookupGroups_([...references]));
  }
  return { entries, book: paymentBook_(indexedPaymentTab_("payments", groups)), baskets, quotes, sandbox };
}

function readPaymentBalanceSnapshot_(ids, testMode, snapshot) {
  const entries = snapshot?.entries ?? readEntries_();
  if (!entries.rows.length) return {};
  const book = snapshot?.book ?? readPayments_();
  const baskets = snapshot?.baskets ?? stripeBaskets_();
  const quotes = snapshot?.quotes ?? stripeCardQuotes_();
  const sandbox = testMode
    ? snapshot?.sandbox ?? readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"])
    : undefined;
  return calculatePaymentBalances_(ids, { entries, book, baskets, quotes, sandbox }, clubEvents());
}

/** The Payments tab as rows keyed by heading. */
function readPayments_() {
  return paymentBook_(readTab_("Payments", PAYMENT_HEADER));
}

/** A tab of the registration spreadsheet, made when it's missing and given any missing headings. */
function readSheetTab_(name, headings) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.setFrozenRows(1);
  }
  let [header, ...rows] = sheet.getDataRange().getDisplayValues();
  header = header.map((h) => h.trim());
  const missing = headings.filter((h) => !header.includes(h));
  if (missing.length) {
    const start = header.filter(Boolean).length;
    sheet.getRange(1, start + 1, 1, missing.length).setNumberFormat("@").setValues([missing]);
    header = header.filter(Boolean).concat(missing);
  }
  rows = rows.map((r) => header.map((_, i) => r[i] || ""));
  return { sheet, col: Object.fromEntries(header.map((h, i) => [h, i])), rows };
}

function readTab_(name, headings) {
  const key = REGISTRATION_TABLES[name];
  if (key && registrationInFirebase_()) return registrationTable_(key, headings);
  return readSheetTab_(name, headings);
}

/** The TD desk's Refresh: clears every copy the public pages and the script keep, and builds the
 *  public pages' copies again from the Sheets, or the database's public copies from its tables. */
function refreshCaches() {
  CacheService.getScriptCache().removeAll(["clubEvents", "prices", "rated", "tournaments", "entriesVersion", "tds"]);
  let copies = {};
  if (firebaseUrl()) {
    const listed = Object.keys(firebase_("GET", "public/tournaments", undefined, "shallow=true") || {}).map(keyOf);
    copies = publicCopies([...new Set([...listed, ...table("Tournaments").rows.map((r) => r.Key)])]);
  }
  stampChanges_(CHANGE_SCOPES, copies);
  const lists = allEntries().length;
  const months = Object.entries(clubEvents()).filter(([, e]) => e.kind === "month");
  for (const [key] of months) entries(key, false);
  const tournaments = currentTournaments().length;
  return { ok: true, message: `Refreshed ${lists + months.length} entry lists and ${tournaments} ${tournaments === 1 ? "tournament" : "tournaments"}.` };
}

/** Records money paid back to a player, by how it went back. It comes from the rating fee the entry no
 *  longer needs first, then the entry fee; never the card fee, which the processor keeps. */
function refund(token, amount, by, td) {
  amount = String(amount || "").trim().replace(/^\$/, "");
  if (!DOLLARS.test(amount) || !cents(amount)) return { error: "Enter the amount refunded, such as 9.50." };
  const method = by || "cash";
  if (!METHODS.includes(method)) return { error: "Choose how it was refunded." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const found = findToken(token);
    if (!found) return { error: "No registration matches this." };
    if (assistanceEntry_(token)) return { error: "This registration changed. Check the current entries before trying again." };
    const { col, rows } = readEntries_();
    const r = rows[found.index];
    const book = readPayments_();
    const held = ledgerByToken(book)[token] || { entry: 0, rating: 0 };
    const back = cents(amount);
    if (back > held.entry + held.rating) {
      return { error: `At most $${money((held.entry + held.rating) / 100)} can be refunded: what was paid, less any card fee.` };
    }
    const ratingDue = active(r[col.Status]) ? cents(r[col["Rating fee"]]) : 0;
    let rating = Math.min(back, Math.max(0, held.rating - ratingDue));
    let entry = back - rating;
    if (entry > held.entry) {
      rating += entry - held.entry;
      entry = held.entry;
    }
    addPayment_(book, token, partyOf(r, col), { Type: "refund", Method: method, Received: -back, "Entry fee": -entry, "Rating fee": -rating,
      Note: td && td.name ? `By ${td.name}` : "" });
    clearEntriesCache();
    return { ok: true, message: `${found.name} was refunded $${money(back / 100)} by ${method}.` };
  } finally {
    lock.releaseLock();
  }
}

/** A single club night is part of the monthly Swiss and its rating report. */
function membershipThrough_(key, events) {
  const event = events[key];
  const month = event.kind === "night" && events[key.slice(0, -3)];
  const last = month && month.last > event.last ? month.last : event.last || event.first;
  const date = new Date(last + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 8);
  return date.toISOString().slice(0, 10);
}

function checkMembership_(p, td, id, name, expiration, events) {
  const key = `${p.event}/${p.date}`;
  const through = membershipThrough_(key, events);
  const date = String(expiration || "").slice(0, 10);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().startsWith(date);
  if (valid && date >= through) return {};
  const issue = valid ? `US Chess membership expiration: ${date}.` : "We couldn't verify the US Chess membership expiration date.";
  const finalRound = events[key].kind === "night" ? "the monthly tournament's final round" : "the final round";
  const warning = `${issue} The club requires membership through ${through}, eight days after ${finalRound}.`;
  if (!td) return { error: `Registration blocked. ${warning} ` + (valid
    ? "Renew your membership at https://new.uschess.org/join-us-chess and try again."
    : "Check your membership with US Chess and retry, or contact the tournament director."), renew: valid };
  if (p.membershipOverride === "OVERRIDE " + id) return { warning };
  return { overrideId: id, error: `${name} (${id}), ${events[key].name}, ${events[key].label}. ${warning} `
    + "Do not override this block unless you have verified coverage. We cannot submit the tournament rating report with an ineligible player. Ask the player to renew, then retry." };
}

/** Registers a player. The desk can supply a category and sign up players for invitationals. */
function register(p, td, signedIn) {
  // Bots fill in every field; people never see this one.
  if (!td && p.website) return { ok: true, message: "Thanks." };
  if (!td && !underLimit()) return { error: "Too many registrations right now. Try again in a minute." };

  const key = `${p.event}/${p.date}`;
  const events = clubEvents();
  const event = events[key];
  if (!event || (event.closed && !td)) return { error: "That event isn't open for registration." };
  const id = String(p.id || "").trim();
  if (!/^\d{8}$/.test(id)) return { error: "A US Chess ID is eight digits." };
  const email = String(p.email || "").trim();
  // A leading = + - or @ would make the Sheet read the cell as a formula.
  if ((email || !td) && (email.length > 254 || !/^[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email))) {
    return { error: "Check the email address." };
  }

  const phone = phoneNumber(p.phone);
  if (phone === null) return { error: "Enter a 10-digit phone number, or leave it blank." };

  const member = lookup(id);
  if (member === null) return { error: "US Chess has no member with that ID." };
  if (!member) return { error: "US Chess didn't answer. Try again in a few minutes." };
  if (!td && letters(member.lastName) !== letters(p.last)) {
    return { error: "That last name doesn't match the US Chess ID." };
  }
  const name = displayName(member);
  const bar = barred(id, event.first);
  if (bar) {
    return { error: td ? `${name} is barred from club events${bar.until ? " until " + bar.until : ""}. See the Incidents tab.`
      : "Online registration isn't available for this player. Questions: president@larimerchess.org" };
  }
  const membership = checkMembership_(p, td, id, name, member.expirationDate, events);
  if (membership.error) return membership;
  const category = td && CATEGORIES.includes(p.category) ? p.category : ageCategory(id, event.first);
  const house = td && p.house === "1";
  if (house && event.format === "arena") return { error: "A house player needs Swiss pairings." };
  if (house && (event.format === "quad" || ROUND_ROBINS.includes(event.format))) {
    return { error: "A house player needs Swiss pairings. A round robin has fixed opponents." };
  }
  const amount = house ? 0 : category ? price(event, category) : null;

  const lock = lockTournaments();
  let token;
  let protectedEntry = false;
  let credited = 0;
  const byeWarnings = [];
  const registrationWarnings = td ? undefined : byeWarnings;
  let byes = [];
  let zeros = [];
  try {
    const { sheet, col, rows, legacyHousePlayer } = readEntries_();
    if (house && legacyHousePlayer) return { error: "House players need the House player column in the registration database." };
    const mine = rows.filter((r) => r[col.Event] === p.event && r[col["US Chess ID"]] === id && active(r[col.Status]));
    if (mine.some((r) => r[col.Date] === p.date)) return { error: `${name} is already registered for ${event.label}.` };
    const month = mine.find((r) => r[col.Date] === p.date.slice(0, 7) && event.kind === "night");
    if (month) return { error: `${name} is already registered for the whole month.` };
    const asked = byeList(p.byes), zeroAsked = byeList(p.zeroByes);
    const run = asked.length || zeroAsked.length ? runOf(key) : null;
    const checked = run ? checkByes(asked, [], key, event, run, !td, id, registrationWarnings) : { list: [] };
    if (checked.error) return checked;
    if (checked.warning) byeWarnings.push(checked.warning);
    byes = checked.list;
    if (checked.zero) zeroAsked.push(checked.zero);
    const zero = run ? checkZeroByes(zeroAsked, [], byes, key, event, run, !td, registrationWarnings) : { list: [] };
    if (zero.error) return zero;
    zeros = zero.list;
    token = Utilities.getUuid();
    const ratingDue = house ? 0 : ratingFee(event, prices().fees);
    const row = {
      Registered: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"), Event: p.event, Date: p.date,
      "US Chess ID": id, Name: name, Category: category || "", "House player": house ? "yes" : "", Amount: amount === null ? "" : money(amount),
      "Regular rating": rating(member, "R"), "Quick rating": rating(member, "Q"),
      "Membership expires": member.expirationDate || "", Email: email, Status: "registered",
      "Added by": !td ? "online" : (signedIn ? `TD (${signedIn.name})` : "TD") + (membership.warning ? " (membership override)" : ""), Token: token, Phone: phone,
      "Rating fee": ratingDue === null ? "" : money(ratingDue), Byes: byes.join(", "),
      "Zero-point byes": zeros.join(", "),
    };
    const grant = assistanceRead_("/grants/" + id);
    assistanceProtectRegistration_(token, id, grant);
    protectedEntry = !!grant;
    appendText(sheet, col, row);
    if (event.kind === "month") {
      const nights = mine.filter((r) => r[col.Date].startsWith(p.date + "-"));
      credited = moveToMonth(sheet, col, rows, nights, row, amount);
    }
    const rosterKey = event.kind === "night" ? `${p.event}/${p.date.slice(0, 7)}` : key;
    syncRegisteredPlayer(rosterKey, id, run ? { byes, zeros } : null);
    clearEntriesCache();
  } finally {
    lock.releaseLock();
  }

  noteContact({ name, id, email, phone, minor: category === "Under 18" });
  const card = prices().fees.card;
  const owed = amount === null ? null : Math.round((amount - credited) * 100) / 100;
  const credit = credited ? ` after $${money(credited)} already paid for its nights` : "";
  const settled = protectedEntry || owed === 0;
  const due = house ? "No fee. You're registered as a house player to play as needed."
    : protectedEntry ? "Nothing more is due."
    : owed === null ? "The TD will confirm the fee when you arrive."
    : amount === 0 ? `No fee (${category.toLowerCase()}).`
    : owed === 0 ? `Nothing more is due: what was paid for its nights covers it.`
    : `Entry fee due: $${money(owed)} (${category.toLowerCase()}${credit}).`
      + ` Paying by card at the door adds ${card.percent}% + $${money(card.fixed)}.`;
  const lapsed = membership.warning
    ? `${membership.warning} Please confirm your renewal with the TD before playing.`
    : "";
  const asking = zeros.length ? `Byes asked for: ${byesText(byes, zeros)}.`
    : !byes.length ? "" : event.kind === "month" ? `Nights you'll miss: ${andList(byes.map(nightLabel))}.`
    : `Byes asked for: ${byesText(byes)}.`;
  // Only a device that registered online keeps the player for the Entries page.
  let sent = "";
  if (email) {
    try {
      MailApp.sendEmail({
        to: email,
        replyTo: "president@larimerchess.org",
        name: "Larimer County Chess Club",
        subject: `Registered: ${event.name}, ${event.label}`,
        body: [
          `${name} (US Chess ID ${id}) is registered for ${event.name}, ${event.label}.`,
          registrationAttendance_(event.kind === "month"
            ? monthNights(key).filter(date => date >= Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd")
              && !byes.includes(date) && !zeros.includes(date)).map(date => clubEvents()[`${event.event}/${date}`])
            : [event], expectedRounds_(event, byes, zeros)),
          asking,
          ...byeWarnings,
          due,
          !settled && `View balances and pay online: ${SITE}/pay/?uscfid=${encodeURIComponent(id)}`,
          lapsed && lapsed + " https://new.uschess.org/join-us-chess",
          ...registrationEmailLinks_(key, event, token, td),
        ].filter(Boolean).join("\n\n"),
      });
      sent = ` A confirmation is on its way to ${email}.`;
    } catch {
      console.error("Registration was saved, but the confirmation email could not be sent.");
      sent = " The confirmation email could not be sent.";
    }
  }
  return { ok: true, name, settled, message: `${name} is registered for ${event.label}.${asking ? " " + asking : ""} ${due}${sent}${lapsed ? " " + lapsed : ""}${byeWarnings.length ? " Warning: " + byeWarnings.join(" ") : ""}` };
}

function publishedRoundTimes_(description, count) {
  const block = String(description || "").split(/\r?\n\s*\r?\n/)
    .find(paragraph => /^Round times\r?\n/.test(paragraph));
  if (!block) return [];
  const times = block.split(/\r?\n/).slice(1).map((line, index) =>
    line.match(new RegExp(`^• Round ${index + 1}: ((?:1[0-2]|[1-9]):[0-5][0-9] [AP]M)$`))?.[1]);
  return times.length === count && times.every(Boolean) ? times : [];
}

function expectedRounds_(event, byes, zeros) {
  const count = Number(event.rounds);
  if (event.kind !== "entry" || event.format === "arena" || !Number.isSafeInteger(count) || count < 1 || count > 100) return null;
  const missed = new Set([...byes, ...zeros].map(Number));
  return Array.from({ length: count }, (_, i) => i + 1).filter(round => !missed.has(round));
}

function registrationAttendance_(sessions, rounds = null) {
  const schedule = sessions.filter(Boolean).map(session => {
    const start = new Date(session.scheduledStart || "");
    const time = Number.isFinite(start.getTime()) ? Utilities.formatDate(start, TZ, "h:mm a z") : "";
    return [session.label, time && `Event start: ${time}`, session.location].filter(Boolean).join(" · ");
  });
  if (rounds && !rounds.length) return [...schedule, "You have a bye for every round."].join("\n");
  const times = sessions[0]?.roundTimes;
  const plannedRounds = rounds?.map(round => times?.[round - 1] ? `${round} (${times[round - 1]})` : String(round));
  return [
    ...schedule,
    rounds && `You're expected to play ${rounds.length === 1 ? "round" : "rounds"} ${andList(plannedRounds)}.`,
    rounds && rounds[0] > 1 && `Your first round is round ${rounds[0]}. Check the event details and confirm when to arrive with the tournament director.`,
    "Check in with the tournament director when you arrive. See the event details for any check-in deadline and round times.",
  ].filter(Boolean).join("\n");
}

function registrationEmailLinks_(key, event, token, td) {
  return [
    event.page ? `Event details: ${SITE}${event.page}` : "",
    "Registered someone else? Share the schedule with the player and confirm they can attend. Keep your private withdrawal link safe.",
    td ? "To change your entry, reply to this email."
      : `To change your entry, use ${entriesLink(key, event)} on the device you registered from, or reply to this email.`,
    `Can't come? Withdraw here: ${ScriptApp.getService().getUrl()}?withdraw=${encodeURIComponent(token)}`,
    `First tournament? ${SITE}/join/first-tournament/`,
    "Questions: president@larimerchess.org",
  ];
}

const TOURNAMENT_REMINDER_PREFIX = "tournamentReminder:";

// SHA-256 fingerprint of the dedicated job key. The key itself lives in GitHub Actions.
function reminderJob_(p) {
  const key = String(p.jobKey || "");
  if (!/^[A-Za-z0-9_-]{64}$/.test(key) ||
      Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key)).replace(/=+$/, "") !==
        "XIQVPFLEHIHtIYjtbgbxrDus1A8jMef7NDDecmwEfoo") return { error: "Invalid reminder job key." };
  const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  if (p.day !== today) return { error: "Reminder date mismatch." };
  return sendTournamentReminders_(p.mode !== "send", today);
}

function sendTournamentReminders_(preview, today) {
  const props = PropertiesService.getScriptProperties();
  const result = { sent: 0, failed: 0, deferred: 0, eligible: 0, preview };
  const tomorrow = assistanceEligibleOn_(today, 1);
  const events = clubEvents(true);
  const scheduled = Object.entries(events).filter(([, event]) =>
    event.first === tomorrow && event.kind !== "month" && event.page && !event.closed
      && event.location && Number.isFinite(Date.parse(event.scheduledStart)));

  const lock = lockTournaments();
  try {
    const claimed = props.getProperties();
    if (!preview) for (const marker of Object.keys(claimed)) {
      if (marker.startsWith(TOURNAMENT_REMINDER_PREFIX)
        && marker.slice(TOURNAMENT_REMINDER_PREFIX.length, TOURNAMENT_REMINDER_PREFIX.length + 10) < today) {
        props.deleteProperty(marker);
      }
    }
    if (!scheduled.length && !preview) return result;
    const { col, rows } = readEntries_();
    let quota = MailApp.getRemainingDailyQuota();
    for (const [key, event] of scheduled) {
      const month = tomorrow.slice(0, 7);
      // Prefer a whole-month entry if an old single-night entry still overlaps it.
      const entries = rows.filter(row => row[col.Event] === event.event && active(row[col.Status])
        && (row[col.Date] === tomorrow || (event.kind === "night" && row[col.Date] === month)));
      entries.sort((a, b) => a[col.Date].localeCompare(b[col.Date]));
      const seen = new Set();
      for (const row of entries) {
        const id = row[col["US Chess ID"]];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const email = row[col.Email], token = row[col.Token];
        if (row[col["Added by"]] !== "online" || !token
          || !/^[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) continue;
        const byes = byeList(row[col.Byes]), zeros = byeList(row[col["Zero-point byes"]]);
        if (event.kind === "night" && [...byes, ...zeros].includes(tomorrow)) continue;
        const rounds = expectedRounds_(event, byes, zeros);
        if (rounds && !rounds.length) continue;
        const digest = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, `${key}:${id}`));
        const marker = `${TOURNAMENT_REMINDER_PREFIX}${tomorrow}:${digest}`;
        if (claimed[marker]) continue;
        result.eligible++;
        if (preview) continue;
        if (quota <= 0) {
          result.deferred++;
          continue;
        }
        const entryKey = `${event.event}/${row[col.Date]}`;
        const body = [
          `${row[col.Name]} is registered for ${event.name} tomorrow.`,
          registrationAttendance_([event], rounds),
          ...registrationEmailLinks_(entryKey, events[entryKey] || event, token, false),
        ].filter(Boolean).join("\n\n");
        // Reserve before sending. A mail service error may occur after accepting the message.
        props.setProperty(marker, "attempted");
        quota--;
        try {
          MailApp.sendEmail({
            to: email, replyTo: "president@larimerchess.org", name: "Larimer County Chess Club",
            subject: `Tomorrow: ${event.name}`, body,
          });
          result.sent++;
        } catch {
          result.failed++;
        }
      }
    }
    if (result.failed || result.deferred) console.warn("Tournament reminder counts", result);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function registrationInFirebase_() {
  return PropertiesService.getScriptProperties().getProperty(REGISTRATION_STORAGE) === "firebase";
}

function registrationMaintenance_() {
  return PropertiesService.getScriptProperties().getProperty("REGISTRATION_MAINTENANCE") === "1";
}

function registrationRow_(values) {
  return Object.fromEntries(values.map((value, index) => [`c${index + 1}`, String(value ?? "")]));
}

/** Materializes the row layout used by registration and checkout. Row keys match the imported row numbers. */
function registrationTable_(key, required) {
  const path = `${REGISTRATION_TABLE_PATH}/${key}`;
  const data = paymentReadTables_ ? paymentReadTables_[key] : firebase_("get", path);
  if (!data?.headings) throw new Error("Registration database table missing");
  const headings = JSON.parse(data.headings);
  // Older Firebase imports predate house players. Expose a blank column without changing their stored layout.
  const legacyHousePlayer = key === "entries" && !headings.includes("House player");
  if (legacyHousePlayer) headings.push("House player");
  if (required.some(heading => !headings.includes(heading))) throw new Error("Registration database headings missing");
  const col = Object.fromEntries(headings.map((heading, index) => [heading, index]));
  const stored = Object.entries(data.rows || {}).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)));
  const rows = stored.map(([id, row], i) => {
    if (id !== `r${i + 2}`) throw new Error("Registration database row number missing");
    return headings.map((heading, index) => legacyHousePlayer && heading === "House player" ? "" : row[`c${index + 1}`] ?? "");
  });
  let lastRow = rows.length + 1;
  const lookupFields = paymentLookupFields_(key);
  const indexed = lookupFields && paymentLookupReady_();
  const publicViews = indexed && paymentViewsEnabled_();
  function write(id, before, after, relative, value, updateIndex) {
    const changes = {};
    if (indexed && updateIndex) {
      const removed = paymentLookupMemberships_(key, before, col);
      const added = paymentLookupRow_(key, after, col);
      for (const [group] of removed) changes[`${PAYMENT_LOOKUP_PATH}/${group}/${key}/${id}`] = null;
      for (const [group, fields] of added) changes[`${PAYMENT_LOOKUP_PATH}/${group}/${key}/${id}`] = fields;
      if (publicViews && (removed.length || added.length)) {
        paymentViewDirty_ = true;
        changes[`${PAYMENT_VIEW_STATE}/dirty`] = true;
      }
    }
    firebase_("patch", "", {
      [`${path}/rows/${relative}`]: value,
      "changes/paymentBalances": Utilities.getUuid(),
      ...changes,
    });
  }
  // These operations are the subset used by existing registration writers under the script lock.
  const sheet = {
    getLastRow: () => lastRow,
    getMaxRows: () => Infinity,
    getRange(row, column) {
      const range = {
        setNumberFormat: () => range,
        setValues([values]) {
          if (row !== lastRow + 1 || column !== 1) throw new Error("Expected to append a registration row");
          if (legacyHousePlayer && values[headings.length - 1]) {
            throw new Error("Firebase Entries requires a House player heading to save house players");
          }
          const id = `r${row}`, saved = registrationRow_(legacyHousePlayer ? values.slice(0, headings.length - 1) : values);
          write(id, null, saved, id, saved, true);
          stored.push([id, saved]);
          lastRow = row;
        },
        setValue(value) {
          if (legacyHousePlayer && column === headings.length) {
            if (value) throw new Error("Firebase Entries requires a House player heading to save house players");
            return;
          }
          const [id, before] = stored[row - 2];
          const field = `c${column}`, saved = String(value);
          const after = { ...before, [field]: saved };
          write(id, before, after, `${id}/${field}`, saved, lookupFields?.includes(headings[column - 1]));
          stored[row - 2][1] = after;
        },
      };
      return range;
    },
  };
  return { sheet, col, rows, legacyHousePlayer };
}

/** Adds to what's known about a player, and forgets anyone not checked in a year, whom both
 *  functions would ask about again anyway, so the properties stay within Google's limit. */
function rememberPlayer(id, fields) {
  const store = PropertiesService.getScriptProperties();
  store.setProperty("player:" + id, JSON.stringify({ ...knownPlayer(id), ...fields }));
  const yearAgo = Utilities.formatDate(new Date(Date.now() - 366 * 86400000), TZ, "yyyy-MM-dd");
  for (const [name, value] of Object.entries(store.getProperties())) {
    if (!name.startsWith("player:")) continue;
    let p = {};
    try { p = JSON.parse(value); } catch (err) {}
    if ((p["Checked on"] || "") < yearAgo && (p["Record checked on"] || "") < yearAgo) store.deleteProperty(name);
  }
}

/** A player's report of their game's result, from the Pairings page. Anyone can send one for any
 *  player, so it never sets Result: the TD confirms it on the desk. Re-pairing the round clears it. */
function reportResult(p) {
  if (!underLimit()) return { error: "Too many reports right now. Try again in a minute." };
  const id = String(p.id || "").trim();
  if (!/^\d{8}$/.test(id)) return { error: "A US Chess ID is eight digits." };
  if (!REPORTS[p.result]) return { error: "Report 1–0, 0–1, or ½–½." };
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    if (!info || info.Format === "arena" || info.Status !== "running" || rated(key)) return { error: "That tournament isn't taking results." };
    const t = table("Rounds");
    const line = boardLine(t, key, p.number, p.board, p.section);
    if (!line || !line.Posted || (line.White !== id && line.Black !== id)) {
      return { error: `That player isn't on board ${p.board} in round ${p.number}. Reload the pairings.` };
    }
    if (line.Result) return { error: "The TD has already entered this game's result." };
    setCell(t, line.row, line.White === id ? "White report" : "Black report", p.result);
    clearTournamentCache(key);
    return { ok: true, message: `Board ${line.Board}: ${REPORTS[p.result]} is reported. The TD will confirm it.` };
  } finally {
    lock.releaseLock();
  }
}

function reserveFiling(reference, gift, config, tab, reject) {
  const paths = financePaths(config.livemode), holds = firebase_("get", paths.holds) || {};
  if (holds[reference]) {
    if (Date.now()/1000 - holds[reference].created >= 86400) reject("Checkout expired. Reload the page to start again.");
    return;
  }
  for (const key of Object.keys(holds)) {
    const row = tab.rows.find(r => r[tab.col.Reference] === key);
    const hold = holds[key];
    // Hosted card sessions normally expire after 24 hours. A crash between creation
    // and saving the session ID requires looking it up before releasing capacity.
    if (Date.now()/1000 - hold.created < 86400) continue;
    let sessionId = row?.[tab.col.Session];
    const secret = stripeCardSecret(config);
    if (!sessionId) {
      let cursor = "", found;
      do {
        const page = stripeCardRequest("checkout/sessions?limit=100&created[gte]=" + (hold.created-60) +
          "&created[lte]=" + (hold.created+86400) + cursor,secret);
        found = page.data.find(session => session.client_reference_id === key);
        cursor = !found && page.has_more ? "&starting_after=" + page.data[page.data.length-1].id : "";
      } while (cursor);
      sessionId = found?.id;
    }
    if (!sessionId || stripeCardRequest("checkout/sessions/" + sessionId, secret).status === "expired")
      firebase_("put", paths.holds + "/" + key, null);
  }
  const available = filingAvailable(paths);
  if (available <= 0 || (!gift.overflow && gift.amount > available))
    reject("Filing fund capacity available for checkout: $" + (Math.max(0, available)/100).toFixed(2) + ". Please adjust your donation.");
  firebase_("put", paths.holds + "/" + reference, {amount:Math.min(available, gift.amount),created:Math.floor(Date.now()/1000)});
}

/** Deletes everything the tournament spreadsheet or database has for a tournament, so it can be
 *  started again. Its entries stay in the registration Sheet. */
function restartTournament(key) {
  const lock = lockTournaments();
  try {
    if (!table("Tournaments").rows.some((r) => r.Key === key)) return { error: "No such tournament." };
    for (const name of Object.keys(TOURNAMENT_HEADERS)) {
      const t = table(name);
      deleteRows(t, t.rows.filter((x) => x.Key === key));
    }
    setQueue(key, []);
    clearTournamentCache(key);
    return { ok: true, message: "Deleted. Start it again when ready." };
  } finally {
    lock.releaseLock();
  }
}

function returnPaymentCheckout(p) {
  if (!underLimit()) return { error: "Too many requests. Try again in a minute." };
  const reference = String(p.reference || "");
  if (!/^[a-zA-Z0-9_-]{16,100}$/.test(reference)) return { error: "Checkout reference could not be verified." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const config = stripeConfig(), { rows, col, sheet } = stripeBaskets_();
    const index = rows.findIndex(r => r[col.Reference] === reference && r[col.Mode] === String(config.livemode));
    const basket = rows[index], id = basket?.[col.Session], test = !config.livemode;
    const items = basket && stripeBasketItems_(basket[col.Allocations], Number(basket[col.Amount]));
    if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(id || "") || !items) return { error: "Checkout reference could not be verified." };
    const allocations = items.filter(a => !a.fund), book = readPayments_();
    const credits = book.rows.filter(r => r["Stripe session"] === id);
    const sandbox = test && readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
    const postedTest = test && sandbox.rows.some(r => r[sandbox.col.Session] === id
      && r[sandbox.col.Reference] === reference && Number(r[sandbox.col.Amount]) === Number(basket[col.Amount])
      && r[sandbox.col.Kind] === "basket");
    const posted = a => test ? postedTest : credits.filter(r => r.Token === a.token).length === 1
      && credits.some(r => stripeBasketCreditMatches_(r, a, id));
    let paymentIntentId = "";
    if ((basket[col["Returned paid"]] !== "yes" && !postedTest && !(allocations.length && allocations.every(posted)))
        || (!test && !allocations.length)) {
      const session = stripeCardRequest(`checkout/sessions/${id}`, stripeCardSecret(config));
      if (session.id !== id || session.client_reference_id !== reference || session.livemode !== config.livemode
          || session.metadata?.lccc_checkout !== "basket_v1" || session.mode !== "payment" || session.currency !== "usd"
          || session.amount_total !== Number(basket[col.Amount]) || session.status !== "complete" || session.payment_status !== "paid") {
        return { error: "Stripe has not confirmed this checkout. Check your receipt before trying again." };
      }
      paymentIntentId = session.payment_intent;
      sheet.getRange(index + 2, col["Returned paid"] + 1).setNumberFormat("@").setValue("yes");
    }
    const history = readTab_(test ? "Stripe test review" : "Stripe review", ["Session", "Reason", "Recorded", "Snapshot", "Resolution"]);
    const inReview = history.rows.some(r => r[history.col.Session] === id && r[history.col.Resolution] !== "resolved");
    const registrations = allocations.length ? readEntries_() : null;
    const entries = allocations.map(a => {
      const { col, rows } = registrations;
      const row = rows.find(r => r[col.Token] === a.token && active(r[col.Status]));
      const balance = row ? stripeBalance(row, col, book) : { balanceCents: null, review: true };
      const status = inReview || balance.review ? "review" : posted(a) ? "posted" : "pending";
      return { id: a.party["US Chess ID"], event: a.party.Event, date: a.party.Date, amountCents: a.amount,
        balanceCents: balance.balanceCents, status };
    });
    const giftJournal = !test && !allocations.length && /^pi_[A-Za-z0-9_]+$/.test(paymentIntentId || "")
      ? firebase_("get", financePaths(true).journal + "/" + financeKey({ paymentIntentId })) : null;
    const allPosted = allocations.length ? entries.every(e => e.status === "posted") : postedTest || giftJournal && !giftJournal.pending;
    const status = inReview || entries.some(e => e.status === "review") ? "review" : allPosted ? "posted" : "pending";
    // A Stripe return reference confirms the transaction, never private balances.
    const visible = entries.filter((_, i) => !assistanceEntry_(allocations[i].token));
    return { ok: true, ids: [...new Set(visible.map(e => e.id))], livemode: config.livemode, status, entries: visible };
  } catch { return { error: "Checkout status is unavailable. Check your Stripe receipt and refresh this page." }; }
  finally { lock.releaseLock(); }
}

/** A month's nights in round order, from its Tournaments row's Round dates (JSON), which Start sets from the
 *  nights still to come; [] for a tournament date, or a month started before Round dates. */
function roundDates(info) {
  try {
    const list = JSON.parse((info && info["Round dates"]) || "[]");
    return Array.isArray(list) ? list.map(String) : [];
  } catch (err) {
    return [];
  }
}

/** Round n in a message: "round 3", or a month's night, "October 19". */
function roundName(info, n) {
  const date = roundDates(info)[n - 1];
  return date ? Utilities.formatDate(new Date(date + "T12:00:00Z"), TZ, "MMMM d") : `round ${n}`;
}

/** pairing.js's roundRobinRounds: n - 1 rounds for an even n, n for an odd one, which sits one out each round, twice over for a double. */
function roundRobinRounds(n, format) {
  const once = n < 2 ? 0 : n % 2 ? n : n - 1;
  return format === "drr" ? once * 2 : once;
}

function roundRobinSection(info, section) {
  const def = sectionsOf(info).find((d) => d.name === section);
  return def ? ROUND_ROBINS.includes(formatOf(info, def)) : info.Format === "quad";
}

function runningArena(key) {
  const info = table("Tournaments").rows.find((r) => r.Key === key);
  if (!info || info.Format !== "arena") return { error: "No arena is running for this." };
  if (info.Status !== "running" || rated(key)) return { error: "This arena isn't running." };
  return { info };
}

/** A tournament's Tournaments row once it has started, or null, and its Rounds rows. */
function runOf(key) {
  const info = table("Tournaments").rows.find((r) => r.Key === key) || null;
  return { info, lines: info ? table("Rounds").rows.filter((r) => r.Key === key) : [] };
}

/** Reclassifies a player's round without a game, such as an unplayed round the TD later excuses
 *  as a half-point bye; the points follow the kind. p.section, when sent, names the section's row. */
function saveByeKind(p) {
  if (BYE_KINDS[p.kind] === undefined) return { error: "Not a kind of bye." };
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const t = table("Rounds");
    const here = t.rows.filter((r) => r.Key === key && Number(r.Round) === Number(p.number)
      && (p.section === undefined || r.Section === p.section));
    const line = here.find((r) => r.White === p.id && !r.Black);
    const player = table("Players").rows.find((r) => r.Key === key && r["US Chess ID"] === p.id);
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    if (here.some((r) => r.Black && (r.White === p.id || r.Black === p.id))) return { error: "That player has a game that round, not a bye." };
    if (!here.length) return { error: "That round isn't paired yet." };
    if (!line && !player) return { error: "Not a player in this tournament." };
    const section = line ? line.Section : String(p.section || "");
    const warning = player && info ? byeProblem(key, info, player, Number(p.number), section, p.kind, t.rows) : "";
    if (warning && p.kind !== "half") return { error: warning };
    const fields = { "Bye kind": p.kind, "Bye points": String(BYE_KINDS[p.kind]) };
    if (line) {
      setCells(t, { [line.row]: fields });
    } else {
      addRows(t, [{ Key: key, Round: String(p.number), Board: "", White: p.id, Black: "", Result: "",
        Posted: (here.find((r) => r.Posted) || { Posted: "" }).Posted, Section: section, ...fields }]);
    }
    clearTournamentCache(key);
    return { ok: true, warning };
  } finally {
    lock.releaseLock();
  }
}

/** Adds a contact, or changes the one with p.id, from p.fields, JSON by heading; headings it leaves
 *  out keep their values. */
function saveContact(p) {
  let fields;
  try {
    fields = JSON.parse(p.fields || "{}");
  } catch (err) {
    return { error: "The contact didn't arrive whole. Try again." };
  }
  const name = String(fields.Name || "").trim();
  if (!name) return { error: "A contact needs a name." };
  if (fields["US Chess ID"] && !/^\d{8}$/.test(String(fields["US Chess ID"]).trim())) return { error: "A US Chess ID is eight digits." };
  // A leading = + - or @ would make the Sheet read the cell as a formula.
  const plain = (v) => {
    const text = String(v ?? "").trim();
    return /^[=+\-@]/.test(text) ? "'" + text : text;
  };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readTab_("Contacts", CONTACT_HEADINGS);
    const index = p.id ? rows.findIndex((r) => r[col.ID] === p.id) : -1;
    if (p.id && index < 0) return { error: "That contact is no longer in the Sheet. Reload the contacts." };
    const row = index >= 0 ? [...rows[index]] : new Array(Object.keys(col).length).fill("");
    for (const [h, i] of Object.entries(col)) if (h !== "ID" && h in fields) row[i] = plain(fields[h]);
    const id = index >= 0 ? p.id : Utilities.getUuid();
    row[col.ID] = id;
    if (index >= 0) {
      sheet.getRange(index + 2, 1, 1, row.length).setNumberFormat("@").setValues([row]);
    } else {
      appendText(sheet, col, Object.fromEntries(Object.entries(col).map(([h, i]) => [h, row[i]])));
    }
    touch("contacts");
    return { ok: true, id, message: `${name} is saved.` };
  } finally {
    lock.releaseLock();
  }
}

function saveResult(p) {
  return saveResults({ ...p, results: JSON.stringify([{ board: p.board, section: p.section, result: p.result }]) });
}

/** Enters results for boards of a round, [{ board, section, result }], such as every result both players reported alike. */
function saveResults(p) {
  const key = `${p.event}/${p.date}`;
  const allowed = ["", "1-0", "0-1", "1/2-1/2", "1F-0F", "0F-1F", "0F-0F"];
  const list = JSON.parse(p.results || "[]");
  if (!list.length || list.some((x) => !allowed.includes(x.result))) return { error: "Not a result." };
  const lock = lockTournaments();
  try {
    const t = table("Rounds");
    const lines = list.map((x) => boardLine(t, key, p.number, x.board, x.section));
    if (lines.some((line) => !line)) return { error: "No such board." };
    setCells(t, Object.fromEntries(lines.map((line, i) => [line.row, { Result: list[i].result }])));
    clearTournamentCache(key);
    return { ok: true, message: list.length > 1 ? `${list.length} results are entered.` : "" };
  } finally {
    lock.releaseLock();
  }
}

function saveRound(p) {
  const key = `${p.event}/${p.date}`;
  const round = Number(p.number);
  const games = JSON.parse(p.games || "[]");
  const byes = JSON.parse(p.byes || "[]");
  let sections = null;
  if (p.sections !== undefined) {
    try { sections = JSON.parse(p.sections); } catch (err) { return { error: "Which sections?" }; }
    if (!Array.isArray(sections) || !sections.length || sections.some((s) => typeof s !== "string")) return { error: "Which sections?" };
    if ([...games, ...byes].some((x) => !sections.includes(String(x.section || "")))) return { error: "A pairing belongs to another section." };
  }
  if (!round) return { error: "Which round?" };
  const lock = lockTournaments();
  try {
    const t = table("Rounds");
    const replaces = (r) => Number(r.Round) === round && (!sections || sections.includes(r.Section || ""));
    const old = t.rows.filter((r) => r.Key === key && replaces(r));
    // A saved round can hold forfeits for quad players not here; only a posted round's results block re-pairing.
    if (old.some((r) => r.Result && r.Posted)) return { error: "This round has results; clear them before re-pairing (29G)." };
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    if (sections) {
      const defs = info ? sectionsOf(info) : [];
      for (const name of sections) {
        const def = defs.find((s) => s.name === name);
        if (defs.length ? !def : name !== "") return { error: "No such section. Refresh and try again." };
        const first = Number(def && def.first) || 1;
        const last = Number(def && def.last) || Number(info && info.Rounds);
        if (round < first || (last && round > last)) return { error: "Not a round of this section." };
        for (let n = first; n < round; n++) {
          const previous = t.rows.filter((r) => r.Key === key && Number(r.Round) === n && (r.Section || "") === name);
          if (!previous.length || previous.some((r) => !r.Posted || (r.Black && !r.Result))) {
            return { error: `${name || "This section"}: post round ${n} and enter its results before pairing another.` };
          }
        }
        if (t.rows.some((r) => r.Key === key && (r.Section || "") === name && Number(r.Round) > round)) {
          return { error: "A later round of this section is paired already." };
        }
      }
    }
    const players = table("Players").rows.filter((r) => r.Key === key);
    // Another desk may have removed a player since this draft was opened.
    const roster = new Set(players.map((r) => r["US Chess ID"]));
    if (games.some((g) => !roster.has(g.white) || !roster.has(g.black)) || byes.some((b) => !roster.has(b.id))) {
      return { error: "A player is missing from the roster. Refresh and pair again." };
    }
    const others = t.rows.filter((r) => r.Key === key && !replaces(r));
    const warnings = [];
    for (const b of byes) {
      const player = players.find((r) => r["US Chess ID"] === b.id);
      if (!info || !player || BYE_KINDS[b.kind] === undefined) continue;
      const section = String(b.section || "");
      const rows = [...others, ...byes.filter((x) => x !== b && x.kind === "bye" && String(x.section || "") === section)
        .map((x) => ({ Key: key, Round: String(round), White: x.id, Black: "", "Bye kind": "bye", Section: section }))];
      const problem = byeProblem(key, info, player, round, section, b.kind, rows);
      if (problem && b.kind === "half") warnings.push(problem);
      else if (problem) return { error: problem };
    }
    deleteRows(t, old);
    const posted = p.post === "yes" ? Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm") : "";
    addRows(table("Rounds"), [
      ...games.map((g) => ({ Key: key, Round: String(round), Board: String(g.board), White: g.white,
        Black: g.black, Result: FORFEITS.includes(g.result) ? g.result : "", "Bye points": "", Posted: posted,
        Section: String(g.section || "") })),
      ...byes.map((b) => ({ Key: key, Round: String(round), Board: "", White: b.id, Black: "",
        Result: "", "Bye points": String(BYE_KINDS[b.kind] !== undefined ? BYE_KINDS[b.kind] : b.points), Posted: posted, Section: String(b.section || ""),
        "Bye kind": BYE_KINDS[b.kind] !== undefined ? b.kind : "" })),
    ]);
    clearTournamentCache(key);
    const message = posted ? `Round ${round} is posted.` : `Round ${round} is saved, not posted.`;
    return { ok: true, message: warnings.length ? `${message} Warning: ${warnings.join(" ")}` : message };
  } finally {
    lock.releaseLock();
  }
}

/** Writes a tournament's sections, fitted to their players (fitSections). */
function saveSections(t, key, line, defs) {
  const rounds = fitSections(key, line, defs);
  setCells(t, { [line.row]: { Sections: JSON.stringify(defs), Rounds: String(rounds || line.Rounds || "") } });
}

/** US Chess members by ID or name, Colorado first, for the TD desk's search. */
function search(q) {
  q = String(q || "").trim().replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const cache = CacheService.getScriptCache();
  const cached = cache.get("search:" + q.toLowerCase());
  if (cached) return JSON.parse(cached);
  let found = [];
  if (/^\d{8}$/.test(q)) {
    const member = lookup(q);
    found = member ? [member] : [];
  } else {
    const query = (state) => {
      const url = `${MEMBERS}?Fuzzy=${encodeURIComponent(q)}&Size=12${state ? "&StateRep=" + state : ""}`;
      const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      return response.getResponseCode() === 200 ? JSON.parse(response.getContentText()).items || [] : [];
    };
    found = query("CO");
    if (found.length < 5) found = found.concat(query("").filter((m) => !found.some((f) => f.id === m.id)));
  }
  const players = found.slice(0, 12).map((m) => {
    const contact = contactFor(displayName(m));
    return { id: m.id, name: displayName(m), state: m.stateRep || "", rating: rating(m, "R"),
      expires: m.expirationDate || "", email: contact?.email || "", phone: contact?.phone || "" };
  });
  cache.put("search:" + q.toLowerCase(), JSON.stringify(players), 600);
  return players;
}

/** Each running tournament's players' sections, { key: { id: section } }, where it has more than one section. */
function sectionsByKey() {
  try {
    const several = new Set(table("Tournaments").rows.filter((r) => sectionsOf(r).filter((s) => !s.extra).length > 1).map((r) => r.Key));
    const out = {};
    for (const r of table("Players").rows) {
      if (several.has(r.Key) && r.Section) (out[r.Key] = out[r.Key] || {})[r["US Chess ID"]] = r.Section;
    }
    return out;
  } catch (err) {
    console.error(err);
    return {};
  }
}

/** A tournament's sections from its Tournaments row; [] for one started before sections. */
function sectionsOf(info) {
  try {
    const list = JSON.parse(info.Sections || "[]");
    return Array.isArray(list) ? list.filter((s) => s && s.name) : [];
  } catch (err) {
    return [];
  }
}

/** Changes an arena's sections: p.sections, a JSON list of { from, name, timeControl, rated, pact }, from naming the section
 *  it was, none for a new one. Games and the queue follow a renamed section; one with games can't be dropped. */
function setArenaSections(p) {
  const key = `${p.event}/${p.date}`;
  const defined = parseArenaSections(p.sections, true);
  if (defined.error) return defined;
  const lock = lockTournaments();
  try {
    const { info, error } = runningArena(key);
    if (error) return { error };
    const defs = sectionsOf(info);
    const from = defined.sections.map((s) => s.from).filter(Boolean);
    if (from.some((f) => !defs.some((d) => d.name === f)) || new Set(from).size !== from.length) {
      return { error: "The sections changed since the desk loaded them. Refresh and try again." };
    }
    const arena = table("Arena");
    const mine = arena.rows.filter((r) => r.Key === key);
    const dropped = defs.map((d) => d.name).filter((name) => !from.includes(name));
    const used = dropped.filter((name) => mine.some((r) => (r.Section || "") === name));
    if (used.length) return { error: `${used.join(" and ")} ${used.length > 1 ? "have" : "has"} games, so ${used.length > 1 ? "they" : "it"} can't be dropped.` };
    const renamed = Object.fromEntries(defined.sections.filter((s) => s.from && s.from !== s.name).map((s) => [s.from, s.name]));
    setCells(arena, Object.fromEntries(mine.filter((r) => renamed[r.Section] !== undefined).map((r) => [r.row, { Section: renamed[r.Section] }])));
    // A player available only in sections now dropped is out of the queue.
    const queue = (queues()[key] || []).map((q) => {
      const names = (q.sections || []).map((n) => (renamed[n] === undefined ? n : renamed[n])).filter((n) => !dropped.includes(n));
      return q.sections && q.sections.length && !names.length ? null : { ...q, sections: names };
    }).filter(Boolean);
    setQueue(key, queue);
    setCell(table("Tournaments"), info.row, "Sections", JSON.stringify(defined.sections.map((s) => {
      const def = { name: s.name, timeControl: s.timeControl, rated: s.rated };
      if (s.pact) def.pact = true;
      return def;
    })));
    clearTournamentCache(key);
    return { ok: true, message: `Sections: ${defined.sections.map((s) => s.name).join(", ")}.` };
  } finally {
    lock.releaseLock();
  }
}

/** A TD can remove a no-show even after the last round. Check every section and
 *  saved draft under the same lock as pairing. A forfeit still has an opponent. */
function removePlayer_(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const tournaments = table("Tournaments");
    const info = tournaments.rows.find((r) => r.Key === key);
    if (!info) return { error: "No such tournament." };
    if (info.Status === "rated") return { error: "US Chess has rated this tournament." };
    const players = table("Players");
    const mine = players.rows.filter((r) => r.Key === key && r["US Chess ID"] === p.id);
    if (!p.id || mine.length !== 1) return { error: "Not a player in this tournament." };
    const rounds = table("Rounds");
    const involves = (r) => r.Key === key && (r.White === p.id || r.Black === p.id);
    const records = rounds.rows.filter(involves);
    if (records.some((r) => r.Black || r.Result || r["White report"] || r["Black report"]) || table("Arena").rows.some(involves)) {
      return { error: `${mine[0].Name} has a game. Only players with byes or unplayed rounds can be removed.` };
    }

    // Otherwise the next roster sync would add them back. Keep registration and payment history.
    const { sheet, col, rows } = readEntries_();
    rows.forEach((row, i) => {
      if (row[col["US Chess ID"]] === p.id && tournamentEntry(row, col, p.event, p.date)) {
        sheet.getRange(i + 2, col.Status + 1).setValue("withdrawn");
      }
    });
    if (info.Format === "arena") setQueue(key, (queues()[key] || []).filter((q) => q.id !== p.id));
    const defs = sectionsOf(info);
    // A quad can use the roster numbers as its draw, without an explicit order.
    for (const d of defs) {
      if (!d.order && !d.extra && d.name === mine[0].Section && ROUND_ROBINS.includes(formatOf(info, d))) {
        d.order = players.rows.filter((r) => r.Key === key && r.Section === d.name)
          .sort((a, b) => Number(a["No."]) - Number(b["No."])).map((r) => r["US Chess ID"]);
      }
    }
    deleteRows(rounds, records);
    deleteRows(players, mine);
    if (defs.some((d) => d.players?.includes(p.id) || d.order?.includes(p.id))) {
      for (const d of defs) {
        if (d.players) d.players = d.players.filter((id) => id !== p.id);
        // Keep the vacant seat in a posted draw. fitSections closes gaps before play starts.
        if (d.order) d.order = d.order.map((id) => id === p.id ? null : id);
      }
      saveSections(tournaments, key, info, defs);
    }
    clearTournamentCache(key);
    clearEntriesCache();
    return { ok: true, message: `${mine[0].Name} was removed from ${info.Name} and its rating report.` };
  } finally {
    lock.releaseLock();
  }
}

/** Replaces the byes an entry asks for with p.byes and p.zeroByes, in the entry and in its running tournament's Players row.
 *  From the Entries page (td null), the entry is p.event/p.date's for p.id, with p.last and the entry's
 *  p.email; from the TD desk, p.token. */
function setByes(p, td) {
  if (!td && !underLimit()) return { error: "Too many changes right now. Try again in a minute." };
  const id = String(p.id || "").trim();
  if (!td) {
    if (!/^\d{8}$/.test(id)) return { error: "A US Chess ID is eight digits." };
    const member = lookup(id);
    if (member === null) return { error: "US Chess has no member with that ID." };
    if (!member) return { error: "US Chess didn't answer. Try again in a few minutes." };
    if (letters(member.lastName) !== letters(p.last)) return { error: "That last name doesn't match the US Chess ID." };
  }
  const lock = lockTournaments();
  try {
    const { sheet, col, rows } = readEntries_();
    const index = rows.findIndex((r) => active(r[col.Status]) && (td ? r[col.Token] === p.token
      : r[col.Event] === p.event && r[col.Date] === p.date && r[col["US Chess ID"]] === id));
    if (index < 0) return { error: "No registration matches." };
    const r = rows[index];
    const email = String(p.email || "").trim().toLowerCase();
    // The desk takes registrations without an email, and a blank one would match a blank cell.
    if (!td && (!email || String(r[col.Email]).toLowerCase() !== email)) return { error: "That email doesn't match the registration." };
    const key = `${r[col.Event]}/${r[col.Date]}`;
    const event = clubEvents()[key];
    if (!event) return { error: "That event isn't open." };
    const run = runOf(key);
    // doPost's check of TOURNAMENT_WRITES goes by p.event and p.date, which the desk may leave out and the Entries page skips.
    if (run.info && rated(key)) return { error: "US Chess has rated this tournament, so its byes can't change." };
    const checked = checkByes(byeList(p.byes), byeList(r[col.Byes]), key, event, run, !td, r[col["US Chess ID"]]);
    if (checked.error) return checked;
    // A page from before zero-point byes sends none, and leaves them as they are.
    const hadZeros = byeList(r[col["Zero-point byes"]]);
    const zero = checkZeroByes(p.zeroByes === undefined ? hadZeros : byeList(p.zeroByes), hadZeros, checked.list, key, event, run, !td);
    if (zero.error) return zero;
    sheet.getRange(index + 2, col.Byes + 1).setNumberFormat("@").setValue(checked.list.join(", "));
    sheet.getRange(index + 2, col["Zero-point byes"] + 1).setNumberFormat("@").setValue(zero.list.join(", "));
    if (run.info) setPlayerByes(key, r[col["US Chess ID"]], checked.list, zero.list, run.info);
    clearEntriesCache();
    if (run.info) clearTournamentCache(key);
    return { ok: true, warning: checked.warning, message: `${r[col.Name]}'s byes: ${byesText(checked.list, zero.list)}.${checked.warning ? " Warning: " + checked.warning : ""}` };
  } finally {
    lock.releaseLock();
  }
}

function setCell(t, row, heading, value) {
  setCells(t, { [row]: { [heading]: value } });
}

/** Changes cells of several rows, { row: { heading: value } }; the database takes them in one write. */
function setCells(t, changes) {
  if (t.sheet) {
    for (const [row, fields] of Object.entries(changes)) {
      for (const [heading, value] of Object.entries(fields)) {
        t.sheet.getRange(Number(row), t.col[heading] + 1).setNumberFormat("@").setValue(value);
      }
    }
    return;
  }
  const paths = {};
  for (const [row, fields] of Object.entries(changes)) {
    for (const [heading, value] of Object.entries(encodeFields(fields))) paths[`${row}/${heading}`] = value;
  }
  if (!Object.keys(paths).length) return;
  firebase_("PATCH", `tables/${t.name}`, paths);
  for (const [row, fields] of Object.entries(changes)) Object.assign(databaseTables()[t.name][row], fields);
}

/** Withdraws or expels a player from a round on (28P), or brings them back with an empty round. */
function setOut(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const t = table("Players");
    const line = t.rows.find((r) => r.Key === key && r["US Chess ID"] === p.id);
    if (!line) return { error: "Not a player in this tournament." };
    setCell(t, line.row, "Out from round", String(p.from || ""));
    clearTournamentCache(key);
    return { ok: true, message: p.from ? `${line.Name} is out from round ${p.from}.` : `${line.Name} is back in.` };
  } finally {
    lock.releaseLock();
  }
}

/** Sets the half-point and zero-point byes, as rounds, of the player with the US Chess ID in the tournament with
 *  the key, when they are one of its players; whether they are. */
function setPlayerByes(key, id, list, zeros, info) {
  const players = table("Players");
  const line = players.rows.find((x) => x.Key === key && x["US Chess ID"] === id);
  if (line) setCells(players, { [line.row]: { Byes: byeRounds(list, info).join(", "), "Zero-point byes": byeRounds(zeros, info).join(", ") } });
  return Boolean(line);
}

/** Sets one arena's queue, and drops any tournament's no longer running. Callers hold the script lock. */
function setQueue(key, list) {
  const all = queues();
  const running = new Set(table("Tournaments").rows.map((r) => r.Key));
  const dropped = Object.keys(all).filter((k) => k === key || !running.has(k));
  for (const k of dropped) delete all[k];
  if (list.length && running.has(key)) all[key] = list;
  if (!firebaseUrl()) {
    PropertiesService.getScriptProperties().setProperty("arenaQueues", JSON.stringify(all));
    return;
  }
  const changes = Object.fromEntries(dropped.map((k) => [nodeOf(k), null]));
  if (all[key]) changes[nodeOf(key)] = JSON.stringify(all[key]);
  if (Object.keys(changes).length) firebase_("PATCH", "queues", changes);
  databaseQueues = all;
}

/** Changes how many rounds a Swiss plays: more, or as few as are paired, to stop early. Once it has an
 *  extra rated games section or a round robin, every section has its own rounds, and p.section names the
 *  Swiss to change; a round robin's come from its players. */
function setRegistrationMaintenance_(enabled) {
  if (enabled !== "0" && enabled !== "1") return { error: "Choose whether to pause registrations and payments." };
  const properties = PropertiesService.getScriptProperties();
  const maintenance = enabled === "1";
  const publicViews = paymentViewsEnabled_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (maintenance && publicViews) firebase_("patch", PAYMENT_VIEW_STATE, { maintenance });
    if (maintenance) properties.setProperty("REGISTRATION_MAINTENANCE", "1");
    else properties.deleteProperty("REGISTRATION_MAINTENANCE");
    if (!maintenance && publicViews) firebase_("patch", PAYMENT_VIEW_STATE, { maintenance });
    return { ok: true, maintenance };
  } finally {
    lock.releaseLock();
  }
}

function setRounds(p) {
  const key = `${p.event}/${p.date}`;
  const rounds = String(p.rounds || "").trim();
  if (!/^[1-9]\d?$/.test(rounds)) return { error: "Rounds is a number from 1 to 99." };
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    const line = t.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    const defs = sectionsOf(line);
    const separate = defs.some((s) => s.last);
    if (line.Format !== "swiss" && !separate) return { error: "Only a Swiss can change its number of rounds." };
    const lines = table("Rounds").rows.filter((r) => r.Key === key);
    if (separate) {
      const def = defs.find((s) => s.name === p.section);
      if (!def) return { error: "Which section's rounds?" };
      if (ROUND_ROBINS.includes(formatOf(line, def))) return { error: `${def.name} is ${FORMAT_NAMES[formatOf(line, def)]}, which plays everyone, so its players set its rounds.` };
      const first = Number(def.first) || 1;
      const paired = lines.filter((r) => r.Section === def.name).reduce((m, r) => Math.max(m, Number(r.Round) - first + 1), 0);
      if (Number(rounds) < paired) return { error: `${def.name} has ${paired} rounds paired already, so it can't have fewer.` };
      def.last = first + Number(rounds) - 1;
      setCells(t, { [line.row]: { Sections: JSON.stringify(defs), Rounds: String(lastRound(defs)) } });
      clearTournamentCache(key);
      return { ok: true, message: `${def.name} plays ${rounds} ${rounds === "1" ? "round" : "rounds"}.` };
    }
    const paired = lines.reduce((m, r) => Math.max(m, Number(r.Round)), 0);
    if (Number(rounds) < paired) return { error: `${paired} rounds are paired already, so it can't have fewer.` };
    setCell(t, line.row, "Rounds", rounds);
    clearTournamentCache(key);
    return { ok: true, message: `It plays ${rounds} rounds.` };
  } finally {
    lock.releaseLock();
  }
}

/** Moves a player to another section before round 1, or later before their first game or full-point bye,
 *  with their byes. A player may play up, never down. */
function setSection(p) {
  const key = `${p.event}/${p.date}`;
  const lock = lockTournaments();
  try {
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    if (!info) return { error: "No such tournament." };
    if (info.Format !== "swiss") return { error: "Quads are grouped by rating when they start." };
    const def = sectionsOf(info).find((s) => s.name === p.section && !s.extra);
    if (!def) return { error: "No such section." };
    const t = table("Players");
    const line = t.rows.find((r) => r.Key === key && r["US Chess ID"] === p.id);
    if (!line) return { error: "Not a player in this tournament." };
    const r = parseInt(line.Rating, 10);
    if (def.under && r >= def.under) {
      return { error: `${line.Name} is rated ${line.Rating}, too high for ${def.name}. A player may play up, not down.` };
    }
    const rounds = table("Rounds");
    const mine = rounds.rows.filter((r) => r.Key === key);
    if (ROUND_ROBINS.includes(formatOf(info, def)) && sectionStarted(def, mine)) {
      return { error: `${def.name} is ${FORMAT_NAMES[formatOf(info, def)]} that has begun, so its table has no place for another player.` };
    }
    if (mine.some((r) => r.Posted || r.Result)) {
      const placed = (r) => r.Section === line.Section && (r.Black ? r.White === p.id || r.Black === p.id
        : r.White === p.id && Number(r["Bye points"]) === BYE_KINDS.bye);
      if (mine.some(placed)) {
        return { error: `Round 1 is posted and ${line.Name} has had a game or a full-point bye in ${line.Section || "their section"}, so they stay in it: a player plays in one section.` };
      }
      setCells(rounds, Object.fromEntries(mine.filter((r) => r.White === p.id && !r.Black && r.Section === line.Section)
        .map((r) => [r.row, { Section: def.name }])));
    } else {
      beforeRoundOne(key);
    }
    setCell(t, line.row, "Section", def.name);
    const tournaments = table("Tournaments");
    const row = tournaments.rows.find((r) => r.Key === key);
    saveSections(tournaments, key, row, sectionsOf(row));
    clearTournamentCache(key);
    return { ok: true, message: `${line.Name} plays in ${def.name}.` };
  } finally {
    lock.releaseLock();
  }
}

/** Renames and orders a tournament's sections at any time, extra games sections and quads too, and changes their
 *  formats until each has a posted round: p.sections is every one, in the new order, as [{ from, name, format }].
 *  Each player's and pairing's section follows its name. A section whose format changes draws its round robin's
 *  numbers by lot, and any of its pairings saved but not posted are deleted. */
function setSectionNames(p) {
  const key = `${p.event}/${p.date}`;
  let list;
  try {
    list = JSON.parse(p.sections || "[]");
  } catch (err) {
    list = null;
  }
  if (!Array.isArray(list)) return { error: "Which sections?" };
  const lock = lockTournaments();
  try {
    const info = table("Tournaments");
    const line = info.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    const defs = sectionsOf(line);
    const from = list.map((x) => String((x && x.from) || ""));
    if (from.length !== defs.length || defs.some((d) => !from.includes(d.name)) || new Set(from).size !== from.length) {
      return { error: "The sections changed since the desk loaded them. Refresh and try again." };
    }
    const names = list.map((x) => String((x && x.name) || "").trim().replace(/\s+/g, " "));
    // US Chess's rating report keeps 30 characters of a section's name.
    if (names.some((name) => !name || name.length > 30)) return { error: "Each section needs a name of up to 30 characters." };
    const twice = names.find((name, i) => names.findIndex((x) => x.toLowerCase() === name.toLowerCase()) !== i);
    if (twice) return { error: `Two sections are named ${twice}.` };
    const rounds = table("Rounds");
    const mine = rounds.rows.filter((r) => r.Key === key);
    const changed = [];
    const next = from.map((name, i) => {
      const def = { ...defs.find((d) => d.name === name) };
      const format = list[i].format === undefined ? formatOf(line, def) : String(list[i].format);
      if (!FORMAT_NAMES[format]) return { error: `${name}: the format is a Swiss, a round robin, or a double round robin.` };
      if (format === formatOf(line, def)) return def;
      if (sectionStarted(def, mine)) return { error: `${name} has a posted round, so it stays ${FORMAT_NAMES[formatOf(line, def)]}.` };
      changed.push(name);
      def.format = format;
      def.order = ROUND_ROBINS.includes(format) ? byLot(membersOf(def, table("Players").rows.filter((r) => r.Key === key))) : undefined;
      if (format === "swiss" && !def.extra) delete def.last;
      return def;
    });
    const refused = next.find((d) => d.error);
    if (refused) return refused;
    deleteRows(rounds, mine.filter((r) => changed.includes(r.Section)));
    const renamed = Object.fromEntries(from.map((name, i) => [name, names[i]]));
    for (const tab of ["Players", "Rounds"]) {
      const t = table(tab);
      setCells(t, Object.fromEntries(t.rows.filter((r) => r.Key === key && Object.prototype.hasOwnProperty.call(renamed, r.Section) && renamed[r.Section] !== r.Section)
        .map((r) => [r.row, { Section: renamed[r.Section] }])));
    }
    saveSections(info, key, line, next.map((d, i) => JSON.parse(JSON.stringify({ ...d, name: names[i] }))));
    clearTournamentCache(key);
    const named = (d, i) => (formatOf(line, d) === "swiss" ? names[i] : `${names[i]} (${FORMAT_NAMES[formatOf(line, d)]})`);
    return { ok: true, message: `Sections: ${next.map(named).join(", ")}.` };
  } finally {
    lock.releaseLock();
  }
}

/** Sets a Swiss's sections and puts every player in the one their rating gives, before round 1. */
function setSections(p) {
  const key = `${p.event}/${p.date}`;
  const parsed = parseSections(p.sections);
  if (parsed.error) return parsed;
  const lock = lockTournaments();
  try {
    const info = table("Tournaments");
    const line = info.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    if (line.Format !== "swiss") return { error: "Only a Swiss has sections to set; quads are grouped when they start." };
    const extras = sectionsOf(line).filter((s) => s.extra);
    const taken = extras.find((x) => parsed.sections.some((s) => s.name.toLowerCase() === x.name.toLowerCase()));
    if (taken) return { error: `${taken.name} is an extra games section already.` };
    const last = (sectionsOf(line).find((s) => !s.extra && s.last) || {}).last;
    if (extras.length && last) for (const s of parsed.sections) s.last = last;
    const late = beforeRoundOne(key);
    if (late) return { error: late };
    const t = table("Players");
    setCells(t, Object.fromEntries(t.rows.filter((x) => x.Key === key && !extras.some((s) => s.name === x.Section))
      .map((r) => [r.row, { Section: placeIn(parsed.sections, r.Rating) }])));
    // Everyone is placed again, so each round robin draws its numbers again.
    saveSections(info, key, line, [...parsed.sections.map((d) => (ROUND_ROBINS.includes(d.format) ? { ...d, order: [] } : d)), ...extras]);
    clearTournamentCache(key);
    return { ok: true, message: `Sections: ${parsed.sections.map((s) => s.name).join(", ")}. Everyone is placed by rating.` };
  } finally {
    lock.releaseLock();
  }
}

/** Sets the time control the rating report gives, p.value: the tournament's, or with p.section that
 *  section's own, where it differs (rule 5C, TD tip, note 2); an empty one goes back to the tournament's. */
function setTimeControl(p) {
  const key = `${p.event}/${p.date}`;
  // S_TIMECTL holds 40 characters.
  const value = String(p.value || "").trim().replace(/\s+/g, " ");
  if (value.length > 40) return { error: "A time control fits in 40 characters, such as G/30;+30." };
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    const line = t.rows.find((r) => r.Key === key);
    if (!line) return { error: "No such tournament." };
    if (!p.section) {
      setCell(t, line.row, "Time control", value);
    } else {
      const defs = sectionsOf(line);
      const def = defs.find((s) => s.name === p.section);
      if (!def) return { error: "No such section." };
      if (value) def.timeControl = value;
      else delete def.timeControl;
      setCell(t, line.row, "Sections", JSON.stringify(defs));
    }
    clearTournamentCache(key);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function settleFinance_(record,gifts,config) {
  const paths = financePaths(config.livemode);
  const path = paths.journal + "/" + financeKey(record);
  let original = firebase_("get", path);
  const patch = {};
  if (!original || original.pending) {
    const hold = paths.holds + "/" + record.clientReferenceId;
    const filing = gifts.some(g => g.fund === "filing");
    const reserved = filing ? firebase_("get", hold)?.amount : 0;
    if (filing && !(reserved > 0)) throw Error("Missing filing reservation");
    original = {date:Utilities.formatDate(new Date(record.created * 1000),TZ,"yyyy-MM-dd"), purpose:"Stripe payment", lines:financeLines(gifts,record.amountCents,record.feeCents,reserved)};
    patch[path] = original;
    if (filing) patch[hold] = null;
  }
  for (const adj of record.adjustments || []) {
    if (!/^txn_[a-zA-Z0-9]+$/.test(adj.id) || !Number.isSafeInteger(adj.amount) || !Number.isSafeInteger(adj.fee) || !Number.isSafeInteger(adj.created)) throw Error("Invalid Stripe adjustment");
    // Stripe identifies the charge. A TD assigns a mixed-payment reversal after reviewing which items were refunded.
    const funds = [...new Set(original.lines.map(l => l.fund))];
    const fund = funds.length === 1 ? funds[0] : "reconciliation";
    const line = {fund,gross:Math.max(0,adj.amount),spent:Math.max(0,-adj.amount),fee:adj.fee};
    if (fund !== "tournaments" && fund !== "reconciliation") { line.donation = adj.amount - adj.fee; line.raised = 0; }
    patch[path + "-" + adj.id] = {date:Utilities.formatDate(new Date(adj.created*1000),TZ,"yyyy-MM-dd"),purpose:adj.purpose,lines:[line]};
  }
  if (!Object.keys(patch).length) return;
  firebase_("patch","",patch);
}

/** The TD a Firebase ID token signs in, { td: { email, name, usChessId } }, or why not, { error, login, verify }.
 *  Only a verified address counts, since anyone can make a Firebase account with any address. */
function signedInTd(idToken, allowedRoles = DESK_ROLES) {
  const user = firebaseUser(idToken);
  if (user.error) return user;
  if (!user.emailVerified) return { error: "Confirm your email address first; we've sent you a link.", login: true, verify: true };
  const email = user.email.toLowerCase();
  const pick = (list) => {
    const mine = list.filter((t) => t.emails.includes(email));
    return mine.find((t) => allowedRoles.includes(t.role)) || mine[0];
  };
  let listed = pick(tdList(false));
  if (!listed || !allowedRoles.includes(listed.role)) listed = pick(tdList(true));
  if (!listed) return { error: `${user.email} isn't on the club's list of TDs. Ask the president to add you.`, login: true };
  if (!allowedRoles.includes(listed.role)) {
    return { error: `${user.email} is on the club's list, but not as a TD. Ask the president to add you as one.`, login: true };
  }
  return { td: { email: user.email, name: listed.name || user.name || user.email, usChessId: listed.usChessId } };
}

/** New stamps for the scopes. With the database, one write sets them at /changes, which the desks
 *  listen to, along with updates, { path: value }. */
function stampChanges_(scopes, updates) {
  const stamp = Math.random().toString(36).slice(2, 10);
  CacheService.getScriptCache().putAll(Object.fromEntries(scopes.map((s) => [`changed:${s}`, stamp])), PUBLIC_CACHE);
  if (!firebaseUrl()) return;
  // What changed is saved by now; a database that's down mustn't turn a registration or result into an error.
  // The desks then catch up by polling, and Refresh rewrites the public copies.
  try {
    firebase_("PATCH", "", { ...updates, ...Object.fromEntries(scopes.map((s) => [`changes/${s}`, stamp])) });
  } catch (err) {
    console.error(err);
  }
}

function startTournament(p, signedIn) {
  const key = `${p.event}/${p.date}`;
  const event = clubEvents()[key];
  if (!event) return { error: "That event isn't open." };
  if (event.kind === "night") return { error: "A club night's Swiss runs for the month; choose the month." };
  const lock = lockTournaments();
  try {
    const t = table("Tournaments");
    if (t.rows.some((r) => r.Key === key)) return { error: "That tournament has already started." };
    const format = ["arena", "quad"].includes(p.format) ? p.format : "swiss";
    // 30G: a quad is a three-round round robin.
    const rounds = format === "quad" ? "3" : format === "arena" ? "" : String(p.rounds || "").trim();
    const cutoff = format === "arena" ? String(p.cutoff || "").trim() : "";
    if (format === "arena" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(cutoff)) return { error: "No new games after what time? Such as 17:30." };
    const defined = p.sections === undefined ? { sections: [] } : format === "swiss" ? parseSections(p.sections)
      : format === "arena" ? parseArenaSections(p.sections) : { sections: [] };
    if (defined.error) return defined;
    addRows(t, [{ Key: key, Event: event.event, Name: `${event.name}, ${event.label}`, Format: format,
      Rounds: rounds, Status: "running", Started: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"),
      Coin: p.coin === "black" ? "black" : "white", Finished: "", Cutoff: cutoff,
      // A round robin's numbers are drawn by lot once its players are added.
      Sections: defined.sections.length ? JSON.stringify(defined.sections.map((d) => (ROUND_ROBINS.includes(d.format) ? { ...d, order: [] } : d))) : "", TD: [p.td, signedIn && signedIn.usChessId].find((id) => /^\d{8}$/.test(id || "")) || "",
      "Round dates": event.kind === "month" ? JSON.stringify(monthNights(key)) : "",
      Location: event.kind === "entry" ? event.location || "" : "",
      "Time control": String(p.timeControl || "").trim().slice(0, 40) }]);
  } finally {
    lock.releaseLock();
  }
  const synced = syncPlayers(key);
  if (p.format === "quad") numberQuads(key);
  return synced;
}

/** Public balance lookup deliberately returns no registration-changing credentials or contacts. */
function stripeBalance(r, col, book, mine = book.rows.filter(payment => payment.Token === r[col.Token]), ledger = ledgerByToken(book)) {
  const rating = r[col["Rating fee"]];
  const review = rating == null || String(rating).trim() === "" || Boolean(r[col["Payment review"]]);
  const numeric = [r[col.Amount], r[col.Discount], r[col.Paid], r[col["Rating fee"]], ...mine.flatMap((payment) =>
    [payment.Received, payment["Entry fee"], payment["Rating fee"]])];
  const unresolved = numeric.some((value) => !Number.isFinite(Number(value || 0)))
    || (cents(r[col.Paid]) !== 0 && mine.length === 0);
  if (unresolved || r[col.Amount] === "") return { balanceCents: null, review: unresolved || review };
  const held = ledger[r[col.Token]] || { entry: 0, rating: 0, refunded: 0 };
  const balance = cents(r[col.Amount]) - cents(r[col.Discount]) - held.entry - held.rating - held.refunded;
  return Number.isSafeInteger(balance) ? { balanceCents: Math.max(0, balance), review } : { balanceCents: null, review: true };
}

function stripeBasketPendingTokens(tab, book, livemode, sandbox) {
  const { col, rows } = tab, pending = new Set();
  if (!livemode && !sandbox) sandbox = readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
  for (const row of rows) {
    const session = row[col.Session];
    if (!session || row[col.Mode] !== String(livemode) || row[col["Returned paid"]] !== "yes") continue;
    if (sandbox?.rows.some(r => r[sandbox.col.Session] === session && r[sandbox.col.Reference] === row[col.Reference])) continue;
    let allocations;
    try { allocations = JSON.parse(row[col.Allocations]); } catch { continue; }
    if (!Array.isArray(allocations)) continue;
    for (const a of allocations) {
      if (!a?.token) continue;
      const credits = livemode ? book.rows.filter(r => r.Token === a.token && r["Stripe session"] === session) : [];
      if (credits.length !== 1 || credits[0].Type !== "payment" || cents(credits[0].Received) !== a.amount) pending.add(a.token);
    }
  }
  return pending;
}

function stripeBaskets_() { return readTab_("Stripe checkout baskets", STRIPE_BASKET_HEADERS); }

function stripeCardAllocations(entries, excludeReference, livemode = true) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 50) throw Error("Select between one and 50 entries.");
  const { rows, col } = readEntries_(), book = readPayments_(), seen = new Set(), pending = stripeCardPendingTokens(book,excludeReference,livemode);
  const protectedTokens = assistanceProtectedTokens_();
  return entries.map(item => {
    const key = JSON.stringify([item.id,item.event,item.date]);
    if (seen.has(key) || !/^\d{8}$/.test(item.id || "")) throw Error("Invalid or duplicate entry selection.");
    seen.add(key);
    const matches = rows.filter(r => r[col["US Chess ID"]] === item.id && r[col.Event] === item.event && r[col.Date] === item.date && active(r[col.Status]));
    if (matches.length !== 1) throw Error("A registration changed. Reload balances.");
    const row = matches[0], balance = stripeBalance(row,col,book);
    if (protectedTokens.has(row[col.Token]) || balance.balanceCents === 0) throw Error("A balance changed or needs review. Reload balances.");
    if (pending.has(row[col.Token])) throw Error("A payment for these entries is pending verification. Check your Stripe receipt before trying again.");
    if (balance.review || !Number.isSafeInteger(balance.balanceCents) || balance.balanceCents <= 0) throw Error("A balance changed or needs review. Reload balances.");
    const held = ledgerByToken(book)[row[col.Token]] || {rating:0};
    return {token:row[col.Token],party:partyOf(row,col),amount:balance.balanceCents,rating:Math.min(balance.balanceCents,Math.max(0,cents(row[col["Rating fee"]])-held.rating))};
  });
}

function stripeCardCheckPending(tab,reference,allocations,secret) {
  const c=tab.col, tokens=new Set(allocations.map(a=>a.token)), book=readPayments_();
  for (const row of tab.rows) {
    if (row[c.Reference] === reference || !row[c.Request] || row[c.Mode] !== tab.rows.find(r=>r[c.Reference]===reference)?.[c.Mode]) continue;
    const other=JSON.parse(row[c.Allocations]);
    if (!other.some(a=>tokens.has(a.token))) continue;
    let id=row[c.Intent];
    if (id && other.every(a=>book.rows.some(r=>r["Stripe intent"]===id && r.Token===a.token))) continue;
    if (id && row[c.Mode] === "false") {
      const test=readTab_("Stripe test payments",["Session","Intent","Amount","Reference","Kind"]);
      if (test.rows.some(r=>r[test.col.Intent]===id)) continue;
    }
    if (!id) {
      const token=stripeCardRequest("confirmation_tokens/"+row[c.Token],secret);
      id=token.payment_intent;
    }
    if (!id) continue;
    const intent=stripeCardRequest("payment_intents/"+id,secret);
    if (["succeeded","processing","requires_action"].includes(intent.status)) throw Error("A payment for these entries is already in progress. Check your Stripe receipt before trying again.");
  }
}

function stripeCardDescriptor(request,reference,amount,token) {
  const p = request?.payload;
  return request?.contract === "card-intent-v1" && request.apiVersion === "2026-10-28.endive"
    && request.key === "lccc-card-intent-v1-"+reference && p && Object.keys(p).length === 8
    && p.amount === String(amount) && p.currency === "usd" && p.confirmation_token === token
    && /^ctoken_[A-Za-z0-9_]{4,150}$/.test(token) && p.confirm === "true" && p["allowed_payment_method_types[0]"] === "card"
    && p["metadata[lccc_checkout]"] === "payment_intent_v1" && p["metadata[lccc_reference]"] === reference
    && p.return_url === "https://larimerchess.org/pay/?returned=1";
}

function stripeCardEnabled(config) {
  return config.enabled && config.dynamicCheckout?.enabled && config.cardProcessing?.enabled
    && (!config.livemode || config.cardProcessing.complianceReady === true);
}

/** Confirmed requests reserve their entries until matching-mode reconciliation or a verified decline. */
function stripeCardPendingTokens(book,excludeReference,livemode = true,tab = stripeCardQuotes_(),sandbox) {
  const pending = new Set(), c = tab.col;
  if (!livemode && !sandbox) sandbox = readTab_("Stripe test payments",["Session","Intent","Amount","Reference","Kind"]);
  for (const row of tab.rows) {
    if (row[c.Mode] !== String(livemode) || row[c.Reference] === excludeReference || !row[c.Request]
        || ["requires_payment_method","canceled"].includes(row[c.State])) continue;
    let allocations;
    try {
      allocations = JSON.parse(row[c.Allocations]);
      if (!stripeCardDescriptor(JSON.parse(row[c.Request]),row[c.Reference],Number(row[c.Amount]),row[c.Token])) continue;
    } catch { continue; }
    if (!Array.isArray(allocations)) continue;
    if (!livemode && row[c.Intent] && sandbox.rows.some(r => r[sandbox.col.Intent] === row[c.Intent] && r[sandbox.col.Reference] === row[c.Reference] && Number(r[sandbox.col.Amount]) === Number(row[c.Amount]))) continue;
    for (const a of allocations) {
      const credited = livemode && Boolean(row[c.Intent]) && book.rows.some(r => r["Stripe intent"] === row[c.Intent] && r.Token === a.token
        && cents(r["Entry fee"])+cents(r["Rating fee"]) === a.amount);
      if (a.token && !credited) pending.add(a.token);
    }
  }
  return pending;
}

function stripeCardQuotes_() { return readTab_("Stripe card quotes", STRIPE_CARD_HEADERS); }

function stripeCardRequest(path, secret, payload, key, apiVersion = "2026-10-28.endive") {
  const response = UrlFetchApp.fetch("https://api.stripe.com/v1/" + path, { method: payload ? "post" : "get",
    ...(payload ? { payload } : {}), headers: { Authorization: "Bearer " + secret, "Stripe-Version": apiVersion, ...(key ? { "Idempotency-Key": key } : {}) }, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw Error(stripeCheckoutHttpError(response,response.getResponseCode()).error);
  return JSON.parse(response.getContentText());
}

function stripeCardSecret(config) {
  const secret = PropertiesService.getScriptProperties().getProperty("LCCC_STRIPE_SECRET_KEY") || "";
  if (!(config.livemode ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/).test(secret)) throw Error("Payment mode is not configured.");
  return secret;
}

function stripeCardView(row,col,config) {
  return {ok:true,quoteId:row[col.Reference],subtotal:Number(row[col.Subtotal]),cardFee:Number(row[col["Card fee"]]),amount:Number(row[col.Amount]),currency:"usd",livemode:config.livemode,count:JSON.parse(row[col.Allocations]).length};
}

function stripeCheckoutHttpError(response, http) {
  const status = Number.isInteger(http) && http >= 100 && http <= 599 ? String(http) : "UNKNOWN";
  const detail = {};
  try {
    const error = JSON.parse(response.getContentText()).error || {};
    const types = ["invalid_request_error", "idempotency_error", "authentication_error", "permission_error", "api_error", "card_error"];
    const codes = ["parameter_unknown", "parameter_missing", "parameter_invalid_empty", "parameter_invalid_integer", "parameter_invalid_string_blank", "resource_missing", "idempotency_key_in_use", "url_invalid", "amount_too_small", "amount_too_large"];
    const params = ["mode", "client_reference_id", "payment_method_types", "allowed_payment_method_types", "payment_method_types[0]", "allowed_payment_method_types[0]", "automatic_tax", "automatic_tax[enabled]", "adaptive_pricing", "adaptive_pricing[enabled]", "line_items", "line_items[0][quantity]", "line_items[0][price_data]", "line_items[0][price_data][currency]", "line_items[0][price_data][unit_amount]", "line_items[0][price_data][product_data][name]", "success_url", "cancel_url", "currency", "metadata", "metadata[lccc_checkout]"];
    if (types.includes(error.type)) detail.type = error.type;
    if (codes.includes(error.code)) detail.code = error.code;
    if (params.includes(error.param)) detail.param = error.param;
  } catch {}
  try {
    const headers = response.getHeaders();
    const id = Object.entries(headers).find(([key]) => key.toLowerCase() === "request-id")?.[1];
    if (typeof id === "string" && /^req_[A-Za-z0-9]{4,64}$/.test(id)) detail.requestId = id;
  } catch {}
  const message = detail.type === "idempotency_error"
    ? "This checkout request changed. Reload this page and try again."
    : http === 401 || http === 403
    ? "Checkout permission is not configured. Please contact the tournament director."
    : "Stripe checkout is temporarily unavailable. Please try again.";
  const diagnostic = Object.values(detail).join("; ");
  return { error: message + " (CHECKOUT_HTTP_" + status + ")" + (diagnostic ? " " + diagnostic : ""), checkoutDiagnostic: detail };
}

/** Payment-only references never authorize registration changes. Stripe is polled by the
 * trusted Actions importer; no card or payer contact details enter this endpoint. */
function stripeConfig() {
  const response = UrlFetchApp.fetch(SITE + "/stripe-payment-links.json", { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("Payment configuration is unavailable.");
  const config = JSON.parse(response.getContentText());
  if (!config.enabled || typeof config.livemode !== "boolean" || config.currency !== "usd"
      || !config.entry || config.entry.amount !== 1750) throw new Error("Online payments are not enabled.");
  return config;
}

function stripeImport_(record, config) {
  const test = !config.livemode;
  if (record?.checkoutType === "payment_intent_status_v1") return stripeImportCardStatus_(record, config);
  if (record?.checkoutType === "payment_intent_v1") return stripeImportCardPayment_(record, config);
  if (!record || !/^cs_[A-Za-z0-9_]+$/.test(record.sessionId || "")) throw new Error("Invalid Stripe session identifier.");
  const review = (reason) => stripeReview(record, reason, test);
  if (record.checkoutType === "basket_v1") return stripeImportBasket_(record, config);
  const link = config[record.kind];
  if (!["entry", "donation"].includes(record.kind) || !link || !link.paymentLinkId || record.paymentLinkId !== link.paymentLinkId
      || record.currency !== config.currency || record.livemode !== config.livemode
      || record.status !== "complete" || record.paymentStatus !== "paid"
      || !/^pi_[A-Za-z0-9_]+$/.test(record.paymentIntentId || "")
      || !Number.isSafeInteger(record.created) || record.created <= 0 || record.created > Math.floor(Date.now() / 1000) + 300
      || !Number.isSafeInteger(record.amountCents) || record.amountCents <= 0
      || !Number.isSafeInteger(record.refundCents) || record.refundCents < 0 || record.refundCents > record.amountCents
      || typeof record.disputed !== "boolean") return review("Payment validation failed");
  const book = readPayments_();
  const prior = !test && book.rows.find((r) => r["Stripe session"] === record.sessionId || r["Stripe intent"] === record.paymentIntentId);
  if (Number.isSafeInteger(record.feeCents)) settleFinance_(record, record.kind === "donation" ? [{fund:"general",amount:record.amountCents}] : [], config);
  const reviewReason = "Refund/dispute: reconcile credit and any moved entries manually";
  const history = readTab_(test ? "Stripe test review" : "Stripe review", ["Session", "Reason", "Recorded", "Snapshot", "Resolution"]);
  const hasReviewHistory = history && history.rows.some((r) => r[history.col.Session] === record.sessionId && r[history.col.Reason] === reviewReason);
  if (record.refundCents || record.disputed || hasReviewHistory) {
    {
      const tab = history;
      const snapshot = JSON.stringify({ refundCents: record.refundCents, disputed: record.disputed });
      if (tab.rows.some((r) => r[tab.col.Session] === record.sessionId && r[tab.col.Snapshot] === snapshot
          && r[tab.col.Reason] === "Refund/dispute: reconcile credit and any moved entries manually"
          && r[tab.col.Resolution] === "resolved")) return { sessionId: record.sessionId, status: "duplicate" };
    }
    if (prior && prior.Token) {
      const { sheet, col, rows } = readEntries_();
      // Credits can have moved between a month and its nights. Flag the player's
      // entries in this event so a moved original cannot hide the warning.
      rows.forEach((r, index) => {
        if (r[col.Token] === prior.Token || (r[col.Event] === prior.Event && r[col["US Chess ID"]] === prior["US Chess ID"])) {
          sheet.getRange(index + 2, col["Payment review"] + 1).setNumberFormat("@").setValue("Stripe refund/dispute requires reconciliation");
        }
      });
    }
    return review("Refund/dispute: reconcile credit and any moved entries manually");
  }
  if (prior) {
    stripeRepairEntry_(prior.Token, book);
    const { col, rows } = readEntries_();
    if (rows.some((r) => r[col.Token] === prior.Token && r[col["Payment review"]])) return review("Payment reconciliation remains open");
    return { sessionId: record.sessionId, status: "duplicate" };
  }
  let token = "", party = { Event: "", Date: Utilities.formatDate(new Date(record.created * 1000), TZ, "yyyy-MM-dd"), "US Chess ID": "", Name: "Anonymous" };
  let split = { Donation: record.amountCents };
  if (record.kind === "entry") {
    const { col, rows } = readEntries_();
    const matches = rows.filter((r) => r[col["Payment reference"]] && r[col["Payment reference"]] === record.clientReferenceId);
    if (matches.length !== 1 || !active(matches[0][col.Status])) return review("Missing, ambiguous, withdrawn, or moved registration");
    const r = matches[0];
    token = r[col.Token];
    if (r[col["Payment review"]]) return review("Registration has an unresolved payment review");
    party = partyOf(r, col);
    const held = ledgerByToken(book)[token] || { entry: 0, rating: 0 };
    const balance = stripeBalance(r, col, book);
    if (balance.review || record.amountCents !== config.entry.amount || balance.balanceCents !== record.amountCents) return review("Amount or registration balance changed");
    if (r[col["Rating fee"]] === "") return review("Rating allocation is unknown");
    const rating = Math.min(record.amountCents, Math.max(0, cents(r[col["Rating fee"]]) - held.rating));
    split = { "Rating fee": rating, "Entry fee": record.amountCents - rating };
  }
  if (test) {
    const tab = readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
    if (record.refundCents || record.disputed) return review("Test refund or dispute");
    if (!tab.rows.some((r) => r[tab.col.Session] === record.sessionId)) appendText(tab.sheet, tab.col,
      { Session: record.sessionId, Intent: record.paymentIntentId, Amount: String(record.amountCents), Reference: record.clientReferenceId || "", Kind: record.kind });
    return { sessionId: record.sessionId, status: "test" };
  }
  addPayment_(book, token, party, { Type: record.kind === "entry" ? "payment" : "donation", Method: "card", Received: record.amountCents,
    ...split, "Stripe session": record.sessionId, "Stripe intent": record.paymentIntentId, Note: "Stripe Payment Link; processing fees absorbed by club" });
  stripeRepairEntry_(token, book);
  return { sessionId: record.sessionId, status: "imported" };
}

function stripeBasketItems_(serialized, amount) {
  let items;
  try { items = JSON.parse(serialized); } catch { return null; }
  if (!Array.isArray(items) || !items.length || items.some(a => !a || typeof a !== "object")) return null;
  const allocations = items.filter(a => !a.fund);
  if (!validGifts(items.filter(a => a.fund)) || new Set(allocations.map(a => a.token)).size !== allocations.length
      || allocations.some(a => typeof a.token !== "string" || !a.token || !a.party || !/^\d{8}$/.test(a.party["US Chess ID"])
        || typeof a.party.Event !== "string" || typeof a.party.Date !== "string" || typeof a.party.Name !== "string"
        || !Number.isSafeInteger(a.amount) || a.amount <= 0 || !Number.isSafeInteger(a.rating) || a.rating < 0 || a.rating > a.amount
        || (a.startingBalance !== undefined && (!Number.isSafeInteger(a.startingBalance) || a.startingBalance < a.amount
          || (a.startingBalance > a.amount && (a.amount < 50 || a.startingBalance - a.amount < 50)))))
      || items.reduce((n, a) => n + a.amount, 0) !== amount) return null;
  return items;
}

function stripeBasketCreditMatches_(row, allocation, session, intent) {
  return row.Token === allocation.token && row["Stripe session"] === session && /^pi_[A-Za-z0-9_]+$/.test(row["Stripe intent"] || "")
    && (!intent || row["Stripe intent"] === intent) && row.Type === "payment" && row.Method === "card"
    && Object.keys(allocation.party).every(key => row[key] === allocation.party[key])
    && cents(row.Received) === allocation.amount && cents(row["Rating fee"]) === allocation.rating
    && cents(row["Entry fee"]) === allocation.amount - allocation.rating;
}

function stripeImportBasket_(record, config) {
  const test = !config.livemode, review = (reason) => stripeReview(record, reason, test);
  if (!config.dynamicCheckout?.enabled || record.kind !== "entry" || record.paymentLinkId || record.currency !== "usd"
      || record.livemode !== config.livemode || record.status !== "complete" || record.paymentStatus !== "paid"
      || !/^pi_[A-Za-z0-9_]+$/.test(record.paymentIntentId || "") || !Number.isSafeInteger(record.created)
      || record.created <= 0 || record.created > Math.floor(Date.now()/1000)+300
      || !Number.isSafeInteger(record.amountCents) || record.amountCents <= 0
      || !Number.isSafeInteger(record.refundCents) || record.refundCents < 0 || record.refundCents > record.amountCents
      || typeof record.disputed !== "boolean") return review("Basket payment validation failed");
  const tab = stripeBaskets_(), matches = tab.rows.filter((r) => r[tab.col.Reference] === record.clientReferenceId);
  if (matches.length !== 1) return review("Unknown checkout basket");
  const basket = matches[0];
  if (basket[tab.col.Mode] !== String(config.livemode) || Number(basket[tab.col.Amount]) !== record.amountCents
      || (basket[tab.col.Session] && basket[tab.col.Session] !== record.sessionId)) return review("Basket session or amount mismatch");
  const items = stripeBasketItems_(basket[tab.col.Allocations], record.amountCents);
  if (!items) return review("Invalid basket allocation");
  const allocations = items.filter(a => !a.fund), gifts = items.filter(a => a.fund), book = readPayments_(), { rows, col, sheet } = readEntries_();
  const row = tab.rows.indexOf(basket) + 2;
  if (!basket[tab.col.Session]) tab.sheet.getRange(row, tab.col.Session + 1).setNumberFormat("@").setValue(record.sessionId);
  if (basket[tab.col["Returned paid"]] !== "yes") tab.sheet.getRange(row, tab.col["Returned paid"] + 1).setNumberFormat("@").setValue("yes");
  const flagReview = reason => {
    if (!test) rows.forEach((r, index) => {
      const date = r[col.Date];
      const affected = allocations.some(a => {
        if (a.token === r[col.Token]) return true;
        if (a.party.Event !== r[col.Event] || a.party["US Chess ID"] !== r[col["US Chess ID"]]) return false;
        const original = a.party.Date;
        return date === original || Boolean(date && date.slice(0, 7) === original.slice(0, 7)
          && (date.length === 7 || original.length === 7));
      });
      if (affected && !r[col["Payment review"]]) {
        sheet.getRange(index + 2, col["Payment review"] + 1).setNumberFormat("@").setValue(reason);
      }
    });
    return review(reason);
  };
  if (Number.isSafeInteger(record.feeCents)) settleFinance_(record, gifts, config);
  const prior = book.rows.filter((r) => r["Stripe session"] === record.sessionId || r["Stripe intent"] === record.paymentIntentId);
  const history = readTab_(test ? "Stripe test review" : "Stripe review", ["Session", "Reason", "Recorded", "Snapshot", "Resolution"]);
  const reviews = history.rows.filter(r => r[history.col.Session] === record.sessionId);
  const reversalReason = "Basket refund/dispute requires reconciliation";
  if (record.refundCents || record.disputed || reviews.some(r => r[history.col.Reason] === reversalReason)) {
    const snapshot = JSON.stringify({ refundCents: record.refundCents, disputed: record.disputed });
    if (reviews.some(r => r[history.col.Reason] === reversalReason && r[history.col.Snapshot] === snapshot
        && r[history.col.Resolution] === "resolved")) return { sessionId: record.sessionId, status: "duplicate" };
    return flagReview(reversalReason);
  }
  const conflict = reviews.find(r => ["Basket ledger allocation mismatch", "Basket registration changed", "Basket balance changed"].includes(r[history.col.Reason]));
  if (conflict) {
    return { sessionId: record.sessionId, status: conflict[history.col.Resolution] === "resolved" ? "duplicate" : "review" };
  }
  if (gifts.length && !Number.isSafeInteger(record.feeCents)) {
    const path = financePaths(config.livemode).journal + "/" + financeKey(record);
    if (!firebase_("get",path)) firebase_("put",path,{
      date:Utilities.formatDate(new Date(record.created*1000),TZ,"yyyy-MM-dd"),purpose:"Paid, awaiting Stripe processing fee",
      pending:true,lines:items.map(a => ({fund:a.fund || "tournaments",pending:a.amount}))
    });
    return {sessionId:record.sessionId,status:"pending"};
  }
  const sandbox = test && readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
  if (sandbox) {
    const c = sandbox.col;
    const matches = sandbox.rows.filter(r => r[c.Session] === record.sessionId || r[c.Intent] === record.paymentIntentId);
    if (matches.length) {
      const saved = matches[0];
      if (matches.length !== 1 || saved[c.Session] !== record.sessionId || saved[c.Intent] !== record.paymentIntentId
          || saved[c.Kind] !== "basket" || saved[c.Reference] !== record.clientReferenceId || Number(saved[c.Amount]) !== record.amountCents) return flagReview("Basket ledger allocation mismatch");
      return { sessionId: record.sessionId, status: "test" };
    }
  }
  const pending = [];
  for (const a of allocations) {
    const existing = prior.filter((r) => r.Token === a.token);
    if (existing.length) {
      if (existing.length !== 1 || !stripeBasketCreditMatches_(existing[0], a, record.sessionId, record.paymentIntentId)) return flagReview("Basket ledger allocation mismatch");
      continue;
    }
    const found = rows.filter((r) => r[col.Token] === a.token);
    if (found.length !== 1 || !active(found[0][col.Status]) || JSON.stringify(partyOf(found[0],col)) !== JSON.stringify(a.party)) return flagReview("Basket registration changed");
    const balance = stripeBalance(found[0],col,book);
    if (balance.review || assistanceBalance_(a.token, balance.balanceCents) !== (a.startingBalance ?? a.amount)) return flagReview("Basket balance changed");
    pending.push(a);
  }
  if (prior.some((r) => !allocations.some((a) => a.token === r.Token))) return flagReview("Basket ledger allocation mismatch");
  if (test) {
    appendText(sandbox.sheet,sandbox.col,{ Session: record.sessionId, Intent: record.paymentIntentId, Amount: String(record.amountCents), Reference: record.clientReferenceId, Kind: "basket" });
    return { sessionId: record.sessionId, status: "test" };
  }
  // Validate every pending allocation before appending any. A retry skips durable rows and repairs summaries.
  for (const a of pending) addPayment_(book,a.token,a.party,{ Type: "payment", Method: "card", Received: a.amount, "Rating fee": a.rating, "Entry fee": a.amount-a.rating, "Stripe session": record.sessionId, "Stripe intent": record.paymentIntentId, Note: "Stripe basket; processing fees absorbed by club" });
  allocations.forEach((a) => stripeRepairEntry_(a.token,book));
  return { sessionId: record.sessionId, status: pending.length ? "imported" : "duplicate" };
}

function stripeImportCardPayment_(input, config) {
  if (!input || input.sessionId !== "" || !/^pi_[A-Za-z0-9_]+$/.test(input.paymentIntentId || "")) throw Error("Invalid Stripe intent identifier.");
  const record = {...input, sessionId:input.paymentIntentId};
  const ack = result => ({...result,sessionId:"",paymentIntentId:input.paymentIntentId});
  const test = !config.livemode, review = (reason) => ack(stripeReview(record, reason, test));
  if (!config.dynamicCheckout?.enabled || record.kind !== "basket_intent" || record.paymentLinkId || record.currency !== "usd"
      || record.livemode !== config.livemode || record.status !== "complete" || record.paymentStatus !== "paid"
      || !/^pi_[A-Za-z0-9_]+$/.test(record.paymentIntentId || "") || !Number.isSafeInteger(record.created)
      || record.created <= 0 || record.created > Math.floor(Date.now()/1000)+300
      || !Number.isSafeInteger(record.amountCents) || record.amountCents <= 0
      || !Number.isSafeInteger(record.refundCents) || record.refundCents < 0 || record.refundCents > record.amountCents
      || typeof record.disputed !== "boolean") return review("Basket payment validation failed");
  const tab = stripeCardQuotes_(), matches = tab.rows.filter((r) => r[tab.col.Reference] === record.clientReferenceId);
  if (matches.length !== 1) return review("Unknown checkout basket");
  const basket = matches[0];
  if (basket[tab.col.Mode] !== String(config.livemode) || Number(basket[tab.col.Amount]) !== record.amountCents
      || (basket[tab.col.Intent] && basket[tab.col.Intent] !== record.paymentIntentId)) return review("Basket session or amount mismatch");
  let descriptor;
  try { descriptor = JSON.parse(basket[tab.col.Request]); } catch { return review("Missing confirmed payment request"); }
  if (!stripeCardDescriptor(descriptor,record.clientReferenceId,record.amountCents,basket[tab.col.Token])) return review("Invalid confirmed payment request");
  const fee = Number(basket[tab.col["Card fee"]]), subtotal = Number(basket[tab.col.Subtotal]);
  if (!Number.isSafeInteger(fee) || fee < 0 || fee > Math.floor(subtotal*3/100) || subtotal + fee !== record.amountCents || (basket[tab.col.Funding] !== "credit" && basket[tab.col.Cover] !== "true" && fee)) return review("Invalid card fee allocation");
  const allocations = JSON.parse(basket[tab.col.Allocations]), book = readPayments_(), { rows, col, sheet } = readEntries_();
  if (!Array.isArray(allocations) || !allocations.length || new Set(allocations.map(a => a.token)).size !== allocations.length || allocations.some(a => !a.token || !a.party || !Number.isSafeInteger(a.amount) || a.amount <= 0 || !Number.isSafeInteger(a.rating) || a.rating < 0 || a.rating > a.amount) || allocations.reduce((n,a) => n+a.amount,0) !== subtotal) return review("Invalid basket allocation");
  const prior = book.rows.filter((r) => r["Stripe intent"] === record.paymentIntentId);
  if (Number.isSafeInteger(record.feeCents)) settleFinance_(record, [], config);
  const history = readTab_(test ? "Stripe test review" : "Stripe review", ["Session", "Reason", "Recorded", "Snapshot", "Resolution"]);
  if (record.refundCents || record.disputed || history.rows.some((r) => r[history.col.Session] === record.sessionId && r[history.col.Reason] === "Basket refund/dispute requires reconciliation")) {
    const snapshot = JSON.stringify({ refundCents: record.refundCents, disputed: record.disputed });
    if (history.rows.some((r) => r[history.col.Session] === record.sessionId && r[history.col.Snapshot] === snapshot && r[history.col.Resolution] === "resolved")) return ack({status:"duplicate"});
    if (!test) rows.forEach((r,i) => { if (allocations.some((a) => a.token === r[col.Token] || (a.party.Event === r[col.Event] && a.party["US Chess ID"] === r[col["US Chess ID"]]))) sheet.getRange(i+2,col["Payment review"]+1).setNumberFormat("@").setValue("Stripe refund/dispute requires reconciliation"); });
    return review("Basket refund/dispute requires reconciliation");
  }
  const pending = [];
  for (const a of allocations) {
    const existing = prior.filter((r) => r.Token === a.token);
    if (existing.length) {
      if (existing.length !== 1 || existing[0]["Stripe session"] !== "" || existing[0]["Stripe intent"] !== record.paymentIntentId || existing[0].Type !== "payment" || existing[0].Method !== "card" || Object.keys(a.party).some(k => existing[0][k] !== a.party[k]) || cents(existing[0].Received) !== a.amount + (a === allocations[0] ? fee : 0) || cents(existing[0]["Card fee"]) !== (a === allocations[0] ? fee : 0) || cents(existing[0]["Rating fee"]) !== a.rating || cents(existing[0]["Entry fee"]) !== a.amount-a.rating) return review("Basket ledger allocation mismatch");
      continue;
    }
    const found = rows.filter((r) => r[col.Token] === a.token);
    if (found.length !== 1 || !active(found[0][col.Status]) || JSON.stringify(partyOf(found[0],col)) !== JSON.stringify(a.party)) return review("Basket registration changed");
    const balance = stripeBalance(found[0],col,book);
    if (balance.review || balance.balanceCents !== a.amount) return review("Basket balance changed");
    pending.push(a);
  }
  if (prior.some((r) => !allocations.some((a) => a.token === r.Token))) return review("Basket ledger allocation mismatch");
  if (test) {
    const sandbox = readTab_("Stripe test payments", ["Session", "Intent", "Amount", "Reference", "Kind"]);
    if (!sandbox.rows.some((r) => r[sandbox.col.Session] === record.sessionId || r[sandbox.col.Intent] === record.paymentIntentId)) appendText(sandbox.sheet,sandbox.col,{ Session: record.sessionId, Intent: record.paymentIntentId, Amount: String(record.amountCents), Reference: record.clientReferenceId, Kind: "basket" });
    return ack({status:"test"});
  }
  // Validate every pending allocation before appending any. A retry skips durable rows and repairs summaries.
  for (const a of pending) addPayment_(book,a.token,a.party,{ Type: "payment", Method: "card", Received: a.amount + (a === allocations[0] ? fee : 0), "Card fee": a === allocations[0] ? fee : 0, "Rating fee": a.rating, "Entry fee": a.amount-a.rating, "Stripe session": "", "Stripe intent": record.paymentIntentId, Note: fee ? "Stripe card payment; disclosed Card fee" : "Stripe card payment" });
  allocations.forEach((a) => stripeRepairEntry_(a.token,book));
  return ack({status:pending.length ? "imported" : "duplicate"});
}

function stripeImportCardStatus_(record,config) {
  const ack = status => ({sessionId:"",paymentIntentId:record.paymentIntentId,status});
  const review = reason => {stripeReview({...record,sessionId:record.paymentIntentId},reason,!config.livemode);return ack("review");};
  const states = ["processing","requires_action","requires_confirmation","requires_capture","requires_payment_method","canceled"];
  if (record.sessionId !== "" || !/^pi_[A-Za-z0-9_]+$/.test(record.paymentIntentId || "") || record.kind !== "basket_intent_status"
      || !states.includes(record.intentStatus) || record.currency !== "usd" || record.livemode !== config.livemode
      || !Number.isSafeInteger(record.amountCents) || record.amountCents < 50 || !Number.isSafeInteger(record.created)
      || record.created <= 0 || record.created > Math.floor(Date.now()/1000)+300) return review("Invalid payment intent lifecycle record");
  const tab=stripeCardQuotes_(), c=tab.col, matches=tab.rows.filter(r=>r[c.Reference]===record.clientReferenceId);
  if (matches.length !== 1) return review("Unknown card payment quote");
  const row=matches[0];let request;
  try {request=JSON.parse(row[c.Request]);} catch {return review("Missing confirmed payment request");}
  if (row[c.Mode] !== String(config.livemode) || Number(row[c.Amount]) !== record.amountCents
      || (row[c.Intent] && row[c.Intent] !== record.paymentIntentId)
      || !stripeCardDescriptor(request,record.clientReferenceId,record.amountCents,row[c.Token])) return review("Payment lifecycle quote mismatch");
  // Lifecycle updates reserve or release debt only. They never write a payment ledger row.
  const index=tab.rows.indexOf(row)+2;
  tab.sheet.getRange(index,c.Intent+1).setNumberFormat("@").setValue(record.paymentIntentId);
  tab.sheet.getRange(index,c.State+1).setNumberFormat("@").setValue(record.intentStatus);
  return ack(["requires_payment_method","canceled"].includes(record.intentStatus)?"failed":"pending");
}

function stripePaymentLink(p) {
  if (!underLimit()) return { error: "Too many requests. Try again in a minute." };
  const config = stripeConfig();
  if (!/^https:\/\/buy\.stripe\.com\/[A-Za-z0-9_]+$/.test(config.entry.url || "")) return { error: "Payment link is not configured." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { sheet, col, rows } = readEntries_();
    const matches = rows.filter((r) => r[col.Event] === p.event && r[col.Date] === p.date
      && r[col["US Chess ID"]] === String(p.id || "") && active(r[col.Status]));
    if (matches.length !== 1) return { error: "Choose one current registration." };
    const r = matches[0];
    if (assistanceEntry_(r[col.Token])) return { error: "Online payment currently supports an unpaid $17.50 entry. Contact the tournament director for other balances." };
    if (r[col["Payment review"]]) return { error: "This payment needs the tournament director's review before another payment." };
    const balance = stripeBalance(r, col, readPayments_());
    const due = balance.balanceCents;
    if (balance.review || due !== config.entry.amount) return { error: "Online payment currently supports an unpaid $17.50 entry. Contact the tournament director for other balances." };
    let reference = r[col["Payment reference"]];
    if (!reference) {
      reference = Utilities.getUuid();
      sheet.getRange(rows.indexOf(r) + 2, col["Payment reference"] + 1).setNumberFormat("@").setValue(reference);
    }
    return { ok: true, url: config.entry.url + "?client_reference_id=" + encodeURIComponent(reference),
      name: r[col.Name], event: p.event, date: p.date, amount: due, currency: config.currency, livemode: config.livemode };
  } finally { lock.releaseLock(); }
}

function stripeRepairEntry_(token, book) {
  if (!token) return;
  const { sheet, col, rows } = readEntries_();
  const index = rows.findIndex((r) => r[col.Token] === token);
  if (index < 0) return;
  const mine = book.rows.filter((r) => r.Token === token);
  const received = sum(mine, "Received");
  const values = { Paid: received > 0 ? money(received / 100) : "", "Paid on": received > 0 ? mine[mine.length - 1].Recorded : "",
    "Paid by": received > 0 ? [...new Set(mine.filter((r) => cents(r.Received) > 0).map((r) => r.Method).filter(Boolean))].join(", ") : "" };
  for (const [key, value] of Object.entries(values)) {
    if (rows[index][col[key]] !== value) sheet.getRange(index + 2, col[key] + 1).setNumberFormat("@").setValue(value);
  }
}

function stripeReview(record, reason, test) {
  const tab = readTab_(test ? "Stripe test review" : "Stripe review", ["Session", "Reason", "Recorded", "Snapshot", "Resolution"]);
  const snapshot = JSON.stringify({ refundCents: record.refundCents, disputed: record.disputed });
  if (!tab.rows.some((r) => r[tab.col.Session] === record.sessionId && r[tab.col.Reason] === reason && r[tab.col.Snapshot] === snapshot)) {
    appendText(tab.sheet, tab.col, { Session: record.sessionId, Reason: reason, Recorded: new Date().toISOString(), Snapshot: snapshot, Resolution: "" });
  }
  return { sessionId: record.sessionId, status: "review" };
}

function stripeSync(p) {
  const secret = PropertiesService.getScriptProperties().getProperty("LCCC_STRIPE_SYNC_SECRET");
  if (!secret || secret.length < 32 || p.syncSecret !== secret) return { error: "Payment sync authorization failed." };
  const config = stripeConfig();
  const records = JSON.parse(p.records || "[]");
  if (!Array.isArray(records) || records.length > 100) return { error: "Send at most 100 payment records." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const results = records.map((record) => stripeImport_(record, config));
    if (config.livemode) clearEntriesCache();
    return { ok: true, results };
  } finally { lock.releaseLock(); }
}

function sum(rows, field) {
  return rows.reduce((n, x) => n + cents(x[field]), 0);
}

function syncPlayers(key) {
  const lock = lockTournaments();
  try {
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    return syncPlayersLocked(key, info);
  } finally {
    lock.releaseLock();
  }
}

/** Updates the running roster after saving an entry, under the registration lock. The desk can
 *  reconcile any entry left over after a failed roster write. */
function syncRegisteredPlayer(key, id, requested) {
  try {
    const info = table("Tournaments").rows.find((r) => r.Key === key);
    if (!info || info.Status !== "running" || info.Format === "quad" || rated(key)) return;
    if (requested && setPlayerByes(key, id, requested.byes, requested.zeros, info)) clearTournamentCache(key);
    syncPlayersLocked(key, info, id);
  } catch (err) {
    console.error("Registration was saved, but the roster update failed.", err);
  }
}

/** Adds entrants to the roster with their section and any Swiss byes. When an ID is supplied,
 *  only that registration is processed. The caller holds the tournament lock. */
function syncPlayersLocked(key, info, id) {
  const defs = info && info.Format !== "quad" ? sectionsOf(info).filter((s) => !s.extra) : [];
  const swiss = info && !["quad", "arena"].includes(info.Format);
  const t = table("Players");
  const have = new Set(t.rows.filter((r) => r.Key === key).map((r) => r["US Chess ID"]));
  let number = t.rows.filter((r) => r.Key === key).reduce((m, r) => Math.max(m, Number(r["No."]) || 0), 0);
  // A month's entrants include each night's; entries() already leaves out the expelled and barred.
  const entrants = entries(key, true).filter((e) => !e.out && !have.has(e.id) && (!id || e.id === id));
  entrants.sort((a, b) => (parseInt(b.rating) || 0) - (parseInt(a.rating) || 0));
  // Players added before the records were kept get them now.
  const unrecorded = t.rows.filter((r) => !id && r.Key === key && (r["Prior games"] === "" || !r.State));
  let records = {};
  try {
    records = priorRecords([...entrants.map((e) => e.id), ...unrecorded.map((r) => r["US Chess ID"])]);
  } catch (err) {
    console.error("Could not load prior player records.", err);
  }
  const added = [];
  for (const e of entrants) {
    if (have.has(e.id)) continue;
    have.add(e.id);
    added.push({ Key: key, "No.": String(++number), "US Chess ID": e.id, Name: e.name,
      Rating: e.rating || "", "Out from round": "", Section: defs.length ? placeIn(defs, e.rating) : "",
      Byes: swiss ? byeRounds(e.byes || [], info).join(", ") : "",
      "Zero-point byes": swiss ? byeRounds(e.zeroByes || [], info).join(", ") : "", ...records[e.id] });
  }
  addRows(t, added);
  // Players who enter single nights or fill in as house players don't earn automatic late byes.
  const month = key.split("/")[1].length === 7;
  const whole = new Set(entrants.filter((e) => !e.house && (!month || e.for === "Whole month")).map((e) => e.id));
  const missed = swiss ? added.filter((a) => whole.has(a["US Chess ID"]) && !ROUND_ROBINS.includes(formatOf(info, defs.find((d) => d.name === a.Section))))
    .flatMap((a) => lateByes(key, info, a)) : [];
  addRows(table("Rounds"), missed);
  setCells(t, Object.fromEntries(unrecorded.filter((r) => records[r["US Chess ID"]]).map((r) => [r.row, records[r["US Chess ID"]]])));
  if (added.length && defs.length) {
    const tournaments = table("Tournaments");
    const line = tournaments.rows.find((r) => r.Key === key);
    saveSections(tournaments, key, line, sectionsOf(line));
  }
  if (!id || added.length) clearTournamentCache(key);
  const byes = missed.length ? " A late entrant has a half-point bye for the first round they missed that offers one (28K), under Byes"
    + " and unplayed rounds, where it can be made unplayed instead." : "";
  return { ok: true, added: entrants.length, message: entrants.length ? `Added ${entrants.length} player(s).${byes}` : "No new entrants." };
}

/** A tab of running tournaments as rows keyed by heading, each with its row: a sheet row number, or
 *  the database's row ID. */
function table(name) {
  if (firebaseUrl()) return databaseTable(name);
  const book = tournamentBook();
  const sheet = book.getSheetByName(name) || (TOURNAMENT_HEADERS[name] && book.insertSheet(name));
  let [header, ...rows] = sheet.getDataRange().getDisplayValues();
  const missing = (TOURNAMENT_HEADERS[name] || []).filter((h) => !header.map((x) => x.trim()).includes(h));
  if (missing.length) {
    header = header.filter((h) => h.trim());
    sheet.getRange(1, header.length + 1, 1, missing.length).setNumberFormat("@").setValues([missing]);
    sheet.setFrozenRows(1);
    header = header.concat(missing);
  }
  const col = Object.fromEntries(header.map((h, i) => [h.trim(), i]));
  return { name, sheet, col, rows: rows.map((r, i) => ({ ...Object.fromEntries(header.map((h, j) => [h.trim(), r[j] || ""])), row: i + 2 })) };
}

/** The registration Sheet's TDs tab, kept for five minutes: each row's addresses (an Email cell may hold several),
 *  Name, US Chess ID, and Role. fresh reads the tab again. */
function tdList(fresh) {
  const cache = CacheService.getScriptCache();
  const kept = !fresh && cache.get("tds");
  if (kept) return JSON.parse(kept);
  const { col, rows } = readTab_("TDs", TD_HEADINGS);
  const list = rows.map((r) => ({ emails: r[col.Email].toLowerCase().split(/[\s,;]+/).filter(Boolean), name: r[col.Name].trim(),
    usChessId: r[col["US Chess ID"]].trim(), role: r[col.Role].trim().toLowerCase() || "td" })).filter((t) => t.emails.length);
  cache.put("tds", JSON.stringify(list), 300);
  return list;
}

function tdPaymentEntryError(p, row, col, book) {
  if (row[col["US Chess ID"]] !== p.id || row[col.Event] !== p.event || row[col.Date] !== p.date || !active(row[col.Status])) {
    return "This registration changed. Check the current entries before trying again.";
  }
  if (livePendingPayments(book).has(p.token)) return "An online payment is pending verification for this entry.";
  return "";
}

function tdPaymentPlayerRows(id, col, rows) {
  return rows.filter(row => row[col["US Chess ID"]] === id).sort((a, b) => b[col.Date].localeCompare(a[col.Date]));
}

function pastPaymentBalances_({col, rows}, book, pending, today, protectedTokens = new Set()) {
  const ledger = ledgerByToken(book);
  const payments = new Map();
  for (const row of book.rows) {
    if (!payments.has(row.Token)) payments.set(row.Token, []);
    payments.get(row.Token).push(row);
  }
  const past = rows.filter(row => {
    const date = row[col.Date];
    return row[col.Token] && active(row[col.Status]) &&
      /^\d{4}-(0[1-9]|1[0-2])(?:-\d\d)?$/.test(date) && date < today.slice(0, date.length);
  });
  const party = row => JSON.stringify([row[col["US Chess ID"]] || row[col.Token], row[col.Event], row[col.Date]]);
  const counts = new Map();
  for (const row of past) counts.set(party(row), (counts.get(party(row)) || 0) + 1);
  const outstanding = [];
  for (const row of past) {
    const token = row[col.Token];
    if (protectedTokens.has(token)) continue;
    const balance = stripeBalance(row, col, book, payments.get(token) || [], ledger);
    if (balance.balanceCents === 0) continue;
    const address = String(row[col.Email] || "").trim().toLowerCase();
    const review = balance.review || balance.balanceCents === null || counts.get(party(row)) > 1;
    outstanding.push({
      player: row[col["US Chess ID"]] || token, name: row[col.Name] || "Name unavailable",
      event: row[col.Event], date: row[col.Date], token, category: row[col.Category],
      balance: review ? null : balance.balanceCents, pending: pending.has(token), review,
      email: /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address) ? address : "",
    });
  }
  return outstanding;
}

/** Keep address strings and registration tokens off the accounting page. */
function outstandingPayments() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const entries = readEntries_(), book = readPayments_(), pending = livePendingPayments(book);
    const today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
    const players = new Map();
    for (const item of pastPaymentBalances_(entries, book, pending, today, assistanceProtectedTokens_())) {
      if (!players.has(item.player)) players.set(item.player, {
        name: item.name, due: 0, emailEntries: 0, missingEmail: 0, pending: 0, review: 0,
      });
      const player = players.get(item.player);
      player.due += item.balance ?? 0;
      if (item.email) player.emailEntries++;
      else player.missingEmail++;
      if (item.pending) player.pending++;
      if (item.review) player.review++;
    }
    return { ok: true, players: [...players.values()].sort((a,b) => b.due - a.due || a.name.localeCompare(b.name)) };
  } finally {
    lock.releaseLock();
  }
}

/** Behind the same authorization as the TD desk. */
function tdPlayerPayments(p, td) {
  if (!/^\d{8}$/.test(p.id || "")) return { error: "Enter an eight-digit US Chess ID." };
  if (p.operation === "settle" || p.operation === "donate") {
    if (p.by !== "cash" && p.by !== "check") return { error: "Choose cash or check." };
    if (p.operation === "settle") {
      const balance = Number(p.expected);
      if (!/^\d+$/.test(p.expected || "") || !Number.isSafeInteger(balance) || balance <= 0) return { error: "This entry has no known balance to pay." };
      return markPaid(p.token, money(balance / 100), p.by, false, p);
    }
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.requestId || "") || !DOLLARS.test(p.amount || "")
        || !Number.isSafeInteger(cents(p.amount)) || cents(p.amount) <= 0) return { error: "Enter a positive donation amount in dollars." };
    return giveDonation(p, td, p.id);
  }
  if (p.operation === "waive") return discount(p.token, "", p.note, td, p);
  if (p.operation === "discount") {
    if (!DOLLARS.test(p.amount || "") || !Number.isSafeInteger(cents(p.amount))) return { error: "Enter a discount in dollars, or 0 to remove it." };
    return discount(p.token, p.amount, p.note, td, p);
  }
  if (p.operation !== "list") return { error: "Unknown payment operation." };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { col, rows } = readEntries_();
    const playerRows = tdPaymentPlayerRows(p.id, col, rows);
    if (!playerRows.length) return { ok: true, name: "", entries: [] };
    const protectedTokens = assistanceProtectedTokens_();
    const book = readPayments_(), ledger = ledgerByToken(book), pending = livePendingPayments(book), events = clubEvents();
    const entries = playerRows.filter(row => row[col.Token] && !protectedTokens.has(row[col.Token]) && active(row[col.Status])).map(row => {
      const event = row[col.Event], date = row[col.Date], token = row[col.Token];
      const { balanceCents } = stripeBalance(row, col, book, undefined, ledger);
      return { event, date, token, balanceCents, discountCents: cents(row[col.Discount]), pending: pending.has(token),
        name: events[`${event}/${date}`]?.name || event.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()) };
    }).filter(entry => entry.balanceCents !== 0 || entry.discountCents > 0);
    return { ok: true, name: playerRows[0][col.Name], entries };
  } finally {
    lock.releaseLock();
  }
}

function testBalanceMode_() {
  try { return stripeConfig().livemode === false; } catch { return false; }
}

/** Switches a whole month to one of its nights, p.date, crediting the night with all the month holds.
 *  From the Entries page (td null), the player is p.id with p.last and the month's p.email, and only
 *  while nothing has been paid on the month; from the TD desk, p.token. */
function toNight(p, td) {
  if (!td && !underLimit()) return { error: "Too many changes right now. Try again in a minute." };
  const key = `${p.event}/${p.date}`;
  const events = clubEvents();
  const night = events[key];
  if (!night || night.kind !== "night") return { error: "That isn't one of the month's nights." };
  if (!td && night.closed) return { error: "Only the TD can register players for this night." };
  const id = String(p.id || "").trim();
  let verifiedExpiration;
  if (!td) {
    if (!/^\d{8}$/.test(id)) return { error: "A US Chess ID is eight digits." };
    const member = lookup(id);
    if (member === null) return { error: "US Chess has no member with that ID." };
    if (!member) return { error: "US Chess didn't answer. Try again in a few minutes." };
    if (letters(member.lastName) !== letters(p.last)) return { error: "That last name doesn't match the US Chess ID." };
    verifiedExpiration = member.expirationDate;
  }
  const lock = lockTournaments();
  let row, name, over, due;
  let protectedEntry = false;
  try {
    const { sheet, col, rows } = readEntries_();
    const month = rows.find((r) => r[col.Event] === p.event && r[col.Date] === p.date.slice(0, 7) && active(r[col.Status])
      && (td ? r[col.Token] === p.token : r[col["US Chess ID"]] === id));
    if (!month) return { error: "No whole-month registration matches." };
    name = month[col.Name];
    if (!td && String(month[col.Email]).toLowerCase() !== String(p.email || "").trim().toLowerCase()) {
      return { error: "That email doesn't match the registration." };
    }
    const playerId = month[col["US Chess ID"]];
    let expiration = td ? month[col["Membership expires"]] : verifiedExpiration;
    let membership = checkMembership_(p, td, playerId, name, expiration, events);
    if (td && (membership.error || membership.warning)) {
      const fresh = lookup(playerId);
      if (!fresh) return { error: "Could not confirm the member with US Chess. Check the ID and retry." };
      expiration = fresh.expirationDate;
      membership = checkMembership_(p, td, playerId, name, expiration, events);
    }
    if (membership.error) return membership;
    const book = readPayments_();
    const held = ledgerByToken(book)[month[col.Token]] || { received: 0, entry: 0, rating: 0 };
    if (!td && held.received) {
      return { error: `${name} has paid for the month, so the TD switches it at the event and refunds the difference.` };
    }
    const house = month[col["House player"]] === "yes";
    const amount = house ? 0 : month[col.Category] ? price(night, month[col.Category]) : null;
    const ratingDue = house ? 0 : ratingFee(night, prices().fees);
    row = { ...partyOf(month, col), Date: p.date, Registered: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"),
      Category: month[col.Category], "House player": house ? "yes" : "", Amount: amount === null ? "" : money(amount), "Regular rating": month[col["Regular rating"]],
      "Quick rating": month[col["Quick rating"]], "Membership expires": expiration || "", Email: month[col.Email],
      Status: "registered", "Added by": !td ? "online" : (td.name ? `TD (${td.name})` : "TD") + (membership.warning ? " (membership override)" : ""), Token: Utilities.getUuid(),
      Phone: month[col.Phone], "Rating fee": ratingDue === null ? "" : money(ratingDue) };
    const assistance = assistanceState_();
    const player = row["US Chess ID"];
    const prior = assistanceEntry_(month[col.Token], assistance);
    const grant = assistance.grants[player] || (prior && { contact: prior.contact, actor: "registration change" });
    assistanceProtectRegistration_(row.Token, player, grant);
    protectedEntry = !!grant;
    appendText(sheet, col, row);
    sheet.getRange(rows.indexOf(month) + 2, col.Status + 1).setNumberFormat("@").setValue(TO_NIGHT);
    // The month's tournament keeps the player for this night, without the month's byes, which would give them half
    // points for the others.
    const monthKey = `${p.event}/${p.date.slice(0, 7)}`;
    const hadByes = byeList(month[col.Byes]).length || byeList(month[col["Zero-point byes"]]).length;
    if (held.entry || held.rating) {
      addPayment_(book, month[col.Token], partyOf(month, col), { Type: "credit", "Entry fee": -held.entry, "Rating fee": -held.rating,
        Note: `To ${nightLabel(p.date)}, ${row.Token}` });
      addPayment_(book, row.Token, row, { Type: "credit", "Entry fee": held.entry, "Rating fee": held.rating,
        Note: `From the whole month, ${month[col.Token]}` });
    }
    const kept = held.entry + held.rating;
    over = amount !== null && kept > cents(amount) ? money((kept - cents(amount)) / 100) : "";
    due = amount === null ? null : money(Math.max(0, cents(amount) - kept) / 100);
    syncRegisteredPlayer(monthKey, row["US Chess ID"], hadByes ? { byes: [], zeros: [] } : null);
    clearEntriesCache();
  } finally {
    lock.releaseLock();
  }
  const owed = over ? `$${over} of what was paid for the month is to be refunded.`
    : protectedEntry || due === "0" ? "Nothing more is due." : due === null ? "The TD will confirm the fee." : `Due when you arrive: $${due}.`;
  if (row.Email) {
    MailApp.sendEmail({
      to: row.Email,
      replyTo: "president@larimerchess.org",
      name: "Larimer County Chess Club",
      subject: `Changed: ${night.name}, ${night.label}`,
      body: [
        `${name} (US Chess ID ${row["US Chess ID"]}) is now registered for ${night.name}, ${night.label} only, instead of the whole month.`,
        registrationAttendance_([night]),
        owed,
        ...registrationEmailLinks_(key, night, row.Token, td),
      ].filter(Boolean).join("\n\n"),
    });
  }
  return { ok: true, message: `${name} is registered for ${night.label} only. ${owed}` };
}

function touch(...scopes) {
  stampChanges_(scopes, {});
}

/** Everything about a tournament, in pairing.js's shape. Without td, only posted rounds. */
function tournament(key, td) {
  const info = table("Tournaments").rows.find((r) => r.Key === key);
  if (!info) return null;
  const entered = td ? checkinDefaults(key, info) : {};
  const players = table("Players").rows.filter((r) => r.Key === key)
    .sort((a, b) => Number(a["No."]) - Number(b["No."]))
    .map((r) => {
      const player = { id: r["US Chess ID"], number: Number(r["No."]), name: r.Name,
        rating: /^\d+/.test(r.Rating) ? parseInt(r.Rating) : null, out: r["Out from round"] ? Number(r["Out from round"]) : null,
        section: r.Section || "", floor: /^\d+$/.test(r.Floor) ? Number(r.Floor) : null,
        games: /^\d+$/.test(r["Prior games"]) ? Number(r["Prior games"]) : null, sweep: r["Prior sweep"] || "",
        state: r.State || "" };
      const byes = byeRounds(byeList(r.Byes), info);
      if (byes.length) player.byes = byes;
      const zeros = byeRounds(byeList(r["Zero-point byes"]), info);
      if (zeros.length) player.zeroByes = zeros;
      if (entered[player.id]) Object.assign(player, entered[player.id]);
      return player;
    });
  const lines = table("Rounds").rows.filter((r) => r.Key === key && (td || r.Posted));
  const count = lines.reduce((m, r) => Math.max(m, Number(r.Round)), 0);
  const rounds = [...Array(count)].map((_, i) => {
    const n = i + 1;
    const here = lines.filter((r) => Number(r.Round) === n);
    return {
      games: here.filter((r) => r.Black).sort((a, b) => Number(a.Board) - Number(b.Board))
        .map((r) => {
          const game = { board: Number(r.Board), white: r.White, black: r.Black, result: r.Result, section: r.Section || "" };
          if (r["White report"] || r["Black report"]) game.reports = { white: r["White report"], black: r["Black report"] };
          return game;
        }),
      byes: here.filter((r) => !r.Black).map((r) => ({ id: r.White, points: Number(r["Bye points"]) || 0, section: r.Section || "",
        kind: r["Bye kind"] || "" })),
      out: players.filter((p) => p.out && p.out <= n).map((p) => p.id),
      posted: here.some((r) => r.Posted),
      ...(td ? { postedSections: [...new Set(here.filter((r) => r.Posted).map((r) => r.Section || ""))] } : {}),
      postedAt: (here.find((r) => r.Posted) || { Posted: "" }).Posted,
    };
  });
  const result = { key, event: info.Event, name: info.Name, format: info.Format, rounds: rounds,
    plannedRounds: Number(info.Rounds) || null, status: info.Status, coin: info.Coin, sections: sectionsOf(info), players,
    td: info.TD || "", timeControl: info["Time control"] || "" };
  if (td) result.sectionPairing = true;
  // The half-point byes it offers, for the desk to check a round against before saving it; saving checks them again.
  if (td && info.Format === "swiss") {
    try {
      result.halfByes = { limit: HALF_BYE_LIMIT, everyRound: offersHalfBye(clubEvents()[key], Infinity, 0) };
    } catch (err) {
      console.error(err);
    }
  }
  const dates = roundDates(info);
  if (dates.length) result.roundDates = dates;
  const event = ratedEvents()[key];
  if (event) Object.assign(result, { status: "rated", usChessEvent: event });
  if (info.Format === "arena") {
    result.cutoff = info.Cutoff;
    result.games = table("Arena").rows.filter((r) => r.Key === key).sort((a, b) => Number(a.Game) - Number(b.Game)).map(arenaGame);
    result.queue = queues()[key] || [];
  }
  return result;
}

function tournamentBook() {
  const id = PropertiesService.getScriptProperties().getProperty("TOURNAMENT_SHEET_ID");
  if (!id) throw new Error("The script property TOURNAMENT_SHEET_ID isn't set.");
  return SpreadsheetApp.openById(id);
}

function trustDevice(device) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const list = [device, ...trustedDevices().filter((d) => d !== device)].slice(0, 100);
    PropertiesService.getScriptProperties().setProperty("TD_DEVICES", JSON.stringify(list));
  } finally {
    lock.releaseLock();
  }
}

/** The devices that have signed in to the TD desk, newest first, in the script property TD_DEVICES,
 *  which lasts until someone deletes it. */
function trustedDevices() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty("TD_DEVICES") || "[]");
  } catch (err) {
    return [];
  }
}

function underLimit(bucket = "posts", limit = POSTS_PER_MINUTE) {
  const cache = CacheService.getScriptCache();
  const key = `${bucket}:${Math.floor(Date.now() / 60000)}`;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const count = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(count), 120);
    return count <= limit;
  } finally {
    lock.releaseLock();
  }
}

function validGifts(gifts) {
  return Array.isArray(gifts) && gifts.length <= 4 && new Set(gifts.map(g => g?.fund)).size === gifts.length &&
    gifts.every(g => g && FINANCE_FUNDS.includes(g.fund) && Number.isSafeInteger(g.amount) && g.amount > 0 && g.amount <= 99999999 &&
      Object.keys(g).every(k => ["fund","amount","overflow"].includes(k)) &&
      (g.overflow === undefined || (g.fund === "filing" && typeof g.overflow === "boolean")));
}

/** One Voice email as { id, at, kind, phone, from, name, text }, or null for one that isn't a call or text,
 *  such as Voice's notices about the account. */
function voiceMessage(mail, names) {
  const header = (name) => (mail.payload.headers.find((h) => h.name.toLowerCase() === name.toLowerCase()) || {}).value || "";
  const subject = header("Subject").match(/^New (text message|group message|voicemail|missed call) from (.+?)(?: at \d.*)?$/i);
  if (!subject) return null;
  // A text's sender address is <club number>.<caller>.<code>@txt.voice.google.com; it's the one place
  // the number shows when the caller is in the account's own Google contacts.
  const address = header("From").match(/\d{11}\.(\d{11})\.[^@]*@txt\.voice\.google\.com/);
  const phone = phoneDigits(address ? address[1] : subject[2]);
  const from = /^\d{10}$/.test(phone) ? `(${phone.slice(0, 3)}) ${phone.slice(3, 6)}-${phone.slice(6)}` : subject[2];
  return { id: mail.id, at: new Date(Number(mail.internalDate)).toISOString(), kind: VOICE_KINDS[subject[1].toLowerCase()],
    phone: /^\d{10}$/.test(phone) ? phone : "", from, name: names[phone] || "", text: voiceText(plainPart(mail.payload)) };
}

/** The club number's latest texts, voicemail, and missed calls, newest first, each with the contact
 *  whose Phone or Other phones is the caller's. */
function voiceMessages() {
  const auth = { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  const listed = UrlFetchApp.fetch(`${GMAIL}?maxResults=${MESSAGES_SHOWN}&q=${encodeURIComponent(VOICE_SEARCH)}`, auth);
  if (listed.getResponseCode() !== 200) {
    console.error(`Gmail: ${listed.getContentText()}`);
    return { error: "Gmail didn't answer, so the messages can't show. Try again later." };
  }
  const ids = (JSON.parse(listed.getContentText()).messages || []).map((m) => m.id);
  const names = contactsByPhone();
  const found = UrlFetchApp.fetchAll(ids.map((id) => ({ url: `${GMAIL}/${id}?format=full`, ...auth })))
    .filter((r) => r.getResponseCode() === 200).map((r) => voiceMessage(JSON.parse(r.getContentText()), names)).filter(Boolean);
  return { messages: found.sort((a, b) => b.at.localeCompare(a.at)) };
}

/** What the caller said or wrote, without Voice's links and footer. */
function voiceText(body) {
  const lines = [];
  for (const line of body.replace(/\r/g, "").split("\n")) {
    if (/^(play message|to respond to this|your account|help center|help forum|google llc|this email was sent)/i.test(line.trim())) break;
    if (!/^<?https?:\/\/\S+>?$/.test(line.trim())) lines.push(line);
  }
  return lines.join("\n").trim();
}

function withdraw(token) {
  if (registrationMaintenance_()) return "Registration and payments are paused for maintenance.";
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const row = findToken(token);
    if (!row) return "No registration matches this.";
    if (row.status === MOVED) return `${row.name} moved to the whole month; withdraw from the month instead.`;
    if (row.status === TO_NIGHT) return `${row.name} switched to one night; withdraw from the night instead.`;
    const { sheet, col } = readEntries_();
    sheet.getRange(row.index + 2, col.Status + 1).setValue("withdrawn");
    clearEntriesCache();
    return `${row.name} is withdrawn.`;
  } finally {
    lock.releaseLock();
    publishPaymentViews_();
  }
}

function withdrawPage(token) {
  const row = findToken(token);
  const page = HtmlService.createTemplate(`<!DOCTYPE html>
<html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { font: 17px/1.6 system-ui, sans-serif; max-width: 36em; margin: 32px auto; padding: 0 16px; }
button { font: inherit; padding: 10px 20px; }</style></head><body>
<? if (!row) { ?><p>No registration matches this link. Questions: president@larimerchess.org</p>
<? } else if (row.status === "withdrawn") { ?><p><?= row.name ?> is already withdrawn from <?= what ?>.</p>
<? } else if (row.status === moved) { ?><p><?= row.name ?> moved to the whole month. To withdraw, use the link in the month's confirmation email.</p>
<? } else if (row.status === toNight) { ?><p><?= row.name ?> switched to one night. To withdraw, use the link in that night's confirmation email.</p>
<? } else { ?><p>Withdraw <?= row.name ?> from <?= what ?>?</p>
<button id="go" data-token="<?= token ?>">Withdraw</button><p id="done" role="status"></p>
<script>
  // A button, not the link itself, so mail scanners that open links can't withdraw anyone.
  document.getElementById("go").onclick = (e) => {
    e.target.disabled = true;
    google.script.run.withSuccessHandler((m) => { document.getElementById("done").textContent = m; })
      .withdraw(e.target.dataset.token);
  };
</script><? } ?></body></html>`);
  const event = row && clubEvents()[`${row.event}/${row.date}`];
  page.row = row;
  page.moved = MOVED;
  page.toNight = TO_NIGHT;
  page.what = event ? `${event.name}, ${event.label}` : row && `${row.event}, ${row.date}`;
  page.token = token;
  return page.evaluate().setTitle("Withdraw | Larimer County Chess Club");
}
