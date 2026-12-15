# Stripe checkout and payment reconciliation

The GitHub Pages payment page lets anyone select active entries for one or more
players without signing in. The Name or US Chess ID field searches club registration
records only, returning at most 12 names and IDs after two typed characters. It
never searches US Chess or private contacts. Historical registrants can be found
even if they have no current balance. The existing registration Apps Script recalculates
all balances, stores a private basket allocation, and creates one Stripe Checkout
Session for the selected payments and gifts in USD. After selecting entries, the Pay on Stripe
button opens secure Checkout directly; a visible checkout link remains available
if navigation is blocked. Client amounts are never trusted. Donors can select one or more designated gifts alongside entry fees or donate alone.
Entry fees receive their full credit. The payment sync reads the captured charge's
USD balance transaction for the actual processing fee. The fee consumes the gift
portion first. Any fee above that amount is charged to tournament operations.

## Paying part of an entry

Pay selects the full balance by default. With partial payments enabled, choose
**Pay part** on an entry and enter the amount to pay now. Each charge is a
one-time payment. Return to the same player link to pay the rest. Paying $10
on a $17.50 balance leaves $7.50 due. No further charge is scheduled.

Each partial payment and its remaining balance must be at least $0.50.
Full payments still follow the existing checkout total limits. Choose amounts
separately for each entry. Gifts remain separate and never reduce a balance.
The club credits the full payment to the player, covering any unpaid rating
fee first. Each checkout can incur a separate processing fee.

The server checks the selected amount and expected balance in integer cents
against the ledger under lock. Import checks the saved starting balance again
before crediting a new allocation. A changed balance goes to review even when
the requested payment would still fit. Older baskets require the full balance.
While verification is pending, wait for the balance to refresh before paying
again. A pending or disputed payment is excluded from reminder emails.

### Enable or pause partial payments

1. Deploy the updated registration Apps Script before enabling the Pay controls.
   Leave `dynamicCheckout.enabled` on. The separate card quote flow and legacy
   Payment Links continue to require their existing amounts.
2. In a sandbox deployment, set `dynamicCheckout.partialPayments` to `true` in
   `stripe-payment-links.json`. Check the Stripe total, test payment record,
   and unchanged live balance. Test mode does not carry a simulated balance
   forward. Run `npm run test:payments` to exercise consecutive credits against
   the same isolated registration and verify the final balance is zero.
3. For a pilot, set `dynamicCheckout.partialPaymentEvent` to the event slug
   from the registration and enable `partialPayments`. Check another event
   still requires full payment. Remove the slug to allow all events.
4. To pause new partial checkouts, set `partialPayments` to `false`. Keep
   reconciliation running for sessions already created. Players can still
   pay the full remaining balance.

## Configure sandbox deployment

1. Deploy `scripts/registration.gs` to the existing registration web app. Add
   `LCCC_STRIPE_SECRET_KEY` to its Script Properties using a Stripe **test** key
   with permission to create and retrieve Checkout Sessions (and create inline prices/products).
   The key stays server-side. GitHub secrets cannot be retrieved to populate this
   property. The publishable key is unused.
2. Add a random secret of at least 32 characters as Script Property and GitHub
   Actions secret `LCCC_STRIPE_SYNC_SECRET`. Configure repository variable
   `LCCC_STRIPE_SYNC_URL` with the existing Apps Script deployment URL.
3. In `stripe-payment-links.json`, keep `livemode: false`, `currency: "usd"`,
   and the legacy entry amount `1750`. Set `dynamicCheckout.enabled: true` and
   `enabled: true` only after the script and its key are ready. Create an optional
   test donation Payment Link and fill in its ID and URL. Legacy entry links may
   remain configured so their historical payments continue to be monitored.
   Empty link IDs disable their legacy scan; dynamic entry checkout needs no
   entry Payment Link.
4. Publish the site and run **Stripe payment sync** manually with dry run checked.
   The Actions `LCCC_STRIPE_SECRET_KEY` needs read access to Checkout Sessions,
   PaymentIntents and Charges. It may be separate from the Apps Script create key.
   Run again without dry run for isolated sandbox imports.
5. Enable scheduled polling only after acceptance passes by setting Actions
   variable `LCCC_STRIPE_SYNC_ENABLED` to `true`.

Keep the private Sheet private. `Stripe checkout baskets` stores registration
allocation and opaque random references; Stripe receives only the reference,
generic entry-fee description and total, without player names, US Chess IDs,
registration-edit credentials or stored contact details. Stripe collects the
payer's receipt/billing information independently; it is never used for matching.

## Text a player payment link

