# Payees and logos

## Finance

The Payees page groups names observed in the ledger. An unrecognized bank name is available for setup without creating a saved payee. Ignore removes it from the suggestions. Saved payees can supply a category, tags, website and bank aliases.

| Bank text | Alias | Match | Displayed payee |
| --- | --- | --- | --- |
| ACH ROBINHOOD CCB 300 | ROBINHOOD CCB | Contains | Robinhood |
| Ch JesusChrist #405 | Ch JesusChrist | Starts with | The Church of Jesus Christ of Latter-day Saints |
| RIDGE COFFEE | Ridge Coffee | Exact match | Ridge Coffee Roasters |

Case and repeated spaces are ignored. A saved name or exact alias takes priority over a prefix, followed by a contains match. Longer aliases win within the same mode. Equal competing aliases leave the name unresolved. Older Finance aliases keep their cleaned-name matching, including processor and trailing location handling. Search includes both the bank text and displayed payee.

For new manual, imported or synced entries, Finance recognizes the payee, runs the first matching enabled rule in ascending priority, and fills in missing fields from the resulting saved payee. Rules can test the recognized payee, bank merchant or statement description. They can set a payee, category, tags or a combination. Explicit values win, including an intentionally empty tags array. Default categories must match the transaction type. Transfers and splits keep their assignments. An unreviewed hold with no category can be classified when the bank replaces the temporary description on settlement.

A one-time rename leaves the original bank fields intact. Remembering a name and saving the current edit are atomic. The editor selects up to 500 eligible past matches by default. Review the selection or choose **Future only** before saving. A payee rename changes only the label. Rule application can also change categories and add tags. The rule preview checks up to 5,000 eligible entries, newest first. Manual payee edits and linked transfers are excluded. Undo checks every selected transaction's revision. It restores the transaction changes and leaves the saved payee, merge or rule in place. Correcting a category and saving the default together still has its own combined undo.

### Finance MCP

- Use `list_payees` with `view` set to `saved`, `unrecognized` or `ignored`. Use `preview_payee` to check a draft. Both require `finance:read`.
- Use `save_payee` with a new UUID and revision 0 or the existing ID and revision. Copy unchanged fields, including legacy aliases. Add the bank text to `aliases` and the matching mode to `aliasModes`, for example `{"ROBINHOOD CCB":"contains"}`. Other modes are `starts` and `exact`. Include source ID and revision pairs in `merge` to combine payees. The destination keeps its defaults.
- Supply `items` containing only selected transaction ID and revision pairs from the preview to apply historical labels. Omitting this field saves for future transactions. `save_payee` requires `rules:write`. Changing past payee labels and using `undo_payee_changes` also require `transactions:write`.
- Use `list_rules` and `preview_rule` with `finance:read`. Use `save_rule`, `apply_rule` and `delete_rule` with `rules:write`. For edits supply the full rule with its ID, including `enabled` as a boolean and `priority` as a number. Use `match_field` of `payee` to match after aliases. Set `set_payee` to a preferred name and optionally `create_payee` to save it in the directory. Reuse request keys only for retries of the same write.

### Upgrading Finance

Back up the ledger, verify a restore and finish imports before updating. Apply Finance migration `0016_payee_rules.sql` before publishing the new API, even with merchant icons disabled. This migration adds optional transaction labels and copies every rule, preserving IDs, priority, enabled state and creation times. The first selective edit saves a private snapshot of the old name mappings for unchanged historical rows. Version 1 backups remain readable. Updated backups include the snapshot, overrides and rule actions.

For a self-hosted Finance or suite installation, run from the repository root with the installation's configured Wrangler file. The Finance ledger uses binding `DB`. Verify the account and database ID and rehearse with `--local` before an authorized remote update.

```sh
npx wrangler d1 migrations list DB --config "$CONFIG" --remote
npx wrangler d1 migrations apply DB --config "$CONFIG" --remote
```

