// Private, offline rehearsal. Source snapshots are always opened read-only.
// Build an entirely new directory. No update or delete is issued to a source.
import { prepareImport } from "./shard-import.mts";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  copyFileSync,
  constants,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import assert from "node:assert/strict";
import { prefix, type Product } from "../packages/shards/namespace.ts";
import { template } from "./shard-schema.mts";
import {
  definition,
  registration,
  registerCell,
  products,
  token,
  digest,
  type Inventory,
} from "./shard-provision.mts";

type Source = { workspace: string; product: Product; resource?: string };
function valid(db: DatabaseSync) {
  assert(
    db.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok",
    "Database integrity check failed",
  );
  assert(!db.prepare("PRAGMA foreign_key_check").get(), "Broken foreign key");
}
function fingerprint(db: DatabaseSync, table: string) {
  const stmt = db.prepare(
    "SELECT rowid AS __source_rowid,* FROM " + table + " ORDER BY rowid",
  );
  stmt.setReadBigInts(true);
  const hash = createHash("sha256");
  let count = 0;
  for (const row of stmt.iterate()) {
    hash.update(
      JSON.stringify(row, (_, v) =>
        typeof v === "bigint"
          ? { integer: String(v) }
          : v instanceof Uint8Array
            ? { blob: Buffer.from(v).toString("base64") }
            : v,
      ) + "\n",
    );
    count++;
  }
  return { count, sha256: hash.digest("hex") };
}
function identity(db: DatabaseSync, src: Source, ns = "") {
  const { workspace, product, resource } = src;
  assert(/^[a-z][a-z0-9-]{0,23}$/.test(workspace));
  if (product === "budget")
    assert(
      db
        .prepare(
          `SELECT 1 FROM ${ns}budget_identity WHERE household=? AND version=1`,
        )
        .get(workspace),
      "Wrong household",
    );
  else
    assert(
      resource &&
        db
          .prepare(
            `SELECT 1 FROM ${ns}product_identity WHERE product=? AND workspace=? AND resource=? AND version=1`,
          )
          .get(product, workspace, resource),
      "Wrong product identity",
    );
}
export function copyNamespace(
  source: DatabaseSync,
  target: DatabaseSync,
  src: Source,
  cell: string,
  sourceCell?: string,
) {
  const { product } = src;
  const from = sourceCell ? prefix(sourceCell) : "";
  valid(source);
  identity(source, src, from);
  if (sourceCell)
    assert(
      source
        .prepare("SELECT 1 FROM shard_identity WHERE product=? AND version=1")
        .get(product),
      "Wrong backup product",
    );
  const schema = template(product),
    ns = prefix(cell);
  assert(
    target
      .prepare("SELECT 1 FROM shard_identity WHERE product=? AND version=1")
      .get(product),
    "Wrong destination product",
  );
  const extras = source
    .prepare(
      "SELECT name FROM pragma_table_list WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations'",
    )
    .all();
  assert(
    extras
      .filter((r) => String(r.name).startsWith(from))
      .every((r) => {
        // Some original dedicated ledgers retain this obsolete table. Never
        // omit data or relax the inventory check for a shard recovery.
        if (!from && product === "finance" && r.name === "hosted_workbook")
          return !source.prepare("SELECT 1 FROM hosted_workbook LIMIT 1").get();
        return schema.copy.includes(String(r.name).slice(from.length));
      }),
    "Unrecognized source tables",
  );
  const report: Record<string, ReturnType<typeof fingerprint>> = {};
  target.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON");
  try {
    // Load historical rows before triggers. Replaying invoice issuance, transfer
    // matching or deletion side effects would silently change the new ledger.
    const ddl = schema.namespace(cell, false);
    for (const sql of ddl) if (!/^CREATE TRIGGER/i.test(sql)) target.exec(sql);
    for (const name of schema.copy) {
      // Hosted progress lives in CONTROL. Older product backups predate the
      // standalone table, so leave its new, unused counterpart empty.
      if (
        name === "web_walkthroughs" &&
        !extras.some((r) => r.name === from + name)
      )
        continue;
      const read = source.prepare(
        "SELECT rowid AS __source_rowid,* FROM " + from + name,
      );
      read.setReadBigInts(true);
      const columns = (db: DatabaseSync, t: string) =>
        db
          .prepare("PRAGMA table_info(" + t + ")")
          .all()
          .map((c) => String(c.name));
      const fields = columns(source, from + name);
      assert.deepEqual(
        fields,
        columns(target, ns + name),
        "Schema mismatch for " + name,
      );
      const insert = target.prepare(
        `INSERT INTO ${ns}${name}(rowid,${fields.map((k) => '"' + k + '"').join(",")}) VALUES(?,${fields.map(() => "?").join(",")})`,
      );
      for (const row of read.iterate())
        insert.run(row.__source_rowid, ...fields.map((k) => row[k]));
      report[name] = fingerprint(source, from + name);
    }
    if (product === "finance")
      target.exec(
        "INSERT INTO " +
          ns +
          "transaction_search(" +
          ns +
          "transaction_search) VALUES('rebuild')",
      );
    for (const sql of ddl) if (/^CREATE TRIGGER/i.test(sql)) target.exec(sql);
    identity(target, src, ns);
    for (const [name, expected] of Object.entries(report))
      assert.deepEqual(
        fingerprint(target, ns + name),
        expected,
        "Verification failed for " + name,
      );
    valid(target);
    target.exec("COMMIT");
    return report;
  } catch (error) {
    target.exec("ROLLBACK");
    throw error;
  }
}
function copyFiles(from: string, to: string, marker: string) {
  assert(!lstatSync(from).isSymbolicLink());
  assert(
    readFileSync(join(from, ".phooey-workspace-v1"), "utf8") === marker,
    "Unexpected bucket marker",
  );
  const files = new Map<string, string>();
  function walk(dir: string) {
    for (const item of readdirSync(join(from, dir), { withFileTypes: true })) {
      const name = join(dir, item.name);
      if (name === ".phooey-workspace-v1") continue;
      assert(
        /^(attachments|imports|exports|sync)(\/|$)/.test(name) &&
          !item.isSymbolicLink(),
        "Unexpected file path",
      );
      if (item.isDirectory()) {
        walk(name);
        continue;
      }
      assert(item.isFile());
      const dest = join(to, name);
      mkdirSync(dirname(dest), { recursive: true });
      const sum = (path: string) =>
        createHash("sha256").update(readFileSync(path)).digest("hex");
      const expected = sum(join(from, name));
      copyFileSync(join(from, name), dest, constants.COPYFILE_EXCL);
      assert(expected === sum(dest), "File mismatch");
      files.set(name, expected);
    }
  }
  walk("");
  return files;
}
export type Entry = {
  workspace: string;
  owner: string;
  budget: string;
  finance: string;
  invoicer: string;
  files: string;
  financeKey: string;
  invoiceKey: string;
  financeId: string;
  invoiceId: string;
};
// The old reserve parked unowned, never-activated pairs in generation zero.
// A real rollout (including one half of a pair) still blocks the cutover.
const unfinishedRoutes = `SELECT 1 FROM product_routes r WHERE r.state='draining'
 AND NOT EXISTS (
   SELECT 1 FROM workspaces w JOIN budget_households h ON h.id=w.id
    WHERE w.id=r.workspace AND w.id GLOB 'spare[0-9][0-9][0-9]'
      AND w.origin='@'||w.id AND w.owner IS NULL AND h.owner IS NULL
      AND h.binding='BUDGET_DB_'||w.id AND h.state='ready'
      AND NOT EXISTS(SELECT 1 FROM checkout_holds WHERE workspace=w.id)
      AND 2=(SELECT count(*) FROM product_routes p WHERE p.workspace=w.id
        AND p.state='draining' AND p.generation=0 AND p.target IS NULL
        AND p.resource IS NULL AND p.fingerprint IS NULL))`;

