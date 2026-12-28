# Self-host Phooey on Cloudflare

Run **Finance, Invoicer and Budget** in your own Cloudflare account. Choose how people will sign in before you create any resources.

| | [One owner key](#one-owner-key) | [Individual accounts](self-hosted-account.md) |
| --- | --- | --- |
| Best for | One person managing their own finances and invoices | People who need separate logins and private workspaces |
| Sign-in | One key for all three apps. Budget also supports household invitations. | Verified email and password, password resets, passkeys and two-factor authentication |
| Deployment | One Worker at a `workers.dev` address | An Account gateway and five private Workers on your own domain |
| Storage | One D1 database per app | One shard per app, plus Account and identity storage |
| Setup | Deploy button or Wrangler | [Set up Account and the three apps](self-hosted-account.md) with Wrangler |

Both options use Cloudflare services that can incur charges. Neither requires a Phooey subscription. If you only want a household budget, see [Budget alone](budget-cloudflare.md). If you already have a site, read [Existing installations](#existing-installations) first.

## One owner key

**Anyone with the owner key can read and change all three apps.** Keep it to yourself. To share Budget, invite household members from inside Budget. For separate business logins or independent households, choose [individual accounts](self-hosted-account.md).

### 1. Prepare Cloudflare

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/) and select the account that will own your data.
2. Open **Workers & Pages** and set up a [workers.dev subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) if prompted. You don't need to buy a domain.
3. Use [Workers Paid](https://developers.cloudflare.com/workers/platform/limits/) for the supplied CPU limit and [activate R2 storage](https://developers.cloudflare.com/r2/get-started/). Review the charges before continuing.

### 2. Save three secrets

Only `ADMIN_KEY` is used to sign in. Save all three values separately in a password manager and keep a secure backup.

| Worker secret | How to make it | What it does |
| --- | --- | --- |
| `ADMIN_KEY` | Generate 64 random letters and numbers. | Grants owner access to all three apps. |
| `ENCRYPTION_KEY` | Generate 32 random bytes encoded in Base64. | Protects Finance bank connections. |
| `BUDGET_SECRET` | Generate another independent 64-character random string. | Protects Budget bank connections. |

To generate all three, run these commands in a private terminal with OpenSSL. Copy the output of each line in table order. Keep the trailing `=` on the Base64 value.

```sh
openssl rand -hex 32
openssl rand -base64 32
openssl rand -hex 32
```

Keep secrets out of Git, build settings and `wrangler.jsonc`. Losing an encryption secret can make saved bank credentials unreadable.

### 3. Deploy the suite

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/benf2004/phooey-finance/tree/main/deployment/suite)

1. Click the button, select your Cloudflare account and connect GitHub or GitLab. Cloudflare copies the [suite template](../deployment/suite) into a repository you control. Prefer the terminal? Use [Wrangler](#deploy-the-suite-with-wrangler) instead.
2. Choose an unused Worker name. The default is `phooey-suite`. Reusing a name can replace an existing site.
3. Review the resources below. Use new databases, private buckets and queues. If you rename the Budget queue, also set `BUDGET_QUEUE` to its exact name so background jobs reach Budget.
4. Paste each value from step 2 into its matching **Worker secret** field. Confirm the build and deploy commands are `npm run build` and `npm run deploy` in the template repository.
5. Select **Deploy**. Cloudflare provisions the resources. The template builds a pinned release, applies all three sets of database migrations and publishes the Worker. Bookmark the HTTPS address when it succeeds.

| App | D1 database | Private R2 bucket | Queue |
| --- | --- | --- | --- |
| Finance | `phooey-finance` (`DB`) | `phooey-finance-files` | `phooey-finance-jobs` |
| Invoicer | `invoicer` (`INVOICER_DB`) | — | — |
| Budget | `phooey-budget` (`BUDGET_DB`) | `phooey-budget-files` | `phooey-budget-jobs` |
| Merchant icons | `phooey-suite-merchants` (`MERCHANT_DB`) | `phooey-suite-merchant-icons` | — |

### 4. Check all three apps

1. **Finance** — Open the Worker address. Enter the value of `ADMIN_KEY` in **Admin key**. Create a manual account, refresh and check its balance.
2. **Invoicer** — Open it from Finance or add `/invoicer/` to the address. It shares your Finance session. Save a draft and preview the PDF.
3. **Budget** — Open `/budget/`, select **Sign in** and enter the same owner key in **Access key**. Set your time zone and currency. Add a test account and check that it stays saved after you sign out and back in.

Finance and Invoicer sign out together. Budget has a separate session. On a shared device, sign out of both sessions. Your three ledger databases stay separate. Budget and Finance share a [merchant icon directory](payees.md#merchant-icons) on your own installation. Saving an invoice won't create a Finance transaction.

To invite someone into Budget, open **Settings → Household & sharing** and choose **Viewer** or **Editor**. Send their one-time link privately. It expires after 24 hours. Have them save their personal key. They can see the household's full history, with no access to your business apps.

### 5. Back up your data

- **Finance** — Finish imports, then open **Settings → Data → Export & backup → Full backup**.
- **Budget** — As Owner, open **Settings → Data → JSON backup → Download backup**.
- **Invoicer** — [Export the Invoicer D1 database](https://developers.cloudflare.com/d1/best-practices/import-export-data/) separately. It holds customers, invoices and numbering.

Store exports securely outside the project. For full recovery, back up all four databases, all three private buckets, the release revision, the Worker configuration and the original secrets. Keep secrets separate from data. See [Finance recovery](operations.md) and [Budget recovery and file retention](budget-files.md#backups-and-recovery). Keep all buckets private and preserve unfinished imports.

## Deploy the suite with Wrangler

Skip this section if you used the button. Complete [steps 1 and 2](#one-owner-key) first.

### Install the tools

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) 24.11 or newer, including npm. Use Terminal on macOS or Linux. On Windows, install both tools inside [Ubuntu in WSL](https://learn.microsoft.com/en-us/windows/wsl/install). Run one line at a time and stop if a command fails.

```sh
git clone --branch main https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/budget ci
npm --prefix apps/invoicer ci
npx wrangler login
npx wrangler whoami
```

Approve sign-in in your browser. Verify the account ID. If you have multiple accounts, run `export CLOUDFLARE_ACCOUNT_ID="YOUR_ACCOUNT_ID"` with the intended ID. Stay in the repository root.

**Setting up individual accounts?** [Continue with Account storage](self-hosted-account.md#3-create-storage). The commands below are for the one-key Worker only.

### Create the resources

Check that `phooey-suite` and the names below are unused. Save each D1 `database_id` with its database name.

```sh
npx wrangler d1 create phooey-finance --no-update-config
npx wrangler d1 create invoicer --no-update-config
npx wrangler d1 create phooey-budget --no-update-config
npx wrangler d1 create phooey-suite-merchants --no-update-config
npx wrangler r2 bucket create phooey-suite-merchant-icons --no-update-config
npx wrangler r2 bucket create phooey-finance-files --no-update-config
npx wrangler r2 bucket create phooey-budget-files --no-update-config
npx wrangler queues create phooey-finance-jobs
npx wrangler queues create phooey-budget-jobs
```

In [wrangler.suite.jsonc](../wrangler.suite.jsonc), replace the four `database_id` placeholders. Use the merchant database for `MERCHANT_DB`. Match `DB` to Finance, `INVOICER_DB` to Invoicer and `BUDGET_DB` to Budget. Keep the binding names. If you chose different resource names, update them throughout the file, including both queue entries and `BUDGET_QUEUE`.

### Check the build and publish

For an unchanged public release, run these lines in the same terminal. For a modified build, use [your published revision](budget.md#promo-and-release-source).

```sh
export VITE_BUDGET_SOURCE_URL="https://github.com/benf2004/phooey-finance/tree/$(git rev-parse HEAD)"
npm run build:suite
npx wrangler deploy --dry-run --config wrangler.suite.jsonc
```

Check for four databases, three buckets and two queues. Run each [secret command](https://developers.cloudflare.com/workers/configuration/secrets/) separately and paste the matching value at the prompt. Saving a secret changes the live Worker. Confirm creation only for the intended new site.

```sh
npx wrangler secret put ADMIN_KEY --config wrangler.suite.jsonc
npx wrangler secret put ENCRYPTION_KEY --config wrangler.suite.jsonc
npx wrangler secret put BUDGET_SECRET --config wrangler.suite.jsonc
npm run deploy:suite
```

Verify each database before confirming migrations. Open the printed HTTPS address and [check all three apps](#4-check-all-three-apps).

## Existing installations

[Back up first](#5-back-up-your-data). Keep the Worker name, routes, database IDs, buckets, queues and all secrets. Rolling back code won't undo migrations.

When upgrading from a version without [merchant icons](payees.md#merchant-icons), create only the merchant D1 database and private R2 bucket listed above. Fill in the new database ID and keep the Images binding and five-minute trigger to start independent favicon discovery. If using the deployment button, update the source pin to a published release containing the matching Worker code.

- **Button** — In your template repository, compare the new release's `wrangler.suite.jsonc` with `wrangler.jsonc`. Preserve your bindings and the template's `source/` paths. Change `revision` in `build.sh` to the full public commit ID. Pushing to the connected production branch can trigger a live deployment.
- **Wrangler** — Carry over your configuration, reinstall dependencies, repeat the source link and dry run, then use `npm run deploy:suite`. Reuse all existing resources and secrets.
- **Finance and Invoicer only** — Follow the [suite upgrade](budget.md#upgrade-a-self-hosted-suite) before adding Budget. Both bundles default to the same Worker name.
- **Individual accounts** — Use the [Account maintenance instructions](self-hosted-account.md#updates-and-recovery). Never apply the one-key migrations to a shard.

Changing sign-in models requires a separate data migration. A fresh Account deployment starts empty. Keep your existing site and backups until you've verified ownership, balances, invoices, files and access on the replacement.
