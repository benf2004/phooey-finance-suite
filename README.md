<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/finance/public/business/assets/phooey-dark.svg">
    <img src="apps/finance/public/business/assets/phooey.svg" width="190" alt="phooey!">
  </picture>
</h1>

<p align="center">Three open-source apps for managing money at home and at work.</p>

<p align="center">
  <a href="https://getbudget.phooey.foo/"><img src="docs/readme/budget.png" width="232" alt="phooey! budget — Plan household spending"></a>
  <a href="https://getfinance.phooey.foo/"><img src="docs/readme/finance.png" width="232" alt="phooey! finance — Track business profit"></a>
  <a href="https://getinvoicer.phooey.foo/"><img src="docs/readme/invoicer.png" width="232" alt="phooey! invoicer — Bill clients and track payments"></a>
</p>

<p align="center">Much of the design you see in phooey! comes from <a href="https://github.com/letehaha/moneymatter"><strong>MoneyMatter</strong></a>.</p>

<p align="center">
  <a href="https://docs.phooey.foo/">Help center</a> ·
  <a href="#self-hosting">Self-hosting</a> ·
  <a href="#contributing">Contributing</a>
</p>

## phooey! budget - for web and iOS

How much can you spend on groceries before payday? Budget shows what you planned, what you spent, and what's left. You can plan on your own or share a budget with your household.

<picture>
  <source media="(max-width: 540px)" srcset="docs/readme/budget-dashboard-mobile.png">
  <img src="docs/readme/budget-dashboard.png" alt="Budget dashboard showing the cash balance over December and $841.11 left to spend">
</picture>

- Set spending limits and choose whether unused money rolls over to next month.
- Schedule bills so you can plan around upcoming payments.
- Save for a trip in a separate envelope while the money stays in your bank account.

[Explore phooey! budget](https://getbudget.phooey.foo/) · [Create your first budget](https://docs.phooey.foo/budget/create-a-budget/)

## phooey! finance - for web

See what your business earned after expenses. Finance brings your bank and card transactions together so you can follow your profit month by month and find the receipts behind the numbers.

<picture>
  <source media="(max-width: 540px)" srcset="docs/readme/finance-overview-mobile.png">
  <img src="docs/readme/finance-overview.png" alt="Finance overview comparing monthly income and expenses, with $62,576 in net cash flow for the year to date">
</picture>

- Enter transactions by hand, import a bank statement, or connect your bank through SimpleFIN.
- Automatically sort recurring expenses like software subscriptions.
- [Match transfers](https://docs.phooey.foo/finance/link-transactions/) so you don't count purchases twice when you pay your credit card bill.
- Estimate quarterly taxes and download a year-end spreadsheet along with your receipts.

[Explore phooey! finance](https://getfinance.phooey.foo/) · [Import a bank statement](https://docs.phooey.foo/finance/import-csv/)

## phooey! invoicer - for web

Turn a list of hours, materials, or services into a PDF you can send to a client. When a payment comes in, record it in Invoicer to see who still owes you money.

<picture>
  <source media="(max-width: 540px)" srcset="docs/readme/invoicer-invoices-mobile.png">
  <img src="docs/readme/invoicer-invoices.png" alt="Invoicer showing draft, overdue, paid, and issued invoices with $2,900 outstanding">
</picture>

- Save customer details and reuse your logo and layout on the next invoice.
- Add discounts, taxes, and payment terms, then preview the PDF before you issue it.
- Record partial payments and see which invoices are overdue.

[Explore phooey! invoicer](https://getinvoicer.phooey.foo/) · [Create your first invoice](https://docs.phooey.foo/invoicer/create-invoice/)

## Help center

Visit the [phooey! help center](https://docs.phooey.foo/) for step-by-step guides with pictures. Learn how to [set up a savings envelope](https://docs.phooey.foo/budget/savings-envelopes/), [connect a bank](https://docs.phooey.foo/simplefin/), or [download an invoice](https://docs.phooey.foo/invoicer/preview-download/).

## Self-hosting

Self-hosting means running your own copy of phooey! in your Cloudflare account. You manage access and backups. You don't need a phooey! subscription, but Cloudflare and optional bank syncing can cost money.

The [self-hosting guide](docs/self-hosted.md) walks you through setup and backups.

| If you want to… | Follow this guide |
| --- | --- |
| Run all three apps for yourself | [Set up one owner key](docs/self-hosted.md#one-owner-key) |
| Give people separate logins and private workspaces | [Set up individual accounts](docs/self-hosted-account.md) |
| Run just the household budget | [Set up Budget on its own](docs/budget-cloudflare.md) |

Keep the owner key private. To share your household budget, invite people from **Settings → Household & sharing** in Budget. They won't have access to your business records.

If you already run phooey! yourself, [check the upgrade steps](docs/self-hosted.md#existing-installations) before making changes.

## Tech stack

- **Web** — React and TypeScript power all three apps. Vite builds the browser files.
- **iPhone and iPad** — Budget and Finance use SwiftUI. Budget shares its calculation rules with the web app.
- **Hosting** — Cloudflare Workers run the apps. D1 stores records, R2 stores files, and Queues handle background work like imports.

[How the apps fit together](docs/architecture.md) · [Repository map and test commands](AGENTS.md)

<details>
<summary>Try all three apps on your computer with sample data</summary>

### 1. Install

Use Git and Node.js 24.11 or newer in a macOS, Linux, or Windows Subsystem for Linux terminal. [Help installing the tools](docs/self-hosted.md#install-the-tools)

```sh
git clone https://github.com/benf2004/phooey-finance.git phooey
cd phooey
npm ci
npm --prefix apps/invoicer ci
npm --prefix apps/budget ci
```

### 2. Try the demo

```sh
npm run preview:demo
```

Open [the local demo](http://127.0.0.1:5174/preview). You can edit sample transactions, try savings envelopes, and download a watermarked invoice without signing in or setting up Cloudflare.

Bank connections, uploads, imports, and background exports are off in the demo. Press Ctrl+C to stop it. Restarting resets the sample data.

### 3. Run your own local workspace

To keep changes between sessions, stop the demo and follow the instructions for [all three apps](docs/budget.md#local-suite) or [Budget alone](apps/budget/README.md#local-setup). For Finance and Invoicer together, run these commands from the project folder.

```sh
npm run setup:local
npm run migrate:self-hosted:local
npm run dev:self-hosted
```

Open the address printed in the terminal and sign in with `ADMIN_KEY` from `.dev.vars`. Open Invoicer from the sidebar. Local data stays in `.wrangler/`.

For more detail, see the [development workflow](docs/monorepo.md), [backup and recovery guide](docs/operations.md), and [hosted deployment guide](docs/cloudflare-quickstart.md).

</details>

## Contributing

Small contributions are welcome. Fix a typo, clarify one step in a guide, or tackle one bug. Keep each pull request focused on a single change and tell us how you checked it. Use sample data in screenshots.

phooey! and **all contributions** are licensed under the [GNU AGPL version 3 only](LICENSE).

## Credits

### MoneyMatter

phooey! reuses and adapts much of [MoneyMatter’s interface design](https://github.com/letehaha/moneymatter). In Budget, for example, you can select your grocery limit to change it or select the amount spent to see the purchases behind it.

MoneyMatter also shaped our icon picker and provided the starting point for our [list of merchant websites](docs/payees.md#optional-web-logos). Thank you to [everyone who contributed to MoneyMatter](https://github.com/letehaha/moneymatter/graphs/contributors) for sharing this work.

### Logo.dev

[Logo.dev](https://www.logo.dev/) supplies the optional business logos shown in Budget and Finance.
