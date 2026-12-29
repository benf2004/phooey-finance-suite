import type { Data, Transaction } from "../model";
import { autoMatchTransfers } from "../transfers";
import { importChanges } from "./import-undo";
import {
  type JobContext,
  transferGuard,
  transferScanReady,
} from "./jobs-common";

// Keep a bounded description of the completed job's candidates, rather
// than scanning unrelated historical transactions when another job finishes.
type Scope =
  | { imports: string[] }
  | { accounts: string[]; start: string; through?: string };

export function deferTransfers(ctx: JobContext, job: string, scope: Scope) {
  return ctx.db
    .prepare(
      "UPDATE budget_jobs SET payload=json_set(payload,'$.transferScope',json(?)) WHERE id=?",
    )
    .bind(JSON.stringify(scope), job);
}

const waiting =
  "status='complete' AND json_type(payload,'$.transferScope') IS NOT NULL";

// A cancelled or expired job has no final page. Maintenance completes any
// outstanding scans once there are no partially applied jobs left.
export async function recoverDeferredTransfers(ctx: JobContext) {
  if (
    !(await ctx.db
      .prepare("SELECT 1 FROM budget_jobs WHERE " + waiting + " LIMIT 1")
      .first()) ||
    !(await transferScanReady(ctx.db))
  )
    return;
  const data = await ctx.load();
  const extra = await deferredTransfers(ctx, data);
  if (extra.length) await ctx.save(data, [...transferGuard(ctx.db), ...extra]);
}

// Run inside the last job's guarded ledger commit. The corresponding import
// owns both legs of each pair, even if a different import or sync finished last.
export async function deferredTransfers(ctx: JobContext, data: Data) {
  const pending = await ctx.db
    .prepare(
      `SELECT id,json_extract(payload,'$.transferScope') AS scope FROM budget_jobs
     WHERE ${waiting}
     ORDER BY updated,rowid`,
    )
    .all<{ id: string; scope: string }>();
  const extra: D1PreparedStatement[] = [];
  if (!pending.results.length) return extra;
  const owners = new Map<string, number>();
  const accounts = new Map<string, { start: string; through?: string }[]>();
  pending.results.forEach(({ scope }, index) => {
    const item: Scope = JSON.parse(scope);
    if ("imports" in item) {
      for (const id of item.imports) owners.set(id, index);
    } else {
      for (const id of item.accounts) {
        const windows = accounts.get(id) ?? [];
        windows.push(item);
        accounts.set(id, windows);
      }
    }
  });
  const candidates = new Set<string>();
  for (const row of data.transactions) {
    if (
      (row.importId && owners.has(row.importId)) ||
      (row.source === "simplefin" &&
        accounts
          .get(row.accountId)
          ?.some(
            (w) => w.start <= row.date && (!w.through || row.date <= w.through),
          ))
    )
      candidates.add(row.id);
  }
  const changes = new Map<
    number,
    { before: Transaction[]; after: Transaction[] }
  >();
  autoMatchTransfers(data, candidates, [], (before, after) => {
    const owner = Math.max(
      ...before.map((t) => owners.get(t.importId ?? "") ?? -1),
    );
    if (owner < 0) return;
    const batch = changes.get(owner) ?? { before: [], after: [] };
    batch.before.push(...before);
    batch.after.push(...after);
    changes.set(owner, batch);
  });
  for (const [index, rows] of changes)
    extra.push(
      ...importChanges(ctx, pending.results[index].id, rows.before, rows.after),
    );
  extra.push(
    ctx.db
      .prepare(
        "UPDATE budget_jobs SET payload=json_remove(payload,'$.transferScope') WHERE id IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(pending.results.map((r) => r.id))),
  );
  return extra;
}