For managed workspaces, follow the [hosted upgrade steps](hosted-launch.md#finance-payees-and-rules). Verify rule counts and representative historical labels before enabling writes. Keep the matching database backup and previous Worker bundle together for recovery. The older Worker cannot interpret rename-only rules.

## Statement descriptions

Finance and Budget read the SimpleFIN payee separately from the statement description. Budget can also map both columns in CSV files. An explicit note wins. Otherwise, the register shows the original statement text as the note when the payee differs. Saved aliases take precedence over removing a location. For example, “Chili’s Orem UT” displays as “Chili's” with the original statement in Note. Location detection is a best effort for US city and state suffixes. It does not perform fuzzy matching against saved payees.

## Merchant icons

Both apps work without provider credentials. Demos use local artwork. A saved website takes priority in both apps. Budget retains old logo URLs for compatibility but ignores them during discovery and display. The local domain list started with [MoneyMatter’s brand seed](https://github.com/benf2004/moneymatter-cloudflare-workers/blob/88ae700c865fa3ffb174ea9c91571ebf210f864a/packages/shared/src/const/brand-logos-seed.json).

Budget and Finance use the same directory within one installation. The initial mapping covers 308 domains. Web, iPhone and iPad clients ask their own authenticated API for matching asset IDs. Native clients cache previously loaded icons on the device. Missing images show initials. Icons never change balances, categories, names or transaction records.

### Discovery and privacy

Account maintenance and app activity start a resumable scan of saved payees and historical transactions. A local change queue also captures new and edited transactions, including bank and CSV imports. Scans wait for imports, skip transfers and pending entries, and process up to 200 historical transactions and 100 queued changes at a time. Restores replace the scan state. The local ledger resolves aliases and suppresses private overrides before submitting candidates. Finance skips manually edited rows, transactions linked to rules, ignored payees and ambiguous aliases. It never submits rule definitions or alias lists.

An unknown name needs a business indicator such as “Coffee” or “Hardware” to qualify. The filter excludes transfer terms, contact details, sensitive terms and ambiguous names. It can miss businesses or accept an identifying name. The directory stores cleaned business names, domains, matching decisions and icon processing state. It has no customer, workspace or transaction identifier. A saved website queues only the domain and stays separate from the shared name mapping. Shared entries can outlive the originating ledger. Review the deployment's disclosure before enabling historical processing.

The collector runs every five minutes by default. A hosted Budget collector uses its existing minute schedule. Each hosted run starts up to eight sequential name searches and up to 20 website checks, with three websites in flight at most. Slow sites or provider limits can reduce throughput. Standalone collectors still check one name and one site per run. It checks HTTPS icon links, web manifests, touch icons and favicon files. It rejects small, non-square, flat or unusable files and skips recognized placeholder paths. Cloudflare Images generates square WebP files up to 96 pixels wide. Only the collector contacts merchant sites. Keep the last successful file on a failed refresh.

### Installation

- Apply Budget migrations through `0010_payee_icon_discovery.sql` and Finance migrations through `0015_merchant_scan.sql` for merchant icons. For existing sharded deployments, follow [the hosted steps](hosted-launch.md#merchant-icons).
- Supply a separate empty D1 database as `MERCHANT_DB`, a private R2 bucket as `MERCHANT_ICONS` and the `IMAGES` binding. These appear in the standalone and suite Wrangler templates. Replace all placeholder IDs. The collector initializes its own tables. Never run ledger migrations on the merchant database.
- Keep the directory independent for each installation. No Logo.dev key or Phooey hosted service is needed for favicons. Normal [Cloudflare Images usage limits](https://developers.cloudflare.com/images/pricing/) and hosting costs apply. To run without icon storage, omit all three merchant bindings and the five-minute collector trigger. Older deployments with only `LOGO_DEV_PUBLISHABLE_KEY` retain direct CDN images for known or explicitly saved domains.
- Optionally set `LOGO_DEV_SECRET_KEY` as a Worker secret on the collector only. That is the standalone app, the combined suite Worker or the hosted collector (Account portal or Budget). Never put a secret in client variables, a manifest or a publishable-key field. Supplying a key enables [Search](https://www.logo.dev/docs/api-reference/search/search-brands) for cleaned unresolved names and [API downloads](https://www.logo.dev/docs/platform/self-hosting) for domains without suitable favicons. Only the returned download file is cached. Never copy CDN responses.
- Logo.dev handles [credits and billing](https://www.logo.dev/pricing). Pay-as-you-go can incur charges. Phooey adds no separate spending cap. A 402 pauses API calls with a daily retry, a 429 backs off and a 202 rechecks pending work after the suggested interval. Favicon collection continues independently. Keep [Logo.dev attribution](https://www.logo.dev/docs/platform/attribution) visible on the [privacy page](https://legal.phooey.foo/privacy/).

### Admin review

Open **Hosted accounts → Merchants** to search names and domains. **Needs review** lists unresolved businesses. A single exact name with a matching domain label can publish automatically. Paste a website URL or enter the official domain to approve or correct a match. The editor drops the scheme, leading `www.`, path, query and fragment, and retains other subdomains. **Refresh icon** queues a new download. **Reject** removes the match and prevents resubmission. A later admin approval can restore it. Concurrent changes require reloading the row. Standalone installations can operate without this dashboard.

#### Bulk domain review

Open **Merchants → Bulk CSV** to download unresolved businesses across all pages, including queued searches. Each file has up to 1,000 rows and only two columns, `merchant` and `domain`. Review the names before sharing them with an external service. The dashboard includes a suggested prompt for an AI assistant.

Fill only the domain column. Leave uncertain rows blank. Upload the completed CSV (up to 1 MiB) to preview the normalized domains. Uncheck questionable matches before choosing **Approve selected**. Duplicate names, invalid websites, unknown names and previously resolved or rejected merchants are skipped. The server rechecks each revision before it publishes a mapping and queues any missing icon. The upload never creates merchants or changes transactions.
