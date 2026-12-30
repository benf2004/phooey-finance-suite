# Shared D1 storage for hosted Phooey

The implementation is opt-in. Use one coordinated cutover for Account, Budget, Finance and Invoicer. Keep the existing release serving customers until staging passes and the production window has separate approval. The scripts that prepare artifacts run offline. The private operator can create live infrastructure and deploy code.

## Isolation and capacity

Account authenticates users and resolves membership and entitlement in CONTROL. Workspace IDs remain stable across migration. Migration 0026 adds per-product inventory, checkout claims, deployment probes and alerts. A claim reserves every missing product atomically. A Budget-only claim uses one household and no business storage. Finance needs one ledger and one Invoicer assignment. A bundle needs all three. Invitations share the existing household. Changing plans can add assignments to an existing workspace. We retain owned assignments even after cancellation, closure or an abandoned upgrade. Only unowned checkout reservations can return to the pool. A published link requires confirmed provider expiry.

Each database holds one product. Each assignment has its own set of tables, foreign keys, triggers, views and search indexes. This preserves existing IDs and makes a whole-table reset local to one customer. It costs space for empty schemas and makes upgrades more involved. A D1 database failure affects every assignment on it. The SQL wrapper is an application boundary. A compromised Worker with the underlying binding could access the whole shard.

Keep raw shard bindings inside the storage adapter and private deployment tooling. Use reviewed SQL templates and bound values. The namespace adapter is intended for this codebase's SQL dialect only. Never expose SQL to clients. Review new queries, aliases and dynamic identifiers. Add schema objects to the allowlist with migration tests. For future schema changes regenerate the template, migrate every existing namespace under maintenance, verify each against the new schema and bump the version checks before admitting signups. Running a normal single-product migration directly against a shard is unsafe.

Finance stores objects under `workspaces/<workspace>/` and sends jobs with workspace and route generation. Budget keeps the existing household-prefixed paths, owner checks, membership and queue tokens. Business keys are independently wrapped with product and assignment identity. Preserve the existing Budget secret and the household ID used by bank credentials. No Cloudflare management tokens belong on public Workers.

### How many places does a signup use?

| New plan | Budget | Finance | Invoicer |
| --- | --- | --- | --- |
| Budget | 1 | 0 | 0 |
| Finance with Invoicer | 0 | 1 | 1 |
| All three apps | 1 | 1 | 1 |

Account assigns the required places together. With 500 free places per product, for example, 500 Budget-only signups would leave room for 500 Finance with Invoicer signups. New Budget and bundle signups would pause. Inviting a member to an existing household uses no extra place.

