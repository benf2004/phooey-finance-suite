# Hosted beta operations

## Existing hosted Budget web releases

Use Node 24 and `scripts/release-budget.mjs` for configuration-preserving web releases. Direct Wrangler uploads and deployments bypass the guard. Production requires explicit authorization.

1. Build the reviewed release with its public source URL pinned to the full commit. Retain the previous hashed assets. Generate a fresh base using the verified release manifest including merchant settings, then run the [shared storage overlay](sharded-storage.md) against the verified inventory. Use the resulting shared Budget config. The base config and the original launch directory contain legacy household bindings.
2. Record the current 100% Budget version as `LIVE`. Set `CONFIG` to the shared Budget JSON path and `SHA` to the full release commit. From the repository root run the commands below, reviewing the staged version before activation.

```sh
node --test tests/release-budget.test.mjs
node scripts/release-budget.mjs stage "$CONFIG" "$LIVE" "$SHA"
# Set STAGED to the verified candidate UUID printed above.
node scripts/release-budget.mjs activate "$CONFIG" "$LIVE" "$SHA" "$STAGED"
```

The guard checks the database assignments before upload and compares all staged binding metadata, handlers and runtime settings against the active version before switching traffic. Stop on drift. Intentional configuration changes require a separate reviewed release. Verify the live entry assets and an authenticated household read after activation. A signed-out 401 alone cannot verify storage access. If the release fails, restore the recorded Worker version and repeat the checks.

For the existing Phooey Cloudflare account, start with the [three-step production launch](cloudflare-quickstart.md).

## Shared product rollout

Use the [shared product runbook](shared-products-runbook.md) for new capacity and any slot with a `shared` entry. Omit the individual hostname for new managed slots. Keep every existing origin intact. Apply CONTROL migration 0019 before deploying the new Budget scheduler. The dedicated instructions below apply to unmigrated slots. A managed slot's DB descriptors are for migrations only. Keep the private resource manifest, use the existing targets for the compatibility release and never use launch preparation to rediscover an installation.

