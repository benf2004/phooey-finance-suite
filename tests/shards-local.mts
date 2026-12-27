import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { template, header } from "../scripts/shard-schema.mts";
import { scopedDatabase } from "../packages/shards/namespace.ts";

const products = ["budget", "finance", "invoicer"] as const;
const mf = new Miniflare(
  convertV4MiniflareOptions({
    cf: false,
    modules: true,
    script: 'export default {fetch(){return new Response("ok")}}',
    compatibilityDate: "2026-06-01",
    d1Databases: ["CONTROL", ...products],
  }),
);
try {
  const control = await mf.getD1Database("CONTROL");
  const dir = "apps/account/hosted/migrations";
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(dir + "/" + f, "utf8")
      .replace(/^\s*--.*$/gm, "")
      .replaceAll("\n", " ");
    await control.exec(sql);
  }
  await control.exec(
    "INSERT INTO customers(id,subject,email) VALUES('alice','alice','alice@example.test'),('bob','bob','bob@example.test')",
  );
  for (const [index, product] of products.entries()) {
    const id = String(index).padStart(16, "0");
    await control
      .prepare("INSERT INTO storage_shards VALUES(?,?,'ready',1)")
      .bind(id, product)
      .run();
    const fields = product === "budget" ? [null, null, null] : [id, id, "test"];
    await control
      .prepare("INSERT INTO shard_cells VALUES(?,?,?,NULL,?,?,?)")
      .bind(id, id, product, ...fields)
      .run();
  }
  const attempts = await Promise.allSettled(
    ["alice", "bob"].map((user) =>
      control
        .prepare("INSERT INTO shard_claim VALUES(?1,?1,'bundle',1)")
        .bind(user)
        .run(),
    ),
  );
  assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
  await control.exec(
    "UPDATE customers SET plan='bundle',paid_until=unixepoch()+600 WHERE id IN (SELECT customer FROM checkout_holds)",
  );
  assert.equal(
    await control
      .prepare("SELECT count(*) n FROM product_routes WHERE state='shared'")
      .first("n"),
    2,
  );
  for (const product of products) {
    const raw = await mf.getD1Database(product);
    const schema = template(product);
    await raw.prepare(header).run();
    const count = Number(process.env.PHOOEY_LOCAL_CELLS ?? 2);
    const start = Date.now();
    for (let i = 1; i <= count; i++) {
      const cell = i.toString(16).padStart(16, "0");
      await raw.batch(schema.namespace(cell).map((s) => raw.prepare(s)));
      const db = scopedDatabase(raw as unknown as D1Database, cell, product);
      const sql =
        product === "budget"
          ? "INSERT INTO budget_identity(singleton,household) VALUES(1,?)"
          : "INSERT INTO product_identity VALUES(1,'" + product + "',?,'r',1)";
      await db.batch([db.prepare(sql).bind(cell)]);
    }
    for (let i = 1; i <= count; i++) {
      const cell = i.toString(16).padStart(16, "0");
      const db = scopedDatabase(raw as unknown as D1Database, cell, product);
      assert.equal(
        await db
          .prepare(
            product === "budget"
              ? "SELECT household FROM budget_identity"
              : "SELECT workspace FROM product_identity",
          )
          .first(product === "budget" ? "household" : "workspace"),
        cell,
      );
    }
    console.log(product, count, Date.now() - start, "ms");
  }
} finally {
  await mf.dispose();
}
