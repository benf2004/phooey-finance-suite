# Self-host Budget alone on Cloudflare

Run **phooey! budget** for one household in your own Cloudflare account. You'll get a private household ledger at a public HTTPS address that you can open from any device. You don't need a Phooey subscription, a bank connection or a custom domain.

For all three apps, follow the [suite guide](self-hosted.md). For an existing Budget site, use the [update steps](#existing-installations).

## Put Budget online

### 1. Prepare your Cloudflare account

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/) and choose the account that will own the household data.
2. Open **Workers & Pages**. Choose a [workers.dev subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) if prompted. This becomes part of your site address.
3. Use [Workers Paid](https://developers.cloudflare.com/workers/platform/limits/) for Budget's 30-second CPU limit and [activate R2](https://developers.cloudflare.com/r2/get-started/). Review the charges before continuing.

### 2. Save two secrets

In your password manager, generate **two different random 64-character strings** of letters and numbers. Save them under these names and keep a secure backup.

| Secret | What it's for |
| --- | --- |
| `ADMIN_KEY` | Your Owner access key. Use it to sign in to Budget. |
| `BUDGET_SECRET` | Protects saved bank connections. Keep the original value when updating the site. |

During deployment, enter these values only in Cloudflare's Worker secret fields or at Wrangler's secret prompts. Keep them out of Git, build logs and configuration files.

Continue with [Wrangler](#deploy-with-wrangler) after reviewing these resource names.

## Where your data lives

Cloudflare runs Budget even when your computer is off. Each binding below is the name Budget uses to find a resource in your account.

| Resource | Default name | Binding | Purpose |
| --- | --- | --- | --- |
| Worker | `phooey-budget` | — | Serves the website and runs scheduled tasks |
| D1 database | `phooey-budget` | `DB` | Stores household records and membership |
| D1 database | `phooey-budget-merchants` | `MERCHANT_DB` | Independent [merchant directory](payees.md#merchant-icons) |
| Private R2 bucket | `phooey-budget-merchant-icons` | `MERCHANT_ICONS` | Cached square icons |
| Private R2 bucket | `phooey-budget-files` | `FILES` | Holds files and recovery copies |
| Queue | `phooey-budget-jobs` | `JOBS` | Processes background jobs such as imports |

Keep R2 private. Set [retention rules](budget-files.md#backups-and-recovery) for staging files and recovery copies, preserving unfinished imports. For a second household with private records, use a separate Worker, database, bucket, queue and secrets.

## Back up your data

As Owner, open **Settings → Data → JSON backup → Download backup**. Store the unencrypted file securely outside the project. Repeat regularly and before every update.

A JSON backup leaves out membership, credentials, attachments and pending jobs. For full recovery, also back up your [D1 database](https://developers.cloudflare.com/d1/best-practices/import-export-data/), private R2 files, configuration and release revision. Store the two secrets separately. [Test recovery](budget.md#backup-restore-and-deletion) on isolated resources with schedules and queue delivery disabled.

## Deploy with Wrangler

Complete [steps 1 and 2](#put-budget-online) first. These commands create resources in your Cloudflare account. Run one line at a time and stop if a command fails.

### Install the tools

Install [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/en/download) 24.11 or newer, which includes npm. On macOS or Linux, open Terminal. On Windows, use [Ubuntu in WSL](https://learn.microsoft.com/en-us/windows/wsl/install) and install both tools inside Ubuntu.

```sh
git --version
node --version
npm --version
```

Each command should print a version. Download the full repository for Budget's shared packages. If you already have a checkout, open its top folder and start at `npm ci`.

```sh
cd ~
git clone --branch main https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/budget ci
```

### 1. Connect to Cloudflare

Stay in the top `phooey` folder. Approve Wrangler's sign-in request in your browser, then check the account name and ID.

```sh
npx wrangler login
npx wrangler whoami
```

If you have multiple accounts, set `export CLOUDFLARE_ACCOUNT_ID="YOUR_ACCOUNT_ID"` in this terminal, replacing the placeholder with the intended ID.

### 2. Create storage and a queue

Check that the [default names](#where-your-data-lives) are unused in that account. Choose new names in both the commands and the configuration if needed.

```sh
npx wrangler d1 create phooey-budget --no-update-config
npx wrangler d1 create phooey-budget-merchants --no-update-config
npx wrangler r2 bucket create phooey-budget-merchant-icons --no-update-config
npx wrangler r2 bucket create phooey-budget-files --no-update-config
npx wrangler queues create phooey-budget-jobs
```

Copy both D1 IDs and keep their database names. Run `npx wrangler d1 list` to find it again.

### 3. Connect the database and check the build

Open [apps/budget/wrangler.jsonc](../apps/budget/wrangler.jsonc). Replace `00000000-0000-0000-0000-000000000002` with your Budget D1 ID and the placeholder ending in `003` with the merchant D1 ID, keeping the quotes. If you renamed resources, update `name`, `database_name`, `bucket_name` and both `queue` entries as needed. Keep the binding names unchanged.

For an unchanged public release, run these lines in the same terminal. If you changed the code, use [your published revision](budget.md#promo-and-release-source) for the source link.

```sh
export VITE_BUDGET_SOURCE_URL="https://github.com/benf2004/phooey-finance/tree/$(git rev-parse HEAD)"
npm --prefix apps/budget run check:deploy
```

This dry run publishes nothing. Check that `DB`, `FILES` and `JOBS` match your new resources.

### 4. Upload the two secrets

Run each command separately. Paste the matching value from your password manager **at the prompt**. [Saving a secret](https://developers.cloudflare.com/workers/configuration/secrets/) changes the live Worker. Confirm creation only for the intended new Worker.

```sh
npx wrangler secret put ADMIN_KEY --config apps/budget/wrangler.jsonc --env=""
npx wrangler secret put BUDGET_SECRET --config apps/budget/wrangler.jsonc --env=""
```

### 5. Publish Budget

```sh
npm --prefix apps/budget run deploy
```

Keep `--prefix apps/budget` in the command. It builds Budget, updates the remote database and publishes the Worker. Confirm migrations only for your intended database. Open the printed HTTPS address and [check your household](#sign-in-and-check-your-household).

## Sign in and check your household

1. Select **Sign in**. Paste the value you saved as `ADMIN_KEY` into **Access key**. The sample budget on the welcome page resets when you leave.
2. Set your time zone and currency in **Settings**. Add a manual account with a starting balance, then sign out and back in. Check that the account and balance are still there.
3. [Download your first backup](#back-up-your-data). You can now [set spending limits](budget.md#first-household) or [connect SimpleFIN](budget.md#bank-access), which is billed separately.

To share the household, open **Settings → Household & sharing**, choose **Viewer** or **Editor** and send the invitation privately. Anyone with the link can claim it once within 24 hours. Have the recipient save their own access key. **Never share the Owner key.** Everyone in the household can see its full financial history.

## Existing installations

Create the two merchant resources above for [automatic icons](payees.md#merchant-icons) before the first upgrade. [Back up first](#back-up-your-data) and review the [Budget upgrade checks](../apps/budget/docs/planning-upgrade.md). Carry over your Worker name, routes, D1 ID, bucket, queue and secrets. Verify the account and database, repeat the [source link and dry run](#3-connect-the-database-and-check-the-build), then [publish](#5-publish-budget). Check balances and household access.
