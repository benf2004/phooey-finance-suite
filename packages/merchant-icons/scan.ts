import { publicDomain } from "./source";
import {
  enabled,
  initialize,
  submission,
  type MerchantBindings,
} from "./catalog";

export type ScanRow = { id: string; label: string; ref?: string };
type Input = {
  ready: () => Promise<boolean>;
  from: string;
  id: string;
  columns: string;
  payees: () => Promise<{
    saved: string[];
    domains?: string[];
    resolve: (row: ScanRow) => string;
  }>;
};
// Both cursors live in the tenant ledger. Only the filtered candidate set
// crosses the storage boundary. Replaying a page is safe after either write.
export async function scan(
  env: MerchantBindings,
  db: D1Database,
  input: Input,
) {
  if (!enabled(env) || !(await input.ready())) return false;
  await db
    .prepare(
      "INSERT OR IGNORE INTO merchant_scan VALUES(1,'',abs(random()%1000000000))",
    )
    .run();
  const state = await db
    .prepare("SELECT cursor,version FROM merchant_scan WHERE singleton=1")
    .first<{ cursor: string | null; version: number }>();
  if (!state) return false;
  const pending = (
    await db
      .prepare(
        "SELECT entry,token FROM merchant_dirty ORDER BY rowid LIMIT 100",
      )
      .all<{ entry: string; token: string }>()
  ).results;
  if (!pending.length && state.cursor === null) return false;
  const { resolve, saved, domains } = await input.payees();
  const select =
    "SELECT " +
    input.id +
    " AS id," +
    input.columns +
    " FROM " +
    input.from +
    " AND " +
    input.id;
  const page =
    state.cursor === null
      ? []
      : (
          await db
            .prepare(select + ">? ORDER BY " + input.id + " LIMIT 200")
            .bind(state.cursor)
            .all<ScanRow>()
        ).results;
  const ids = JSON.stringify(pending.map((p) => p.entry));
  const changed = pending.length
    ? (
        await db
          .prepare(select + " IN (SELECT value FROM json_each(?))")
          .bind(ids)
          .all<ScanRow>()
      ).results
    : [];
  const labels = new Set([...page, ...changed].map(resolve).filter(Boolean));
  if (state.cursor === "") for (const label of saved) labels.add(label);
  const cursor = page.length === 200 ? page[page.length - 1].id : null;
  const current = async () =>
    !!(await db
      .prepare("SELECT 1 FROM merchant_scan WHERE version=? AND cursor IS ?")
      .bind(state.version, state.cursor)
      .first());
  const catalog = env.MERCHANT_DB!;
  await initialize(catalog);
  if (!(await input.ready()) || !(await current())) return false;
  // A verified local override can request a domain-only icon. The mapping
  // and its aliases stay in the ledger and never appear in the directory.
  if (state.cursor === "" && domains?.length) {
    const sites = [...new Set(domains.filter(publicDomain))];
    for (let i = 0; i < sites.length; i += 200)
      await catalog
        .prepare(
          "INSERT INTO merchant_images(domain,due,custom) SELECT value,0,1 FROM json_each(?) WHERE true ON CONFLICT(domain) DO UPDATE SET custom=1 WHERE custom=0",
        )
        .bind(JSON.stringify(sites.slice(i, i + 200)))
        .run();
  }
  const items = [...labels];
  for (let i = 0; i < items.length; i += 300) {
    if (i && !(await current())) return false;
    await submission(catalog, items.slice(i, i + 300)).run();
  }
  await db.batch([
    db
      .prepare(
        "DELETE FROM merchant_dirty WHERE (entry,token) IN (SELECT value->>'entry',value->>'token' FROM json_each(?)) AND EXISTS(SELECT 1 FROM merchant_scan WHERE version=?)",
      )
      .bind(JSON.stringify(pending), state.version),
    db
      .prepare(
        "UPDATE merchant_scan SET cursor=? WHERE version=? AND cursor IS ?",
      )
      .bind(cursor, state.version, state.cursor),
  ]);
  return cursor !== null || pending.length === 100;
}
export async function background(task: () => Promise<unknown>) {
  try {
    await task();
  } catch {
    console.warn("merchant.discovery.unavailable");
  }
}
