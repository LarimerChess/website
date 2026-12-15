import { base, browser, done, fail, pass, axeBoth, fitsPhone, offline } from "./common.mjs";

const page = await browser.newPage();
page.on("pageerror",error=>fail(error.message));
const journal = {
  gift:{date:"2026-11-21",purpose:"Stripe payment",lines:[
    {fund:"tournaments",gross:3000},{fund:"marketing",gross:2000,fee:175,donation:1825}
  ]},
  expense:{date:"2026-11-22",purpose:"Flyer printing",lines:[{fund:"marketing",spent:500}]},
  pending:{date:"2026-11-23",purpose:"Awaiting Stripe processing fee",lines:[{fund:"marketing",pending:300}]}
};
await page.setRequestInterception(true);
page.on("request",async request=>{
  if (new URL(request.url()).pathname === "/register.js") {
    const source = offline(await (await fetch(base + "/register.js")).text());
    return request.respond({contentType:"text/javascript", body:source});
  }
  if (request.url().includes("/public/finance.json")) return request.respond({contentType:"application/json",headers:{"Access-Control-Allow-Origin":"*"},body:JSON.stringify(journal)});
  request.continue();
});
await page.goto(base+"/finance/marketing/");
await page.waitForSelector("#journal tbody tr");
const summary = await page.$eval("#totals",el=>el.textContent);
summary.includes("$18.25") && summary.includes("$13.25") ? pass("Fund shows settled gifts after fees and spending") : fail(summary);
(await page.$$eval("#journal tbody tr",rows=>rows.length===3 && rows.every(row=>row.cells[2].textContent==="Marketing")))
  ? pass("Fund ledger filters mixed receipts and shows pending gifts") : fail("Unexpected fund ledger");
await axeBoth(page,"Marketing fund");
await page.setViewport({width:390,height:844});
await fitsPhone(page,"Marketing ledger");
for (const entry of Object.values(journal)) entry.date = "2020-11-20";
journal.bill = {date:"2020-11",purpose:"Club bill",lines:[{fund:"general",owed:700}]};
journal.repayment = {date:"2020-11-21",purpose:"Partial repayment",lines:[{fund:"general",spent:100,owed:-100}]};
journal.transfer = {date:"2020-11-22",purpose:"Fund transfer",lines:[{fund:"general",transfer:500},{fund:"tournaments",transfer:-500}]};
journal.future = {date:"2099-01-01",purpose:"Future payment",lines:[{fund:"general",gross:50000}]};
await page.goto(base+"/finance/");
await page.waitForSelector("#balance-sheet:not([hidden])");
(await page.$("#journal")) ? fail("Overview includes transaction ledger") : pass("Finance overview shows only the statement");
const accounts = await page.$$eval("#balance-sheet tr",rows => Object.fromEntries(rows.filter(r=>r.querySelector("td")).map(r=>[r.cells[0].textContent,r.cells[1].textContent])));
const expected = {"Total assets":"$42.25","Total liabilities":"$6.00","General":"-$2.00","Marketing":"$13.25","Tournament operations":"$25.00","Total net assets":"$36.25","Total liabilities and net assets":"$42.25"};
Object.entries(expected).every(([label,amount])=>accounts[label]===amount)
  ? pass("Balance sheet reconciles settled cash, payables, reimbursements and internal fund transfers") : fail(JSON.stringify(accounts));
(await page.$eval("#statement-note",el=>el.textContent.includes("$3.00"))) ? pass("Pending payments are disclosed separately") : fail("Missing pending payment disclosure");
await fitsPhone(page,"Public balance sheet");
await axeBoth(page,"Public balance sheet");
await page.goto(base+"/finance/admin/");
await page.select('[name="kind"]',"transfer");
(await page.$eval("#destination",el=>!el.hidden)) ? pass("Admin transfers identify both funds") : fail("Missing destination");
await axeBoth(page,"Finance administration");
await page.close();

