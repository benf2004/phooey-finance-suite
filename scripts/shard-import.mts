// Produce D1 import SQL for a fresh, unbound database. Replay each statement
// locally and compare logical contents before publishing a verification report.
import assert from "node:assert/strict";
import { openSync, closeSync, writeFileSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { prefix } from "../packages/shards/namespace.ts";
import { definition, type Inventory } from "./shard-provision.mts";
import { template } from "./shard-schema.mts";

export function prepareImport(
  db: DatabaseSync,
  shard: Inventory,
  cells: string[],
  file: string,
  verify: (copy: DatabaseSync, table: string) => void,
) {
  assert.equal(cells.length, shard.capacity);
  const schema = template(shard.product);
  const copy = new DatabaseSync(":memory:");
  const fd = openSync(file, "wx", 0o600);
  function emit(sql: string) {
    assert(Buffer.byteLength(sql) < 99000, "Statement too long for D1");
    copy.exec(sql);
    writeFileSync(fd, sql + ";\n");
  }
  try {
    copy.exec("BEGIN IMMEDIATE");
    emit("PRAGMA defer_foreign_keys=ON");
    for (const sql of definition(shard)) emit(sql);
    emit("CREATE TABLE shard_buffer (id INTEGER PRIMARY KEY, value BLOB)");
    for (const cell of cells) {
      const ns = prefix(cell),
        ddl = schema.namespace(cell, false);
      for (const sql of ddl) if (!/^CREATE TRIGGER/i.test(sql)) emit(sql);
      for (const table of schema.copy) {
        const name = ns + table;
        const rows = db.prepare(
          "SELECT rowid AS __source_rowid,* FROM " + name,
        );
        rows.setReadBigInts(true);
        for (const row of rows.iterate()) {
          const fields = Object.keys(row).map((k) =>
            k === "__source_rowid" ? "rowid" : '"' + k + '"',
          );
          let buffered = false;
          function literal(value: SQLOutputValue, index: number) {
            if (value === null) return "NULL";
            if (typeof value === "number" || typeof value === "bigint") {
              assert(typeof value === "bigint" || Number.isFinite(value));
              return String(value);
            }
            const hex = Buffer.from(
              typeof value === "string"
                ? new TextEncoder().encode(value)
                : value,
            ).toString("hex");
            let expression = "X'" + hex + "'";
            if (hex.length > 1000) {
              buffered = true;
              emit("INSERT INTO shard_buffer VALUES(" + index + ",X'')");
              for (let j = 0; j < hex.length; j += 80000)
                emit(
                  "UPDATE shard_buffer SET value=CAST(value||X'" +
                    hex.slice(j, j + 80000) +
                    "' AS BLOB) WHERE id=" +
                    index,
                );
              expression =
                "(SELECT value FROM shard_buffer WHERE id=" + index + ")";
            }
            return typeof value === "string"
              ? "CAST(" + expression + " AS TEXT)"
              : expression;
          }
          const values = Object.values(row).map(literal);
          emit(
            "INSERT INTO " +
              name +
              "(" +
              fields.join(",") +
              ") VALUES(" +
              values.join(",") +
              ")",
          );
          if (buffered) emit("DELETE FROM shard_buffer");
        }
        verify(copy, name);
      }
      if (shard.product === "finance")
        emit(
          "INSERT INTO " +
            ns +
            "transaction_search(" +
            ns +
            "transaction_search) VALUES('rebuild')",
        );
      for (const sql of ddl) if (/^CREATE TRIGGER/i.test(sql)) emit(sql);
    }
    emit("DROP TABLE shard_buffer");
    assert(!copy.prepare("PRAGMA foreign_key_check").get());
    copy.exec("COMMIT");
    assert.equal(
      copy.prepare("PRAGMA integrity_check").get()?.integrity_check,
      "ok",
    );
  } finally {
    closeSync(fd);
    copy.close();
  }
}
