// Generate SQL offline for an existing shard. Each argument is a cell ID in
// that shard. New shards already include these objects in their template.
import assert from "node:assert/strict";
import { prefix } from "../packages/shards/namespace.ts";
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
if (import.meta.main)
  console.log(merchantUpgrade(process.argv[2], process.argv.slice(3)));
