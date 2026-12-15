/* Guest payments use a separate reference minted by the registration service. */
const ClubPayments = (() => {
  function stripeURL(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.hostname === "buy.stripe.com" && !url.username && !url.password && !url.port ? url : null;
    } catch { return null; }
  }
  function verifiedLink(result, config) {
    if (!result?.ok) throw new Error(result?.error || "Payment is unavailable. Please ask the tournament director.");
    const url = stripeURL(result.url);
    const configured = stripeURL(config.entry?.url);
    if (!config.enabled || !url || !configured || url.pathname !== configured.pathname
        || !/^[a-zA-Z0-9_-]{16,200}$/.test(url.searchParams.get("client_reference_id") || "")
        || result.amount !== 1750 || result.currency !== "usd" || result.livemode !== config.livemode) {
      throw new Error("Payment configuration could not be verified. Please ask the tournament director.");
    }
    return url.href;
  }
  function verifiedCheckout(result, config, amount, count) {
    if (!result?.ok) throw new Error(result?.error || "Checkout is unavailable.");
    let url;
    try { url = new URL(result.checkoutUrl); } catch { throw new Error("Checkout could not be verified."); }
    if (!config.enabled || !config.dynamicCheckout?.enabled || url.protocol !== "https:" || url.hostname !== "checkout.stripe.com"
        || url.username || url.password || url.port || result.amount !== amount || result.count !== count
        || result.currency !== "usd" || result.livemode !== config.livemode) throw new Error("Balances changed or checkout could not be verified. Reload balances and try again.");
    return url.href;
  }
  function requestedPlayerId(search) {
    const params = new URLSearchParams(search);
    const value = params.get("id") ?? params.get("uscfid");
    return /^\d{8}$/.test(value || "") ? value : null;
  }
  function requestFor(event, player) {
    const [name, date] = event.key.split("/");
    return new URLSearchParams({ action: "paymentLink", event: name,
      date: player.for === "Whole month" ? date.slice(0, 7) : date, id: player.id });
  }
  function partialAmount(value, balance) {
    const match = /^(\d+)(?:\.(\d{0,2}))?$|^\.(\d{1,2})$/.exec(value.trim());
    if (!match) return { error: "Enter a dollar amount with up to two decimal places." };
    const cents = Number(match[1] || 0) * 100 + Number((match[2] || match[3] || "").padEnd(2, "0"));
    if (cents < 50) return { error: "Pay at least $0.50." };
    if (!Number.isSafeInteger(cents) || cents > balance) return { error: "Enter an amount no greater than the current balance." };
    if (cents < balance && balance - cents < 50) return { error: "Leave at least $0.50 or pay the full balance." };
    return { cents };
  }
  return { stripeURL, verifiedLink, verifiedCheckout, requestedPlayerId, requestFor, partialAmount };
})();
if (typeof module !== "undefined") module.exports = ClubPayments;