Use `https://larimerchess.org/pay/?id=12345678`, replacing the example eight-digit
ID with the player's actual ID. `?uscfid=12345678` is also accepted. The page loads
that player's balances automatically and labels their group as the player from
the link. Existing saved players remain visible; payable entries start selected.
Opening the link does not save the player or any contact credentials. Invalid
IDs are ignored. A valid ID without active registrations shows that no active
registrations were found. This link cannot change a registration or prove payment.

## Reconciliation and recovery

Actions paginates the entire session history, finding marked `basket_v1` sessions
and configured legacy Payment Links. It verifies complete/paid status, mode,
currency, successful PaymentIntent and captured charge. No date cutoff or runner
cache can hide old refunds or disputes. Only trusted sync requests can import.

Under a script lock, the importer checks the basket mode, session, exact total,
every allocation, current registration and outstanding balance before any new
credit. It writes one ledger row per selected entry and uses the Stripe IDs plus
allocation identity for durable deduplication. Interrupted writes resume missing
allocations and repair entry summaries on retry. A balance changed by another
payer goes to private review instead of overcrediting. A checkout return page
never proves payment. Polling can take longer than 15 minutes.

A browser retries the same unchanged checkout request with the same random
request ID. Each new basket durably stores its contract version, Stripe API
version, exact form payload and versioned idempotency key before contacting
Stripe; retries replay that nonsecret descriptor unchanged. No Stripe key is
stored in the basket. A saved successful checkout URL is reused. Pending baskets
from before this descriptor was introduced require a page reload to start a new
reference; they never silently rotate keys after an uncertain outcome. Future
payload changes must introduce a new contract while preserving existing request
snapshots. Stripe idempotency errors show explicit reload guidance. Changing
selection creates another browser request ID.

**Test mode never credits the live Payments ledger or marks real registrations
paid.** It validates the full basket and records one isolated row in `Stripe test
payments`; exceptions go to `Stripe test review`. Repeated sandbox checkout does
not reduce the real balance. Live exceptions use `Stripe review`.

Refunds/disputes never invent ledger reversals. They flag all affected players'
entries for the TD and retain the original payment facts. Reconcile the actual
refund/dispute and any moved credits privately, clear affected Entries payment
review flags, then mark the matching review row `Resolution` as lowercase
`resolved`. The row's Snapshot identifies the reviewed reversal state; changed
states reopen review. No code here issues Stripe refunds.

Anonymous donations never create player contacts. Missing/altered basket
references and unexpected amounts are reviewed, never reclassified as donations.

## Acceptance and live rollout

- Pay two players' entries with unequal balances in a single sandbox checkout;
  verify the exact total, one isolated record and no live balance change.
- Repeat sync, interrupt allocation writes in tests, and confirm no duplicate
  credits. Test changed balances, another payer, withdrawn/moved registrations,
  wrong mode, wrong references and abandoned/unpaid checkout.
- Complete an anonymous test donation. Refund/dispute test payments and verify
  review flags. Confirm wrong sync secrets fail and dry run makes no writes.
- Before real payments, explicitly switch both server/Actions keys and public
  configuration to live mode together. Complete a separately approved live
  acceptance check. Tax, discounts, shipping, adaptive pricing and currency
  conversion are not enabled in the exact-total basket flow.
- Pause scheduling by removing `LCCC_STRIPE_SYNC_ENABLED`. Stop new checkout by
  disabling public configuration. Monitor failed/missing Actions runs.

Developer checks: `npm run test:payments` and
`.venv/Scripts/python.exe -m unittest discover -s tests -p test_sync_stripe_payments.py`.
Never put keys in command arguments, logs or commits.

