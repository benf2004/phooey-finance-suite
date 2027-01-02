# phooey! budget

A Cloudflare budgeting app for individuals and shared households. The app uses the Finance repository's shared parsers and a dedicated Budget ledger. All amounts are integer minor units. The local sample is synthetic and resets on reload.

**[Self-host Budget on Cloudflare](../../docs/budget-cloudflare.md)** or [deploy all three apps](../../docs/self-hosted.md) with an owner key or individual accounts.

## Local setup

Use Node 24.11 or newer. From the repository root install dependencies with `npm ci` and `npm --prefix apps/budget ci`. Clone the complete release tree, including the root manifests and shared packages. Run `npm --prefix apps/budget run setup:local` to create `apps/budget/.dev.vars` with separate random keys. Keep these out of version control. Existing values are preserved. If you previously copied the example file, replace each blank value with a separate output from `openssl rand -hex 32`.

Run `npm --prefix apps/budget run db:migrate:local` and `npm --prefix apps/budget run dev`. Use the printed local URL. The Owner signs in with ADMIN_KEY. The sample budget opens at `/#demo/budget`. The optional Vite UI server expects a local API on port 8787. Use `npm --prefix apps/budget test` for fixtures and `npm --prefix apps/budget run test:integration` for the Worker rehearsal.

## Cloudflare

