import { scopedDatabase, type Product } from "./namespace";

export type ShardBindings = {
  PHOOEY_MAINTENANCE?: string;
  SHARDED?: string;
  [binding: `SHARD_${string}`]: D1Database | undefined;
};
type Cell = {
  cell: string;
  shard: string;
  wrapped_key: string | null;
  resource: string | null;
  fingerprint: string | null;
  owner: string | null;
};

export async function openCell(
  env: ShardBindings,
  control: D1Database,
  product: Product,
  id: string,
  probe = false,
) {
  if (env.SHARDED !== "true" || !/^[a-z][a-z0-9-]{0,23}$/.test(id))
    throw Error("Invalid shard context");
  const row = await control
    .prepare(
      `SELECT c.cell,c.shard,c.resource,c.fingerprint,c.wrapped_key,w.owner
 FROM shard_cells c JOIN storage_shards s ON s.id=c.shard AND s.product=c.product
 JOIN workspaces w ON w.id=c.workspace
 WHERE c.workspace=? AND c.product=? AND s.status IN ('ready','closed')
 AND (w.owner IS NOT NULL OR EXISTS(SELECT 1 FROM checkout_holds WHERE workspace=w.id))`,
    )
    .bind(id, product)
    .first<Cell>();
  if (!row || (!row.owner && !probe) || !/^[0-9a-f]{16}$/.test(row.shard))
    throw Error("Missing storage assignment");
  const raw = env[`SHARD_${row.shard}`];
  if (
    !raw ||
    !(await raw
      .prepare(
        "SELECT 1 FROM shard_identity WHERE product=? AND shard=? AND version=1",
      )
      .bind(product, row.shard)
      .first())
  )
    throw Error("Wrong product database");
  const db = scopedDatabase(raw, row.cell, product);
  // Never stamp a revocable checkout hold. Owned assignments cannot be moved
  // or recycled by the allocator. Conflicting stamps are never overwritten.
  if (product === "budget") {
    if (
      row.owner &&
      !(await db
        .prepare("SELECT 1 FROM budget_identity WHERE singleton=1")
        .first())
    )
      await db
        .prepare(
          "INSERT INTO budget_identity(singleton,household) VALUES(1,?) ON CONFLICT(singleton) DO NOTHING",
        )
        .bind(id)
        .run();
    const marker = await db
      .prepare(
        "SELECT household,version FROM budget_identity WHERE singleton=1",
      )
      .first<{ household: string; version: number }>();
    if (row.owner ? marker?.household !== id : !!marker)
      throw Error("Unexpected household");
    if (
      probe &&
      (marker?.version === 0 ||
        !(await db
          .prepare(
            "SELECT 1 FROM budget_generation WHERE singleton=1 AND schema_version=5",
          )
          .first()))
    )
      throw Error("Unready household");
  } else if (
    !(await db
      .prepare("SELECT 1 FROM product_identity WHERE singleton=1")
      .first())
  ) {
    await db
      .prepare(
        "INSERT INTO product_identity(singleton,product,workspace,resource,version) VALUES(1,?,?,?,1) ON CONFLICT(singleton) DO NOTHING",
      )
      .bind(product, id, row.resource)
      .run();
  }
  return { db, row };
}

// Only expose capabilities used by Finance. Never return a raw list or
// allow a cursor or prefix to change the workspace selected by the caller.
export function workspaceFiles(
  bucket: R2Bucket,
  id: string,
  budgetPurposes?: readonly string[],
): R2Bucket {
  if (!/^[a-z][a-z0-9-]{0,23}$/.test(id)) throw Error("Invalid file namespace");
  const root = "workspaces/" + id + "/";
  const path = (key: string) => {
    if (
      key.includes("\\") ||
      key.split("/").some((segment) => segment === "." || segment === "..")
    )
      throw Error("Invalid storage path");
    if (!budgetPurposes) return root + key;
    if (!budgetPurposes.some((p) => key.startsWith(p + "/" + id + "/")))
      throw Error("Unexpected household object");
    return key;
  };
  function local(key: string) {
    if (budgetPurposes) return path(key);
    if (!key.startsWith(root)) throw Error("Unexpected object");
    return key.slice(root.length);
  }
  return Object.freeze({
    get: (key: string, options?: R2GetOptions) =>
      bucket.get(path(key), options),
    head: (key: string) => bucket.head(path(key)),
    put: (
      key: string,
      value: Parameters<R2Bucket["put"]>[1],
      options?: R2PutOptions,
    ) => bucket.put(path(key), value, options),
    delete: (key: string | string[]) =>
      bucket.delete(Array.isArray(key) ? key.map(path) : path(key)),
    async list(options: R2ListOptions = {}) {
      const page = await bucket.list({
        ...options,
        prefix: path(options.prefix ?? ""),
      });
      return {
        ...page,
        objects: page.objects.map((obj) => ({
          key: local(obj.key),
          uploaded: obj.uploaded,
        })),
        delimitedPrefixes: (page.delimitedPrefixes ?? []).map(local),
      };
    },
  }) as unknown as R2Bucket;
}

export function maintenance() {
  return new Response(
    "Phooey is undergoing scheduled maintenance. Please try again shortly.",
    {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    },
  );
}

// The private runner cannot infer a working deployment from a version ID.
// Require a scheduled invocation on the destination Worker to read the new
// binding and report its identity before the runner publishes any cells.
export async function probeShard(
  env: ShardBindings & { CONTROL: D1Database },
  product: Product,
  check?: (row: {
    cell: string;
    wrapped_key: string | null;
    fingerprint: string | null;
  }) => Promise<void>,
) {
  const job = await env.CONTROL.prepare(
    `SELECT s.id,c.cell,c.wrapped_key,c.fingerprint FROM storage_shards s
 JOIN shard_cells c ON c.shard=s.id WHERE s.product=? AND s.status='building'
 AND s.capacity=(SELECT count(*) FROM shard_cells WHERE shard=s.id) LIMIT 1`,
  )
    .bind(product)
    .first<{
      id: string;
      cell: string;
      wrapped_key: string | null;
      fingerprint: string | null;
    }>();
  if (!job) return;
  const raw = env[`SHARD_${job.id}`];
  if (!raw) return;
  if (
    !(await raw
      .prepare(
        "SELECT 1 FROM shard_identity WHERE shard=? AND product=? AND version=1",
      )
      .bind(job.id, product)
      .first())
  )
    throw Error("Unexpected shard");
  if (check) await check(job);
  const db = scopedDatabase(raw, job.cell, product);
  if (product === "budget") {
    if (
      !(await db
        .prepare("SELECT 1 FROM budget_generation WHERE schema_version=5")
        .first())
    )
      throw Error("Unready Budget shard");
  } else
    await db.prepare("SELECT workspace FROM product_identity LIMIT 1").first();
  await env.CONTROL.prepare(
    "INSERT OR REPLACE INTO shard_probes(shard,checked) VALUES(?,unixepoch())",
  )
    .bind(job.id)
    .run();
}
