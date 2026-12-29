import { expect, it, vi } from "vitest";
import { initial } from "../apps/budget/src/initial";
import { type Env } from "../apps/budget/src/server/access";
import { queueCSV } from "../apps/budget/src/server/imports";
import { type JobContext } from "../apps/budget/src/server/jobs-common";
import { cleanup } from "../apps/budget/src/server/maintenance";
import { storage } from "../apps/budget/src/server/storage";
import { scheduled } from "../apps/budget/src/worker";
import { sqlite } from "./fixtures/hosted";

function fixture() {
  const control = sqlite("apps/account/hosted/migrations");
  const env = {
    CONTROL: control,
    JOBS: { sendBatch: async () => {} },
    FILES: { put: vi.fn(), delete: vi.fn() },
  } as unknown as Env;
  function handoff(id: string) {
    control.raw
      .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
      .run(id, id, id + "@example.test");
    control.raw
      .prepare(
        "INSERT INTO budget_households(id,owner,binding,state) VALUES(?,?,?,'active')",
      )
      .run(id, "custody:" + id, "BUDGET_DB_" + id);
    control.raw
      .prepare(
        "INSERT INTO budget_custody(household,source,principal,until_time,shared,cleanup) VALUES(?,?,?,unixepoch()+3600,1,1)",
      )
      .run(id, id, "custody:" + id);
  }
  function bind(id: string) {
    const home = sqlite("apps/budget/migrations");
    home.raw.prepare("INSERT INTO budget_identity VALUES(1,?,1)").run(id);
    env[`BUDGET_DB_${id}`] = home as unknown as D1Database;
    return home.raw;
  }
  const pending = () =>
    control.raw
      .prepare(
        "SELECT household FROM budget_custody WHERE cleanup=1 ORDER BY household",
      )
      .all()
      .map((row) => row.household);
  return { env, handoff, bind, pending };
}

it.each(["pending", "previously cancelled"])(
  "allows an editor to reupload a departed owner's %s CSV without duplicating active imports",
  async (state) => {
    const { env, handoff, bind } = fixture();
    const raw = bind("one");
    const db = env.BUDGET_DB_one!;
    const enqueue = vi.fn();
    const ctx: JobContext = {
      db,
      householdId: "one",
      actorId: "one",
      role: "owner",
      secret: "test",
      files: env.FILES,
      enqueue,
      authorize: async (id) => (id === "one" ? "owner" : "editor"),
      ...storage(db, "one", "one"),
    };
    const data = initial("2026-01-01");
    data.accounts.push({
      id: "a",
      date: "2026-01-01",
      kind: "cash",
      name: "A",
      currency: "USD",
      balance: 0,
    });
    const csv = {
      accountId: "a",
      text: "Date,Payee,Amount\n2026-01-02,Store,-1.23",
    };
    const first = await queueCSV(ctx, data, csv);
    if (state === "pending") {
      handoff("one");
      await scheduled(env);
      expect(
        raw.prepare("SELECT fingerprint,status FROM budget_jobs").get(),
      ).toEqual({
        fingerprint: null,
        status: "cancelled",
      });
    } else {
      // Existing installations may have already acknowledged this handoff.
      raw.exec("UPDATE budget_jobs SET status='cancelled'");
    }
    const editor = { ...ctx, role: "editor" as const, actorId: "editor" };
    const retry = await queueCSV(editor, data, csv);
    expect(retry.jobId).not.toBe(first.jobId);
    expect(enqueue).toHaveBeenLastCalledWith(retry.jobId);
    expect(await queueCSV(editor, data, csv)).toEqual(retry);
    expect(
      raw
        .prepare("SELECT actor,status FROM budget_jobs WHERE id=?")
        .get(retry.jobId),
    ).toEqual({ actor: "editor", status: "queued" });
    await cleanup(ctx);
    expect(env.FILES.delete).toHaveBeenCalledWith([
      "imports/one/" + first.jobId,
    ]);
  },
);

it("rotates five failing handoffs behind a healthy household and retries them when restored", async () => {
  const { env, handoff, bind, pending } = fixture();
  const failed = ["a", "b", "c", "d", "e"];
  for (const id of [...failed, "f"]) handoff(id);
  const home = bind("f");
  home.exec(
    "INSERT INTO budget_connection(singleton,actor,generation,secret,status) VALUES(1,'f','old','fixture','active')",
  );
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await scheduled(env);
    expect(pending()).toEqual([...failed, "f"]);
    expect(log).toHaveBeenCalledTimes(5);
    await scheduled(env);
    expect(pending()).toEqual(failed);
    expect(
      home.prepare("SELECT * FROM budget_connection").get(),
    ).toBeUndefined();
    for (const id of failed) bind(id);
    await scheduled(env);
    expect(pending()).toEqual([]);
  } finally {
    log.mockRestore();
  }
});
