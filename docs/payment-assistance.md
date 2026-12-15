# Confidential entry fee assistance

A player can participate regardless of what they can afford. A finance administrator selects them once by US Chess ID. From then on, registration and check-in work like any settled entry. Nobody at the desk needs to ask about money or learn why.

## Use case

1. A designated administrator searches for a player and previews all active unpaid entries and amounts already eligible for forgiveness. Confirmation protects those entries and future registrations until removal. No hardship description is collected.
2. The Entries page, public payment lookup and ordinary TD tools treat protected entries just like settled entries. They omit collection actions, reminders, assistance details and identifying financial breakdowns. This includes data sent to browsers.
3. At the player's request, the administrator confirms the recipient and sends a one-time link to the verified address. The link lasts up to 30 minutes and opens a 15-minute private view. Contributions are optional. A $20 entry with two $5 contributions leaves $10 for the club to forgive. Only $10 was received.
4. After 60 calendar days from the event date (month end for a monthly entry), forgive the remainder once. Use Mountain time and a configurable period. Partial payments never restart the clock. Hold pending or disputed items for reconciliation. An administrator can forgive earlier.
5. Ending assistance affects future registrations only. Retain protected entries, payments and an audit history. Ordinary balances never expire under this policy.

## Implementation plan

1. Add private server-side grants and per-entry protection, administrator authorization, preview and confirmation, history, restricted totals and daily forgiveness. Preserve payment and refund accounting.
2. Apply protection in registration, balance publication, checkout, TD reports and reminders. Refresh cached views on changes. Keep public responses indistinguishable from settled entries.
3. Add restricted Finance controls, desk behavior and a private contribution flow. Use the address confirmed by the administrator for link delivery. Anyone with the unused link can open it, so keep it private. Limit checkout to the protected entries shown in that session.
4. Exercise existing and new registrations, removal, role boundaries, public payloads, payment races, calendar boundaries, retries and refunds. Run repository checks before deployment.
5. Configure authorized accounts and scheduled processing privately. Verify with synthetic records before enabling real grants. Keep access and financial records out of source control.

## Rollout and checks

Follow the [operator guide](payment-assistance-operations.md) for deployment and configuration. The companion reminder workflow also needs its update before the first grant.

The restricted Finance screen lists active grants, upcoming forgiveness dates and amounts forgiven this month and year. A balance already 60 days old is eligible on grant. The next daily job forgives it unless it requires review. Finance can forgive it earlier from the player preview. The grant itself never records money received.

Run `npm run test:payments` and `npm run test:registration` for the server workflows. The browser checks in `tests/pages` exercise Finance, Entries, registration, desk payments and private contributions. The Firebase migration tests cover rebuilding published balances, and the companion repository tests the reminder job separately.