const admin = await browser.newPage();
admin.on("pageerror", error => fail(error.message));
const calls = [];
const confirmations = [];
let accept = true;
admin.on("dialog", dialog => {
  confirmations.push(dialog.message());
  return accept ? dialog.accept() : dialog.dismiss();
});
let granted = false;
let email = "";
let forgiven = 0;
const history = [];
const totals = () => ({balance: 1000 - forgiven, received: 1000, forgiven, eligible: 1000 - forgiven, held: 700});
const preview = () => ({
  ok: true, id: "12345678", name: "Test Player", granted, email, totals: totals(), history,
  entries: [
    {event:"Classic", date:"2026-10-01", token:"classic", protected:!!email, active:true,
      balance:1000 - forgiven, received:1000, forgiven, eligible:!forgiven},
    {event:"Swiss", date:"2026-11-14", token:"swiss", protected:!!email, active:true,
      balance:700, received:0, forgiven:0, pending:true},
  ],
});
await admin.setRequestInterception(true);
admin.on("request", async request => {
  const url = new URL(request.url());
  if (url.pathname === "/register.js") {
    const source = offline(await (await fetch(base + "/register.js")).text());
    return request.respond({contentType:"text/javascript", body:source.replace("const FIREBASE = null;", "const FIREBASE = {};")});
  }
  if (url.host === "www.gstatic.com") {
    const body = url.pathname.endsWith("firebase-app.js") ? "export const initializeApp = config => config;" : `
      const user = idToken => ({getIdToken: async () => idToken});
      const auth = {currentUser: user("ordinary-finance"), authStateReady: async () => {}};
      let listener;
      export const getAuth = () => auth;
      export const onAuthStateChanged = (a, callback) => { listener = callback; listener(a.currentUser); };
      export class GoogleAuthProvider {}
      export const signInWithPopup = async a => { a.currentUser = user("restricted-finance"); listener(a.currentUser); };
      export const signOut = async a => { a.currentUser = null; listener(null); };
    `;
    return request.respond({headers:{"Access-Control-Allow-Origin":"*"}, contentType:"text/javascript", body});
  }
  if (url.host !== "registration.test") return request.continue();
  const fields = Object.fromEntries(new URLSearchParams(request.postData()));
  calls.push(fields);
  let result = {ok: true};
  if (fields.action.startsWith("assistance") && fields.idToken !== "restricted-finance") {
    result = {error:"Access denied."};
  } else if (fields.action === "assistanceTotals") {
    result = {
      ok:true, totals:totals(), forgiven:{month:500 + forgiven, year:1700 + forgiven},
      players:granted ? [{id:"12345678", name:"Test Player", balance:1700 - forgiven, nextForgiveness:"2026-12-20"}] : [],
    };
  } else if (fields.action === "assistanceSearch") {
    result = {ok:true, players:[{id:"12345678", name:"Test Player"}]};
  } else if (fields.action === "assistancePreview") {
    result = preview();
  } else if (fields.action === "sendContributionLink") {
    result = {ok:true, message:"Private link sent."};
  } else if (["assistanceGrant", "assistanceContact", "assistanceRemove", "assistanceForgive"].includes(fields.action)) {
    if (fields.action === "assistanceGrant") {
      granted = true;
      email = fields.email;
    } else if (fields.action === "assistanceContact") {
      email = fields.email;
    } else if (fields.action === "assistanceRemove") {
      granted = false;
    } else if (fields.token === "classic") {
      forgiven = 1000;
    }
    const actions = {assistanceGrant:"grant", assistanceContact:"contact", assistanceRemove:"remove", assistanceForgive:"forgive"};
    history.push({action:actions[fields.action], token:fields.token, at:"2026-12-15", actor:"finance@example.test"});
    result = preview();
  }
  return request.respond({headers:{"Access-Control-Allow-Origin":"*"}, contentType:"application/json", body:JSON.stringify(result)});
});
await admin.goto(base+"/finance/admin/");
await admin.waitForFunction(() => document.querySelector(".network-activity") && !document.querySelector(".network-activity").open);
(await admin.$eval("#assistance", section => section.hidden)) && calls.length === 1 && calls[0].action === "assistanceAccess"
  ? pass("Ordinary finance session cannot load assistance data") : fail(JSON.stringify(calls));
await admin.click("#finance-login");
await admin.waitForSelector("#assistance:not([hidden]):not([aria-busy])");
const openingSummary = await admin.$eval("#assistance-period-totals", summary => summary.textContent);
openingSummary.includes("Forgiven this month $5.00") && openingSummary.includes("Forgiven this year $17.00")
  && (await admin.$eval("#assistance-active-grants", list => list.textContent === "No active assistance grants."))
  ? pass("Restricted summary shows month and year forgiveness with an empty active grant list") : fail(openingSummary);