if (typeof document !== "undefined") (async () => {
  const status = document.querySelector("#pay-status");
  const privateCode = new URLSearchParams((location.hash || "").slice(1)).get("private");
  if (privateCode) history.replaceState(null, "", location.pathname);
  let contributionSession;
  const form = document.querySelector("#pay-form");
  const id = document.querySelector("#pay-id");
  const requestedId = ClubPayments.requestedPlayerId(location.search);
  const returned = document.querySelector("#pay-returned");
  const returnParams = new URLSearchParams(location.search);
  const reference = returnParams.get("checkout");
  const balances = document.querySelector("#pay-balances");
  const playerList = document.querySelector("#pay-players");
  const summary = document.querySelector("#pay-summary");
  const checkout = document.querySelector("#pay-checkout");
  const inputs = [...document.querySelectorAll("[data-fund]")];
  const overflow = document.querySelector("#overflow");
  const gifts = () => inputs.filter(i => !i.disabled && i.valueAsNumber > 0).map(i => ({
    fund:i.dataset.fund, amount:Math.round(i.valueAsNumber * 100),
    ...(i.dataset.fund === "filing" ? {overflow:overflow.checked} : {})
  }));
  const giftTotal = () => gifts().reduce((n,g) => n + g.amount, 0);
  for (const input of [...inputs,overflow]) input.addEventListener("input", () => { resetCheckout(); updateTotal(); });
  const fundChoices = [...document.querySelectorAll("[data-select-fund]")];
  function showFund(choice) {
    const panel = document.getElementById(choice.getAttribute("aria-controls"));
    const amount = panel.querySelector("[data-fund]");
    panel.hidden = amount.disabled = !choice.checked;
    if (!choice.checked) {
      amount.value = "";
      if (amount.dataset.fund === "filing") overflow.checked = false;
    }
    document.querySelector("#gift-fees").hidden = !fundChoices.some(box => box.checked);
  }
  for (const choice of fundChoices) {
    choice.checked = choice.dataset.selectFund === returnParams.get("fund");
    showFund(choice);
    choice.addEventListener("change", () => { showFund(choice); resetCheckout(); updateTotal(); });
  }
  inputs.find(i => !i.disabled)?.focus();
  const selectedTotal = document.querySelector("#pay-selected-total");
  const review = document.querySelector("#pay-review");
  const saved = newSavedBox();
  const remember = newRemember("pay-remember");
  form.prepend(saved);
  form.append(remember);
  let config = { enabled: false };
  let revision = 0;
  let checkoutPending = false;
  let checkoutRequestId = crypto.randomUUID();
  let defaultSelected = !inputs.some(i => i.dataset.fund === returnParams.get("fund"));
  if (!defaultSelected) document.querySelector("#selection-hint").textContent = "Select any entry fees to add to your donation.";
  const people = new Map();
  const selected = new Set();
  const partials = new Map();
  const returnEntries = new Map();
  let returnState;
  let returnLivemode;
  const requests = new Map();
  let searchSequence = 0;
  let searchTimer;
  let activePlayer = -1;
  let refreshTimer;
  const money = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
  const entryKey = (playerId, entry) => JSON.stringify([playerId, entry.event, entry.date]);
  const paymentState = (playerId, entry) => returnEntries.get(entryKey(playerId, entry))?.status;
  const eligible = (entry, playerId) => Number.isSafeInteger(entry.balanceCents) && entry.balanceCents > 0
    && !entry.review && !entry.pending && !entry.testPending && !["pending", "review"].includes(paymentState(playerId, entry));
  const resetCheckout = () => {
    revision++;
    checkoutRequestId = crypto.randomUUID();
    checkout.hidden = true;
    checkout.removeAttribute("href");
    summary.textContent = "";
  };
  async function readPublishedBalances(fields) {
    if (!LIVE_DB || fields.action !== "paymentBalances") return null;
    const ids = fields.ids ? [...new Set(fields.ids.split(","))] : [fields.id];
    if (ids.length > 50 || ids.some(id => !/^\d{8}$/.test(id))) return null;
    try {
      const signal = AbortSignal.timeout(1200);
      const balances = await Promise.all(ids.map(async id => {
        const response = await fetch(`${LIVE_DB}/paymentBalances/p${id}.json`, { cache: "no-store", signal });
        if (!response.ok) throw Error("Published balance unavailable");
        const record = await response.json();
        if (typeof record !== "string") throw Error("Published balance missing");
        const { revision, ...data } = JSON.parse(record);
        if (typeof revision !== "string" || data.ok !== true || data.id !== id || !Array.isArray(data.entries)) {
          throw Error("Published balance could not be verified");
        }
        if (!config.enabled || config.livemode !== false) {
          data.entries = data.entries.map(entry => ({ ...entry, testPending: false }));
        }
        return { revision, data };
      }));
      if (balances.some(balance => balance.revision !== balances[0].revision)) return null;
      return fields.ids ? { ok: true, balances: balances.map(balance => balance.data) } : balances[0].data;
    } catch {
      return null;
    }
  }
  const post = async (fields, quiet = false, authoritative = false) => networkActivity(quiet || fields.action === "paymentPlayers" ? null
    : fields.action === "createPaymentCheckout" ? "Opening Stripe checkout"
    : "Loading entry balances", async () => {
    const published = authoritative ? null : await readPublishedBalances(fields);
    if (published) return published;
    const response = await fetch(ENDPOINT, { method: "POST", body: new URLSearchParams(fields) });
    if (!response.ok) throw new Error("The payment service could not be reached. Please try again.");
    const data = await response.json();
    if (!data.ok) throw Object.assign(new Error(data.error || "The request could not be completed. Please ask the tournament director."), { code: data.code });
    return data;
  });
  function setActivePlayer(index) {
    const options = [...playerList.querySelectorAll("[role=option]")];
    activePlayer = Math.max(-1, Math.min(index, options.length - 1));
    options.forEach((option, i) => option.setAttribute("aria-selected", String(i === activePlayer)));
    if (activePlayer >= 0) {
      id.setAttribute("aria-activedescendant", options[activePlayer].id);
      options[activePlayer].scrollIntoView({ block: "nearest" });
    } else id.removeAttribute("aria-activedescendant");
  }
  function closePlayerSearch() {
    clearTimeout(searchTimer);
    searchSequence++;
    playerList.hidden = true;
    id.setAttribute("aria-expanded", "false");
    setActivePlayer(-1);
  }
  function showPlayerMatches(players, empty) {
    playerList.replaceChildren(...players.map((player, index) => {
      const option = document.createElement("li");
      option.id = `pay-player-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.textContent = `${player.name} (${player.id})`;
      option.player = player;
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        loadBalances(player.id, remember.querySelector("input").checked);
      });
      return option;
    }));
    if (!players.length) playerList.append(Object.assign(document.createElement("li"), { className: "td-none", textContent: empty }));
    playerList.hidden = false;
    id.setAttribute("aria-expanded", "true");
    setActivePlayer(-1);
  }
  async function searchPlayers() {
    clearTimeout(searchTimer);
    const q = id.value.trim(), version = ++searchSequence;
    if (q.length < 2) { closePlayerSearch(); status.textContent = "Type at least two characters to search club records."; return; }
    if (q.length > 80 || /^\d{9,}$/.test(q)) { closePlayerSearch(); status.textContent = "Enter a name or an eight-digit US Chess ID."; return; }
    status.textContent = "Searching club records...";
    try {
      const data = await post({ action: "paymentPlayers", q });
      if (version !== searchSequence) return;
      if (!Array.isArray(data.players) || data.players.length > 12 || data.players.some((p) => !/^\d{8}$/.test(p.id || "") || typeof p.name !== "string")) throw new Error("Player search is unavailable. Enter a full US Chess ID to show balances.");
      showPlayerMatches(data.players, "No matching players in club registration records.");
      status.textContent = data.players.length ? "Choose a player to show their balances." : "No matching players in club registration records. You can enter a full eight-digit ID.";
    } catch (error) {
      if (version === searchSequence) { closePlayerSearch(); status.textContent = "Player search is unavailable. Enter a full US Chess ID to show balances."; }
    }
  }
  function selectedEntries() {
    return [...people.values()].flatMap(person => person.entries.flatMap(entry => {
      const key = entryKey(person.id, entry);
      if (!selected.has(key) || !eligible(entry, person.id)) return [];
      const partial = partials.get(key);
      return [{ ...entry, id: person.id, ...(partial ? ClubPayments.partialAmount(partial.value, entry.balanceCents) : { cents: entry.balanceCents }),
        ...(partial ? { expectedBalanceCents: entry.balanceCents } : {}) }];
    }));
  }
  function updateTotal() {
    const entries = selectedEntries(), invalid = entries.some(entry => entry.error);
    const amount = entries.reduce((total, entry) => total + (entry.cents || 0), giftTotal());
    selectedTotal.textContent = invalid ? "Check the highlighted payment amounts."
      : giftTotal() ? `Checkout total: ${money(amount)} including ${money(giftTotal())} in designated gifts before fees.` : `${entries.length} selected ${entries.length === 1 ? "entry" : "entries"}: ${money(amount)}.`;
    const available = config.enabled && config.dynamicCheckout?.enabled;
    review.disabled = checkoutPending || !available || invalid || !amount || inputs.some(i => !i.disabled && !i.validity.valid);
    review.setAttribute("aria-busy", String(checkoutPending));
    review.textContent = checkoutPending ? "Opening secure checkout..." : invalid ? "Check payment amounts" : amount
      ? `${config.livemode ? "Pay" : "Test pay"} ${money(amount)} on Stripe` : "Select entries to pay";
    const allEntries = [...people.values()].flatMap(person => person.entries.map(entry => ({
      ...entry, payable: eligible(entry, person.id), returnStatus: paymentState(person.id, entry),
    })));
    document.querySelector("#pay-cart-status").textContent = !available
      ? "Online checkout is unavailable. You can still view balances; please arrange payment with the tournament director."
      : giftTotal() ? "" : !people.size ? "Find a player above to load unpaid entries."
      : entries.length ? ""
      : allEntries.some(entry => entry.payable) ? "Select at least one entry to pay."
      : allEntries.some(entry => entry.pending || entry.testPending || entry.returnStatus === "pending") ? "Payment pending verification. Do not pay again; contact the tournament director if it remains pending."
      : allEntries.some(entry => entry.review || entry.returnStatus === "review") ? "Ask the tournament director to review these entries."
      : allEntries.some(entry => entry.balanceCents === null) ? "Fees are not set yet. Ask the tournament director."
      : "Nothing to pay for these players.";
  }
  review.addEventListener("click", async () => {
    const entries = selectedEntries(), donations = gifts();
    if (review.disabled || entries.some(entry => entry.error)) return;
    const amount = entries.reduce((n, entry) => n + entry.cents, donations.reduce((n, gift) => n + gift.amount, 0));
    checkout.hidden = true;
    checkout.removeAttribute("href");
    const version = revision;
    checkoutPending = true;
    updateTotal();
    summary.textContent = `Preparing secure ${config.livemode ? "payment" : "test checkout"} for ${money(amount)}...`;
    status.textContent = "Checking the selected entry balance…";
    try {
      const lines = entries.map(({ id, event, date, cents, expectedBalanceCents }) => ({
        id, event, date, ...(expectedBalanceCents === undefined ? {} : { amountCents: cents, expectedBalanceCents }),
      }));
      const result = await post({ action: "createPaymentCheckout", requestId: checkoutRequestId,
        ...(contributionSession ? { contributionSession } : {}),
        ...(donations.length ? {donations:JSON.stringify(donations)} : {}), entries: JSON.stringify(lines) });
      if (version !== revision) return;
      const url = ClubPayments.verifiedCheckout(result, config, amount, entries.length + donations.length);
      summary.textContent = `Opening ${config.livemode ? "secure" : "test"} checkout for ${money(amount)}.`;
      checkout.href = url;
      checkout.textContent = `Open ${config.livemode ? "secure" : "test"} Stripe checkout: ${money(amount)}`;
      checkout.hidden = false;
      status.textContent = "Opening Stripe checkout. If it does not open, use the checkout link below. Enter your own receipt email on Stripe.";
      checkout.click();
    } catch (error) {
      if (version === revision) {
        if (error.code === "stale_balance") {
          for (const entry of entries) {
            const key = entryKey(entry.id, entry);
            selected.delete(key);
            partials.delete(key);
          }
          resetCheckout();
          if (privateCode) people.clear();
          else await loadBalanceBatch([...new Set(entries.map(entry => entry.id))], false, status, true);
          renderBalances();
        }
        status.textContent = privateCode && !people.size ? "Your balance changed. Please request a new private link." : error.message;
        summary.textContent = error.message;
        summary.scrollIntoView({ block: "center" });
        summary.focus({ preventScroll: true });
      }
    } finally { checkoutPending = false; updateTotal(); }
  });
  function showSavedPlayers() {
    showSavedIn(saved, (player) => loadBalances(player.id, false), (player) => {
      requests.set(player.id, Symbol());
      people.delete(player.id);
      for (const key of selected) if (JSON.parse(key)[0] === player.id) selected.delete(key);
      for (const key of partials.keys()) if (JSON.parse(key)[0] === player.id) partials.delete(key);
      resetCheckout();
      if (id.value.trim() === player.id) id.value = "";
      status.textContent = `${playerName(player)} is no longer saved on this device or included in this payment.`;
      showSavedPlayers();
      renderBalances();
    }, id);
  }
  function partialControl(entry, key, labelText) {
    const box = Object.assign(document.createElement("div"), { className: "pay-part", hidden: !selected.has(key) });
    const toggle = Object.assign(document.createElement("button"), { type: "button", className: "td-action" });
    const field = document.createElement("div");
    const label = Object.assign(document.createElement("label"), { textContent: "Amount in dollars" });
    const amount = Object.assign(document.createElement("input"), { type: "text", inputMode: "decimal", maxLength: 16, autocomplete: "off" });
    amount.style.width = "100%";
    amount.style.height = "auto";
    amount.setAttribute("aria-label", `Amount in dollars for ${labelText}`);
    const details = Object.assign(document.createElement("p"), { id: `pay-part-details-${crypto.randomUUID()}` });
    details.setAttribute("role", "status");
    amount.setAttribute("aria-describedby", details.id);
    label.append(amount);
    field.append(label, details);
    box.append(toggle, field);
    function update() {
      const partial = partials.get(key);
      field.hidden = !partial;
      toggle.textContent = partial ? "Pay full balance" : "Pay part";
      toggle.setAttribute("aria-label", `${toggle.textContent} for ${labelText}`);
      if (!partial) return;
      const { cents, error } = ClubPayments.partialAmount(partial.value, entry.balanceCents);
      amount.setAttribute("aria-invalid", String(Boolean(error)));
      details.textContent = error || `Pay now ${money(cents)}. Remaining after payment ${money(entry.balanceCents - cents)}.`;
    }
    amount.value = partials.get(key)?.value || "";
    amount.addEventListener("input", () => {
      partials.get(key).value = amount.value;
      resetCheckout();
      update();
      updateTotal();
    });
    toggle.addEventListener("click", () => {
      if (partials.has(key)) partials.delete(key);
      else {
        amount.value = (entry.balanceCents / 100).toFixed(2);
        partials.set(key, { value: amount.value });
      }
      resetCheckout();
      update();
      updateTotal();
      if (!field.hidden) { amount.focus(); amount.select(); }
    });
    update();
    return box;
  }
  function renderBalances() {
    document.querySelector("#pay-part-hint").hidden = !config.enabled || !config.dynamicCheckout?.enabled
      || (!contributionSession && config.dynamicCheckout.partialPayments !== true);
    balances.replaceChildren();
    for (const data of people.values()) {
      const group = document.createElement("section");
      group.dataset.player = data.id;
      if (data.id === requestedId) group.setAttribute("aria-label", "Player from payment link");
      group.append(Object.assign(document.createElement("h3"), { textContent: `${data.id === requestedId ? "Player from your payment link: " : ""}${data.name || data.id} (${data.id})` }));
      const visible = data.entries.filter(entry => entry.balanceCents !== 0 || ["pending", "review"].includes(paymentState(data.id, entry)));
      if (!visible.length) group.append(Object.assign(document.createElement("p"), { textContent: "No unpaid entries for this player." }));
      if (visible.length) {
        const table = Object.assign(document.createElement("table"), { className: "pay-entries" });
        table.append(Object.assign(document.createElement("caption"), { className: "visually-hidden", textContent: `Unpaid entries for ${data.name || data.id}` }));
        const header = table.createTHead().insertRow();
        for (const text of ["Pay", "Event", "Date", "Balance"]) {
          const th = Object.assign(document.createElement("th"), { textContent: text });
          th.scope = "col";
          header.append(th);
        }
        const body = table.createTBody();
        for (const entry of visible) {
          const row = body.insertRow();
          row.className = "pay-entry";
          const selection = row.insertCell();
          const event = document.createElement("th");
          event.scope = "row";
          event.textContent = entry.name;
          const returnStatus = paymentState(data.id, entry);
          if (entry.pending || entry.testPending || returnStatus === "pending") event.append(Object.assign(document.createElement("small"), { textContent: entry.testPending ? "Test payment pending verification" : "Payment pending verification" }));
          if (entry.review || returnStatus === "review") event.append(Object.assign(document.createElement("small"), { textContent: "Needs review" }));
          if (eligible(entry, data.id)) {
            const key = entryKey(data.id, entry), label = `${entry.name}, ${entry.date}, for ${data.name || data.id}`;
            const checkbox = Object.assign(document.createElement("input"), { type: "checkbox", checked: selected.has(key) });
            checkbox.dataset.entry = key;
            checkbox.setAttribute("aria-label", `Pay ${label}`);
            let part;
            const checkoutConfig = config.dynamicCheckout;
            if (config.enabled && checkoutConfig?.enabled && entry.balanceCents >= 100
                && (contributionSession || (checkoutConfig.partialPayments === true
                && (!checkoutConfig.partialPaymentEvent || checkoutConfig.partialPaymentEvent === entry.event)))) {
              part = partialControl(entry, key, label);
              event.append(part);
            }
            checkbox.addEventListener("change", () => {
              if (checkbox.checked) selected.add(key); else selected.delete(key);
              if (part) part.hidden = !checkbox.checked;
              resetCheckout();
              updateTotal();
            });
            selection.append(checkbox);
          }
          row.append(event);
          row.insertCell().textContent = entry.date;
          row.insertCell().textContent = entry.balanceCents === null ? "Not set" : money(entry.balanceCents);
        }
        group.append(table);
      }
      balances.append(group);
    }
    updateTotal();
    schedulePendingRefresh();
  }
  function schedulePendingRefresh() {
    if (privateCode) return;
    clearTimeout(refreshTimer);
    const pending = [...people.values()].filter(person => person.entries.some(entry =>
      entry.balanceCents !== 0 && (entry.pending || entry.testPending)));
    const verifyReturn = returnState === "pending" || [...returnEntries.values()].some(entry => entry.status === "pending");
    if (!pending.length && !verifyReturn) return;
    refreshTimer = setTimeout(async () => {
      if (!document.hidden && !checkoutPending) {
        if (verifyReturn) {
          try {
            const ids = await checkReturn();
            if (ids.length) await loadBalanceBatch(ids, true, returned, true);
            renderBalances();
            showReturn();
          } catch { /* A later refresh will retry verification. */ }
        } else await loadBalanceBatch(pending.map(person => person.id), true);
      }
      schedulePendingRefresh();
    }, 30000);
  }
  function applyBalances(data, playerId) {
    if (data?.id !== playerId || data.currency !== "usd" || !Array.isArray(data.entries)
        || !Number.isSafeInteger(data.totalCents) || !Number.isSafeInteger(data.unknownCount)) {
      throw new Error("Balances could not be verified. Please ask the tournament director.");
    }
    const previous = people.get(playerId);
    if (JSON.stringify(data) === JSON.stringify(previous)) return false;
    const previousEntries = new Map(previous?.entries.map(entry => [entryKey(playerId, entry), entry]));
    for (const [key] of previousEntries) {
      const current = data.entries.find(entry => entryKey(playerId, entry) === key);
      if (partials.has(key) && (!current || current.balanceCents !== previousEntries.get(key).balanceCents || !eligible(current, playerId))) {
        partials.delete(key);
        if (selected.delete(key)) {
          document.querySelector("#pay-balance-change").textContent = "An entry balance changed. Review the updated balance and select the entry again to pay.";
        }
      }
      if (!current) selected.delete(key);
    }
    for (const entry of data.entries) {
      const key = entryKey(playerId, entry);
      if (!eligible(entry, playerId)) selected.delete(key);
      else if (!previousEntries.has(key) && defaultSelected && !returnEntries.has(key)) selected.add(key);
    }
    people.set(playerId, data);
    return true;
  }
  async function loadBalanceBatch(ids, quiet = false, errorStatus = returned, authoritative = false) {
    if (!quiet) for (const id of ids) requests.set(id, Symbol());
    const tokens = ids.map(id => requests.get(id));
    let changed = false;
    try {
      const result = await post({ action: "paymentBalances", ids: ids.join(",") }, quiet, authoritative);
      if (quiet && checkoutPending) return false;
      if (!Array.isArray(result.balances) || result.balances.length !== ids.length) throw new Error("Balances could not be verified.");
      ids.forEach((id, index) => {
        if (requests.get(id) === tokens[index]) changed = applyBalances(result.balances[index], id) || changed;
      });
      return true;
    } catch (error) {
      if (!quiet && ids.some((id, index) => requests.get(id) === tokens[index])) errorStatus.textContent = error.message;
      return false;
    } finally {
      if (changed) { resetCheckout(); renderBalances(); }
    }
  }
  async function startTdPayments() {
    let panel;
    let session;

    async function open(getCredentials) {
      const current = Symbol();
      session = current;
      panel?.remove();
      if (!getCredentials) return;
      const ask = async (operation, fields = {}) => {
        if (session !== current) return { login: true };
        const credentials = await getCredentials();
        if (!credentials || session !== current) return { login: true };
        return postRegistration(new URLSearchParams({
          action: "tdPlayerPayments", operation, id: requestedId, ...fields, ...credentials,
        }), null);
      };
      const data = await ask("list");
      if (!data.ok || !data.name || session !== current) return;

      const box = document.createElement("section");
      box.setAttribute("aria-labelledby", "pay-td-heading");
      const title = Object.assign(document.createElement("h3"), { id: "pay-td-heading", textContent: `TD payments for ${data.name}` });
      const feedback = document.createElement("p");
      feedback.setAttribute("role", "status");
      feedback.tabIndex = -1;
      const list = document.createElement("ul");
      const method = document.createElement("select");
      method.id = "pay-td-method";
      method.add(new Option("Cash", "cash"));
      method.add(new Option("Check", "check"));
      const label = Object.assign(document.createElement("label"), { htmlFor: method.id, textContent: "Payment method" });
      const tools = Object.assign(document.createElement("div"), { className: "field-row" });
      let giftDraft;
      const button = (text, handle, entry = "") => {
        const control = Object.assign(document.createElement("button"), { type: "button", className: "td-action", textContent: text });
        if (entry) control.setAttribute("aria-label", `${text} for ${entry}`);
        control.addEventListener("click", handle);
        return control;
      };
      const mutate = async (operation, fields) => {
        for (const input of box.querySelectorAll("button, select")) input.disabled = true;
        feedback.textContent = "Saving…";
        let savedMessage = "";
        try {
          const result = await ask(operation, fields);
          if (session !== current) return;
          if (result.login) { box.remove(); return; }
          if (!result.ok) {
            feedback.textContent = result.error || "Could not save the change.";
          } else {
            if (operation === "donate") giftDraft = null;
            feedback.textContent = savedMessage = result.message;
            if (operation !== "donate") {
              resetCheckout();
              if (!await loadBalanceBatch([requestedId], true)) feedback.textContent += " Reload the page to see the updated balance.";
            }
          }
          if (operation !== "donate") {
            const latest = await ask("list");
            if (latest.login) { box.remove(); return; }
            if (latest.ok) showEntries(latest.entries);
            else feedback.textContent += " Reload the page to refresh the TD balances.";
          }
        } catch {
          feedback.textContent = savedMessage ? `${savedMessage} Reload the page to refresh the TD balances.`
            : operation === "donate" ? "Could not confirm the donation. Retry with the same amount, method and note."
              : "Could not confirm the change. Reload the page to check the balance.";
        } finally {
          for (const input of box.querySelectorAll("button, select")) input.disabled = false;
          if (box.isConnected && (document.activeElement === document.body || box.contains(document.activeElement))) feedback.focus();
        }
      };
      const donation = button("Record donation", () => {
        const by = method.value;
        const amount = prompt(`Amount ${data.name} donated by ${by}`, "")?.trim();
        if (!amount) return;
        const note = prompt("Donation note (optional)", "");
        if (note === null) return;
        const key = JSON.stringify([amount, by, note]);
        if (giftDraft?.key !== key) giftDraft = { key, id: crypto.randomUUID() };
        mutate("donate", { amount, by, note, requestId: giftDraft.id });
      });
      tools.append(label, method, donation);
      const empty = Object.assign(document.createElement("p"), { textContent: "No balances or discounts to manage." });
      function showEntries(entries) {
        list.replaceChildren();
        list.hidden = entries.length === 0;
        empty.hidden = entries.length > 0;
        for (const entry of entries) {
          const forEntry = `${entry.name}, ${entry.date}`;
          const details = Object.assign(document.createElement("li"), { textContent: `${forEntry} · ${entry.balanceCents === null
            ? "Fee needs review" : `${money(entry.balanceCents)} due`}${entry.discountCents ? ` · ${money(entry.discountCents)} discount` : ""}` });
          list.append(details);
          if (entry.pending) {
            details.append(" · Online payment pending verification");
            continue;
          }
          const fields = { token: entry.token, event: entry.event, date: entry.date };
          const actions = Object.assign(document.createElement("div"), { className: "field-row" });
          if (entry.balanceCents > 0) actions.append(button("Mark paid", () => {
            const by = method.value;
            if (confirm(`Record ${money(entry.balanceCents)} paid by ${by} for ${data.name}'s ${forEntry} entry?`)) {
              mutate("settle", { ...fields, by, expected: entry.balanceCents });
            }
          }, forEntry));
          actions.append(button("Discount", () => {
            const suggested = entry.discountCents || entry.balanceCents;
            const amount = prompt(`Discount for ${forEntry} in dollars (0 removes it)`, suggested == null ? "" : (suggested / 100).toFixed(2))?.trim();
            if (!amount) return;
            const note = Number(amount) ? prompt("Reason for the discount (optional)", "") : "";
            if (note !== null) mutate("discount", { ...fields, amount, note, expected: entry.discountCents });
          }, forEntry));
          details.append(actions);
        }
      }
      showEntries(data.entries);
      box.append(title, tools, feedback, empty, list);
      panel = box;
      balances.after(box);
    }

    if (FIREBASE) {
      const sdk = "https://www.gstatic.com/firebasejs/12.19.0";
      const [app, authSdk] = await Promise.all([import(`${sdk}/firebase-app.js`), import(`${sdk}/firebase-auth.js`)]);
      const auth = authSdk.getAuth(app.initializeApp(FIREBASE));
      authSdk.onAuthStateChanged(auth, user => {
        open(user && (async () => auth.currentUser === user ? { idToken: await user.getIdToken() } : null)).catch(() => {});
      });
    } else {
      await open(() => {
        const password = sessionStorage.getItem("tdPassword");
        return password ? { password, device: localStorage.getItem("lccc-td-device") || "" } : null;
      });
    }
  }
  function followPaymentChanges() {
    if (!LIVE_DB || typeof listenLive !== "function") return;
    let stamp, timer, refreshing = false, changed = false, retries = 0;
    const refresh = async () => {
      if (!changed || document.hidden || refreshing) return;
      if (checkoutPending) { timer = setTimeout(refresh, 250); return; }
      changed = false;
      refreshing = true;
      let succeeded = true;
      try {
        const ids = [...people.keys()];
        for (let start = 0; start < ids.length; start += 50) {
          succeeded = await loadBalanceBatch(ids.slice(start, start + 50), true) && succeeded;
        }
      } finally {
        refreshing = false;
        if (changed) timer = setTimeout(refresh, 250);
        else if (!succeeded && retries++ < 2) {
          changed = true;
          timer = setTimeout(refresh, 2000);
        }
      }
    };
    listenLive("/changes/paymentBalances", value => {
      if (typeof value !== "string" || value === stamp) return;
      stamp = value;
      retries = 0;
      changed = true;
      clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    }, () => { stamp = undefined; });
    document.addEventListener("visibilitychange", refresh);
  }
  async function loadBalances(playerId, keep) {
    closePlayerSearch();
    resetCheckout();
    id.value = playerId;
    const token = Symbol();
    requests.set(playerId, token);
    status.textContent = "Loading balances for all registered events…";
    try {
      const data = await post({ action: "paymentBalances", id: playerId });
      if (requests.get(playerId) !== token) return;
      applyBalances(data, playerId);
      if (keep) {
        const known = savedPlayers().find((player) => player.id === playerId);
        storePlayers([{ last: "", email: "", ...known, id: playerId, name: data.name || known?.name || playerId },
          ...savedPlayers().filter((player) => player.id !== playerId)]);
        showSavedPlayers();
      }
      resetCheckout();
      renderBalances();
      status.textContent = "";
    } catch (error) {
      if (requests.get(playerId) === token) status.textContent = error.message;
    }
  }
  for (const [selector, checked] of [["#pay-select-all", true], ["#pay-deselect-all", false]]) {
    document.querySelector(selector).addEventListener("click", () => {
      defaultSelected = checked;
      for (const person of people.values()) for (const entry of person.entries) {
        const key = entryKey(person.id, entry);
        if (checked && eligible(entry, person.id)) selected.add(key); else selected.delete(key);
      }
      resetCheckout();
      renderBalances();
    });
  }
  id.addEventListener("input", () => {
    resetCheckout();
    closePlayerSearch();
    if (id.value.trim().length < 2) { status.textContent = "Type at least two characters to search club records."; return; }
    searchTimer = setTimeout(searchPlayers, 250);
  });
  id.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { closePlayerSearch(); return; }
    if (playerList.hidden) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActivePlayer(activePlayer + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActivePlayer(activePlayer - 1); }
    else if (event.key === "Enter" && activePlayer >= 0) {
      event.preventDefault();
      loadBalances(playerList.querySelectorAll("[role=option]")[activePlayer].player.id, remember.querySelector("input").checked);
    }
  });
  id.addEventListener("blur", closePlayerSearch);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const playerId = id.value.trim();
    if (/^\d{8}$/.test(playerId)) loadBalances(playerId, remember.querySelector("input").checked);
    else searchPlayers();
  });
  async function checkReturn() {
    const result = await post({ action: "returnPaymentCheckout", reference }, true);
    const states = ["pending", "posted", "review"];
    if (!Array.isArray(result.ids) || result.ids.length > 50 || result.ids.some(id => !/^\d{8}$/.test(id))
        || (result.status !== undefined && (!states.includes(result.status) || !Array.isArray(result.entries)
          || result.entries.some(entry => !result.ids.includes(entry.id) || typeof entry.event !== "string" || typeof entry.date !== "string"
            || !Number.isSafeInteger(entry.amountCents) || entry.amountCents < 1 || !states.includes(entry.status)
            || (entry.status === "posted" && (!Number.isSafeInteger(entry.balanceCents) || entry.balanceCents < 0)))))) {
      throw new Error("Checkout entries could not be verified. Refresh the page to try again.");
    }
    returnEntries.clear();
    for (const entry of result.entries || []) {
      const key = entryKey(entry.id, entry);
      returnEntries.set(key, entry);
      partials.delete(key);
      selected.delete(key);
    }
    returnState = result.status;
    returnLivemode = result.livemode;
    return [...new Set(result.ids)];
  }
  function showReturn() {
    if (!returnState) return;
    const messages = {
      pending: "Payment pending verification. Wait for confirmation before paying again.",
      posted: returnLivemode === false ? "Test payment verified. Entry balances are unchanged." : "Payment confirmed.",
      review: "Payment needs review. Contact the tournament director before paying again.",
    };
    returned.textContent = messages[returnState];
    if (returnLivemode === false) return;
    for (const entry of returnEntries.values()) {
      if (entry.status !== "posted") continue;
      const person = people.get(entry.id);
      const current = person?.entries.find(row => row.event === entry.event && row.date === entry.date);
      const balance = entry.balanceCents;
      returned.append(` ${person?.name || entry.id}, ${current?.name || entry.event} (${entry.date}): ${money(entry.amountCents)} posted. ${balance === 0 ? "Paid in full." : `${money(balance)} remaining.`}`);
    }
  }
  if (returnParams.has("returned")) returned.hidden = false;
  try {
    const response = await fetch("/stripe-payment-links.json", { cache: "no-store" });
    if (!response.ok) throw new Error();
    config = await response.json();
    if (config.enabled && !config.livemode) document.querySelector("#pay-test").hidden = false;
  } catch { config = { enabled: false }; }
  if (privateCode) {
    defaultSelected = false;
    document.querySelector("#entry-heading").textContent = "Your entries";
    document.querySelector("#selection-hint").textContent = "Your participation is confirmed. You’re welcome to contribute what you can.";
    const open = Object.assign(document.createElement("button"), { type: "button", className: "button", textContent: "View my entries" });
    status.replaceChildren(open);
    open.addEventListener("click", async () => {
      open.disabled = true;
      try {
        const { session, ...data } = await post({ action: "openContribution", code: privateCode });
        contributionSession = session;
        applyBalances(data, data.id);
        renderBalances();
        status.textContent = "This private view closes in 15 minutes.";
        const close = Object.assign(document.createElement("button"), { type: "button", className: "td-action", textContent: "Close private view" });
        close.onclick = () => location.replace(location.pathname);
        status.append(" ", close);
        setTimeout(close.onclick, 900000);
        window.addEventListener("pagehide", () => {
          balances.replaceChildren();
          resetCheckout();
          people.clear();
          selected.clear();
          partials.clear();
          updateTotal();
          status.textContent = "Private view closed.";
        }, { once: true });
      } catch (error) { status.textContent = error.message; }
    }, { once: true });
    return;
  }
  form.hidden = false;
  showSavedPlayers();
  const ids = savedPlayers().map((player) => player.id);
  if (/^\d{8}$/.test(requestedId || "") && !ids.includes(requestedId)) ids.unshift(requestedId);
  let returnedIds = [];
  if (returnParams.has("returned") && /^[a-zA-Z0-9_-]{16,100}$/.test(reference || "")) {
    const instructions = returned.textContent;
    returned.textContent = "Checking your Stripe checkout…";
    try {
      returnedIds = await checkReturn();
      returned.textContent = instructions;
    } catch (error) { returned.textContent = error.message; }
  }
  if (ids.length || returnedIds.length) {
    const initialIds = [...new Set([...ids, ...returnedIds])];
    if (initialIds.length === 1 && !returnedIds.length) await loadBalances(initialIds[0], false);
    else {
      const loading = "Loading balances for all registered events…";
      status.textContent = loading;
      const batches = [];
      for (let start = 0; start < initialIds.length; start += 50) {
        batches.push(loadBalanceBatch(initialIds.slice(start, start + 50), false, status, Boolean(returnState)));
      }
      await Promise.all(batches);
      if (status.textContent === loading) status.textContent = "";
    }
    id.value = requestedId || returnedIds[0] || ids[0];
  } else { renderBalances(); status.textContent = "Find a player by name or US Chess ID to start."; }
  showReturn();
  if (requestedId && ENDPOINT) startTdPayments().catch(() => {});
  followPaymentChanges();
})();
