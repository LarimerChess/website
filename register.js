// The Register form and entry list on each club event's page, which scripts/build_pages.py
// writes. Entries are kept by the Apps Script in scripts/registration.gs; see README.md.
// The TD desk (td/) loads this too, for ENDPOINT, LIVE_DB, and FIREBASE, and the Entries and Pairings
// pages, for the first two, the saved players and their list, byesText, and entryByesText.

const ENDPOINT = "https://script.google.com/macros/s/AKfycbxEtmbXBQdxAKf5iKpCuHquO3CRadC44VvlEZyUlfGno6E5mEBlLrh1G3dH-MoxrJ6Z/exec";
// The club's Realtime Database (https://….firebaseio.com), which live.js follows; while it is
// empty, the Pairings and Standings pages load once and the TD desk polls the script.
const LIVE_DB = "https://larimer-county-chess-club-default-rtdb.firebaseio.com";
// The Firebase web app's config ({ apiKey, authDomain, projectId, appId }, all public), with which TDs
// sign in to the TD desk by Google, Microsoft, or an emailed link; while it is null, they sign in
// with the shared password.
const FIREBASE = { apiKey: "AIzaSyD6-eIPPNpagaX5oF9ioT2Fu4_6YaxxHz4", authDomain: "larimer-county-chess-club.firebaseapp.com",
  projectId: "larimer-county-chess-club", appId: "1:1048640298130:web:b846ee163e099645b89a4b" };

// One modal for overlapping requests, including actions submitted from another dialog.
const networkActivity = (() => {
  const pending = new Map();
  let dialog;
  let status;
  return async (message, work) => {
    if (!message) return work();
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "network-activity";
      dialog.setAttribute("aria-label", "Request in progress");
      dialog.setAttribute("aria-modal", "true");
      dialog.addEventListener("cancel", (event) => event.preventDefault());
      const spinner = document.createElement("span");
      spinner.className = "network-spinner";
      spinner.setAttribute("aria-hidden", "true");
      status = document.createElement("p");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      dialog.append(spinner, status);
      document.body.append(dialog);
    }
    const request = Symbol();
    pending.set(request, message);
    status.textContent = message;
    if (!dialog.open) dialog.showModal();
    try {
      return await work();
    } finally {
      pending.delete(request);
      if (pending.size) status.textContent = [...pending.values()].at(-1);
      else dialog.close();
    }
  };
})();

const networkMessages = {
  login: "Signing in…", register: "Registering player…", remove: "Removing registration…",
  toNight: "Changing registration…", byes: "Saving byes…", byeKind: "Saving bye…",
  paid: "Saving payment…", refund: "Recording refund…", discount: "Saving discount…",
  registrationLimit: "Saving registration limit…", refresh: "Refreshing club data…",
  incident: "Saving incident report…", createEvent: "Creating tournament…",
  contactSave: "Saving contact…", contactDelete: "Deleting contact…", donation: "Recording donation…",
  messages: "Loading messages…", search: "Searching US Chess…",
  start: "Starting tournament…", restart: "Restarting tournament…", sync: "Updating players…",
  section: "Moving player…", sections: "Saving sections…", sectionNames: "Saving section names…",
  extraSection: "Adding section…", dropSection: "Removing section…", extraPlayer: "Adding player…",
  timeControl: "Saving time control…", rounds: "Saving tournament schedule…", out: "Updating player availability…",
  result: "Saving result…", results: "Saving results…", report: "Sending result…",
  round: "Saving round…", sectionRound: "Saving round…",
  arenaJoin: "Adding player to the queue…", arenaLeave: "Removing player from the queue…",
  arenaAvailable: "Updating availability…", arenaChallenge: "Sending challenge…",
  arenaPair: "Starting games…", arenaResult: "Saving result…", arenaReport: "Sending result…",
  arenaCancel: "Taking back game…", arenaPact: "Saving Blood Pact…", arenaSections: "Saving arena sections…",
};

async function postRegistration(body, message = networkMessages[body.get("action") || "register"] || "Processing request…") {
  return networkActivity(message, async () => {
    const response = await fetch(ENDPOINT, { method: "POST", body });
    return response.json();
  });
}

