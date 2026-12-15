# Payment assistance operations

Deploy the registration script and its manifest together. The Apps Script owner authorizes the added trigger permission when running the installer. The script uses its existing Firebase Realtime Database credentials and writes private records under `registrationData/paymentAssistance`. Keep that path outside client read and write rules and include it in authorized backups.

Add each verified sign-in address to the `TDs` tab with role `finance`. Keep a separate TD row for anyone who also runs events. Store the approved lowercase addresses as a JSON array at the private Firebase path `registrationData/paymentAssistanceAdmins`. Only accounts on both lists can manage assistance. The shared desk password cannot authorize this feature.

When the private list is absent, the script falls back to the legacy `PAYMENT_ASSISTANCE_ADMINS` script property. Clear that property before removing the last account because Firebase deletes empty arrays. The first grant sets `PAYMENT_ASSISTANCE_INITIALIZED` to `1`. Preserve that property through migrations and restores so registration and payment paths fail closed if the private database cannot be read.

Confirm the player's contact address before entering it in Finance. It receives private access links. Keep payment assistance records and the administrator list out of source control.

The standard forgiveness period is 60 calendar days after the event date or the last day of the registration month. To change it, set `PAYMENT_ASSISTANCE_DAYS` to a whole number from 0 to 3650. Changing the period applies to all balances that have yet to be forgiven.

Run `installPaymentAssistanceTrigger` once from the Apps Script editor as the account that owns registration processing. In the editor's Triggers panel, confirm that `forgivePaymentAssistance` has a daily trigger in the 5 a.m. Mountain time window. The installer checks for an existing trigger. The owner can run `forgivePaymentAssistance` directly to process eligible entries on demand. Finance can forgive an individual balance early.

Before using real grants, deploy the companion `docs` repository's payment reminder update and use a test deployment with synthetic registrations and trusted test contact addresses. Verify that a grant protects past unpaid and future entries, the public Pay and Entries pages show settled behavior, the reminder workflow skips protected entries, and an ordinary TD cannot access the Finance assistance controls. Send a private link, verify that it opens only once, and exercise a partial contribution in Stripe test mode. On a synthetic eligible balance, run forgiveness twice and confirm the audit contains one forgiveness and the payment ledger contains only money received or refunded. Remove the grant and check that existing protected entries stay protected and the player's next registration uses ordinary billing.

Pending and disputed entries remain on hold until reconciliation. Allow the registration script's live Stripe credential to read Checkout Sessions so it can verify expiry of abandoned sessions. Before forgiving an entry manually, use the Finance preview to check its current balance and whether Stripe or an unresolved registration record is holding it.
