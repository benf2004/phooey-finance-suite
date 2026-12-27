import assert from "node:assert/strict";
import {
  createHash,
  randomBytes,
  randomUUID,
  createCipheriv,
} from "node:crypto";
import { template, header } from "./shard-schema.mts";
import type { Product } from "../packages/shards/namespace.ts";

export type Inventory = {
  id: string;
  product: Product;
  capacity: number;
};
export const products: Product[] = ["budget", "finance", "invoicer"];
export const token = () => randomBytes(8).toString("hex");
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export function sealedKey(
  product: Product,
  cell: string,
  master: string,
  key: string,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(master, "base64"),
    iv,
  );
  const body = Buffer.concat([
    cipher.update(JSON.stringify({ product, cell, key })),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return iv.toString("base64") + "." + body.toString("base64");
}
export function registration(
  product: Product,
  shard: string,
  cell: string,
  master?: string,
  source?: { key: string; resource: string },
) {
  assert(
    products.includes(product) &&
      [cell, shard].every((s) => /^[0-9a-f]{16}$/.test(s)),
  );
  const data = [cell, shard, product];
  if (product === "budget") return [...data, null, null, null];
  assert(master, "Missing wrapping key");
  const key =
    source?.key ??
    randomBytes(32).toString(product === "finance" ? "base64" : "hex");
  assert(
    product === "finance"
      ? Buffer.from(key, "base64").length === 32
      : key.length >= 32,
  );
  return [
    ...data,
    source?.resource ?? randomUUID(),
    digest(key),
    sealedKey(product, cell, master, key),
  ];
}
export const registerCell =
  "INSERT INTO shard_cells(cell,shard,product,resource,fingerprint,wrapped_key) VALUES(?,?,?,?,?,?)";
export function definition(s: Inventory) {
  assert(products.includes(s.product) && /^[0-9a-f]{16}$/.test(s.id));
  return [
    header,
    `INSERT INTO shard_identity VALUES('${s.product}','${s.id}',1)`,
  ];
}
export type Room = {
  product: Product;
  available: number;
  assigned: number;
  provisioned: number;
};
// Numbers include unpublished reservations. Never use total D1 free bytes
// alone to infer usable tenant capacity.
export function growth(room: Room, size: number, target = 500) {
  assert(Number.isInteger(size) && size > 0 && size <= 5000);
  assert(Number.isInteger(target) && target >= 500 && target <= 5000);
  if (room.available >= target) return 0;
  return Math.max(0, Math.min(size, 5000 - room.provisioned));
}

export type Query = (
  sql: string,
  params?: (string | number | null)[],
) => Promise<Record<string, unknown>[]>;
// Keep D1 resource throttling distinct from ambiguous network failures.
// Retry reads and unstarted schema installs only. A partially applied
// namespace stays unpublished for reconciliation by the operator.
export class D1Overloaded extends Error {}
export function pacedDatabase(
  run: Query,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => setTimeout(done, ms)),
): Query {
  return async (sql, params) => {
    const readOnly = /^SELECT\b/i.test(sql);
    const cell = /^CREATE (?:VIRTUAL )?TABLE px_([0-9a-f]{16})_/i.exec(
      sql,
    )?.[1];
    for (let attempt = 0; ; attempt++) {
      try {
        return await run(sql, params);
      } catch (error) {
        if (
          !(error instanceof D1Overloaded) ||
          (!cell && !readOnly) ||
          attempt >= 3
        )
          throw error;
        await sleep(12000 * (attempt + 1));
        if (cell) {
          const existing = await run(
            "SELECT 1 FROM sqlite_master WHERE name GLOB ? LIMIT 1",
            ["px_" + cell + "_*"],
          );
          if (existing.length)
            throw Error("Inspect interrupted namespace before resuming");
        }
      }
    }
  };
}
export interface Provisioner {
  control: Query;
  // Precondition: hold the private deployment lock. No provider credentials
  // belong on the public request path.
  create: (s: Inventory) => Promise<Query>;
  bindAndVerify: (s: Inventory) => Promise<void>;
}
export async function provision(
  host: Provisioner,
  s: Inventory,
  master?: string,
) {
  const { control } = host;
  assert(products.includes(s.product) && /^[a-f0-9]{16}$/.test(s.id));
  assert(Number.isSafeInteger(s.capacity) && s.capacity > 0);
  const schema = template(s.product);
  // Write the job first. A timed-out provider call leaves a visible, counted
  // job, never a second database or a partially available namespace.
  await control(
    "INSERT INTO storage_shards(id,product,status,capacity) VALUES(?,?,'building',?)",
    [s.id, s.product, s.capacity],
  );
  const run = await host.create(s);
  await run(definition(s).join(";\n"));
  // Keep DDL requests small. Verify and register groups in batches so
  // maintaining the reserve does not require three API calls per namespace.
  for (let i = 0; i < s.capacity; i += 10) {
    const cells = Array.from({ length: Math.min(10, s.capacity - i) }, () =>
      token(),
    );
    const values = cells.map((cell) =>
      registration(s.product, s.id, cell, master),
    );
    for (const cell of cells) await run(schema.namespace(cell).join(";\n"));
    const counts = await run(
      `SELECT substr(name,4,16) AS cell,count(*) n FROM sqlite_master
    WHERE name GLOB 'px_*' AND type IN ('view','table') AND name NOT GLOB '*_transaction_search_*'
      AND substr(name,4,16) IN (SELECT value FROM json_each(?)) GROUP BY substr(name,4,16)`,
      [JSON.stringify(cells)],
    );
    for (const cell of cells)
      assert.equal(
        Number(counts.find((r) => r.cell === cell)?.n),
        schema.relations.length,
        "Unexpected namespace size",
      );
    await control(
      registerCell + ",(?,?,?,?,?,?)".repeat(cells.length - 1),
      values.flat(),
    );
  }
  const [stamp] = await run("SELECT * FROM shard_identity");
  assert(
    stamp?.product === s.product && stamp.shard === s.id && stamp.version === 1,
  );
  await host.bindAndVerify(s);
  const ready = await control(
    `UPDATE storage_shards SET status='ready' WHERE id=? AND status='building'
 AND capacity=(SELECT count(*) FROM shard_cells WHERE shard=storage_shards.id) RETURNING id`,
    [s.id],
  );
  assert.equal(ready[0]?.id, s.id);
}