Official references: [create Checkout Sessions](https://docs.stripe.com/api/checkout/sessions/create),
[list Sessions](https://docs.stripe.com/api/checkout/sessions/list),
[idempotent requests](https://docs.stripe.com/api/idempotent_requests),
[restricted keys](https://docs.stripe.com/keys/restricted-api-keys).



## Hosted checkout

Entry payments use Stripe Checkout. The pay page sends the exact selected
entries to the Apps Script endpoint, which verifies current balances and creates
a Checkout Session. The payer enters card details on Stripe and returns to
`/pay/`. The registration script checks the returned checkout against Stripe and
shows the selected entries as pending. The Pay page refreshes pending balances
and removes each fully paid entry after GitHub Actions credits it in the ledger. The checkout total includes selected entry balances and designated gifts.
For entry-only payments, tournament operations absorb the actual processing fee.

## Finance rollout and reconciliation

Deploy the updated registration script to the existing web app before publishing
the checkout page. The sync key needs read access to balance transactions, refunds
and disputes. The checkout script needs its existing authenticated Firebase access.
Run the payment sync in its configured mode. Its full-history scan imports earlier
Stripe receipts when their actual fee is available.

At /finance/admin/ use an existing TD sign-in or sign in with Google. A verified
account listed with the finance role can use this page independently of the TD desk. Use **Sync historical club records**
to copy the Payments tab, the four documented October/November 2026 advances, and
the current Peak summary and payment records. Refresh the Peak report before importing.
Review imported balances against bank and processor statements. Estimated costs in
the budget workbook do not create liabilities. Historical card receipts without a
Stripe reference enter the pending-allocation account. Record the verified fee,
then allocate the remainder to its fund. A transfer changes fund balances without
changing total cash. Mixed-payment reversals also use this account until assigned.

Live transactions reside under public/finance. Filing reservations are private.
Sandbox payments and holds use financeTest. Payment credentials and player contact
details stay in the existing private payment system. Use the fund's gross, fees,
cash balance, amounts owed and donation totals to reconcile each line.

## Firebase registration cutover and Stripe webhook

Run the migration from the website repository with Python, Node, and the club's
Sheets and Firebase credentials. The default command previews row counts.
An explicit `--apply` checks that the deployed app is paused, writes the
Firebase data and payment lookup, and verifies both by reading them back.

1. Deploy the updated registration web app at the existing URL. Make sure its
   `FIREBASE_URL` matches the database targeted by the local command. Deploy
   the updated private Peak reporting script before the cutover.
2. Run `python scripts/migrate_registration.py --sheet-id SHEET_ID` using the
   ID of the registration spreadsheet. Check the row counts.
3. Set `REGISTRATION_MAINTENANCE=1` in the registration project's script
   properties, or use **Pause registration and payments** at the bottom of
   the signed-in TD desk. Pause direct spreadsheet edits and let in-flight
   registration and payment requests finish.
4. Run the same command with `--apply`. After it verifies the Firebase
   records, set `REGISTRATION_STORAGE=firebase` and
   `PAYMENT_LOOKUP_VERSION=1` in the script properties. Remove
   `REGISTRATION_MAINTENANCE` or use **Resume registration and payments** on
   the TD desk, then check the Pay page.
   Keep the old tabs as a historical snapshot and make changes through the TD desk.

For an existing Firebase registration, use `--rebuild-lookup` in place of
`--sheet-id SHEET_ID`. Preview first and keep the app paused during `--apply`.
The live Apps Script keeps the private index current as it writes.

### Publish direct Firebase balance views

Pay can read individual US Chess IDs directly from Firebase. Each view
contains the same player name, events, amounts, and status flags that Pay
already displays. The registration tables and the payment lookup index stay
private. Firebase rules allow public reads of individual views and deny
public writes.

1. Deploy the updated registration web app. With Firebase registration and
   `PAYMENT_LOOKUP_VERSION=1` already active, set `PAYMENT_PUBLIC_VIEWS=1`.
2. Run `python scripts/firebase_rules.py` to apply and verify the read rules.
   Pause registration and payments from the TD desk.
3. Run `python scripts/migrate_registration.py --rebuild-lookup --publish-balances`
   to preview the views. Once in-flight writes have finished, rerun it with
   `--apply`. It verifies the data before making it available.
4. Resume registration and payments from the TD desk. Use that button for
   later pauses so it also disables and enables direct reads. Check that
   one and several saved players load on Pay.

The app refreshes the views when registration or payment data changes. Pay
uses the existing endpoint if a view is missing or being refreshed. Checkout
continues to validate the current ledger. To take direct reads offline, set
`registrationData/paymentViewState/ready` to `false` in Firebase before
disabling the view writer.

Build the webhook container from the website repository root with
`docker build -f scripts/stripe-webhook.Dockerfile .`. Deploy it to an HTTPS
service that forwards the original request body and `Stripe-Signature` header.
Set `LCCC_STRIPE_WEBHOOK_SECRET` to the endpoint's signing secret in the service's
secret store. Also provide `LCCC_STRIPE_SECRET_KEY`, `LCCC_STRIPE_SYNC_URL`, and
`LCCC_STRIPE_SYNC_SECRET`, as used by the scheduled reconciler, for the same mode.

In Stripe, subscribe to `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `payment_intent.succeeded`,
`payment_intent.processing`, `payment_intent.payment_failed`, and
`payment_intent.canceled`. Send a sandbox event through the deployed endpoint
before registering the live endpoint. Verify that a hosted checkout returns to
Pay in the pending state while its ledger import is outstanding and an open Pay
page updates when settlement is acknowledged. Keep the scheduled reconciliation
enabled for missed deliveries and later adjustments.
