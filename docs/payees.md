# Payees and logos

## Finance

Save a name, its bank aliases, a category and tags in Payees. Matching ignores case, common card processor prefixes and trailing store identifiers. A renamed payee keeps its previous name as an alias. Search matches the original description as well as the displayed name. The directory is stored in each workspace’s settings and is part of a portable backup.

For a new manual, imported or synced transaction, an explicit category wins. Finance checks the existing rules in priority order before filling a missing category from the payee. A saved default must match the transaction type. Omitting tags allows a payee default. A deliberately empty tags field stays empty. Transfers and splits keep their own assignments.

Correcting a transaction in the register offers to save the category as the payee’s default. This is optional. Undo also reverts a default saved in the same step, with revision checks for subsequent edits. Saving a default leaves historical transactions alone. An unreviewed pending hold with no category can be classified when the bank replaces its temporary description on settlement.

## Statement descriptions

Finance and Budget read the SimpleFIN payee separately from the statement description. Budget can also map both columns in CSV files. An explicit note wins. Otherwise, the register shows the original statement text as the note when the payee differs. Saved aliases take precedence over removing a location. For example, “Chili’s Orem UT” displays as “Chili's” with the original statement in Note. Location detection is a best effort for US city and state suffixes. It does not perform fuzzy matching against saved payees.

## Merchant icons

Both apps work without provider credentials. Demos use local artwork. A Budget icon or a Finance domain override takes priority. The local domain list started with [MoneyMatter’s brand seed](https://github.com/benf2004/moneymatter-cloudflare-workers/blob/88ae700c865fa3ffb174ea9c91571ebf210f864a/packages/shared/src/const/brand-logos-seed.json).

Budget and Finance use the same directory within one installation. The initial mapping covers 308 domains. Web, iPhone and iPad clients ask their own authenticated API for matching asset IDs. Native clients cache previously loaded icons on the device. Missing images show initials. Icons never change balances, categories, names or transaction records.

### Discovery and privacy

Account maintenance and app activity start a resumable scan of saved payees and historical transactions. A local change queue also captures new and edited transactions, including bank and CSV imports. Scans wait for imports, skip transfers and pending entries, and process up to 200 historical transactions and 100 queued changes at a time. Restores replace the scan state. The local ledger resolves aliases and suppresses private overrides before submitting candidates.

An unknown name needs a business indicator such as “Coffee” or “Hardware” to qualify. The filter excludes transfer terms, contact details, sensitive terms and ambiguous names. It can miss businesses or accept an identifying name. The directory stores cleaned business names, domains, matching decisions and icon processing state. It has no customer, workspace or transaction identifier. A Finance domain override queues only the domain and stays separate from the shared name mapping. Shared entries can outlive the originating ledger. Review the deployment's disclosure before enabling historical processing.

The collector runs every five minutes by default. A hosted Budget collector uses its existing minute schedule. Each hosted run starts up to eight sequential name searches and up to 20 website checks, with three websites in flight at most. Slow sites or provider limits can reduce throughput. Standalone collectors still check one name and one site per run. It checks HTTPS icon links, web manifests, touch icons and favicon files. It rejects small, non-square, flat or unusable files and skips recognized placeholder paths. Cloudflare Images generates square WebP files up to 96 pixels wide. Only the collector contacts merchant sites. Keep the last successful file on a failed refresh.

### Installation

- Apply Budget migration `0009_merchant_scan.sql` and Finance migration `0015_merchant_scan.sql` to the respective ledgers before upgrading. For existing sharded deployments, follow [the hosted steps](hosted-launch.md#merchant-icons).
- Supply a separate empty D1 database as `MERCHANT_DB`, a private R2 bucket as `MERCHANT_ICONS` and the `IMAGES` binding. These appear in the standalone and suite Wrangler templates. Replace all placeholder IDs. The collector initializes its own tables. Never run ledger migrations on the merchant database.
- Keep the directory independent for each installation. No Logo.dev key or Phooey hosted service is needed for favicons. Normal [Cloudflare Images usage limits](https://developers.cloudflare.com/images/pricing/) and hosting costs apply. To run without icon storage, omit all three merchant bindings and the five-minute collector trigger. Older deployments with only `LOGO_DEV_PUBLISHABLE_KEY` retain direct CDN images for known or explicitly saved domains.
- Optionally set `LOGO_DEV_SECRET_KEY` as a Worker secret on the collector only. That is the standalone app, the combined suite Worker or the hosted collector (Account portal or Budget). Never put a secret in client variables, a manifest or a publishable-key field. Supplying a key enables [Search](https://www.logo.dev/docs/api-reference/search/search-brands) for cleaned unresolved names and [API downloads](https://www.logo.dev/docs/platform/self-hosting) for domains without suitable favicons. Only the returned download file is cached. Never copy CDN responses.
- Logo.dev handles [credits and billing](https://www.logo.dev/pricing). Pay-as-you-go can incur charges. Phooey adds no separate spending cap. A 402 pauses API calls with a daily retry, a 429 backs off and a 202 rechecks pending work after the suggested interval. Favicon collection continues independently. Keep [Logo.dev attribution](https://www.logo.dev/docs/platform/attribution) visible on the [privacy page](https://legal.phooey.foo/privacy/).

### Admin review

Open **Hosted accounts → Merchants** to search names and domains. **Needs review** lists unresolved businesses. A single exact name with a matching domain label can publish automatically. Paste a website URL or enter the official domain to approve or correct a match. The editor drops the scheme, leading `www.`, path, query and fragment, and retains other subdomains. **Refresh icon** queues a new download. **Reject** removes the match and prevents resubmission. A later admin approval can restore it. Concurrent changes require reloading the row. Standalone installations can operate without this dashboard.

#### Bulk domain review

Open **Merchants → Bulk CSV** to download unresolved businesses across all pages, including queued searches. Each file has up to 1,000 rows and only two columns, `merchant` and `domain`. Review the names before sharing them with an external service. The dashboard includes a suggested prompt for an AI assistant.

Fill only the domain column. Leave uncertain rows blank. Upload the completed CSV (up to 1 MiB) to preview the normalized domains. Uncheck questionable matches before choosing **Approve selected**. Duplicate names, invalid websites, unknown names and previously resolved or rejected merchants are skipped. The server rechecks each revision before it publishes a mapping and queues any missing icon. The upload never creates merchants or changes transactions.
