import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { stripeURL, verifiedLink, requestFor, partialAmount } = createRequire(import.meta.url)("../pay.js");
const config = { enabled: true, livemode: false, entry: { url: "https://buy.stripe.com/test_fixture" } };
const result = { ok: true, url: `${config.entry.url}?client_reference_id=payment_only_1234567890`, amount: 1750, currency: "usd", livemode: false };

test("only the configured Stripe link with a payment reference may open", () => {
  assert.equal(verifiedLink(result, config), result.url);
  for (const url of ["javascript:alert(1)", "https://buy.stripe.com.evil.test/a", "https://evil.test/a", "https://user@buy.stripe.com/a"])
    assert.equal(stripeURL(url), null);
  for (const change of [{ url: config.entry.url }, { url: "https://buy.stripe.com/another?client_reference_id=payment_only_1234567890" },
    { amount: 750 }, { currency: "eur" }, { livemode: true }, { ok: false }]) {
    assert.throws(() => verifiedLink({ ...result, ...change }, config));
  }
  assert.throws(() => verifiedLink(result, { ...config, enabled: false }));
});

test("month entries pay the month; individual entries pay the exact event date without credentials", () => {
  const event = { key: "club-night/2026-11-23" };
  assert.deepEqual(Object.fromEntries(requestFor(event, { id: "12345678", for: "Whole month" })),
    { action: "paymentLink", event: "club-night", date: "2026-11", id: "12345678" });
  assert.equal(requestFor(event, { id: "12345678", for: "One night" }).get("date"), "2026-11-23");
});

test('combined hosted checkout verifies server total, selection size, host and mode', () => {
  const { verifiedCheckout } = createRequire(import.meta.url)('../pay.js');
  const c={enabled:true,livemode:false,dynamicCheckout:{enabled:true}};
  const r={ok:true,checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_fixture',amount:3000,count:2,currency:'usd',livemode:false};
  assert.equal(verifiedCheckout(r,c,3000,2),r.checkoutUrl);
  for (const patch of [{amount:2999},{count:1},{livemode:true},{currency:'eur'},{checkoutUrl:'https://checkout.stripe.com.evil.test/pay'},{checkoutUrl:'https://user@checkout.stripe.com/pay'}]) assert.throws(() => verifiedCheckout({...r,...patch},c,3000,2));
});

test("partial entry amounts are parsed in cents and leave a payable balance", () => {
  assert.deepEqual(partialAmount("10.00", 1750), { cents: 1000 });
  assert.deepEqual(partialAmount("2.5", 750), { cents: 250 });
  assert.deepEqual(partialAmount("7.50", 750), { cents: 750 });
  assert.deepEqual(partialAmount("17.00", 1750), { cents: 1700 });
  assert.deepEqual(partialAmount("0.50", 100), { cents: 50 });
  assert.deepEqual(partialAmount(".50", 100), { cents: 50 });
  for (const amount of ["", "0", "-1", "1.005", "17.51", "17.01", "0.49", "1e1", "999999999999999999"]) {
    assert.ok(partialAmount(amount, 1750).error, amount);
  }
});


test("textable payment links accept exact IDs and the uscfid alias without trusting malformed input", () => {
  const { requestedPlayerId } = createRequire(import.meta.url)("../pay.js");
  assert.equal(requestedPlayerId("?id=12345678"),"12345678");
  assert.equal(requestedPlayerId("?uscfid=87654321"),"87654321");
  assert.equal(requestedPlayerId("?id=12345678&uscfid=87654321"),"12345678");
  for (const search of ["", "?id=123", "?uscfid=123456789", "?id=bad&uscfid=87654321", "?id=%3Cscript%3E", "?id=%2012345678"]) assert.equal(requestedPlayerId(search),null);
});
