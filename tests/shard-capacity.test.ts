import {
  stage,
  stageRows,
  type JobContext,
} from "../apps/budget/src/server/jobs-common";
import { workspaceFiles } from "../packages/shards/storage";
import { it, expect } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { dispatchDue, runDue } from "../apps/budget/src/server/scheduler";
import { type Env, type Maintenance } from "../apps/budget/src/server/access";
import { products, registerCell, token } from "../scripts/shard-provision.mts";
import { threshold } from "../scripts/shard-operator.mts";
import { headroom } from "../apps/account/src/shards";

it("separates depletion, low capacity, the expansion limit and recovery", () => {
  const level = (available: number, assigned = 100) =>
    threshold({
      product: "budget",
      available,
      assigned,
      provisioned: available + assigned,
    });
  expect([
    level(0),
    level(1),
    level(150),
    level(500, 4500),
    level(500),
  ]).toEqual(["closed", "urgent", "low", "ok", "ok"]);
});
it.runIf(process.env.PHOOEY_SHARD_LOAD === "1")(
  "simulates 5000 bundles, scheduling and retry with the real CONTROL triggers",
  async () => {
    const db = sqlite("apps/account/hosted/migrations"),
      { raw } = db;
    try {
      const insert = raw.prepare(registerCell);
      raw.exec("BEGIN");
      for (const product of products) {
        const add = raw.prepare(
          "INSERT INTO storage_shards VALUES(?,?,'ready',250)",
        );
        for (let i = 0; i < 20; i++) {
          const shard = token();
          add.run(shard, product);
          for (let j = 0; j < 250; j++) {
            const cell = token();
            insert.run(
              cell,
              shard,
              product,
              ...(product === "budget"
                ? [null, null, null]
                : [cell, cell, "test"]),
            );
          }
        }
        expect(() => add.run(token(), product)).toThrow(/limit/);
      }
      const customer = raw.prepare(
        "INSERT INTO customers(id,subject,email) VALUES(?1,?1,?1||'@example.test')",
      );
      const claim = raw.prepare(
        "INSERT INTO shard_claim VALUES(?1,?1,'bundle',1)",
      );
      const activate = raw.prepare(
        "UPDATE customers SET plan='bundle',paid_until=unixepoch()+3600 WHERE id=?",
      );
      const home = raw.prepare(
        "UPDATE budget_households SET state='active',owner=?1,next_sync=0 WHERE id=?1",
      );
      const jobs: Maintenance[] = [];
      const env = {
        CONTROL: db,
        JOBS: {
          sendBatch: async (batch: { body: Maintenance }[]) =>
            jobs.push(...batch.map((m) => m.body)),
        },
      } as unknown as Env;
      const staged = new Map<string, string>();
      const files = {
        put: async (k: string, v: string) => staged.set(k, v),
        delete: async (k: string) => staged.delete(k),
      } as unknown as R2Bucket;
      const start = Date.now();
      for (let i = 1; i <= 5000; i++) {
        const id = "w" + i;
        customer.run(id);
        claim.run(id);
        activate.run(id);
        home.run(id);
        // Use colliding job IDs and retry the upload on every household.
        const ctx = {
          files: workspaceFiles(files, id, ["imports"]),
          householdId: id,
        } as JobContext;
        const path = stage(ctx, "duplicate");
        await stageRows(ctx, path, [{ owner: id }], async () => false);
        await stageRows(ctx, path, [{ owner: id }], async () => true);
        if (i % 100 === 0)
          await dispatchDue(env, Math.floor(Date.now() / 1000));
      }
      raw.exec("COMMIT");
      customer.run("extra");
      expect(() => claim.run("extra")).toThrow(/capacity/);
      expect(await headroom(env.CONTROL!)).toEqual({
        budget: 0,
        finance: 0,
        bundle: 0,
      });
      expect(jobs.length).toBe(5000);
      expect(staged.size).toBe(5000);
      const done = new Set<string>();
      const maintain = async (_: Env, id: string) => {
        if (
          done.has(id) ||
          JSON.parse(staged.get("imports/" + id + "/duplicate")!)[0].owner !==
            id
        )
          throw Error("Invalid delivery");
        done.add(id);
      };
      for (const job of jobs) {
        await runDue(env, job, maintain);
        await runDue(env, job, maintain);
      }
      expect(done.size).toBe(5000);
      expect(
        raw
          .prepare(
            "SELECT count(*) n FROM product_schedule WHERE task='recover'",
          )
          .get()?.n,
      ).toBe(5000);
      expect(raw.prepare("PRAGMA foreign_key_check").get()).toBeUndefined();
      console.log(
        "5000 synthetic CONTROL placements and maintenance claims",
        Date.now() - start,
        "ms",
      );
    } finally {
      raw.close();
    }
  },
  600000,
);
it("keeps capacity email pending after a failed send and delivers recovery in order", async () => {
  const { alertSender } = await import("../scripts/shard-operator.mts");
  const { raw } = sqlite("apps/account/hosted/migrations");
  try {
    const deliveries: string[] = [];
    const notify = alertSender(
      async (sql, args) => raw.prepare(sql).all(...(args ?? [])),
      { to: "owner@example.test" },
      async (payload) => {
        expect(payload).toMatchObject({
          from: { name: "phooey!", address: "hello@notify2.phooey.foo" },
          to: ["owner@example.test"],
        });
        deliveries.push(JSON.stringify(payload));
        return {
          message_id: "example",
          delivered: [],
          queued: deliveries.length === 1 ? [] : ["owner@example.test"],
          permanent_bounces: [],
          suppressed_recipients: deliveries.length === 1 ? ["owner@example.test"] : [],
        };
      },
    );
    await expect(notify("budget", "capacity", "closed")).rejects.toThrow();
    await notify("budget", "capacity", "ok");
    await notify("budget", "capacity", "ok");
    expect(deliveries.length).toBe(3);
    expect(deliveries[1]).toBe(deliveries[0]);
    expect(deliveries[2]).not.toBe(deliveries[1]);
    expect(
      raw.prepare("SELECT * FROM shard_notifications").get(),
    ).toBeUndefined();
  } finally {
    raw.close();
  }
});