const form = document.querySelector("form.register-form:not(.td-login)");
const status = document.querySelector(".register-status");
const entriesStatus = document.querySelector(".entries-status");
const table = document.querySelector(".entries");
const dateField = form?.elements.date;

const wanted = new URLSearchParams(location.search).get("date");
if (dateField?.tagName === "SELECT" && [...dateField.options].some((o) => o.value === wanted)) dateField.value = wanted;

// Players registered from this browser, the one last registered or picked first. Storage can throw (a private
// window, blocked site data); then the form works as if nothing were saved.
const SAVED = "lccc-register-players";
// A phone may keep an event page cached for minutes after this script changes, so the field is
// found by its id, not by the name it had when this script was written.
const idField = form?.querySelector("#register-id");
const KEEP = 6;
const savedBox = form?.querySelector(".register-saved");
const rememberChoice = form?.querySelector("#register-remember");

function savedPlayers() {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED));
    return Array.isArray(list) ? list.filter((p) => /^\d{8}$/.test(p?.id) && typeof p.last === "string" && typeof p.email === "string") : [];
  } catch {
    return [];
  }
}

function storePlayers(list) {
  try {
    if (list.length) localStorage.setItem(SAVED, JSON.stringify(list.slice(0, KEEP)));
    else localStorage.removeItem(SAVED);
    return true;
  } catch {
    return false;
  }
}

function canStore() {
  try {
    localStorage.setItem(`${SAVED}-test`, "1");
    localStorage.removeItem(`${SAVED}-test`);
    return true;
  } catch {
    return false;
  }
}

const playerName = (p) => `${p.name || p.last} (${p.id})`;

/** An entry's byes as stored, for a cell: "Rounds 2 and 4", or a whole month's nights, "October 19 and 26". */
function byesText(byes) {
  const sorted = (byes || []).map(String).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!sorted.length) return "";
  const and = new Intl.ListFormat("en-US");
  if (!sorted[0].includes("-")) return `${sorted.length > 1 ? "Rounds" : "Round"} ${and.format(sorted)}`;
  const month = new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", month: "long" }).format(new Date(`${sorted[0]}T12:00:00Z`));
  return `${month} ${and.format(sorted.map((date) => String(Number(date.slice(8)))))}`;
}

/** An entry's byes in an entry list: its half-point byes as byesText has them, and once it has zero-point
 *  byes too, each kind named, "Round 2 (half-point); Rounds 3 and 4 (zero-point)". */
function entryByesText(e) {
  const half = byesText(e.byes), zero = byesText(e.zeroByes);
  return zero ? [half && `${half} (half-point)`, `${zero} (zero-point)`].filter(Boolean).join("; ") : half;
}

// The Register form, the Pairings page, and the Entries page show the same list of the players saved
// here, and the same Remember choice, each picking a player for its own purpose.

/** Fills a Players saved on this device box with a button per saved player, which moves the player to
 *  the front of the list, the one pages take for the reader, and calls pick, and a
 *  Forget button, which calls forgotten once the player is forgotten, to redraw what depends on them;
 *  the keyboard then stays in the list, or goes to fallback once it is empty. */
function showSavedIn(box, pick, forgotten, fallback) {
  const list = savedPlayers();
  box.hidden = !list.length;
  box.querySelector("ul").replaceChildren(...list.map((p, at) => {
    const item = document.createElement("li");
    const choose = Object.assign(document.createElement("button"), { type: "button", className: "register-pick", textContent: playerName(p) });
    choose.addEventListener("click", () => {
      storePlayers([p, ...savedPlayers().filter((q) => q.id !== p.id)]);
      showSavedIn(box, pick, forgotten, fallback);
      box.querySelector(".register-pick").focus();
      pick(p);
    });
    const forget = Object.assign(document.createElement("button"), { type: "button", className: "register-forget", textContent: "Forget" });
    forget.append(Object.assign(document.createElement("span"), { className: "visually-hidden", textContent: ` ${playerName(p)}` }));
    forget.addEventListener("click", () => {
      if (!storePlayers(savedPlayers().filter((q) => q.id !== p.id))) return;
      forgotten(p);
      const picks = box.querySelectorAll(".register-pick");
      (picks[Math.min(at, picks.length - 1)] || fallback).focus();
    });
    item.append(choose, " ", forget);
    return item;
  }));
}

