(async () => {
  const view = document.querySelector("main").dataset.view;
  const money = n => (n/100).toLocaleString("en-US",{style:"currency",currency:"USD"});
  if (view === "admin") {
    const form = document.querySelector("#finance-entry");
    const status = document.querySelector("#result");
    let requestId = crypto.randomUUID();
    form.addEventListener("input", () => { requestId = crypto.randomUUID(); });
    form.elements.date.valueAsDate = new Date();
    form.elements.kind.addEventListener("change", () => {
      document.querySelector("#destination").hidden = !["transfer","allocateGift"].includes(form.elements.kind.value);
    });
    let auth;
    let sdk;
    let authLoading;
    async function loadAuth() {
      if (!auth) {
        authLoading ||= (async () => {
          const base = "https://www.gstatic.com/firebasejs/12.19.0/";
          const [app,authSdk] = await Promise.all([import(base+"firebase-app.js"), import(base+"firebase-auth.js")]);
          sdk = authSdk;
          auth = sdk.getAuth(app.initializeApp(FIREBASE));
          sdk.onAuthStateChanged(auth, checkAssistanceAccess);
        })().finally(() => { authLoading = null; });
        await authLoading;
      }
      await auth.authStateReady();
    }
    const login = document.querySelector("#finance-login");
    const logout = document.querySelector("#finance-logout");
    login.hidden = !FIREBASE;
    login.addEventListener("click", async () => {
      try {
        await loadAuth();
        await sdk.signInWithPopup(auth,new sdk.GoogleAuthProvider());
        await send("financeAccess",{});
        status.textContent = "Signed in to club finance.";
      } catch (error) { status.textContent = error.message; }
    });
    logout.addEventListener("click", async () => {
      try {
        await sdk.signOut(auth);
        status.textContent = "Signed out.";
      } catch (error) { status.textContent = error.message; }
    });
    async function credentials() {
      if (!FIREBASE) return {password:sessionStorage.getItem("tdPassword") || "",device:localStorage.getItem("lccc-td-device") || ""};
      await loadAuth();
      if (!auth.currentUser) throw Error("Sign in to record club finances.");
      return {idToken:await auth.currentUser.getIdToken()};
    }
    async function send(action, fields) {
      const result = await postRegistration(new URLSearchParams({action,...fields,...await credentials()}));
      if (!result.ok) throw Error(result.error || "Finance request failed.");
      return result;
    }
    const assistance = document.querySelector("#assistance");
    const search = document.querySelector("#assistance-search");
    const players = document.querySelector("#assistance-players");
    const assistanceStatus = document.querySelector("#assistance-status");
    const clubTotals = document.querySelector("#assistance-totals");
    const periodTotals = document.querySelector("#assistance-period-totals");
    const activeGrants = document.querySelector("#assistance-active-grants");
    const playerPanel = document.querySelector("#assistance-player");
    const playerName = document.querySelector("#assistance-name");
    const playerTotals = document.querySelector("#assistance-player-totals");
    const entries = document.querySelector("#assistance-entries");
    const history = document.querySelector("#assistance-history");
    const grant = document.querySelector("#assistance-grant");
    const end = document.querySelector("#assistance-end");
    const link = document.querySelector("#assistance-link");
    const actions = {
      grant: "Assistance confirmed", protect: "Entry protected", contact: "Verified email updated",
      remove: "Future assistance ended", forgive: "Remaining fee forgiven",
    };
    let session = 0;
    let busy = false;
    let player;

    function clearPlayer() {
      player = null;
      playerPanel.hidden = true;
      playerName.textContent = playerTotals.textContent = "";
      document.querySelector("#assistance-grant-status").textContent = "";
      entries.replaceChildren();
      history.replaceChildren();
      grant.reset();
    }

    async function checkAssistanceAccess(user) {
      const requestSession = ++session;
      logout.hidden = !user;
      busy = false;
      assistance.removeAttribute("aria-busy");
      assistance.hidden = true;
      search.reset();
      players.replaceChildren();
      activeGrants.replaceChildren();
      clearPlayer();
      clubTotals.textContent = periodTotals.textContent = assistanceStatus.textContent = "";
      if (!user) return;
      try {
        await send("assistanceAccess", {});
        if (requestSession !== session) return;
        assistance.hidden = false;
        await runAssistance(updateAssistanceTotals);
      } catch {
        // Ordinary finance access does not imply access to payment assistance.
      }
    }

    async function runAssistance(work) {
      if (assistance.hidden || busy) return;
      const requestSession = session;
      busy = true;
      assistance.setAttribute("aria-busy", "true");
      assistanceStatus.textContent = "";
      const request = async (action, fields = {}) => {
        if (requestSession !== session) throw Error();
        const result = await send(action, fields);
        if (requestSession !== session) throw Error();
        return result;
      };
      try { await work(request); }
      catch (error) {
        if (requestSession === session) assistanceStatus.textContent = error.message || "Assistance request failed.";
      } finally {
        if (requestSession === session) {
          busy = false;
          assistance.removeAttribute("aria-busy");
        }
      }
    }

    function summarize(totals) {
      return `Remaining ${money(totals.balance)} · Received ${money(totals.received)} · Forgiven ${money(totals.forgiven)} · Eligible now ${money(totals.eligible)} · Held ${money(totals.held)}`;
    }

    async function updateAssistanceTotals(request) {
      const {totals, players, forgiven} = await request("assistanceTotals");
      clubTotals.textContent = "Clubwide protected entries. " + summarize(totals);
      periodTotals.textContent = `Forgiven this month ${money(forgiven.month)} · Forgiven this year ${money(forgiven.year)}`;
      activeGrants.replaceChildren(...players.map(player => {
        const item = playerListItem(player);
        item.append(` · ${money(player.balance)} remaining`);
        if (player.nextForgiveness) item.append(` · Next forgiveness date ${player.nextForgiveness}`);
        return item;
      }));
      if (!activeGrants.children.length) activeGrants.append(listItem("No active assistance grants."));
    }

    function listItem(text) {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }

    function playerListItem({id, name}) {
      const item = listItem("");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "td-action";
      button.textContent = [name, id].filter(Boolean).join(" · ");
      button.addEventListener("click", () => runAssistance(async request => {
        clearPlayer();
        showPlayer(await request("assistancePreview", {id}));
      }));
      item.append(button);
      return item;
    }

    function showPlayer(details) {
      player = details;
      const {id, name, granted, email, totals} = details;
      playerName.textContent = [name, id].filter(Boolean).join(" · ");
      document.querySelector("#assistance-grant-status").textContent = granted ? "Assistance is active." : "Assistance is inactive.";
      playerTotals.textContent = summarize(totals);
      grant.elements.email.value = email || "";
      grant.hidden = false;
      grant.querySelector("button").textContent = granted ? "Update verified email" : "Confirm assistance";
      end.hidden = !granted;
      link.hidden = !email || !details.entries.some(entry => entry.protected && entry.active && entry.balance > 0);
      entries.replaceChildren(...details.entries.map(entry => {
        const remaining = entry.balance == null ? "Remaining amount unknown" : `${money(entry.balance)} remaining`;
        const state = entry.pending || entry.review ? "Held for reconciliation"
          : entry.eligible ? "Eligible for forgiveness" : entry.eligibleOn ? `Eligible ${entry.eligibleOn}` : "";
        const item = listItem([
          entry.event, entry.date, remaining, `${money(entry.received)} received`, `${money(entry.forgiven)} forgiven`,
          entry.protected ? "Protected" : "", entry.active ? "" : "Inactive entry", state,
        ].filter(Boolean).join(" · "));
        if (entry.protected && entry.active && entry.balance > 0 && !entry.forgivenAt && !entry.pending && !entry.review) {
          const forgive = document.createElement("button");
          forgive.type = "button";
          forgive.className = "td-action";
          forgive.textContent = "Forgive now";
          forgive.setAttribute("aria-label", `Forgive remaining fee for ${entry.event} ${entry.date}`);
          forgive.addEventListener("click", () => {
            if (busy || !confirm(`Forgive ${money(entry.balance)} for ${name || id}, ${entry.event} ${entry.date}?`)) return;
            changeAssistance("assistanceForgive", {id, token: entry.token}, "Remaining fee forgiven.");
          });
          item.append(" ", forgive);
        }
        return item;
      }));
      if (!entries.children.length) entries.append(listItem("No unpaid or protected entries."));
      const byToken = new Map(details.entries.map(entry => [entry.token, entry]));
      history.replaceChildren(...details.history.map(item => {
        const entry = byToken.get(item.token);
        return listItem([
          item.at, actions[item.action] || item.action, item.actor, entry?.event, entry?.date,
          item.amount == null ? "" : money(item.amount),
        ].filter(Boolean).join(" · "));
      }));
      if (!history.children.length) history.append(listItem("No assistance history."));
      playerPanel.hidden = false;
      playerName.focus();
    }

    async function changeAssistance(action, fields, message) {
      await runAssistance(async request => {
        showPlayer(await request(action, fields));
        assistanceStatus.textContent = message;
        await updateAssistanceTotals(request);
      });
    }

    search.addEventListener("submit", event => {
      event.preventDefault();
      const q = search.elements.query.value.trim();
      if (!q) return;
      runAssistance(async request => {
        clearPlayer();
        players.replaceChildren();
        const result = await request("assistanceSearch", {q});
        const matches = result.players.map(playerListItem);
        players.replaceChildren(...matches);
        assistanceStatus.textContent = matches.length ? "Select a player to review their entries." : "No matching players.";
      });
    });
    grant.addEventListener("submit", event => {
      event.preventDefault();
      if (!player || busy) return;
      const {id, name, granted} = player;
      const email = grant.elements.email.value.trim();
      if (granted) {
        if (email === player.email) return;
        if (!confirm(`Change the verified email for ${name || id} (${id}) to ${email}?`)) return;
        changeAssistance("assistanceContact", {id, email}, "Verified email updated.");
      } else {
        if (!confirm(`Protect current unpaid entries and future registrations for ${name || id} (${id})?`)) return;
        changeAssistance("assistanceGrant", {id, email}, "Assistance confirmed.");
      }
    });
    end.addEventListener("click", () => {
      if (!player || busy || !confirm(`End assistance for future entries for ${player.name || player.id}? Existing protected entries stay covered.`)) return;
      changeAssistance("assistanceRemove", {id: player.id}, "Assistance ended for future entries.");
    });
    link.addEventListener("click", () => {
      if (!player || busy || !confirm(`Email a private contribution link to ${player.email}?`)) return;
      runAssistance(async request => {
        const result = await request("sendContributionLink", {id: player.id, expectedContact: player.email});
        assistanceStatus.textContent = result.message || "Private link sent.";
      });
    });
    if (FIREBASE) loadAuth().catch(() => {});

    form.addEventListener("submit", async event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(form));
      const button = form.querySelector("button");
      button.disabled = true;
      try {
        await send("financePost",{...fields,cents:Math.round(Number(fields.amount)*100),requestId});
        requestId = crypto.randomUUID();
        form.elements.amount.value = form.elements.purpose.value = "";
        status.textContent = "Transaction recorded.";
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    });
    document.querySelector("#import").addEventListener("click", async () => {
      try { const result = await send("financeHistory",{}); status.textContent = result.count + " historical entries synchronized."; }
      catch (error) { status.textContent = error.message; }
    });
    return;
  }
  const totals = document.querySelector("#totals");
  const cashChange = line => (line.gross || 0) - (line.fee || 0) - (line.spent || 0) + (line.transfer || 0);

  function showBalanceSheet(entries, names) {
    const today = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Denver", year:"numeric", month:"2-digit", day:"2-digit"}).format(new Date());
    const funds = new Map();
    let cash = 0, liabilities = 0, pending = 0;
    for (const entry of entries) {
      if (entry.date > today) continue;
      for (const line of entry.lines) {
        const fund = funds.get(line.fund) || {cash:0, owed:0};
        const change = cashChange(line), owed = line.owed || 0;
        fund.cash += change;
        fund.owed += owed;
        funds.set(line.fund, fund);
        cash += change;
        liabilities += owed;
        pending += line.pending || 0;
      }
    }
    if (!funds.size) {
      totals.textContent = "No financial records have been posted through " + today + ".";
      return;
    }
    const sheet = document.querySelector("#balance-sheet");
    sheet.caption.textContent = "Statement of financial position as of " + today;
    function group(title) {
      const body = sheet.createTBody();
      const heading = document.createElement("th");
      heading.scope = "rowgroup";
      heading.colSpan = 2;
      heading.textContent = title;
      body.insertRow().append(heading);
      return body;
    }
    function account(body, label, cents) {
      const row = body.insertRow();
      const heading = document.createElement("th");
      heading.scope = "row";
      heading.textContent = label;
      row.append(heading);
      row.insertCell().textContent = money(cents);
    }
    const assets = group("Assets");
    account(assets,"Cash and settled processor funds",cash);
    account(assets,"Total assets",cash);
    const debts = group("Liabilities");
    for (const [key,label] of Object.entries(names)) {
      const fund = funds.get(key);
      if (fund?.owed) account(debts,label + " payables",fund.owed);
    }
    account(debts,"Total liabilities",liabilities);
    const equity = group("Net assets by fund");
    for (const [key,label] of Object.entries(names)) {
      const fund = funds.get(key);
      if (fund) account(equity,label,fund.cash - fund.owed);
    }
    const netAssets = cash - liabilities;
    account(equity,"Total net assets",netAssets);
    account(sheet.createTFoot(),"Total liabilities and net assets",liabilities + netAssets);
    const note = document.querySelector("#statement-note");
    note.textContent = "Based on the public club ledger." + (pending ? " Payments awaiting fee confirmation are excluded (" + money(pending) + ")." : "");
    note.hidden = sheet.hidden = false;
    totals.textContent = "";
  }
  try {
    const response = await fetch(LIVE_DB + "/public/finance.json",{cache:"no-store"});
    if (!response.ok) throw Error();
    const entries = Object.values(await response.json() || {}).sort((a,b) => b.date.localeCompare(a.date));
    const names = {filing:"Form 1023-EZ",general:"General",marketing:"Marketing",equipment:"Boards and clocks",tournaments:"Tournament operations",reconciliation:"Pending fund allocation"};
    if (!view) {
      showBalanceSheet(entries, names);
      return;
    }
    const table = document.createElement("table");
    table.createCaption().textContent = "Recorded transactions in US dollars";
    const header = table.createTHead().insertRow();
    for (const label of ["Date","Purpose","Fund","Gross in","Processing fees","Paid out","Transfers","Net change","Change in amount owed"]) {
      const th = document.createElement("th"); th.scope = "col"; th.textContent = label; header.append(th);
    }

    const body = table.createTBody();
    let credited = 0, raised = 0, balance = 0, owed = 0;
    for (const entry of entries) for (const line of entry.lines) {
      if (view && line.fund !== view) continue;
      const net = cashChange(line);
      credited += Math.max(0,line.raised ?? line.donation ?? 0); raised += line.donation || 0; balance += net; owed += line.owed || 0;
      const row = body.insertRow();
      for (const value of [entry.date,line.pending ? entry.purpose + " (" + money(line.pending) + " paid)" : entry.purpose,names[line.fund],money(line.gross||0),money(line.fee||0),money(line.spent||0),money(line.transfer||0),money(net),money(line.owed||0)]) row.insertCell().textContent = value;
    }
    totals.textContent = body.rows.length ? `Net donations ${money(raised)}${view === "filing" ? " of $275.00" : ""}. Cash balance ${money(balance)}. Owed ${money(owed)}.` : "No transactions recorded yet.";
    if (view === "filing" && credited >= 27500) {
      document.querySelector('a.button').hidden = true;
      totals.textContent += " Fundraising complete.";
    }
    if (body.rows.length) document.querySelector("#journal").append(table);
  } catch { totals.textContent = "Financial records could not be loaded. Please refresh to try again."; }
})();