Operators can check current availability in the `shard_headroom` view in `CONTROL`. Adding more capacity is a [separate operator task](#private-refill-runner).

## Local checks

Use Node 24.11 or later and the dependency installs from AGENTS.md. Run builds sequentially since they share output directories.

```sh
npm run test:shards
PHOOEY_LOCAL_CELLS=250 node tests/shards-local.mts
npm run test:shards:load
npm run test:shared-products
```

The first command includes synthetic migration, recovery, web and mobile isolation, maintenance, billing retries and contention in local D1. The optional larger local D1 test installs 250 complete namespaces per product. The load command uses synthetic verified customers, mocked Stripe and local SQLite. It starts with 500 places per required product and refills in groups of 250. It opens Budget data, Finance accounts and Invoicer businesses as applicable for 1,000 Budget and 1,000 mixed trials. A separate 5,000-bundle simulation tests CONTROL placement, staged import objects, scheduling and duplicate deliveries. That simulation uses synthetic job handlers. The shared-products test also dry-runs all four generated sharded Worker configs.

## Staging and release gates

Use isolated services, separate keys and test billing. Run 1,000 verified signups within one hour with 500 verified places initially and the private runner enabled. Repeat with uneven traffic, abandoned checkouts, duplicate callbacks, missed webhooks, shared networks and active sync jobs. Count a success only after all selected products open. Check mail delivery, billing idempotency and abuse controls. Test actual imports and bank sync against fixtures at peak capacity. Record the time to refill, finish a full sync round and recover one workspace. Monitor D1 size, query latency, queue age, rate limits and error rates. Reduce shard size or close a shard to new claims if measurements require it. Verify existing users still have access.

Use two tenants with identical local IDs. Exercise API keys, connected assistants, invoice PDFs and links, uploads, exports, offline changes, restores, reset, closure and membership removal during running jobs. Check that a viewer cannot write or open business records. Stop for any unauthorized result, unaccounted edit, missing file or failed verification. Full staging and live service capacity remain release gates.

## Offline migration and rehearsal

Keep inputs and outputs outside the source tree in encrypted private storage. Use permissions 0700 for directories and 0600 for files. Inputs contain credentials and customer data. Rehearse with synthetic equivalents first.

1. Gather a consistent SQLite snapshot of CONTROL and of each assigned product database, plus a complete copy of each Finance bucket including its original marker. Include expired owners with preserved records. Exclude unowned spares and completed closures. Keep a separate verified backup of the existing shared Budget bucket. Its paths stay unchanged.
2. Independently match owner, resource IDs, keys and bucket markers to the approved inventory. Verify key fingerprints and decrypt representative records. Legacy databases must already have verified product identities and current schema. Resolve missing markers through the existing identity verification process. Never infer an identity from an untrusted filename.
3. Supply a private JSON file with `control` (snapshot path), `entries` (array) and optional `capacity` (first shard size per product, through 250). Each entry contains `workspace`, `owner`, absolute SQLite paths `budget`, `finance`, `invoicer`, the Finance bucket directory `files`, verified `financeId` and `invoiceId` resource IDs, and original `financeKey` and `invoiceKey`. Supply independent random 32-byte base64 secrets `LEDGER_WRAP_KEY` and `INVOICE_WRAP_KEY` from protected storage. The single initial batch supports up to 250 existing workspaces. Use the measured safe size for capacity to leave spare places.
4. Run `npm run shards:rehearse -- /private/path/inventory.json /private/path/new-output` with a fresh output path. Sources are read-only. Discard any incomplete output. Success writes verified.json, an offline CONTROL preview named snapshot.sqlite, three product SQLite copies and SQL import files, namespaced files and activation.sql. Keep all of these private. The tool checks rows including binary content and row IDs, rebuilds Finance search, compares copied files and receipt digests, replays SQL locally and verifies foreign keys. It does not upload files or change live routes.

## Coordinated maintenance window

1. After release approval, announce one window with rollback time based on the rehearsal. Pause the legacy capacity runner, new checkout issuance and deployments. Reconcile published sessions, drain queues, sync leases, closures and in-flight writes. Deploy the maintenance-aware code with `PHOOEY_MAINTENANCE=true` on every active gateway and product Worker before the final copy. Pause queue delivery to avoid exhausting retries. Check 503 responses on every origin including legacy routes. Reconcile deferred billing events before reopening.
2. Capture provider restore points, immutable exports, file inventories and prior deployment versions. Repeat the offline procedure with fresh snapshots. Apply CONTROL migration 0026 if absent. Compare CONTROL again to the snapshot. Preserve the old databases, files and secrets. Keep unrelated CONTROL state intact.
3. Import each product SQL file into a fresh, unbound D1 database with foreign key deferral for the import. Copy Finance files to the private shared bucket `phooey-shared-finance-files`. Its root `.phooey-workspace-v1` marker must contain exactly `phooey-shared-finance-v1`. Create the private queue `phooey-shared-finance-jobs`. Re-export each destination and compare per-table counts and digests against verified.json, check file hashes, product markers, FTS results and key decryption. For a second verification, put independent, row-ID-preserving destination snapshots in a fresh directory as budget.sqlite, finance.sqlite and invoicer.sqlite alongside files/workspaces. Run `npm run shards:rehearse -- --verify <offline-output> <re-export-directory>`. It checks the schema and content of every assignment including unused ones, plus Finance file keys and hashes. Investigate even a schema formatting difference before continuing.
4. Generate the original configs with the verified private resource manifest using the existing hosted configuration workflow. Use a private shared product group as the template. Run `npm run shards:configure -- <generated-directory> <fresh-private-directory> <inventory-path> <template-group> <verified-resources.json>`. This inventory is an array of objects with `id` from verified.json, `product`, actual Cloudflare `databaseId` and `name`. Deploy each generated alias.<workspace>.json on its existing workers.dev name with only its gateway binding. Back up and clear obsolete secrets and detach legacy queue consumers while traffic remains paused. Check that existing custom domains are on the gateway. Review and dry-run every config. Retain existing secrets on Budget and Account. Install both wrapping keys on the private Finance group and only the invoice wrapping key on Invoicer.
5. With traffic still gated, deploy the products and portal in maintenance. Apply activation.sql as one atomic CONTROL batch after rechecking ownership and routing generations. Never replace live CONTROL with snapshot.sqlite. Verify all bindings and routes from isolated test access. Resume internal jobs and the private operator under controlled access. Verify reserve, lag, billing, each owner's data and roles, then reopen. Keep the superseded stores read-only through the rollback period.
6. Before any new writes, rollback can restore the verified CONTROL snapshot and prior Worker versions together. After new writes, freeze again and reconcile all changes, files and provider events before switching back. Never rewind a shared shard to repair one customer. Restore the backup to an isolated copy, use `copyNamespace` with a verified source cell and a fresh destination, and verify the matching file prefix. Rehearse and review a scoped cutover separately. Production restore is never automatic.

## Private refill runner

Use one protected runner with durable state and exclusive deployment access. Pin a clean checkout and built assets to the approved release. Give it the minimum provider permissions for D1 and the three private Worker deployments. Grant the runner permission to send capacity alerts through Cloudflare Email Sending. Keep the two wrapping keys, Cloudflare account ID and API token in runner secrets. Alerts retry until Cloudflare reports delivery or queuing. A lost response may cause a duplicate. Restrict access to logs and private state. No runner is installed by building or testing.

Place a private JSON state file beside the four generated configs. It requires `account`, `control` (D1 UUID), `revision` (full Git SHA), `from`, `to` and `products`. Each of `budget`, `finance` and `invoicer` under products needs `size` (approved integer up to 250), `worker` (exact private target), `version` (current fully deployed version ID) and `configHash` (SHA-256 hex of the exact config file). Re-pin after every intentional release.

Schedule the following only on that runner, with overlapping invocations disabled and external monitoring of missed or failed runs.

```sh
PHOOEY_SHARD_OPERATOR=enabled node scripts/shard-operator.mts --apply /private/path/state.json 500
```

The last number is the desired number of **free** assignments per product. For a 1,000-signup campaign prefill to 1,500 free, in addition to existing assignments. Run until headroom meets the target. Restore the target to 500 afterward. Total capacity is bounded by both 20 databases and 5,000 assignments per product, including unfinished jobs. At 4,500 assigned, review remaining reserve. Low capacity, exhaustion, failed provisioning and recovery generate queued email. A CONTROL or runner outage requires independent monitoring.

A tick creates at most one database per product, verifies its schema, checks the pinned deployment, adds a binding and waits for a scheduled probe on the destination Worker. Only verified capacity opens signup. Inspect `shard_headroom`, `storage_shards`, `shard_probes` and pending `shard_notifications`. If the first probe arrives late, the next tick can activate that same shard after rechecking the deployment, configuration, database identity, empty capacity and a probe from the last five minutes. Other failed or ambiguous jobs stay in building state. Reconcile its recorded ID, private job file, provider database, deployed version, bindings, keys and schema before resuming. Never retry by creating a replacement blindly. Setting a ready shard to closed stops new assignments while serving existing owners. Changes to the ceiling require review.
