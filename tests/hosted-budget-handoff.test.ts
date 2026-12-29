import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { initial } from "../apps/budget/src/initial";
import { type Env, type Message } from "../apps/budget/src/server/access";
import { queueCSV } from "../apps/budget/src/server/imports";
import { scheduleSync } from "../apps/budget/src/server/jobs";
import { type JobContext } from "../apps/budget/src/server/jobs-common";
import { cleanup } from "../apps/budget/src/server/maintenance";
import { storage } from "../apps/budget/src/server/storage";
import { queue, scheduled } from "../apps/budget/src/worker";
import { sqlite } from "./fixtures/hosted";

function fixture() {
  const control = sqlite("apps/account/hosted/migrations");
  const messages: Message[] = [];
  const env = {
    CONTROL: control,
    JOBS: {
      sendBatch: async (batch: { body: Message }[]) =>
        messages.push(...batch.map((m) => m.body)),
      send: async (body: Message) => messages.push(body),
    },
    FILES: {
      put: vi.fn(),
      delete: vi.fn(),
      list: async () => ({ objects: [], truncated: false }),
    },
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
  return { env, control: control.raw, handoff, bind, pending, messages };
}

it("keeps expired handoffs pending until the departed owner's files are gone", async () => {
  const { env, control, handoff, bind, pending } = fixture();
  handoff("one");
  control.exec("UPDATE budget_custody SET until_time=0");
  const db = bind("one");
  db.exec(`
    INSERT INTO budget_jobs(id,kind,actor,status,payload) VALUES
      ('statement','import','one','running','{"accountId":"a"}'),
      ('bank','sync','one','failed','{"stageId":"snapshot"}'),
      ('other','import','editor','queued','{}');
  `);
  vi.mocked(env.FILES.delete).mockRejectedValueOnce(Error("Temporary failure"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await scheduled(env);
    expect(pending()).toEqual(["one"]);
    expect(log).toHaveBeenCalledWith("budget.handoff.failed");
    expect(
      db.prepare("SELECT path FROM budget_cleanup ORDER BY path").all(),
    ).toEqual([
      { path: "imports/one/statement" },
      { path: "sync/one/bank/snapshot" },
    ]);
    await scheduled(env);
    expect(pending()).toEqual([]);
    expect(env.FILES.delete).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        "imports/one/statement",
        "sync/one/bank/snapshot",
      ]),
    );
    expect(db.prepare("SELECT * FROM budget_cleanup").all()).toEqual([]);
    expect(
      db.prepare("SELECT id FROM budget_jobs WHERE status='queued'").all(),
    ).toEqual([{ id: "other" }]);
  } finally {
    log.mockRestore();
  }
});

it("revisits previously acknowledged group ledgers without touching separate logins", async () => {
  const { env, control, handoff, bind, pending } = fixture();
  handoff("one");
  handoff("personal");
  control.exec(`
    UPDATE budget_custody SET cleanup=0,until_time=0;
    UPDATE budget_custody SET shared=0 WHERE household='personal';
  `);
  bind("one").exec("INSERT INTO budget_cleanup VALUES('imports/one/old')");
  control.exec(
    readFileSync(
      "apps/account/hosted/migrations/0034_budget_handoff_repair.sql",
      "utf8",
    ),
  );
  expect(pending()).toEqual(["one"]);
  await scheduled(env);
  expect(env.FILES.delete).toHaveBeenCalledWith(["imports/one/old"]);
  expect(pending()).toEqual([]);
});

it("retains an expired sync file for handoff when maintenance loses access to storage", async () => {
  const { env, handoff, bind, pending } = fixture();
  handoff("one");
  const db = bind("one");
  db.exec(`INSERT INTO budget_jobs(id,kind,actor,status,payload,updated)
    VALUES ('old','sync','one','failed','{"stageId":"snapshot"}',0)`);
  vi.mocked(env.FILES.delete).mockRejectedValueOnce(Error("Offline"));
  const ctx = {
    db: env.BUDGET_DB_one,
    files: env.FILES,
    householdId: "one",
  } as JobContext;
  await expect(scheduleSync(ctx, { bankSync: false })).rejects.toThrow(
    "Offline",
  );
  expect(db.prepare("SELECT path FROM budget_cleanup").all()).toEqual([
    { path: "sync/one/old/snapshot" },
  ]);
  await scheduled(env);
  expect(env.FILES.delete).toHaveBeenLastCalledWith(["sync/one/old/snapshot"]);
  expect(pending()).toEqual([]);
});

it("recovers editor imports and maintains backups without restarting a departed owner's sync", async () => {
  const { env, control, handoff, bind, messages } = fixture();
  handoff("one");
  control.exec("UPDATE budget_custody SET cleanup=0");
  const db = bind("one");
  db.exec(`
    INSERT INTO budget_jobs(id,kind,actor,status,payload,lease_until,updated) VALUES
      ('running','import','editor','running','{}',unixepoch()-10,unixepoch()),
      ('live','import','editor','running','{}',unixepoch()+100,unixepoch()),
      ('lost','import','editor','queued','{}',0,unixepoch()-301),
      ('expired','import','editor','paused','{"accountId":"a"}',0,0),
      ('sync','sync','one','queued','{}',0,0);
  `);
  await scheduled(env);
  const body = messages.shift();
  expect(body).toMatchObject({ kind: "maintenance", householdId: "one" });
  const ack = vi.fn();
  await queue(
    {
      messages: [{ body, ack, retry: vi.fn() }],
    } as unknown as MessageBatch<Message>,
    env,
  );
  expect(ack).toHaveBeenCalled();
  expect(messages).toHaveLength(2);
  expect(messages).toEqual(
    expect.arrayContaining([
      { householdId: "one", jobId: "running" },
      { householdId: "one", jobId: "lost" },
    ]),
  );
  expect(env.FILES.delete).toHaveBeenCalledWith(["imports/one/expired"]);
  expect(db.prepare("SELECT reason FROM budget_recovery").all()).toEqual([
    { reason: "daily" },
  ]);
});

it("rotates failed deletions behind other households and retries restored bindings", async () => {
  const { env, control, handoff, bind } = fixture();
  for (const id of ["a", "b", "c"]) handoff(id);
  control.exec("UPDATE budget_households SET state='deleting'");
  bind("c");
  const deleting = () =>
    control
      .prepare(
        "SELECT id FROM budget_households WHERE state='deleting' ORDER BY id",
      )
      .all()
      .map((r) => r.id);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await scheduled(env);
    expect(deleting()).toEqual(["a", "b", "c"]);
    await scheduled(env);
    expect(deleting()).toEqual(["a", "b"]);
    bind("a");
    bind("b");
    await scheduled(env);
    expect(deleting()).toEqual([]);
    expect(control.prepare("SELECT * FROM budget_custody").all()).toEqual([]);
  } finally {
    log.mockRestore();
  }
});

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
