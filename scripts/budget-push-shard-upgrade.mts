// Generate offline SQL for existing Budget cells only. Never connect to D1.
import assert from "node:assert/strict";
import { prefix } from "../packages/shards/namespace.ts";
import { template } from "./shard-schema.mts";

const cells = process.argv.slice(2);
assert(cells.length && new Set(cells).size === cells.length);
const schema = template("budget");
for (const cell of cells) {
  const ns = prefix(cell);
  const statements = schema
    .namespace(cell, false)
    .filter((sql) =>
      ["TABLE", "INDEX"].some((type) =>
        sql.startsWith("CREATE " + type + " " + ns + "budget_push"),
      ),
    );
  assert.equal(statements.length, 3);
  for (const sql of statements)
    console.log(
      sql.replace(/^CREATE (TABLE|INDEX) /, "CREATE $1 IF NOT EXISTS ") + ";",
    );
}
