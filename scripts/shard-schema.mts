import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  prefix,
  qualify,
  tables,
  type Product,
} from "../packages/shards/namespace.ts";

export const header = `CREATE TABLE shard_identity(product TEXT NOT NULL, shard TEXT NOT NULL, version INTEGER PRIMARY KEY CHECK(version=1))`;
export function template(product: Product) {
  const db = new DatabaseSync(":memory:");
  try {
    const dir = new URL("../apps/" + product + "/migrations/", import.meta.url);
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort())
      db.exec(readFileSync(new URL(file, dir), "utf8"));
    const all = db
      .prepare(
        "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT IN (SELECT name FROM pragma_table_list WHERE type='shadow') ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END,rowid",
      )
      .all() as { name: string; type: string; sql: string }[];
    const objects = new Set(all.map((o) => o.name));
    const relations = all
      .filter((o) => ["table", "view"].includes(o.type))
      .map((o) => o.name);
    assert.deepEqual(
      relations.sort(),
      tables[product].split(" ").sort(),
      "Update and review namespace policy for " + product,
    );
    const copy = all
      .filter((o) => o.type === "table" && !/CREATE VIRTUAL/i.test(o.sql))
      .map((o) => o.name);
    const seeds: string[] = [];
    for (const table of copy) {
      const cols = db
        .prepare("PRAGMA table_info(" + table + ")")
        .all()
        .map((c) => String(c.name));
      assert(!cols.some((c) => objects.has(c)), "ambiguous column " + table);
      const rows = db
        .prepare(
          "SELECT " +
            cols.map((c) => 'quote("' + c + '") AS "' + c + '"').join(",") +
            " FROM " +
            table,
        )
        .all();
      for (const row of rows)
        seeds.push(
          "INSERT INTO " +
            table +
            " VALUES(" +
            cols.map((c) => row[c]).join(",") +
            ")",
        );
    }
    return {
      copy,
      relations,
      namespace(cell: string, seed = true) {
        const statements = [...all.map((o) => o.sql), ...(seed ? seeds : [])];
        return statements.map((sql) =>
          qualify(sql, cell, product, objects).replace(
            "content='transactions'",
            "content='" + prefix(cell) + "transactions'",
          ),
        );
      },
    };
  } finally {
    db.close();
  }
}