Follow [Put Budget online](../../docs/budget-cloudflare.md#put-budget-online) for the full setup, including storage, sign-in keys and deployment. For an existing site, use the [update steps](../../docs/budget-cloudflare.md#existing-installations) to keep the original keys and database.

The scheduled trigger checks hourly. The Owner can choose two daily SimpleFIN sync hours in Connections, defaulting to 06:00 and 18:00 UTC. Configure R2 expiration for exports and stale sync staging, preserving unprocessed imports until they can be resumed. Run the migrations against the correct database before deploying. Confirm that owner login, sign-out, invitation and restore work in a non-production environment first.

Standalone and bundled installations require no hosted subscription. The Owner can connect one SimpleFIN feed, billed separately. See [bank access](../../docs/budget.md#bank-access) before enabling sync. Recipients of a local invitation should keep the link private and save their new access key securely. Treat a local link as a one-time credential. Only hosted invitations verify email ownership.

The GitHub source link provides code. Back up financial data separately. Export from the Owner account for a portable copy of your records. Keep a database backup, private R2 files, and the original secrets separately. A portable export does not include credentials or attachments. Disable all schedules and queue delivery before rehearsing a restore. Verify household IDs, totals, access and sync state before reconnecting. Household deletion removes the active data and retires its assignment. Use new resources for a replacement household.


## Explore the household

**Dashboard** opens at `#budget`. **Budget** keeps the existing `#plan` link. Use **Organize** for categories, payees, rules and tags. Moving a category changes its parent from the start of the current budget period onward, even if you’re viewing a different period in **Budget**. Renaming a category changes its name across all periods.

**Dashboard** and **Reports** share a date range. Choose **This month**, **Last month**, the last 3, 6 or 12 months, **This quarter**, **This year**, **Previous year**, **All time**, or **Custom**. The rolling ranges include the current calendar month. Custom includes both dates.

**Dashboard** shows cash balances through today or the end of the selected range, whichever comes first. The change compares the first and last known closing balances shown. Select one of the top three spending categories to see its transactions. For a full budget period with spending limits, the chart ranks only in-budget purchases. Otherwise it ranks spending across the selected dates.

Use **Customize** beside **Add transaction** to reorder or resize Recent activity, Upcoming, Category watchlist and Savings envelopes. **Restore default layout** shows the 12 most recent transactions alongside the overview. Preferences apply to this household on this device.

Dashboard shows spending limits and rollover for one complete budget period. For other ranges, it shows net cash flow, income and spending. Clearing report filters keeps the date range. Forecasts start today when the range includes today, or on the nearest selected date.

In **Reports → Spending**, open **Watchlist** to compare up to three top spending categories with the previous period. Choose **Edit categories** to save your own list on this device. Select an amount to see the purchases behind it. Budget progress appears when the report covers one full budget period without filters.

Open **Pivot** to group spending by category, account, payee or month. Use the arrows to swap rows and columns. Both views compare whole calendar months with the preceding months and partial ranges with the same number of preceding days.

In **Reports → Net worth**, switch the chart to **Cash balance** to see cash by period. When you add or import posted transactions before an account’s first recorded balance, Budget works backward to the day before the earliest entry. For example, a $50 purchase before a $900 opening balance implies $950 before the purchase if there were no other transactions. Missing entries can affect the estimates. Pending entries stay out, and recorded balances stay fixed.

Open **Accounts** to see the accounts, assets and loans behind net worth. Selecting an account in **Balance breakdown** opens its settings for editors. **Assets & loans** lets you search by name or symbol, update values, record payments and correct individual history entries. **Add loan** tracks principal and interest. A separate payment changes only the loan. Match a posted expense to link the payment to the ledger. Use **Add asset** to track an investment, property, vehicle or other item by value. Vehicles can depreciate automatically from the last recorded value.

On the **Accounts** tab, select a group heading to collapse or expand its accounts. Group totals combine active account balances in the same currency, including accounts excluded from budgeting. Debts reduce the total. Archived accounts and pending transactions stay out. To move an account, edit **Account options → Account group**. Choose **No group** to move it to **Ungrouped**.

The overview estimates earlier account balances from posted transactions. **Balances by date** flags estimates and lists accounts without history when you select a date. A first import covering only part of a period can show daily values for the last week. Missing prices or exchange rates still leave gaps.

In **Overview**, select an asset in **Balance breakdown** to update its price or review past values. **Import prices** lets you preview a CSV when an investment or watchlist item has a symbol. **Exchange rates** appears when a balance included in net worth uses a different currency from the household currency. The **Growth & retirement** calculator uses the selected balance and leaves the ledger unchanged.

Under **Settings → Data**, download an empty CSV or Excel template. Enter expenses as negative amounts and income as positive amounts. Leave Account blank to use the import selection, or enter another active account’s name. Review the matched columns, duplicates and errors before importing.

## Reminders and email

Open **Reminders** to [set up reminders and the weekly digest](../docs/docs/budget/reminders.md). Each household member chooses their own reminder topics. In-app visibility and browser alerts are local. Hosted email preferences follow the signed-in member across devices. Reminder emails list names and dates without amounts. Dismiss and restore individual reminders in the current browser. The separate Monday digest includes amounts and category charts.

See [Budget email delivery](../../docs/budget.md#budget-email-delivery) for configuration and local tests.

## Plan a household budget

Open **Budget → Set up budget** after adding an account or importing transactions. Choose the period and included accounts. Select one or more categories, enter a limit for each and choose **Repeats**. Review the totals and save the limits together. Use **New limit** to add more categories later.

Under **Spending limits**, standalone limits stay visible regardless of rollover. Select a parent category heading to hide or show its limits. For a limit with subcategories, use the chevron to fold the group and the name to open details. **Collapse all** and **Expand all** appear when there are multiple groups. Totals stay visible and count each parent limit once.

**Subcategory limits** fit inside their parent. Choose individual categories or use **Select all subcategories**. For example, set Food to $600 and Dining out to $200. Spending $500 on groceries leaves $100 available for dining. The $200 cap never sets money aside. Each purchase counts once toward the household total.

When you select a parent, the form brings in existing subcategory limits for review. Check the amounts before saving. If Dining out brings $30 of rollover into Food, the period starts with $630 available for Food and up to $230 for Dining out. The budget counts the $30 once. Earlier periods stay intact.

Select a limit amount for a temporary or continuing change. Open the category details and choose **Edit limit** to change subcategories or the rule. For **Reach a balance by date**, enter a **Deadline** on or after the start of the budget period. **Pause until** is optional.

Select the spent amount to inspect the matching purchases. A purchase outside the selected categories appears under **Outside budget** and still counts in Reports.

**Budget → Period & accounts** controls the household calendar, spending accounts and envelope funding accounts. **Move limit** reallocates unused spending capacity between limits. It never changes an account balance.

**Add envelope** sets aside cash for a goal. Pick the categories for purchases, an optional deadline and manual or automatic contributions. The household selects cash accounts and a rolling window for upcoming payments. Available cash always uses today, even when you browse an earlier period. Contributions reserve cash inside Budget. No bank transfer takes place.

If a group of contributions exceeds available cash, **Review funding** suggests amounts in deadline order. Change or skip individual amounts and confirm the group. Until then nothing in that group is reserved. Open an envelope to inspect its history, correct a contribution or release unused funds.

Existing spending targets keep their dates, carry and exceptions. Review any overlaps before automatic funding starts. Existing savings goals keep their previous progress for reference. Choose **Review goal** and explicitly confirm the opening amount, or keep a skipped goal in history.

See the [upgrade and recovery guide](docs/planning-upgrade.md) before updating a running installation.

## Link a transfer

Open either posted entry in **Transactions** and choose **Link the other side**. You can use it even if you already marked that entry as a transfer. Search by account, amount, date or description. Check both sides and choose **Link transfer**.

You can manually link equal and opposite amounts in one account, such as a dividend and its reinvestment. Automatic matches still require different accounts.

The two entries stay in their accounts. Budget excludes the pair from income and spending. Open either side of a matched pair to **Change match** or **Unlink transfer**. Unlinking restores the saved types and categories.

For a shared bill or grant reimbursement, choose **Split and link**. Select up to 30 other posted payments in the same currency and adjust how much each contributes. Confirm any remainder on the starting transaction. Account balances use the full amounts, while spending and income include only the remainders. Open any member and choose **Unlink all** to restore the original entries.

## Data and recovery

In Settings → Data, import statements, review possible duplicates, undo completed imports or export transactions by date and account. The Owner can download a versioned JSON backup, preview changes and merge or replace a household. See the [file reference](../../docs/budget-files.md) for formats and limits.

## Publishing a build

Set `VITE_BUDGET_SOURCE_URL` before building. Use the public URL for the deployed revision of your complete repository, including `packages/`, migrations, build scripts and licenses. Verify that an anonymous user can download and build it. Every Budget build serves `LICENSE.txt`. The sign-in and settings pages link to source on GitHub. The [suite instructions](../../docs/budget.md) cover deployment alongside Finance and Invoicer.