await admin.type("#assistance-query", "Test Player");
await admin.click("#assistance-search button");
await admin.waitForSelector("#assistance-players button");
await admin.click("#assistance-players button");
await admin.waitForSelector("#assistance-player:not([hidden])");
const beforeGrant = await admin.$eval("#assistance-entries", list => list.textContent);
beforeGrant.includes("$10.00 remaining") && beforeGrant.includes("Eligible for forgiveness") && beforeGrant.includes("Held for reconciliation")
  && !calls.some(call => call.action === "assistanceGrant")
  ? pass("Assistance preview shows unpaid, eligible and held amounts before confirmation") : fail(beforeGrant);
await admin.type("#assistance-email", "player@example.test");
await admin.click("#assistance-grant button");
await admin.waitForSelector("#assistance-link:not([hidden])");
await admin.waitForSelector("#assistance:not([aria-busy])");
const activeGrant = await admin.$eval("#assistance-active-grants", list => list.textContent);
const previewsBeforeActiveClick = calls.filter(call => call.action === "assistancePreview").length;
await admin.click("#assistance-active-grants button");
await admin.waitForSelector("#assistance-player:not([hidden])");
activeGrant.includes("Test Player · 12345678 · $17.00 remaining · Next forgiveness date 2026-12-20")
  && calls.filter(call => call.action === "assistancePreview").length === previewsBeforeActiveClick + 1
  && calls.findLast(call => call.action === "assistancePreview")?.id === "12345678"
  ? pass("Active grants open the selected player's preview") : fail(activeGrant);
await admin.$eval("#assistance-email", field => { field.value = "updated@example.test"; });
await admin.click("#assistance-grant button");
await admin.waitForFunction(() => document.querySelector("#assistance-status").textContent === "Verified email updated.");
await admin.waitForSelector("#assistance:not([aria-busy])");
accept = false;
await admin.click("#assistance-link");
await admin.waitForFunction(() => !document.querySelector("#assistance").hasAttribute("aria-busy"));
!calls.some(call => call.action === "sendContributionLink")
  ? pass("Cancelling link confirmation sends no email") : fail(JSON.stringify(calls));
accept = true;
await admin.click("#assistance-link");
await admin.waitForFunction(() => document.querySelector("#assistance-status").textContent === "Private link sent.");
const forgiveness = await admin.$$("#assistance-entries button");
if (forgiveness.length !== 1) fail("Manual forgiveness is available only for the protected balance that is clear of review");
await admin.click("#assistance-entries button");
await admin.waitForFunction(() => document.querySelector("#assistance-history").textContent.includes("Remaining fee forgiven"));
await admin.waitForSelector("#assistance:not([aria-busy])");
const refreshedSummary = await admin.$eval("#assistance-period-totals", summary => summary.textContent);
refreshedSummary.includes("Forgiven this month $15.00") && refreshedSummary.includes("Forgiven this year $27.00")
  ? pass("Month and year totals refresh after manual forgiveness") : fail(refreshedSummary);
await admin.click("#assistance-end");
await admin.waitForFunction(() => document.querySelector("#assistance-grant-status").textContent === "Assistance is inactive.");
await admin.waitForSelector("#assistance:not([aria-busy])");
(await admin.$eval("#assistance-active-grants", list => list.textContent === "No active assistance grants."))
  ? pass("Ending assistance removes the grant from the active list") : fail("Ended grant remains active in the list");
const updates = calls.filter(call => ["assistanceGrant", "assistanceContact", "assistanceRemove", "assistanceForgive", "sendContributionLink"].includes(call.action));
updates.map(call => call.action).join(",") === "assistanceGrant,assistanceContact,sendContributionLink,assistanceForgive,assistanceRemove"
  && updates.every(call => call.id === "12345678" && call.idToken === "restricted-finance")
  && updates[0].email === "player@example.test" && updates[1].email === "updated@example.test" && updates[3].token === "classic"
  && confirmations.includes("Email a private contribution link to updated@example.test?")
  && (await admin.$eval("#assistance-link", button => !button.hidden))
  ? pass("Restricted finance confirms assistance, updates the verified email, emails privately, forgives and ends future coverage")
  : fail(JSON.stringify(updates));
await admin.setViewport({width:390,height:844});
await fitsPhone(admin,"Assistance administration");
await axeBoth(admin,"Assistance administration");
await admin.click("#finance-logout");
await admin.waitForSelector("#assistance[hidden]");
(await admin.$eval("#assistance", section => section.hidden && !section.textContent.includes("Test Player")))
  ? pass("Signing out clears private assistance details") : fail("Assistance details survived sign-out");
await admin.close();
await done();
