// Generate SQL offline for an existing shard. Each argument is a cell ID in
// that shard. New shards already include these objects in their template.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prefix, qualify } from "../packages/shards/namespace.ts";
import { template } from "./shard-schema.mts";

export function merchantUpgrade(product: string, cells: string[]) {
  assert(product === "budget" || product === "finance");
  assert(
    cells.length && new Set(cells).size === cells.length,
    "Expected distinct cell IDs for one shard",
  );
  const schema = template(product);
  return cells
    .flatMap((cell) => {
      const ns = prefix(cell);
      const statements = schema
        .namespace(cell, false)
        .filter(
          (sql) =>
            sql.startsWith("CREATE TABLE " + ns + "merchant_") ||
            sql.startsWith("CREATE TRIGGER " + ns + "merchant_"),
        );
      assert.equal(statements.length, product === "finance" ? 7 : 6);
      return statements.map(
        (sql) =>
          sql.replace(/^CREATE (TABLE|TRIGGER) /, "CREATE $1 IF NOT EXISTS ") +
          ";",
      );
    })
    .join("\n");
}
// Revisit households that skipped saved payees before Budget migration 0010.
export function budgetIconRescan(cells: string[]) {
  assert(
    cells.length && cells.length === new Set(cells).size,
    "Expected distinct Budget cells",
  );
  const sql = readFileSync(
    new URL(
      "../apps/budget/migrations/0010_payee_icon_discovery.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const tables = new Set([
    "merchant_scan",
    "budget_records",
    "budget_generation",
  ]);
  return cells.map((cell) => qualify(sql, cell, "budget", tables)).join("\n");
}
if (import.meta.main) {
  const [product, ...cells] = process.argv.slice(2);
  console.log(
    product === "budget-rescan"
      ? budgetIconRescan(cells)
      : merchantUpgrade(product, cells),
  );
}
