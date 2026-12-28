import { initialize } from "./catalog";

type BudgetRequest = { kind: "merchants"; householdId: string };
type FinanceRequest = { workspace: string; generation: number; jobId: string };
type Target = { id: string; generation: number };
const pageSize = 25;

// An operator can request a historical sweep without changing bank sync or
// billing schedules. Only the page offset is recorded outside CONTROL.
// Queue consumers recheck assignment, ownership and access on delivery.
export async function dispatchHistory(
  catalog: D1Database,
  control: D1Database,
  ...target:
    ["budget", Queue<BudgetRequest>] | ["finance", Queue<FinanceRequest>]
) {
  await initialize(catalog);
  const [product, jobs] = target;
  const key = "history:" + product;
  const offset = await catalog
    .prepare("SELECT v FROM merchant_meta WHERE k=? AND v>=0")
    .bind(key)
    .first<number>("v");
  if (offset == null) return;
  const query =
    product === "budget"
      ? "SELECT id,0 generation FROM budget_households WHERE state='active' AND owner IS NOT NULL ORDER BY rowid"
      : "SELECT r.workspace id,r.generation FROM product_routes r JOIN workspaces w ON w.id=r.workspace WHERE w.owner IS NOT NULL AND r.product='finance' AND r.state='shared' AND r.target='phooey-group-finance-shards' ORDER BY w.rowid";
  const { results } = await control
    .prepare(query + " LIMIT ? OFFSET ?")
    .bind(pageSize, offset)
    .all<Target>();
  if (results.length) {
    if (product === "budget")
      await jobs.sendBatch(
        results.map(({ id }) => ({
          body: { kind: "merchants" as const, householdId: id },
        })),
      );
    else
      await jobs.sendBatch(
        results.map(({ id, generation }) => ({
          body: { workspace: id, generation, jobId: "merchant-discovery" },
        })),
      );
  }
  // At-least-once delivery is safe. Only advance after the queue accepts the page.
  await catalog
    .prepare("UPDATE merchant_meta SET v=? WHERE k=? AND v=?")
    .bind(results.length < pageSize ? -1 : offset + results.length, key, offset)
    .run();
}
