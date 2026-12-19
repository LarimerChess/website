import assert from "node:assert/strict";
import { base, browser, done, pass } from "./common.mjs";

const tab = await browser.newPage();
let available = true;
await tab.setRequestInterception(true);
tab.on("request", request => {
  if (request.url() !== base + "/events.json") return request.continue();
  if (!available) return request.abort();
  return request.respond({ contentType: "application/json", body: JSON.stringify([{
    start: "2099-01-12T17:30:00-07:00", title: "Test class", page: "/events/chess-for-beginners-at-peak/",
  }]) });
});
try {
  await tab.goto(base + "/");
  await Promise.all([tab.waitForNavigation(), tab.click('.site-nav a[href="/join/"]')]);
  for (const group of ["youth", "adults"]) {
    available = true;
    await tab.goto(base + "/join/");
    await Promise.all([tab.waitForNavigation(), tab.click('main a[href="/join/' + group + '/"]')]);
    const slot = '[data-join-event="beginner"]';
    await tab.waitForSelector(slot + " time", { timeout: 5000 });
    assert.match(await tab.$eval(slot, el => el.textContent), /Test class.*5:30 PM/);
    available = false;
    await tab.reload({ waitUntil: "networkidle0" });
    assert.ok(await tab.$('main a[href="/events/chess-for-beginners-at-peak/"]'));
    assert.ok(await tab.$('main a[href="/join/first-tournament/"]'));
    assert.equal(await tab.$(slot + " time"), null);
    pass(group + " shows the next class and keeps program links when the calendar fails");
  }
} finally {
  await done();
}