/** An empty Players saved on this device box, for a page that builds its form in script. */
function newSavedBox() {
  const box = Object.assign(document.createElement("fieldset"), { className: "register-saved", hidden: true });
  box.append(Object.assign(document.createElement("legend"), { textContent: "Players saved on this device" }), document.createElement("ul"));
  return box;
}

/** The Remember this player on this device checkbox, checked, for a page that builds its form in script;
 *  the checkbox has the id. */
function newRemember(id) {
  const box = Object.assign(document.createElement("div"), { className: "register-remember", hidden: !canStore() });
  const choice = Object.assign(document.createElement("input"), { id, type: "checkbox", checked: true });
  choice.setAttribute("aria-describedby", `${id}-hint`);
  box.append(choice, Object.assign(document.createElement("label"), { htmlFor: id, textContent: "Remember this player on this device" }),
    Object.assign(document.createElement("p"), { id: `${id}-hint`, className: "register-hint",
      textContent: "Kept only in this browser, for next time. Uncheck it on a shared computer." }));
  return box;
}

function showSaved() {
  showSavedIn(savedBox, (p) => {
    fillIn(p);
    (dateField.tagName === "SELECT" ? dateField : form.querySelector("button[type=submit]")).focus();
  }, (p) => {
    showSaved();
    status.textContent = `${playerName(p)} is no longer saved on this device.`;
  }, idField);
}

function fillIn(p) {
  idField.value = p.id;
  form.elements.last.value = p.last;
  form.elements.email.value = p.email;
  form.elements.phone.value = p.phone || "";
  const menu = dateField.tagName === "SELECT";
  // A player saved on the Pairings page, to report results, has only an ID and name.
  status.textContent = p.last ? `${playerName(p)} is filled in. ${menu ? "Choose the date, then press" : "Press"} Register.`
    : `${playerName(p)}'s US Chess ID is filled in. Add the last name and email, ${menu ? "choose the date, " : ""}then press Register.`;
}

function savePlayer(player) {
  storePlayers([player, ...savedPlayers().filter((p) => p.id !== player.id)]);
  showSaved();
}

function selected() {
  return dateField.tagName === "SELECT" ? dateField.selectedOptions[0] : dateField;
}