export function rehearse(
  controlFile: string,
  entries: Entry[],
  out: string,
  capacity = entries.length,
) {
  assert(
    Number.isInteger(capacity) && capacity >= entries.length && capacity <= 250,
  );
  assert(
    entries.length > 0 && entries.length <= 250,
    "Expected a migration batch of 1 to 250",
  );
  mkdirSync(out, { mode: 0o700 });
  const control = new DatabaseSync(resolve(controlFile), { readOnly: true });
  const dbs = new Map<Product, { db: DatabaseSync; shard: Inventory }>();
  const report = [];
  const activation: string[] = [];

  try {
    valid(control);
    assert(
      !control
        .prepare("SELECT 1 FROM suite_closures WHERE stage<>'complete'")
        .get(),
      "Unfinished closures",
    );
    assert(
      !control.prepare("SELECT 1 FROM checkout_holds").get(),
      "Reconcile outstanding checkout holds first",
    );
    assert(
      !control
        .prepare("SELECT 1 FROM product_schedule WHERE lease>unixepoch()")
        .get(),
      "Wait for active maintenance",
    );
    assert(!control.prepare(unfinishedRoutes).get(), "Unfinished deployment");
    assert.equal(
      control
        .prepare(
          "SELECT count(*) n FROM workspaces w WHERE owner IS NOT NULL AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=w.owner)",
        )
        .get()?.n,
      entries.length,
      "Incomplete inventory",
    );
    control.exec(
      "VACUUM INTO '" +
        join(out, "snapshot.sqlite").replaceAll("'", "''") +
        "'",
    );

    const next = new DatabaseSync(join(out, "snapshot.sqlite"));
    try {
      if (
        !next
          .prepare("SELECT 1 FROM sqlite_schema WHERE name='shard_cells'")
          .get()
      )
        next.exec(
          readFileSync(
            "apps/account/hosted/migrations/0026_product_shards.sql",
            "utf8",
          ),
        );
      assert(
        !next.prepare("SELECT 1 FROM storage_shards").get(),
        "Expected the legacy registry",
      );
      const apply = (sql: string, ...args: (string | number | null)[]) => {
        const stmt = next.prepare(sql);
        stmt.run(...args);
        let i = 0;
        activation.push(
          sql.replace(/\?/g, () =>
            String(next.prepare("SELECT quote(?) v").get(args[i++])?.v),
          ) + ";",
        );
      };
      next.exec("BEGIN IMMEDIATE");
      apply(
        "CREATE TABLE shard_cutover_guard(ok INTEGER NOT NULL CHECK(ok=1))",
      );
      apply(
        `INSERT INTO shard_cutover_guard SELECT NOT EXISTS(SELECT 1 FROM storage_shards)
    AND NOT EXISTS(SELECT 1 FROM checkout_holds)
    AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE stage<>'complete')
    AND NOT EXISTS(SELECT 1 FROM product_schedule WHERE lease>unixepoch())
    AND NOT EXISTS(${unfinishedRoutes})
    AND (SELECT count(*) FROM workspaces w WHERE owner IS NOT NULL AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=w.owner))=?`,
        entries.length,
      );
      for (const product of products) {
        const shard = { product, id: token(), capacity };
        const output = new DatabaseSync(join(out, product + ".sqlite"));
        dbs.set(product, { db: output, shard });
        output.exec(definition(shard).join(";"));
        apply(
          "INSERT INTO storage_shards VALUES(?,?,'building',?)",
          shard.id,
          product,
          capacity,
        );
      }
      for (const e of entries) {
        const w = e.workspace;
        assert(/^[a-z][a-z0-9-]{0,23}$/.test(w));
        const prior = control
          .prepare(
            "SELECT w.origin,r.generation FROM workspaces w JOIN product_routes r ON r.workspace=w.id WHERE w.id=? AND owner=? AND r.product='finance' AND r.state IN ('shared','dedicated') AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=w.owner)",
          )
          .get(w, e.owner);
        assert(prior, "Unverified owner or workspace");
        const h = control
          .prepare(
            "SELECT 1 FROM budget_households h JOIN budget_entitlements b ON b.household=h.id WHERE h.id=? AND b.sponsor=? AND ((h.state='active' AND h.owner=b.storage_owner) OR (h.state='ready' AND h.owner IS NULL))",
          )
          .get(w, e.owner);
        assert(h, "Unverified household owner");
        apply(
          `INSERT INTO shard_cutover_guard SELECT EXISTS(
       SELECT 1 FROM workspaces w JOIN product_routes r ON r.workspace=w.id
       JOIN budget_households h ON h.id=w.id JOIN budget_entitlements b ON b.household=w.id
       WHERE w.id=? AND w.owner=? AND w.origin=? AND r.product='finance' AND r.generation=?
       AND b.sponsor=w.owner AND ((h.state='active' AND h.owner=b.storage_owner) OR (h.state='ready' AND h.owner IS NULL)))`,
          w,
          e.owner,
          String(prior.origin),
          Number(prior.generation),
        );
        const files = copyFiles(
          e.files,
          join(out, "files", "workspaces", w),
          "phooey-hosted-" + w + "-files:" + e.financeId,
        );
        for (const product of products) {
          const { db: dest, shard } = dbs.get(product)!;
          const src = new DatabaseSync(e[product], { readOnly: true });
          try {
            if (product === "finance")
              for (const file of src
                .prepare(
                  "SELECT object_key,digest FROM transaction_attachments WHERE state='ready'",
                )
                .iterate()) {
                assert(
                  files.get(String(file.object_key)) === file.digest,
                  "Missing or corrupt receipt",
                );
              }
            const resource = product === "finance" ? e.financeId : e.invoiceId;
            const cell = token();
            const rows = copyNamespace(
              src,
              dest,
              { workspace: w, product, resource },
              cell,
            );
            report.push({
              workspace: w,
              product,
              cell,
              rows,
              files:
                product === "finance" ? Object.fromEntries(files) : undefined,
            });
            const key = product === "finance" ? e.financeKey : e.invoiceKey;
            const master =
              product === "finance"
                ? process.env.LEDGER_WRAP_KEY
                : process.env.INVOICE_WRAP_KEY;
            apply(
              registerCell,
              ...registration(product, shard.id, cell, master, {
                key,
                resource,
              }),
            );
            apply("UPDATE shard_cells SET workspace=? WHERE cell=?", w, cell);
          } finally {
            src.close();
          }
        }
        const generation = Number(prior.generation) + 1;
        apply(
          "INSERT INTO product_switch(phase,workspace,origin,generation) VALUES('drain',?,?,?)",
          w,
          String(prior.origin),
          generation,
        );
        apply(
          "INSERT INTO product_switch VALUES('activate',?,?,?,'shared','shared','phooey-group-finance-shards','phooey-group-invoicer-shards',?,?,?,?)",
          w,
          String(prior.origin),
          generation,
          e.financeId,
          e.invoiceId,
          digest(e.financeKey),
          digest(e.invoiceKey),
        );
      }
      for (const { db, shard } of dbs.values()) {
        const product = shard.product;
        const cells = report
          .filter((r) => r.product === product)
          .map((r) => r.cell);
        const schema = template(product);
        while (cells.length < capacity) {
          const cell = token();
          db.exec(schema.namespace(cell).join(";"));
          const master =
            product === "finance"
              ? process.env.LEDGER_WRAP_KEY
              : process.env.INVOICE_WRAP_KEY;
          apply(registerCell, ...registration(product, shard.id, cell, master));
          cells.push(cell);
        }
        prepareImport(
          db,
          shard,
          cells,
          join(out, product + ".sql"),
          (copy, name) => {
            assert.deepEqual(
              fingerprint(copy, name),
              fingerprint(db, name),
              "Import mismatch for " + name,
            );
          },
        );
        apply("UPDATE storage_shards SET status='ready' WHERE id=?", shard.id);
      }
      apply("DROP TABLE shard_cutover_guard");
      valid(next);
      next.exec("COMMIT");
      writeFileSync(join(out, "activation.sql"), activation.join("\n") + "\n", {
        mode: 0o600,
      });
      writeFileSync(
        join(out, "verified.json"),
        JSON.stringify(
          { shards: [...dbs.values()].map((x) => x.shard), report },
          null,
          2,
        ),
        { mode: 0o600 },
      );
    } finally {
      next.close();
    }
  } finally {
    for (const { db } of dbs.values()) db.close();
    control.close();
  }
}
// Compare independent destination snapshots with the approved offline copy.
// Include unused namespaces so a stray record cannot reach a future signup.
export function verifyDestination(reference: string, destination: string) {
  assert(resolve(reference) !== resolve(destination));
  const expected = new DatabaseSync(join(reference, "snapshot.sqlite"), {
    readOnly: true,
  });
  try {
    for (const product of products) {
      const path = product + ".sqlite";
      const db = new DatabaseSync(join(destination, path), { readOnly: true });
      try {
        const source = new DatabaseSync(join(reference, path), {
          readOnly: true,
        });
        try {
          valid(db);
          assert.deepEqual(
            db.prepare("SELECT * FROM shard_identity").all(),
            source.prepare("SELECT * FROM shard_identity").all(),
            "Wrong destination",
          );
          const schema = template(product);
          const cells = expected
            .prepare("SELECT cell FROM shard_cells WHERE product=?")
            .all(product);
          assert(cells.length > 0);
          const objects = (d: DatabaseSync) =>
            d
              .prepare(
                "SELECT type,name,sql FROM sqlite_schema WHERE name GLOB 'px_*' AND sql IS NOT NULL ORDER BY type,name",
              )
              .all();
          assert.deepEqual(
            objects(db),
            objects(source),
            "Destination schema changed",
          );
          for (const row of cells) {
            const ns = prefix(String(row.cell));
            for (const table of schema.copy) {
              const name = ns + table;
              assert.deepEqual(
                fingerprint(db, name),
                fingerprint(source, name),
                "Destination mismatch in " + name,
              );
            }
          }
        } finally {
          source.close();
        }
      } finally {
        db.close();
      }
    }
    const files = (base: string) => {
      const root = join(base, "files", "workspaces");
      const hashes = new Map<string, string>();
      function walk(dir: string) {
        for (const item of readdirSync(join(root, dir), {
          withFileTypes: true,
        })) {
          const path = join(dir, item.name);
          if (item.isDirectory()) walk(path);
          else {
            assert(item.isFile(), "Unexpected object type");
            hashes.set(
              path,
              createHash("sha256")
                .update(readFileSync(join(root, path)))
                .digest("hex"),
            );
          }
        }
      }
      if (existsSync(root)) walk("");
      return hashes;
    };
    assert.deepEqual(
      files(reference),
      files(destination),
      "Destination files changed",
    );
  } finally {
    expected.close();
  }
}
if (import.meta.main) {
  process.umask(0o077);
  const [path, out, destination] = process.argv.slice(2);
  if (path === "--verify") {
    assert(
      out && destination,
      "Pass the offline directory and the re-export directory",
    );
    verifyDestination(out, destination);
    console.log("Destination rows, schema and Finance files match.");
    process.exit(0);
  }
  assert(
    path && out,
    "Usage: node scripts/shard-migrate.mts private-inventory.json fresh-directory",
  );
  const config = JSON.parse(readFileSync(path, "utf8"));
  rehearse(config.control, config.entries, resolve(out), config.capacity);
  console.log("Verified offline copies. No live changes made.");
}
