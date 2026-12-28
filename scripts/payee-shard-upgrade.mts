// Offline, one-time upgrade of existing Finance cells at migration 0015.
// Rehearse with a backup and run once per shard before updating the Worker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { qualify } from "../packages/shards/namespace.ts";

export function payeeUpgrade(cells: string[]) {
  assert(
    cells.length && cells.length === new Set(cells).size,
    "Expected distinct cells for one Finance shard",
  );
  const sql = readFileSync(
    new URL("../apps/finance/migrations/0016_payee_rules.sql", import.meta.url),
    "utf8",
  );
  const names = new Set([
    "rules_next",
    "rules",
    "categories",
    "accounts",
    "transactions",
  ]);
  return cells.map((cell) => qualify(sql, cell, "finance", names)).join("\n");
}
if (import.meta.main) console.log(payeeUpgrade(process.argv.slice(2)));
