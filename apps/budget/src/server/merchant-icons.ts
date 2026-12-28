import { enabled } from "../../../../packages/merchant-icons/catalog";
import { background, scan } from "../../../../packages/merchant-icons/scan";
import type { Payee } from "../model";
import { findPayee } from "./categorization";
import type { Env } from "./access";
import { transferScanReady } from "./jobs-common";
import { activeLedger } from "./generations";

export function scanBudget(env: Env, db: D1Database, householdId: string) {
  return background(async () => {
    if (!enabled(env)) return;
    if (
      await scan(env, db, {
        ready: async () =>
          (await transferScanReady(db)) &&
          !!(await db
            .prepare(
              "SELECT 1 FROM budget_identity WHERE version=1 AND household=? AND EXISTS(SELECT 1 FROM budget_generation WHERE schema_version=5)",
            )
            .bind(householdId)
            .first()),
        id: "record_id",
        columns: "body->>'payee' label, body->>'payeeId' ref",
        from:
          "budget_records WHERE ledger=" +
          activeLedger +
          " AND collection='transactions' AND body->>'type'!='transfer' AND NOT coalesce(body->>'pending',0) AND body->>'transferId' IS NULL",
        payees: async () => {
          const { results } = await db
            .prepare(
              "SELECT body FROM budget_records WHERE ledger=" +
                activeLedger +
                " AND collection='payees'",
            )
            .all<{ body: string }>();
          const rows = results.map((r) => JSON.parse(r.body) as Payee);
          return {
            saved: rows.filter((p) => !p.logo).map((p) => p.name),
            resolve: ({ label, ref }) => {
              if (!label) return "";
              const payee =
                rows.find((p) => p.id === ref) || findPayee(rows, label);
              return payee?.logo ? "" : payee?.name || label;
            },
          };
        },
      })
    )
      await env.JOBS.send(
        { kind: "merchants", householdId },
        { delaySeconds: 2 },
      );
  });
}