async function showEntries() {
  const key = `${form.elements.event.value}/${dateField.value}`;
  const day = selected().dataset.day;
  entriesStatus.textContent = "Loading entries…";
  table.hidden = true;
  try {
    const response = await fetch(`${ENDPOINT}?entries=${encodeURIComponent(key)}`);
    const result = await response.json();
    const { entries } = result;
    if (key !== `${form.elements.event.value}/${dateField.value}`) return;
    const players = entries.length === 1 ? "1 player" : `${entries.length} players`;
    entriesStatus.textContent = entries.length
      ? `${players} registered for ${day}.` : `No one has registered for ${day} yet.`;
    const head = table.tHead.rows[0];
    const forColumn = [...head.cells].some((c) => c.textContent === "For");
    const byesColumn = entries.some((e) => e.byes?.length || e.zeroByes?.length);
    // Players get sections when the tournament starts.
    const sectioned = entries.some((e) => e.section);
    head.querySelector(".entries-byes")?.remove();
    head.querySelector(".entries-section")?.remove();
    if (byesColumn) head.append(Object.assign(document.createElement("th"), { scope: "col", className: "entries-byes", textContent: "Byes" }));
    if (sectioned) head.append(Object.assign(document.createElement("th"), { scope: "col", className: "entries-section", textContent: "Section" }));
    table.tBodies[0].replaceChildren(...entries.map((e) => {
      const row = document.createElement("tr");
      row.insertCell().textContent = e.name;
      const link = document.createElement("a");
      link.href = `https://ratings.uschess.org/player/${encodeURIComponent(e.id)}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = e.id;
      const hint = document.createElement("span");
      hint.className = "visually-hidden";
      hint.textContent = " (opens in a new tab)";
      link.append(hint);
      row.insertCell().append(link);
      row.insertCell().textContent = e.rating || "Unrated";
      if (forColumn) row.insertCell().textContent = e.for || "";
      if (byesColumn) row.insertCell().textContent = entryByesText(e);
      if (sectioned) row.insertCell().textContent = e.section || "";
      return row;
    }));
    table.hidden = !entries.length;
  } catch {
    entriesStatus.textContent = "The entry list couldn't be loaded. Try again later.";
  }
}

if (!dateField) {
  // The TD desk, which has its own code in td.js.
} else if (form.dataset.invitational) {
  // The form stays hidden; the page shows that registration is closed, and the entries.
  if (ENDPOINT) {
    if (dateField.tagName === "SELECT") dateField.addEventListener("change", showEntries);
    showEntries();
  }
} else if (ENDPOINT) {
  form.hidden = false;
  // An event page cached from before saved players has neither the list nor the checkbox.
  if (canStore() && savedBox && rememberChoice) {
    rememberChoice.parentElement.hidden = false;
    showSaved();
    // The most recent player is usually the one registering again; the list switches to another.
    const [latest] = savedPlayers();
    if (latest && !idField.value) fillIn(latest);
  }
  // A club night's nights to miss show only while their month is chosen; a disabled fieldset's checkboxes aren't sent.
  const showByes = () => {
    for (const month of form.querySelectorAll("fieldset[data-month]")) month.hidden = month.disabled = month.dataset.month !== dateField.value;
  };
  showByes();
  if (dateField.tagName === "SELECT") {
    dateField.addEventListener("change", showEntries);
    dateField.addEventListener("change", showByes);
  }
  const byeGroups = Array.from(form.querySelectorAll("fieldset.run-sections"), (fieldset) => {
    const choices = Array.from(fieldset.querySelectorAll("input[name=byes]"), (box) => {
      const kind = document.createElement("span");
      box.labels[0].append(kind);
      return { box, kind };
    });
    const selected = new Set();
    function update() {
      for (const { box } of choices) {
        if (box.checked) selected.add(box);
        else selected.delete(box);
      }
      const first = selected.values().next().value;
      for (const { box, kind } of choices) {
        kind.textContent = box === first ? " (half-point bye)" : box.checked ? " (zero-point bye)" : "";
      }
      return Array.from(selected, (box) => box.value);
    }
    fieldset.addEventListener("change", update);
    window.addEventListener("pageshow", update);
    update();
    return { fieldset, update };
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    status.textContent = "Registering…";
    try {
      // Browsers keep autofill values by field name across every site, so the field is named
      // uschess-id, not id.
      const body = new URLSearchParams(new FormData(form));
      body.set("id", idField.value);
      body.delete("uschess-id");
      body.delete("byes");
      const [halfBye, ...zeroByes] = byeGroups.find(({ fieldset }) => !fieldset.disabled)?.update() || [];
      if (halfBye) body.set("byes", halfBye);
      if (zeroByes.length) body.set("zeroByes", zeroByes.join(", "));
      const result = await postRegistration(body);
      status.textContent = result.message || result.error;
      if (result.renew) {
        const url = "https://new.uschess.org/join-us-chess";
        const [before, after] = result.error.split(url);
        status.replaceChildren(before, Object.assign(document.createElement("a"), {
          href: url, target: "_blank", rel: "noopener", textContent: "US Chess (opens in a new tab)",
        }), after);
      }
      // What's saved is what the player typed, once the script has accepted it: a registration,
      // or a player already registered. US Chess's spelling of the name only labels the saved player.
      const already = result.error?.match(/^(.+?) is already registered\b/);
      if ((result.ok || already) && rememberChoice?.checked && savedBox) {
        const name = result.name || result.message?.match(/^(.+?) is registered\b/)?.[1] || already?.[1] || "";
        savePlayer({ id: body.get("id").trim(), last: body.get("last").trim(), email: body.get("email").trim(),
          phone: body.get("phone")?.trim() || "", name });
      }
      if (result.ok) {
        if (result.settled) {
          showEntries();
          button.disabled = false;
          return;
        }
        const payment = new URLSearchParams({ uscfid: body.get("id").trim(), event: `${body.get("event")}/${body.get("date")}` });
        location.assign(`/pay/?${payment}`);
        return;
      }
    } catch {
      status.textContent = "Registration didn't go through. Try again, or email president@larimerchess.org.";
    }
    button.disabled = false;
  });
  showEntries();
} else {
  document.querySelector(".register-closed").hidden = false;
  entriesStatus.textContent = "Entries will be listed here once registration opens.";
}
