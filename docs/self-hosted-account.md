# Run Phooey with individual accounts

Use this path for **Finance, Invoicer and Budget with Account sign-in** on your own domain. For a simpler site with a single owner, use the [one-key deployment](self-hosted.md#one-owner-key).

This is a fresh installation. It uses the same Account gateway, Melody login and product Workers as the hosted web apps. People sign in with verified email and password and can add passkeys or two-factor authentication. You can grant access without Stripe. Google, Apple and paid subscriptions need your own provider settings.

Cloudflare's [deploy button](https://developers.cloudflare.com/workers/platform/deploy-buttons/#limitations) deploys one Worker at a time. This setup connects six Workers, so you'll use Wrangler. Only the Account gateway has public routes. It serves seven hostnames and calls private Workers for identity, invitation email and the three products.

## 1. Prepare your domain and email

1. Choose an account in the [Cloudflare dashboard](https://dash.cloudflare.com/). Use [Workers Paid](https://developers.cloudflare.com/workers/platform/limits/) and [activate R2](https://developers.cloudflare.com/r2/get-started/). Review Cloudflare and email charges before proceeding.
2. Choose an active [Cloudflare zone](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) you control. This guide uses `example.com`. Reserve **account**, **finance**, **budget**, **invoicer**, **getfinance**, **getbudget** and **getinvoicer** as subdomains. The last three serve the public product pages. Check that none are already in use. Wrangler attaches them when you publish.
3. [Verify a sending domain in Resend](https://resend.com/docs/dashboard/domains/introduction) and create a [sending-only API key](https://resend.com/docs/dashboard/api-keys/introduction) for it. Choose an address such as `signin@example.com` for shared sign-in verification and recovery. Separately, [enable Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) for a dedicated Budget sender such as `budget@notify.example.com`.
4. Check that the Worker names `my-phooey-portal`, `my-phooey-identity`, `my-phooey-mail`, `my-phooey-finance`, `my-phooey-invoicer` and `my-phooey-budget` are available. Deploying over an existing name can replace that service.

## 2. Download Phooey and sign in to Cloudflare

Follow [Install the tools](self-hosted.md#install-the-tools) through `npx wrangler whoami`. Return here before creating any storage. Stay in the repository root and run each command separately. Replace `YOUR_ACCOUNT_ID` with the Cloudflare account ID you just checked.

```sh
export CLOUDFLARE_ACCOUNT_ID="YOUR_ACCOUNT_ID"
node scripts/self-host.mjs init
```

Open `.private/self-host/site.json` in a text editor. Set `accountId` to the same Cloudflare ID. Set `zone` to your domain without `https://` or a trailing slash. Set `sender` and `resendKey` to your Resend address and key. Keep the entire `.private` folder out of Git and screen sharing.

Set `budgetMailAddress` to the operator’s legal name and current physical postal address on one line, including the country. Check that you can receive mail there and are comfortable disclosing it to recipients. Both Budget senders print this line in every message. This field is required even without weekly emails because this installation supports separate Budget sign-ins, invitations and security notices via Cloudflare Email Sending.

Set `budgetSenderAddress` to your Cloudflare sender mailbox. Remove any legacy `budgetResendKey`. To enable household invitations, reminders and weekly digests, set `budgetHouseholdEmail` to `true`. The private Budget sign-in Worker always gets the restricted email binding. Only shared identity uses `resendKey`. [Budget email delivery](budget.md#budget-email-delivery) explains how unsubscribe links work.

## 3. Create storage

Use **new, empty resources**. Stop on any name conflict. These commands create resources in the selected account.

```sh
npx wrangler d1 create my-phooey-control --no-update-config
npx wrangler d1 create my-phooey-identity --no-update-config
npx wrangler d1 create my-phooey-budget --no-update-config
npx wrangler d1 create my-phooey-finance --no-update-config
npx wrangler d1 create my-phooey-invoicer --no-update-config
npx wrangler kv namespace create my-phooey-identity --no-update-config
```

For [merchant icons](payees.md#merchant-icons), also create an empty `my-phooey-portal-merchants` D1 database and a private `my-phooey-portal-merchant-icons` bucket. Put that database ID in a top-level `merchantDatabaseId` field in `site.json`. No Logo.dev secret is required.

Copy each D1 `database_id` to its matching field under `databases` in `site.json`. For example, `my-phooey-finance` goes in `finance`. Copy the [KV namespace](https://developers.cloudflare.com/kv/get-started/) ID into `kv`. The identity database and KV namespace have different IDs.

| Store | Contents |
| --- | --- |
| `control` | Accounts, access, sessions and workspace assignments |
| `identity` and `kv` | Melody identities, login challenges and signing keys |
| `budget`, `finance` and `invoicer` | One D1 shard per product. Each workspace has its own tables. |

Leave `places` at **10** for ten full-suite workspaces, or choose 1–250 before installation. Each full suite takes one place on each shard. Inviting a household member uses no additional place. This setup creates no extra shards automatically. See [how capacity works](sharded-storage.md#how-many-places-does-a-signup-use).

Check `source` points to the public GitHub revision you are building. Use your fork's full commit URL if you modified the code. Save the file, then create the private file buckets and background queues.

```sh
npx wrangler r2 bucket create my-phooey-finance-files --no-update-config
npx wrangler r2 bucket create my-phooey-budget-files --no-update-config
npx wrangler queues create my-phooey-finance-jobs
npx wrangler queues create my-phooey-budget-jobs
```

## 4. Build and check the deployment

```sh
node scripts/self-host.mjs check
```

This generates private keys and configuration, downloads the pinned Melody source, applies Phooey's login changes and dry-runs all six Workers. It publishes nothing. Wait for **Six dry runs passed**.

Review `.private/self-host/portal.json`. Check all seven domains, the Cloudflare account ID and the database bindings. Check that `client.sql` lists only your own `https://account.example.com/cloud/callback` for the Phooey login client.

**Back up `site.json` and `installation.json` in encrypted storage now.** They hold the original resource IDs, signing keys, encryption keys and shard assignments. Never generate replacement keys for an existing installation.

## 5. Initialize storage and deploy the private Workers

```sh
node scripts/self-host.mjs storage
```

Confirm only the intended databases. This one-time command checks the empty stores, applies Account and Melody migrations, registers your callback and initializes the signing keys, Finance bucket marker and three product schemas. Stop if it fails partway through. Inspect the named resource and preserve the installation files before recovery. Never run the normal one-key migrations against these databases.

```sh
node scripts/self-host.mjs services
```

This publishes identity, Invoicer, Finance, Budget and invitation mail with their own bindings and secrets. Verify in **Workers & Pages** that these five Workers have no public routes or preview URLs. Each product checks its shard on a one-minute schedule.

## 6. Publish the gateway

```sh
node scripts/self-host.mjs publish
```

The first publication requires a successful check from **all three** product Workers within the last five minutes. If checks are pending, wait a minute and repeat `publish`. If they remain pending, check the scheduled triggers, D1 bindings and Worker logs. Leave the shards closed until the checks pass.

The command publishes the gateway and attaches the seven custom domains. Wait for HTTPS to work, then open the signup URL it prints.

## 7. Create your administrator account

1. Register your own email at `https://account.example.com/cloud/signup`. Enter the emailed code, complete your profile and set a password. You can skip checkout.
2. Open `https://account.example.com/cloud/account` and expand **Account ID**. Copy the ID from your own signed-in account. This differs from the Cloudflare ID.
3. Replace the placeholder below with that ID. The command grants the first administrator role only once. Signing up first never grants it automatically.

```sh
node scripts/self-host.mjs admin YOUR_PHOOEY_ACCOUNT_ID
```

Reload the Account page. Look for **Administrator · Full access included**. Open Finance, save a test account and refresh. Open Invoicer and preview a draft. Open Budget, save a test balance and sign out. Confirm all three apps require sign-in again.

## 8. Give other people access

Open **Manage hosted accounts → Create a free account**. Enter the person's email and share the signup link privately. They must verify that email to claim access. Check with a second test account that each person sees only their own records. To share the same budget, use **Settings → Household & sharing** in Budget instead.

The public signup and pricing pages still reflect Phooey's hosted plans. Without Stripe, use administrator grants for workspace access. Review branding, prices, support and legal links before offering the service to customers.

### Optional providers

Add these top-level fields to `site.json` before running `check`. Use credentials registered for your own domains.

- **Google** — Set `googleLoginClient` to your web client ID. Register `https://account.example.com` as the JavaScript origin.
- **Apple** — Set `appleLoginClient` and `appleSecret` to your Services ID and client secret. Register `https://account.example.com/identity/v1/authorize-apple` as the return URL.
- **Stripe** — Add a `stripe` object with `bundle`, `finance` and `budget` price IDs, `secret` for the API secret and `webhook` for the webhook signing secret. Follow the [plan requirements](hosted-launch.md#product-plans). Test checkout, cancellation and renewal in test mode. Send [billing events](hosted-launch.md#set-up-a-commercial-environment) to `https://account.example.com/cloud/webhook`.

This guide covers the web suite. Native apps need their own builds, registered identifiers and callbacks. The production launch scripts and commercial account edge are specific to Phooey's domains. Keep using `scripts/self-host.mjs` for this installation.

## Updates and recovery

Keep encrypted backups of all five databases, the identity KV namespace, private files, `site.json`, `installation.json` and the working revision. Keep a record of pending jobs. Restore and test on isolated resources with schedules, queue delivery and outbound integrations disabled. Recover an individual workspace from an isolated copy. Restoring a whole shard rolls back everyone on it.

For an update with unchanged schemas, keep the same domain, account, IDs, capacity and keys. Update `source`, reinstall dependencies and repeat `check`, `services` and `publish` from the same release. Avoid switching builds between these commands. Skip `init`, `storage` and `admin`. Recheck sign-in, membership, totals and invoices.

For the Budget email update, add `budgetMailAddress` before `check`, apply CONTROL migration `0038_budget_email_recipients.sql` before upgrading the Workers and follow the [mail rollout checks](budget.md#unsubscribe-and-release-checks). Preserve the recipient table when restoring data.

If schemas changed, plan the [coordinated upgrade](sharded-storage.md#coordinated-maintenance-window) before deploying. The fresh installer does not upgrade existing namespaces or import one-key data. A code rollback cannot undo database changes.