it("rechecks D1 after throttling and never replays a partial schema, claim or ambiguous write", async () => {
  const { D1Overloaded, pacedDatabase } =
    await import("../scripts/shard-provision.mts");
  const { template } = await import("../scripts/shard-schema.mts");
  const sql = template("finance").namespace("abcdef0123456789").join(";\n");
  let calls = 0,
    checks = 0;
  const sleep = async (ms: number) => {
    expect(ms).toBeGreaterThan(10000);
  };
  const run = pacedDatabase(async (statement, params) => {
    if (statement.startsWith("SELECT 1 FROM sqlite_master")) {
      expect(params).toEqual(["px_abcdef0123456789_*"]);
      checks++;
      return checks === 1 ? [] : [{ found: 1 }];
    }
    if (++calls !== 2) throw new D1Overloaded();
    return [];
  }, sleep);
  await run(sql);
  expect([calls, checks]).toEqual([2, 1]);
  await expect(run(sql)).rejects.toThrow(/interrupted namespace/);
  await expect(
    run("INSERT INTO shard_claim VALUES(?,?,?,?)"),
  ).rejects.toBeInstanceOf(D1Overloaded);
  expect([calls, checks]).toEqual([4, 2]);
  const fail = pacedDatabase(
    async () => {
      throw Error("connection lost");
    },
    async () => {
      throw Error("unsafe retry");
    },
  );
  await expect(fail(sql)).rejects.toThrow("connection lost");
});

it("opens a previously deployed shard only after a recent probe and complete inventory", async () => {
  const { finishAfterProbe } = await import("../scripts/shard-operator.mts");
  const { raw } = sqlite("apps/account/hosted/migrations");
  const shard = { id: token(), product: "budget" as const, capacity: 1 };
  const resume = () =>
    finishAfterProbe(
      async (sql, params) => raw.prepare(sql).all(...(params ?? [])),
      shard,
    );
  try {
    raw
      .prepare("INSERT INTO storage_shards VALUES(?,'budget','building',1)")
      .run(shard.id);
    await expect(resume()).rejects.toThrow(/probe/);
    raw.prepare("INSERT INTO shard_probes VALUES(?,unixepoch())").run(shard.id);
    await expect(resume()).rejects.toThrow(/probe/);
    raw
      .prepare(registerCell)
      .run(token(), shard.id, "budget", null, null, null);
    raw.exec("UPDATE shard_probes SET checked=unixepoch()-301");
    await expect(resume()).rejects.toThrow(/probe/);
    expect(
      raw.prepare("SELECT count(*) n FROM shard_free_cells").get()?.n,
    ).toBe(0);
    raw.exec("UPDATE shard_probes SET checked=unixepoch()");
    await resume();
    expect(
      raw.prepare("SELECT count(*) n FROM shard_free_cells").get()?.n,
    ).toBe(1);
    await expect(resume()).rejects.toThrow(/probe/);
  } finally {
    raw.close();
  }
});