For Budget emails, follow the [unsubscribe and release checks](budget.md#unsubscribe-and-release-checks). Apply CONTROL migration `0038_budget_email_recipients.sql` and coordinate the Budget Worker, private sign-in mail Worker and Account gateway.

## Product plans

Each marketing origin serves its own `/pricing/` page. Each page compares its base plan with the three-app bundle. Invoicer comes with Finance. New hosted customers can try all three apps free for 30 days without a card. The signup link determines which app opens first. General signup opens Budget. A paid plan starts only after a separate purchase.

Use the existing private resource manifest and keep the corresponding launch provider inputs in sync. Set distinct fixed USD prices with an interval of one year. The gateway checks the selected price before opening Checkout. A missing standalone ID disables that checkout. Keep prior bundle IDs in `previousStripePrices` for renewal and cancellation events.

| Manifest key | Worker variable | Annual access |
| --- | --- | --- |
| `stripeBudgetPrice` | `STRIPE_BUDGET_PRICE` | $10 for Budget on installations with a Budget origin |
| `stripeFinancePrice` | `STRIPE_FINANCE_PRICE` | $15 for Finance and Invoicer |
| `stripePrice` | `STRIPE_PRICE` | Existing $19 price for all three apps |

Apply CONTROL migration `0020_product_plans.sql` after 0019. Release the updated account gateway, dedicated workspaces, shared groups and Budget service before enabling standalone checkouts. Older Finance workers treat any paid term as business access. Existing subscriptions and trials retain the bundle. A separate Budget login continues to use its sponsor’s entitlement. Each plan uses the existing paired storage assignment.

Keep general billing management limited to payment methods and cancellation. For existing paid Finance subscribers, the optional manifest key `stripeUpgradePortal` sets `STRIPE_UPGRADE_PORTAL` to a dedicated Stripe portal configuration ID. Allow the bundle price for [subscription update confirmation](https://docs.stripe.com/customer-management/portal-deep-links) and invoice prorations immediately. Leave this unset until tested. The gateway checks account ownership and Budget capacity before opening confirmation. Payment reconciliation controls access. New customers can choose the bundle at checkout without this setting.

Managed sync is unavailable. Do not create a sync line item. The quote counts distinct active Plaid Item IDs across the entire subscription. One or two cost $5/year total, then each additional Item costs $5/year. Customer-owned SimpleFIN remains independently billed.

## Admin trials

Apply CONTROL migration `0022_admin_trials.sql` after 0021 before releasing the account gateway. Hosted Budget needs the private `/ready/*` route to run before the asset fallback. No changes to Stripe prices or subscriptions are needed.

On `/admin`, open **Grant access → Grant a free trial** with the primary account email. Choose Budget, Finance with Invoicer, or all three apps and enter 1–3,650 whole days. The clock starts immediately. For a new address, share the signup link shown after saving. The recipient must verify the same address. For a separate Budget login, grant access to the sponsor.

A repeat grant keeps the later expiry for each selected product. It leaves other products and existing billing alone. A manual trial counts toward the one introductory trial per account. Expiration keeps the workspace assigned for future use. The directory and account settings show active trial deadlines in UTC.

## Managing existing plans

Apply CONTROL migration `0024_admin_plans.sql` after 0023 before deploying the gateway. Existing complimentary accounts retain all apps. In **Admin → User directory**, check **Plan and access** for the current products, source of access and UTC dates. Select **Manage plan** to review a change for that account. Multiple grants can overlap. Changing one leaves the others intact.

- For a manual trial, leave the days blank to keep the expiry. Adding an app gives it the remaining trial time. Entering days sets a new term for all selected apps. **End trial** ends both manual grants.
- A complimentary plan can cover either product or both. Removing it keeps the workspace and its data.
- For an active annual Stripe subscription or Stripe trial, sign in again if prompted and review the account, product change, prices and date before selecting **Confirm Stripe plan change**. The existing Stripe item changes immediately with [no prorations](https://docs.stripe.com/billing/subscriptions/change-price). The new annual price applies at the next billing date. The current trial or paid term keeps its end date. Gifts are read-only. Discounts and scheduled changes block price changes.
- Apply CONTROL migration `0025_subscription_cancellation.sql` after 0024 before deploying cancellation controls. In **Manage plan → Cancel subscription**, choose **End of billing period** (the default), **End of trial** for a Stripe trial, or **Immediately**. Select **Review cancellation**, check the email, apps and cutoff, then confirm. [Stripe cancellation](https://docs.stripe.com/billing/subscriptions/cancel) stops renewal without issuing an automatic refund or credit. Immediate cancellation is permanent. It ends only subscription access and preserves manual grants and workspace data. Accounts with active or queued gifts remain protected.

Admin and the account page show the scheduled cutoff after reconciliation. A scheduled subscription can still be ended immediately. Stripe webhook reconciliation clears the schedule if renewal resumes or the subscription ends. Existing schedules created before migration appear after the next reconciliation.

Plan changes are recorded in `admin_plan_changes`. If a Stripe update is unverified, check the subscription and webhook reconciliation before retrying. Never grant paid access by manually changing the local plan.

## Hosted account administration

For this release, back up CONTROL and apply its migrations through `0030_admin_account_retirement.sql`. Update the hosted Budget Worker before the account gateway so the scheduled worker can finish shared-household cleanup. No ledger migration or new binding is needed. Avoid administrative deletions during rollout. The new guard rejects requests from older gateways. Check pending closures before rolling back either Worker.

**Grant access → Complimentary access** grants the selected apps indefinitely. Existing manual trials continue. It cannot replace a Stripe subscription or an Apple association. Use **Manage plan** to change or end an existing grant.

### Deleting hosted accounts

For the Budget handoff repair, apply CONTROL migrations through 0033 and update the Budget Worker before applying `0034_budget_handoff_repair.sql`. This lets the updated scheduler revisit earlier group handoffs, including expired terms. It deletes pending staging files, converts linked accounts to manual balances and leaves separately authenticated Budget owners alone. Check `budget_custody.cleanup` for remaining work. Editors should review any previously linked cash accounts in funding settings before resuming automatic contributions.

Every non-administrator has a Delete action until deletion starts. Administrator accounts are protected in the directory, self-service and database. Verify the request with the account owner, check the email and affected storage, and arrange exports. Deletion requires a fresh admin session, a single-use review and the exact phrase `DELETE ACCOUNT` or, for assigned business storage, `DELETE WORKSPACE`. If billing, memberships, ownership or the session changes, reopen the review. Let an in-progress workspace move finish and repair inconsistent bindings before retrying.

- **Billing** — On confirmation the account loses access immediately. The billing stage verifies customer and subscription ownership, expires published open checkouts and requests immediate Stripe cancellation, including trials and subscriptions whose first webhook has not arrived. Charges can continue until cancellation succeeds. Check rows waiting for billing and investigate repeated retries with the provider. No automatic refund is issued. For Apple purchases have the owner [turn off renewal](https://apps.apple.com/account/subscriptions) and settle pending purchases first. The required acknowledgment records an operator check. Phooey cannot cancel Apple billing. Closing the account removes the Apple access mapping and keeps historical payment references outside the entitlement tables.
- **Gifts and grants** — Issued codes, other recipients’ terms and grants made to others survive. For an unissued gift, prefer having the buyer save the code first. Otherwise agree on payment support before confirming. After closure, join `closure_gift_receipts.gift` to `suite_gifts.id` and review paid rows without a digest against the buyer’s verified receipt. Handle any requested refund separately through the payment provider. Never send an existing code to another account.
- **Storage** — The private Finance and Invoicer workspace is erased and permanently retired. Only the target’s private Budget household is erased. Guest memberships and the target’s assistant grants end. When other members share the target’s household, its existing members retain their roles and existing access term under a non-login group owner. No one inherits the business workspace or the former owner’s permissions. Invitations close and the Budget scheduler removes the departed owner’s bank connection and notification settings. External bank-feed billing must be managed separately. The last member’s departure retires that ledger. A separate personal Budget login retains its own household through the existing term if the sponsor closes. Deleting the personal login leaves the sponsor’s billing and business workspace alone. No automatic renewal or new plan is created for a retained household. Arrange any required coverage or exports before the original term ends.
- **Retries** — Monitor `suite_closures` for approving `admin_actor`, stage and attempts, and `budget_custody` for outstanding cleanup or retirement. The workspace and Budget workers must finish before completion. An anonymized customer record, retired assignment, billing references in `closure_billing_history` and audit records remain for isolation and reconciliation. Never reassign a retired slot.

## Updating production

Build the portal, workspace and Invoicer from the same clean checkout of the latest `origin/main`. Run `npm run check`, then `npm run build` and `npm --prefix apps/invoicer run build:hosted` to replace the self-hosted test assets with the hosted builds. Use that checkout for any Melody updates too.

Record the commit SHA in each deployment message. Check that `origin/main` still points to that SHA, that each Worker serves the intended version, and that Finance’s published `/source.tar.gz` matches its hosted build. For Budget, [configure the promo domain and public GitHub release](budget.md#promo-and-release-source). Test both source links and the demo without a signed-in session before announcing a release.

## Deployment model

The commercial portal and workspace Workers are separate from the personal deployment. The portal holds customer identity, subscription state, sign-in challenges, and the workspace registry in CONTROL. Each provisioned workspace has a distinct ledger D1 database, private R2 bucket, queue, hostname, and encryption key. The paid beta uses a pre-provisioned pool. Checkout holds an empty slot until Stripe confirms access or expiry. A confirmed subscription or trial permanently assigns that slot, including after cancellation. Never assign an existing customer's ledger or bucket to another person. Provision additional empty slots as demand grows.

Each hosted app sends signed-out visitors from its root to its own public site. The **Sign in** links start the appropriate session on the app domain.

| App domain | Public site | Sign-in path |
| --- | --- | --- |
| finance.phooey.foo | getfinance.phooey.foo | `/cloud/start` |
| budget.phooey.foo | getbudget.phooey.foo | `/auth/login` |
| invoicer.phooey.foo | getinvoicer.phooey.foo | `/auth/login` |

Budget checks the session in the browser for HTML visits so that links such as `/#demo/budget` and household invitations stay on the app domain. The browser keeps these URL fragments out of HTTP requests.

Apply CONTROL migration `0027_web_sessions.sql` after 0026. Update the hosted Budget service before the account gateway, then publish the matching web clients. **Sign out** in Finance, Budget or Invoicer ends the current Phooey Account sign-in and every web session opened through it. Other browsers, native sessions and separate Budget identities stay signed in. **Sign out everywhere** in Account or native Finance still ends every session for that identity.

Older web sessions have no stored link to their originating sign-in. They expire within 24 hours. Use **Sign out everywhere** to end them sooner. Never try to match sessions by customer and expiry alone.

The app domain finance.phooey.foo hosts sign-in, provider callbacks, account settings and billing. For signed-in users, the portal selects their assigned workspace and forwards requests through its private service binding while keeping the browser on the app domain. The workspace independently checks the app session, owner and subscription. Existing workspace API and mobile URLs remain available. Public invoice links are disabled. Send recipients a PDF instead. Invoicer has a private Worker and D1 database per workspace. Its service binding has no public route.

The release pins Melody Auth to commit `da208cd90545b7f5b42891d7e3dd83f91c5e984f`. The profile patch carries Apple’s verified-email claim and the underlying Google or Apple account ID into Finance. Reuse the same Google client and Apple Services ID when migrating existing customers. Finance matches the provider subject to the existing ledger. The upstream checkout and its MIT license are under `.private/launch/melody-source` after installation.

### Signup, account settings and password recovery

See the [sign-in pre-launch review](sign-in-review.md) for test coverage and outstanding device and provider checks. Release the portal and Melody overlay together. The new signup form exchanges the code for a one-use ticket before submitting a password.

For an existing installation, ship the Melody changes, apply CONTROL migrations through `0010_signup_profile.sql` in order, then update the workspace Workers and the portal together. The Melody client setup adds a unique index on non-social sign-in addresses, excluding deleted identities. If duplicate addresses prevent index creation, review those identities before retrying. Google and Apple identities can still share an address.

Signup requires the owner’s name. A business name is optional. For email signup, Melody sends a six-digit code before creating the password login. The code expires after five minutes or five attempts. Resending replaces the code for that signup. Step 1 verifies the address. Step 2 collects the owner’s name, an optional business name and a password. The browser checks that both password entries match and sends the password once. Changing the address discards the code, ticket and both password entries. An existing customer can sign in and manage their password in Account settings. The Melody release applies `apps/account/hosted/melody/client.sql` to its own database for signup challenges and the two profile attributes. The portal saves the supplied details when creating the customer or claiming an invitation. New Google and Apple users complete their profile after the provider verifies their email.

The optional **Set up two-factor authentication next** checkbox opens setup after signup. Users can enroll an authenticator app or a passkey, or skip setup and continue to their original destination. Checking the box alone does not enable two-factor authentication.

Finance recognizes returning Google and Apple sign-ins by provider and account ID. If an unfamiliar social sign-in has a verified address already in use, choose **Sign in to review** and authenticate with the existing method. Linking is also available under **Account settings → Social accounts**. Review both identities and choose **Link account** or **Not now**. The portal requests an owner notification after a link or unlink succeeds. A verified first sign-in can still claim a pending complimentary invitation. Linking and unlinking require a recent sign-in and sign out other devices. Keep at least one password, linked social account or primary passkey.

Keep Melody private. Only the portal calls its account endpoint through the service binding. The portal verifies the current inbox before password changes and both inboxes before email changes. A first password adds a login to the same customer. Backup contacts have no authentication role. Password resets revoke existing Finance sessions using the identity returned by Melody.

## Set up a commercial environment

Start in Stripe test mode and a dedicated Cloudflare environment. Use Node 24.11+ and run npm ci and npm run check. The build bundles both Worker entry points. The default deployment command still targets the existing self-hosted edition.

1. Create the commercial D1 database named phooey-hosted-control. For each beta slot such as beta01, create D1 phooey-hosted-beta01-ledger, private R2 bucket phooey-hosted-beta01-files, and Queue phooey-hosted-beta01-jobs. Use verified custom hostnames distinct from the existing personal domain.
2. Deploy the dedicated Melody Auth Worker using the production quickstart. The portal reaches it through the MELODY service binding. Only the Finance app domain serves its sign-in UI. The portal completes the PKCE exchange through the private binding.
3. Configure the [product plans](#product-plans). Enable payment method updates and cancellation at period end in the customer portal. For Stripe Tax, configure registrations and product tax codes, then set automaticTax to true in the private manifest. Configure Stripe branding, business identity, receipt email, taxes that apply to the business, and support details. The bank service has no Stripe price in Phooey.
4. Create a new Invoicer D1 database for each slot. Build its private Worker assets with npm ci and npm run build:hosted inside invoicer. The ordinary npm run build there produces the standalone self-hosted edition.
5. Create a private resource manifest as below, then run npm run hosted:configure -- .private/hosted-resources.json. Generated configs contain resource IDs, origins, and public client IDs. Install runtime secrets separately.

```json
{
  "portalOrigin":"https://getfinance.phooey.foo",
  "appOrigin":"https://finance.phooey.foo",
  "melodyClient":"phooey-finance",
  "stripePrice":"your-existing-bundle-price-id",
  "stripeFinancePrice":"your-finance-price-id",
  "stripeBudgetPrice":"your-budget-price-id",
  "supportEmail":"your-real-support-mailbox@example.com",
  "controlDatabaseId":"your-control-database-uuid",
  "slots":[{"id":"beta01","origin":"https://beta01.books.example.com","databaseId":"your-ledger-database-uuid","invoiceDatabaseId":"your-invoice-database-uuid"}]
}
```

From the repository root, run the following with the generated configs. Use local flags or separate staging resources for rehearsals. Register a slot only after its bindings and migrations are ready.

```sh
npx wrangler d1 migrations apply CONTROL --remote --config .private/hosted/portal.json
npx wrangler d1 migrations apply DB --remote --config .private/hosted/beta01.json
npx wrangler d1 migrations apply DB --remote --config .private/hosted/beta01-invoicer.json
npx wrangler d1 execute CONTROL --remote --config .private/hosted/portal.json --file .private/hosted/register.sql
```

Install STRIPE_SECRET and STRIPE_WEBHOOK_SECRET on the portal. Install a separate base64 32-byte ENCRYPTION_KEY on each workspace. Generate a per-slot random secret with openssl rand -hex 32. Install the same value as ADMIN_KEY on its private Invoicer Worker and INVOICER_KEY on the matching Finance workspace Worker. Deploy the private Invoicer Worker first, then its workspace, then the portal. Use the generated configuration for every deployment. Moving finance.phooey.foo from an existing personal Worker requires an explicit domain cutover and an alternative address for the personal deployment.

For deprecated single-user Finance deployments, set ADMIN_KEY to a random secret of at least 32 characters. It takes precedence over the legacy password settings. Rotating the key invalidates existing Finance browser sessions. Set ENCRYPTION_KEY separately for bank credentials. Invoicer uses the same ADMIN_KEY convention when deployed independently.

The iPhone target is apps/finance/ios/PhooeyFinance.xcodeproj. Its system-browser sign-in uses a one-use code bound to the app's verifier and the subscriber's workspace. Choose an Apple development team and provision the bundle identifier before archiving. The app has no App Store listing until it is signed, submitted and released.

Point the Stripe webhook at `https://finance.phooey.foo/cloud/webhook` for checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.expired, customer.subscription.created/updated/deleted, invoice.paid, invoice.payment_failed and charge.refunded. Use a separate signing secret per environment. Handlers verify the signed body and read the current subscription at Stripe. Repeated and out-of-order deliveries can be retried safely. Monitor failed webhook deliveries in Stripe.

## Account billing documents

Account → Billing lists verified Stripe payments for the signed-in payer, including gift purchases by that account. For [App Store subscriptions](https://support.apple.com/en-us/118212), Apple provides purchase history and receipts. A wallet payment such as Apple Pay processed by Stripe still receives Phooey documents.

During an authorized hosted release, use the existing resource manifest and targets.

1. Regenerate the portal configuration to include the billing retry schedule. For [sharded storage](sharded-storage.md), use the generated shard overlay for both Workers and verify the existing bindings and routes. Set `PORTAL_CONFIG` to the path of the verified final portal configuration. Apply CONTROL migrations through `0037_billing_payments.sql`. Use the existing Stripe webhook URL with the events above. The portal needs Stripe read access to invoices with expanded charges, subscriptions and Checkout sessions with expanded payment intents.
2. Deploy the updated Invoicer service for the selling business **before** enabling the portal integration. Earlier versions ignore monthly numbering. Verify the business name, contact details and default branding in Invoicer. Create a dedicated **Read and write** key for that business in **API & MCP**.
3. Deploy the updated gateway and verify its cron triggers include `4-59/5 * * * *`. Version uploads require a separate trigger update. Store the business key as `BILLING_INVOICER_KEY` only on the portal Worker. Keep the per-workspace `INVOICER_KEY` unchanged. Use [Cloudflare's secret prompt](https://developers.cloudflare.com/workers/configuration/secrets/) with the verified portal config. The following command deploys a new Worker version immediately.

```sh
npx wrangler secret put BILLING_INVOICER_KEY --config "${PORTAL_CONFIG:?Set PORTAL_CONFIG to the verified portal configuration}"
```

The portal routes the key through the existing hosted Invoicer API. Keep it out of client settings, source files, chat, manifests and logs. Rotate it within the same business so the original documents and idempotency records stay accessible.

New Checkout sessions request the full billing address and subscriptions save it on the Stripe customer for renewals. The document uses the finalized invoice or Checkout billing address, falling back to the charge's billing details when more complete. When Stripe has only a partial address, the available fields are used. The invoice snapshots the phooey! wordmark and the seller's business details. When the bundled PDF font lacks a character in the customer's name or billing address, the PDF includes that field as a UTF-8 text attachment.

A positive payment creates one paid invoice using the UTC payment date. The receipt renders from the same record. The monthly sequence starts at `YYYY-MM-01` and advances past previous numbers for that business. Free trials and zero-dollar invoices produce no documents. The [charge.refunded event](https://docs.stripe.com/api/events/types#event_types-charge.refunded) updates the displayed refund amount and hides the paid downloads. Handle any necessary adjustments in the seller's books separately.

The portal checks pending records every five minutes and backs off to hourly retries after repeated failures. Confirmed payments remain visible while the key is missing. Investigate `billing_documents_failed` alerts by checking Stripe, business settings, key scope and service availability. Retry using the original payment record. Its saved request stays unchanged until issuance and is then cleared. Closing an account removes the customer's history links while the seller retains its issued invoices.

## Trial signup and recovery

Apply CONTROL migration `0023_checkout_holds.sql` before updating Workers. For installations with a cloud reserve, deploy the private [capacity Worker](shared-products-runbook.md#automatic-workspace-refill) before the portal that calls it. Regenerate hosted configs from the verified manifest and deploy Budget with the `/ready/*` Worker route before the account gateway. Keep the expiry webhook enabled. The portal’s scheduled job also checks older holds against Stripe in batches of ten. Never clear an existing owner to free a slot.

In staging, start from each product and from general signup. Test email and social verification, optional two-factor setup and a separate Budget login. Verify that the intended app opens without visiting settings or Checkout. Check the same end date from a second device. Verify that joining a shared household preserves eligibility for a later trial. Test interrupted setup, expired login and concurrent signup. Paid Finance subscriptions retain the separate bundle upgrade path.

### Upgrading active trials

1. Before an authorized release, check capacity for the apps each trial lacks. On sharded storage, count missing cells by product and compare them with `shard_headroom`. Leave space for new signups. Existing workspace assignments stay in place, including any cells reserved before a failed readiness check.
2. Back up CONTROL and pause new signups during the cutover using the existing maintenance switch. Let in-flight signup requests finish. After the Budget handoff repair, apply `0035_bundle_trial_upgrades.sql` and `0036_signup_trials.sql` in order. The first takes a one-time snapshot of eligible active trials on web and mobile. The second tracks unfinished signups.
3. Regenerate the hosted configuration from the verified manifest. Release the updated pinned Melody overlay and Account gateway together before reopening signups. Check that the Budget-enabled portal has the `2-59/5 * * * *` schedule. It processes up to ten trials every five minutes, prioritizing the nearest deadlines among untried accounts. Each upgrade keeps the original workspace, start date and deadline. Existing access continues during a capacity shortage, a pending purchase or a failed probe.
4. Monitor the `bundle_trial_upgrades` event and the counts below. Investigate repeated retries promptly. Check capacity, the private Budget readiness route and pending purchases. Skipped rows reflect changes in eligibility, ownership or terms. Expired rows stay expired. A successful upgrade never starts a subscription.

```sql
SELECT status, count(*) AS trials, max(attempts) AS most_attempts,
       min(deadline) AS earliest_deadline
FROM bundle_trial_upgrades GROUP BY status;
```

After all queues drain, a later release can remove this one schedule from `scripts/configure-hosted.mjs` and its handler from the Account gateway. Regenerate the hosted configuration and verify that the merchant and regular maintenance schedules remain intact. Keep the migration history and completed trial dates in place.

## Release rehearsal

- Start a 30-day trial without a card. Verify that it ends without a charge and the account can subscribe later without a second trial. On another trial, add a test card through **Manage billing** and verify the selected annual term starts after payment. Check all three options, including direct API access to excluded products.
- Use two separate customer identities and independent provisioned slots. Check dashboard, workbook, attachments, exports, MCP tokens, background jobs, Google revocation, and subscription expiry. Complete a Stripe test renewal and cancellation. Verify support email delivery and provider-hosted recovery/passkey flows.
- Compare ledger totals, refunds, splits, excluded personal allocations, transfers, and quarterly estimates with the workbook. Try sorting, pasting, disconnecting Google, denying consent, and saving an obsolete revision. Check Apps Script quotas and try a 5,000-row institution export with realistic notes.
- Restore a staging workspace to a fresh ledger from its database backup and copy its private file bucket to a new private bucket. Restore its encryption key in protected configuration. Compare account totals, receipt bytes, and the tax profile before reconnecting providers. Use a separate staging control database and disable schedules during the rehearsal. A JSON export covers supported ledger records and excludes attachment binaries and provider credentials.
- Confirm the business operator name, refund process, sales tax handling, privacy terms, support address and deletion responsibilities before enabling live checkout. Handle a deletion request by verifying ownership, disconnecting providers, cancelling billing as appropriate, revoking all sessions and grants, and deleting that workspace's financial records and files. Record only the minimum details required for billing and the deletion receipt. Never reuse its populated resources.
- Alert on delayed feeds, repeated refresh failures, webhook delivery failures, and exhausted beta capacity. The Workers log fixed event names and slot labels. Set an optional OPS_ALERT_URL HTTPS webhook on portal and workspace Workers to deliver these operational alerts. Repeat alerts are limited to one per event and slot every six hours. Review failed jobs, last successful workbook refresh, Stripe event delivery, and support requests daily during the pilot. On a provider outage, preserve pending drafts, pause new sync attempts if appropriate, and resume with the existing revision/request key.

Run hosted/reports.sql against CONTROL to review activation and returns. Business milestones, recruitment materials and target economics are in business-launch.md. Verify live provider approvals, a real institution import with the owner's consent, and the public listing separately from local automated tests.

## Existing Tiller workbooks

The standalone connector at /business/tiller-connect/ is distributed with the public site. It uses an owner-created read-only Phooey token and Google Apps Script's native Sheets permissions. A copy of an existing Tiller Google Sheet retains the owner's dashboards, formula references, category tags and original tax assumptions. The connector source and manifest are in apps/finance/public/business/tiller-connect. Downloadable releases are packaged during the build. The setup page documents the cutover, mapping, supported AutoCat rules and optional daily trigger. No Marketplace listing is required for this installation.

## Dashboard preview

The hosted dashboard opens on Overview. Visitors can explore sample transactions, accounts, and categories at /dashboard-preview. Choose a total in Overview to inspect the contributing transactions. The public invoice editor runs on the Invoicer marketing origin at /demo/. Older /#editor links open the same demo. Both previews use sample data. For optional brand search setup, see [Payees and logos](payees.md).

## Finance payees and rules

Apply the Finance schema update before publishing the new Workers. Back up each ledger or shard, verify restoration, and pause writes and background work during the cutover. Keep pre-upgrade rule counts and a list of rule IDs, priorities and enabled states for verification. The migration leaves the original transaction text and payee catalog intact. It needs no new credentials, bindings or CONTROL migration.

- On dedicated Finance ledgers, use the existing private per-workspace Wrangler configuration to apply ledger migrations through `0016_payee_rules.sql` to `DB`. Follow the [Finance upgrade checks](payees.md#upgrading-finance).
- New shards use the updated Finance template automatically. For existing Finance shards, verify the cell inventory and schema, including reserve cells. Bring older cells through [the merchant migration](#merchant-icons) first. Use Node 24 to print the SQL for only the cells at migration 0015, one shard at a time.

```sh
node scripts/payee-shard-upgrade.mts CELL_ID_1 CELL_ID_2
```

The script runs offline. Review the namespaced SQL, rehearse against an isolated backup, then apply it once to that shard in an authorized release. Each cell gets two transaction columns and a replacement rules table populated from the prior table. The SQL is a one-time upgrade. If interrupted, inspect each cell's transaction and rule columns and the presence of any temporary `rules_next` table before resuming. Reconcile against the verified backup before proceeding.

Check every cell's rule IDs and count, enabled flags, priority order, transaction counts and balances. Verify a representative historical search and a future-only preview in staging. Deploy the compatible Worker before resuming writes. If recovery is needed, restore the matched database backup and Worker version together while writes remain paused. Preserve any newer changes first.

## Merchant icons

Apply the Budget and Finance ledger migrations before deploying the new Workers, including installations that leave discovery off. For existing shards, generate the SQL locally for each shard separately with Node 24. Use the verified cell IDs for that shard, including unused cells.

```sh
node scripts/merchant-shard-upgrade.mts finance CELL_ID_1 CELL_ID_2
node scripts/merchant-shard-upgrade.mts budget CELL_ID_1 CELL_ID_2
```

Review and apply only the matching product and shard SQL during an authorized upgrade. Rehearse against a backup. The script prints idempotent SQL and never contacts Cloudflare. New shards already contain the tables and triggers.

Budget migration `0010_payee_icon_discovery.sql` restarts discovery only for active ledgers with legacy payee logo URLs. It leaves payees and transactions intact. Apply it to dedicated Budget ledgers during the upgrade. For existing Budget shards at 0009, generate the equivalent SQL with `node scripts/merchant-shard-upgrade.mts budget-rescan CELL_ID_1 CELL_ID_2` and apply it per shard with the new Budget Worker in place. The next normal scan will pick up those payees.

For [merchant discovery](payees.md#merchant-icons), provision a separate `phooey-hosted-merchants` D1 database and a private `phooey-hosted-merchant-icons` R2 bucket. Add `merchantDatabaseId` to the verified local resources manifest. Regenerate with `npm run hosted:configure -- .private/launch/resources.json .private/launch` and regenerate any shard configs. Check that only the portal, Finance and Budget have the merchant bindings. By default the portal runs the five-minute collector. When the existing key lives on Budget, set `merchantCollector` to `budget` in the private release manifest. This runs the collector on Budget’s existing minute schedule and leaves the portal schedule unchanged. Supply `LOGO_DEV_SECRET_KEY` on the collector for automatic search and fallback downloads. Confirm provider limits and privacy disclosures before enabling live processing. Activation will scan historical records. Do not run the launch preparation flow on an existing installation.

For an authorized immediate historical sweep on shared storage, after the new schedules initialize the catalog, insert `('history:budget',0)` and `('history:finance',0)` into `merchant_meta(k,v)` on MERCHANT_DB. These are dispatch offsets. A value of -1 indicates that the queue accepted all pages. Verify scan completion separately on assigned cells by checking for a null cursor in each local merchant_scan and an empty merchant_dirty. The sweep uses normal product queues, access checks and import guards. It never requests bank sync.
