import { expect, it } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { definition, token } from "../scripts/shard-provision.mts";
import {
  copyNamespace,
  verifyDestination,
  rehearse,
  type Entry,
} from "../scripts/shard-migrate.mts";
import { prefix } from "../packages/shards/namespace";

it("copies two complete workspaces with colliding IDs, checks all files, refuses a mismatched source and keeps old records", async () => {
  const dir = mkdtempSync(join(tmpdir(), "phooey-rehearse-"));
  const prior = [process.env.LEDGER_WRAP_KEY, process.env.INVOICE_WRAP_KEY];
  const key = () => randomBytes(32).toString("base64");
  const db = sqlite("apps/account/hosted/migrations");
  try {
    process.env.LEDGER_WRAP_KEY = key();
    process.env.INVOICE_WRAP_KEY = key();
    const entries: Entry[] = [];
    for (const w of ["one", "two"]) {
      const owner = "person" + w;
      db.raw
        .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
        .run(owner, owner, owner + "@example.test");
      db.raw
        .prepare("INSERT INTO workspaces VALUES(?,?,?)")
        .run(w, "@" + w, owner);
      db.raw
        .prepare(
          "INSERT INTO budget_households(id,owner,binding,state) VALUES(?,?,?,'active')",
        )
        .run(w, owner, "BUDGET_DB_" + w);
      const e: Entry = {
        workspace: w,
        owner,
        files: join(dir, w),
        financeId: w + "ledger",
        invoiceId: w + "invoice",
        financeKey: key(),
        invoiceKey: key(),
        finance: "",
        invoicer: "",
        budget: "",
      };
      mkdirSync(e.files);
      mkdirSync(join(e.files, "attachments"));
      writeFileSync(
        join(e.files, ".phooey-workspace-v1"),
        "phooey-hosted-" + w + "-files:" + e.financeId,
      );
      writeFileSync(join(e.files, "attachments/logo"), w);
      for (const product of ["budget", "finance", "invoicer"] as const) {
        const data = sqlite("apps/" + product + "/migrations").raw;
        // Include both old hosted backups and databases with the new table.
        if (w === "one") data.exec("DROP TABLE web_walkthroughs");
        if (product === "budget") {
          data
            .prepare(
              "INSERT INTO budget_identity(singleton,household) VALUES(1,?)",
            )
            .run(w);
          data
            .prepare("INSERT INTO budget_settings VALUES(1,1,?)")
            .run(JSON.stringify({ name: w }));
        } else {
          data
            .prepare("INSERT INTO product_identity VALUES(1,?,?,?,1)")
            .run(product, w, product === "finance" ? e.financeId : e.invoiceId);
          if (product === "finance") {
            if (w === "one") data.exec("CREATE TABLE hosted_workbook(id TEXT)");
            data
              .prepare("INSERT INTO accounts(id,name) VALUES('same',?)")
              .run(w);
            data
              .prepare(
                "INSERT INTO transactions(id,account_id,posted,amount,description,type) VALUES('same','same','2026-01-01',-500,?,'expense')",
              )
              .run(w);
          } else
            data
              .prepare(
                "INSERT INTO assets(id,mime,bytes) VALUES('same','image/png',?)",
              )
              .run(Buffer.alloc(120000, w));
        }
        e[product] = join(dir, w + product + ".db");
        data.exec("VACUUM INTO '" + e[product] + "'");
        data.close();
      }
      entries.push(e);
    }
    db.raw.exec(`
      INSERT INTO workspaces(id,origin) VALUES('spare001','@spare001');
      INSERT INTO budget_households(id,binding,state) VALUES('spare001','BUDGET_DB_spare001','ready');
      UPDATE product_routes SET state='draining' WHERE workspace='spare001' AND product='finance';
    `);
    const partial = join(dir, "partial.db");
    db.raw.exec("VACUUM INTO '" + partial + "'");
    expect(() => rehearse(partial, entries, join(dir, "blocked"))).toThrow(
      /Unfinished deployment/,
    );
    db.raw.exec(
      "UPDATE product_routes SET state='draining' WHERE workspace='spare001' AND product='invoicer'",
    );
    const control = join(dir, "control.db");
    db.raw.exec("VACUUM INTO '" + control + "'");
    const out = join(dir, "out");
    rehearse(control, entries, out, 3);
    const remote = join(dir, "reexport");
    cpSync(out, remote, { recursive: true });
    verifyDestination(out, remote);
    writeFileSync(
      join(remote, "files", "workspaces", "one", "attachments", "logo"),
      "other",
    );
    expect(() => verifyDestination(out, remote)).toThrow(/files changed/);
    const replay = new DatabaseSync(":memory:");
    replay.exec(
      "BEGIN;" + readFileSync(join(out, "invoicer.sql"), "utf8") + "COMMIT;",
    );
    expect(
      replay
        .prepare(
          "SELECT count(*) n FROM sqlite_schema WHERE name GLOB 'px_*_assets'",
        )
        .get()?.n,
    ).toBe(3);
    replay.close();
    const { report } = JSON.parse(
      readFileSync(join(out, "verified.json"), "utf8"),
    );
    expect(report).toHaveLength(6);
    db.raw.exec(readFileSync(join(out, "activation.sql"), "utf8"));
    for (const e of entries) {
      const ledger = new DatabaseSync(join(out, "finance.sqlite"), {
        readOnly: true,
      });
      const cell = report.find(
        (r: { workspace: string; product: string }) =>
          r.workspace === e.workspace && r.product === "finance",
      ).cell;
      const ns = prefix(cell);
      expect(
        ledger.prepare("SELECT description FROM " + ns + "transactions").get()
          ?.description,
      ).toBe(e.workspace);
      expect(
        ledger
          .prepare(
            "SELECT count(*) n FROM " +
              ns +
              "transaction_search WHERE " +
              ns +
              "transaction_search MATCH ?",
          )
          .get(e.workspace)?.n,
      ).toBe(1);
      const recovery = new DatabaseSync(":memory:");
      recovery.exec(
        definition({ product: "finance", id: token(), capacity: 1 }).join(";"),
      );
      const fresh = token();
      const source = {
        workspace: e.workspace,
        resource: e.financeId,
        product: "finance" as const,
      };
      expect(() =>
        copyNamespace(
          ledger,
          recovery,
          { ...source, workspace: "wrong" },
          fresh,
          cell,
        ),
      ).toThrow(/identity/);
      copyNamespace(ledger, recovery, source, fresh, cell);
      expect(
        recovery
          .prepare("SELECT description FROM " + prefix(fresh) + "transactions")
          .all(),
      ).toEqual([{ description: e.workspace }]);
      recovery.close();
      ledger.close();
      expect(
        readFileSync(
          join(out, "files/workspaces", e.workspace, "attachments/logo"),
          "utf8",
        ),
      ).toBe(e.workspace);
      const src = new DatabaseSync(e.finance, { readOnly: true });
      expect(src.prepare("SELECT COUNT(*) n FROM transactions").get()?.n).toBe(
        1,
      );
      src.close();
    }
    const legacy = new DatabaseSync(entries[0].finance);
    legacy.exec("INSERT INTO hosted_workbook VALUES ('preserve')");
    legacy.close();
    expect(() => rehearse(control, entries, join(dir, "unexpected"))).toThrow(
      /Unrecognized source tables/,
    );
    expect(() =>
      rehearse(
        control,
        [{ ...entries[0], budget: entries[1].budget }, entries[1]],
        join(dir, "bad"),
      ),
    ).toThrow(/household/);
  } finally {
    db.raw.close();
    for (const [n, k] of ["LEDGER_WRAP_KEY", "INVOICE_WRAP_KEY"].entries())
      if (prior[n] === undefined) delete process.env[k];
      else process.env[k] = prior[n];
    rmSync(dir, { recursive: true, force: true });
  }
});
