(async () => {
  const status = document.querySelector("#accounting-status");
  const refresh = document.querySelector("#accounting-refresh");
  const signIn = document.querySelector("#accounting-sign-in");
  const table = document.querySelector("#accounting-table");
  const body = table.querySelector("tbody");
  const total = table.querySelector("tfoot tr");
  const fields = ["outstanding", "remittable", "awaiting", "other", "paid"];
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const reportTime = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver",
  });
  let getCredentials = async () => null;
  let requestNumber = 0;

  function addAmounts(row, values) {
    for (const field of fields) row.insertCell().textContent = money.format(values[field] / 100);
  }

  async function load() {
    const request = ++requestNumber;
    table.hidden = true;
    refresh.disabled = true;
    signIn.hidden = true;
    status.textContent = "Loading Peak balances…";
    try {
      const credentials = await getCredentials();
      const result = credentials
        ? await postRegistration(new URLSearchParams({ action: "peakAccounting", ...credentials }), null)
        : { login: true };
      if (request !== requestNumber) return;
      if (result.login) {
        status.textContent = "TD sign-in required for current balances.";
        signIn.hidden = false;
        return;
      }
      if (!result.ok) {
        status.textContent = result.error || "Couldn't load the Peak report.";
        return;
      }

      body.replaceChildren();
      while (total.cells.length > 1) total.deleteCell(-1);
      const totals = Object.fromEntries(fields.map(field => [field, 0]));
      for (const month of result.months) {
        const row = body.insertRow();
        const label = document.createElement("th");
        label.scope = "row";
        label.textContent = monthLabel.format(new Date(month.period + "-01T00:00:00Z"));
        if (month.review) {
          const note = document.createElement("small");
          note.textContent = "Review required";
          label.append(note);
        }
        row.append(label);
        addAmounts(row, month);
        for (const field of fields) totals[field] += month[field];
      }
      addAmounts(total, totals);
      const updated = reportTime.format(new Date(result.updated));
      status.textContent = result.months.length
        ? `Report calculated ${updated} Mountain Time.`
        : `No monthly Peak balances as of ${updated} Mountain Time.`;
      table.hidden = !result.months.length;
    } catch {
      if (request === requestNumber) status.textContent = "Couldn't load the Peak report. Try reloading the figures.";
    } finally {
      if (request === requestNumber) refresh.disabled = false;
    }
  }

  refresh.addEventListener("click", load);
  try {
    if (FIREBASE) {
      const sdk = "https://www.gstatic.com/firebasejs/12.19.0";
      const [app, firebase] = await Promise.all([import(`${sdk}/firebase-app.js`), import(`${sdk}/firebase-auth.js`)]);
      const auth = firebase.getAuth(app.initializeApp(FIREBASE));
      getCredentials = async () => auth.currentUser ? { idToken: await auth.currentUser.getIdToken() } : null;
      firebase.onAuthStateChanged(auth, user => {
        refresh.hidden = !user;
        void load();
      });
    } else {
      const password = sessionStorage.getItem("tdPassword");
      const device = localStorage.getItem("lccc-td-device") || "";
      getCredentials = async () => password ? { password, device } : null;
      refresh.hidden = !password;
      await load();
    }
  } catch {
    status.textContent = "Couldn't check TD sign-in.";
    signIn.hidden = false;
  }
})();
