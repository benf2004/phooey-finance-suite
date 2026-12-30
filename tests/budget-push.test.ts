import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPairSync, verify } from "node:crypto";
import { database, sqlite } from "./fixtures/hosted";
import { hash } from "../apps/budget/src/server/helpers";
import { handle, queue } from "../apps/budget/src/worker";
import type { Env, Message } from "../apps/budget/src/server/access";
import type { JobContext } from "../apps/budget/src/server/jobs-common";
import {
  dispatchPush,
  quietHours,
  ledgerPush,
} from "../apps/budget/src/server/push";
import { storage } from "../apps/budget/src/server/storage";
import { initial } from "../apps/budget/src/initial";
import { note } from "../apps/budget/src/server/notification-events";

const origin = "https://budget.example.test";
const path = "/households/one";
const endpoint = path + "/notifications/push";
const registration = {
  environment: "development",
  zone: "America/Denver",
  token: "ab".repeat(32),
};
const options = { registration, topics: ["transactions", "budget"] };
const close: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const done of close.splice(0)) done();
});
async function setup() {
  const control = database(),
    db = sqlite("apps/budget/migrations");
  close.push(
    () => db.raw.close(),
    () => control.raw.close(),
  );
  db.raw.exec("INSERT INTO budget_identity VALUES(1,'one',1)");
  control.raw
    .exec(`INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active');
    INSERT INTO customers(id,email,subject) VALUES('guest','guest@example.test','guest');
    INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Guest','viewer');`);
  for (const name of ["owner", "guest", "web"]) {
    const device = name === "web" ? await hash(name) : "budget-ios:" + name;
    control.raw
      .prepare("INSERT INTO sessions VALUES (?,?,?,253402300799)")
      .run(device, name === "web" ? "owner" : name, origin);
    if (name !== "web")
      control.raw
        .prepare(
          "INSERT INTO budget_mobile_access VALUES(?,?,unixepoch()+3600)",
        )
        .run(device, await hash(name));
  }
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jobs: Message[] = [];
  const env = {
    CONTROL: control,
    BUDGET_DB_one: db,
    BUDGET_SECRET: "s".repeat(48),
    BUDGET_ORIGIN: origin,
    BUDGET_APNS_TEAM_ID: "TEAM123456",
    BUDGET_APNS_SANDBOX_KEY_ID: "KEY1234567",
    BUDGET_APNS_SANDBOX_PRIVATE_KEY: privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    JOBS: {
      send: async (message: Message) => {
        jobs.push(message);
      },
    },
  } as unknown as Env;
  const call = (url: string, body?: unknown, actor = "owner") =>
    handle(
      new Request(origin + "/api" + url, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          Cookie: "__Host-phooey_session=" + actor,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
    );
  const fetch = vi.fn(
    async (_url: string, _req: RequestInit) =>
      new Response(null, { status: 200 }),
  );
  vi.stubGlobal("fetch", fetch);
  const ctx = { db, householdId: "one" } as unknown as JobContext;
  const run = async () => {
    const ack = vi.fn(),
      retry = vi.fn();
    await queue(
      {
        messages: [{ body: jobs[0], ack, retry }],
      } as unknown as MessageBatch<Message>,
      env,
    );
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  };
  return { env, db, control, ctx, fetch, call, run, jobs, publicKey };
}
const transaction = {
  id: "t",
  accountId: "a",
  type: "expense",
  amount: -4250,
  payee: "Secret Market",
  categoryId: "g",
  date: "2026-12-10",
} as const;
const edit = {
  revision: 0,
  requestKey: "purchase-1",
  action: [
    {
      kind: "account",
      value: {
        id: "a",
        name: "Bank",
        balance: 20000,
        currency: "USD",
        kind: "cash",
        date: "2026-11-30",
      },
    },
    { kind: "category", value: { id: "g", name: "Groceries" } },
    {
      kind: "target",
      value: {
        from: "2026-12-01",
        categoryId: "g",
        amount: 20000,
        rollover: false,
      },
    },
    { kind: "transaction", value: transaction },
  ],
};

it("requires native, authorized device opt-in, with no effect on email", async () => {
  const { call, env, control } = await setup();
  expect((await call(endpoint, options, "web")).status).toBe(403);
  expect(
    (await call(endpoint, { ...options, topics: ["weeklyDigest"] })).status,
  ).toBe(400);
  expect(
    (
      await call(endpoint, {
        ...options,
        registration: { ...registration, token: "invalid" },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call(endpoint, {
        ...options,
        registration: { ...registration, environment: "production" },
      })
    ).status,
  ).toBe(503);
  expect(await (await call(endpoint, options)).json()).toMatchObject({
    topics: options.topics,
    registered: true,
  });
  expect(await (await call(path + "/notifications")).json()).toMatchObject({
    topics: [],
    weeklyDigest: false,
  });
  delete env.BUDGET_APNS_SANDBOX_PRIVATE_KEY;
  expect(await (await call(endpoint, { topics: [] })).json()).toMatchObject({
    topics: [],
  });
  expect((await call("/logout", {})).status).toBe(200);
  expect(
    control.raw.prepare("SELECT * FROM budget_push_tokens").all(),
  ).toHaveLength(0);
});

it("queues committed changes once, suppresses local echoes and signs two private, routable APNs requests", async () => {
  const { call, jobs, db, run, fetch, publicKey } = await setup();
  await call(endpoint, {
    ...options,
    registration: { ...registration, token: "cd".repeat(32) },
  });
  const guest = await (
    await call(endpoint, options, "guest")
  ).json<{ route: string }>();
  for (let n = 0; n < 2; n++)
    expect((await call(path + "/actions", edit)).status).toBe(200);
  expect(jobs).toEqual([{ kind: "push", householdId: "one" }]);
  expect(db.raw.prepare("SELECT device FROM budget_push_events").all()).toEqual(
    [{ device: "budget-ios:guest" }, { device: "budget-ios:guest" }],
  );
  await Promise.all([run(), run()]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    fetch.mock.calls
      .map(([, req]) => JSON.parse(String(req.body)).topic)
      .sort(),
  ).toEqual(["budget", "transactions"]);
  for (const [url, req] of fetch.mock.calls) {
    expect(url).toBe(
      "https://api.sandbox.push.apple.com/3/device/" + registration.token,
    );
    expect(req.headers).toMatchObject({
      "apns-topic": "foo.phooey.budget",
      "apns-push-type": "alert",
    });
    const [header, payload, sig] = new Headers(req.headers)
      .get("authorization")!
      .slice(7)
      .split(".");
    expect(
      verify(
        "sha256",
        Buffer.from(header + "." + payload),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(sig, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(String(req.body))).toMatchObject({
      route: guest.route,
      aps: { badge: 1 },
    });
    expect(String(req.body)).not.toMatch(
      /4250|Secret Market|Groceries|guest|owner|budget-ios/,
    );
  }
  const update = {
    revision: 1,
    requestKey: "purchase-2",
    action: { kind: "transaction", value: { ...transaction, amount: -300 } },
  };
  expect((await call(path + "/actions", update)).status).toBe(200);
  expect(jobs).toHaveLength(1);
});

it("groups imports and retries after interrupted queue delivery using the rotated token", async () => {
  const { env, db, ctx, call, fetch } = await setup();
  await call(endpoint, options);
  const store = storage(
    ctx.db,
    "one",
    "job:sync",
    undefined,
    ledgerPush(env, "one"),
  );
  const data = await store.load();
  data.transactions = [transaction, { ...transaction, id: "t2" }];
  env.JOBS.send = vi.fn().mockRejectedValue(Error("test outage"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await store.save(data);
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await dispatchPush(env, ctx, data);
  await dispatchPush(env, ctx, data);
  expect(fetch).toHaveBeenCalledOnce();
  db.raw.exec("UPDATE budget_push_events SET retry=0");
  const token = "de".repeat(32);
  expect((await call("/push-token", { ...registration, token })).status).toBe(
    200,
  );
  await dispatchPush(env, ctx, data);
  await dispatchPush(env, ctx, data);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toContain(token);
  data.transactions.push({ ...transaction, id: "t3" });
  await store.save(data, [], "restore");
  expect(db.raw.prepare("SELECT * FROM budget_push_events").all()).toHaveLength(
    1,
  );
});

it("holds quiet-hour reminders, excludes historical activity and retires invalid tokens", async () => {
  const { call, env, ctx, db, control, fetch } = await setup();
  await note(ctx.db, "joined");
  const choice = {
    registration,
    topics: ["tags", "household"],
    quiet: { start: 1320, end: 480 },
  };
  expect((await call(endpoint, choice)).status).toBe(200);
  await note(ctx.db, "left");
  const data = initial("2026-12-01");
  data.tags = [{ id: "tag", name: "Test", reminder: "2026-12-01" }];
  const night = new Date("2026-12-10T06:00Z"),
    day = new Date("2026-12-10T15:00Z");
  expect(quietHours("America/Denver", 1320, 480, night)).toBe(true);
  expect(quietHours("America/Denver", 1320, 480, day)).toBe(false);
  await dispatchPush(env, ctx, data, night);
  expect(fetch).not.toHaveBeenCalled();
  expect(
    db.raw.prepare("SELECT * FROM budget_push_events WHERE sent IS NULL").all(),
  ).toHaveLength(2);
  data.tags = [];
  fetch.mockResolvedValueOnce(new Response(null, { status: 410 }));
  await dispatchPush(env, ctx, data, day);
  expect(fetch).toHaveBeenCalledOnce();
  expect(
    control.raw.prepare("SELECT token FROM budget_push_tokens").get()?.token,
  ).toBeNull();
  await dispatchPush(env, ctx, data, day);
  expect(fetch).toHaveBeenCalledOnce();
  const token = "ee".repeat(32);
  await call("/push-token", { ...registration, token });
  db.raw.exec("UPDATE budget_push_events SET retry=0");
  await dispatchPush(env, ctx, data, day);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toContain(token);
});

it.each(["disable", "revoke", "remove"])(
  "rechecks %s before queued delivery",
  async (mode) => {
    const { control, fetch, run, call } = await setup();
    await call(endpoint, options, "guest");
    await call(path + "/actions", edit);
    if (mode === "disable") await call(endpoint, { topics: [] }, "guest");
    if (mode === "remove") control.raw.exec("DELETE FROM budget_members");
    if (mode === "revoke")
      control.raw.exec("DELETE FROM sessions WHERE customer='guest'");
    await run();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("preserves a pending activity when a member edits preferences and skips historical events on re-enable", async () => {
  const { call, env, ctx, fetch } = await setup();
  const choice = { registration, topics: ["household"] };
  await call(endpoint, choice);
  await note(ctx.db, "joined");
  await call(endpoint, { ...choice, topics: ["household", "bills"] });
  await dispatchPush(env, ctx, initial());
  expect(fetch).toHaveBeenCalledOnce();
  await call(endpoint, { ...choice, topics: ["bills"] });
  await note(ctx.db, "left");
  await call(endpoint, choice);
  await dispatchPush(env, ctx, initial());
  expect(fetch).toHaveBeenCalledOnce();
});

it("keeps transactions and plan edits isolated across two shared cells and uses the production endpoint only for a production registration", async () => {
  const { call, env, fetch, run } = await setup();
  const { template } = await import("../scripts/shard-schema.mts");
  const { scopedDatabase } = await import("../packages/shards/namespace");
  const shard = sqlite("tests/fixtures");
  close.push(() => shard.raw.close());
  const cells = ["1111111111111111", "2222222222222222"];
  const schema = template("budget");
  for (const cell of cells) {
    for (const sql of schema.namespace(cell)) shard.raw.exec(sql);
    shard.raw.exec(
      "INSERT INTO px_" + cell + "_budget_identity VALUES(1,'one',1)",
    );
  }
  const [one, two] = cells.map((cell) =>
    scopedDatabase(shard as unknown as D1Database, cell, "budget"),
  );
  env.BUDGET_DB_one = one;
  env.BUDGET_APNS_KEY_ID = "PROD123456";
  env.BUDGET_APNS_PRIVATE_KEY = env.BUDGET_APNS_SANDBOX_PRIVATE_KEY;
  expect(
    (
      await call(endpoint, {
        topics: ["budget"],
        registration: { ...registration, environment: "production" },
      })
    ).status,
  ).toBe(200);
  expect((await call(path + "/actions", edit, "web")).status).toBe(200);
  await run();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe(
    "https://api.push.apple.com/3/device/" + registration.token,
  );
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).topic).toBe("budget");
  expect(await two.prepare("SELECT * FROM budget_push").first()).toBeNull();
  expect(
    await two.prepare("SELECT * FROM budget_push_events").first(),
  ).toBeNull();
});

it("reports the first schedule change, even before any ledger settings exist", async () => {
  const { call, run, fetch } = await setup();
  await call(endpoint, { ...options, topics: ["budget"] });
  const value = initial().settings;
  value.schedule.interval = 2;
  const result = await call(
    path + "/actions",
    {
      revision: 0,
      requestKey: "new-schedule",
      action: { kind: "settings", value },
    },
    "web",
  );
  expect(result.status).toBe(200);
  await run();
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).topic).toBe("budget");
});

it("keeps activity delivery history through a restore, while discarding stale ledger changes", async () => {
  const { call, env, ctx, fetch, db } = await setup();
  env.FILES = { put: vi.fn(), delete: vi.fn() } as unknown as R2Bucket;
  const { backupEnvelope } = await import("../apps/budget/src/backup");
  await call(endpoint, { registration, topics: ["household", "transactions"] });
  await note(ctx.db, "joined");
  await dispatchPush(env, ctx, initial());
  expect(fetch).toHaveBeenCalledOnce();
  await call(path + "/actions", edit, "web");
  const response = await call(path + "/backups/restore", {
    backup: backupEnvelope(initial()),
    revision: 1,
    mode: "replace",
    confirmation: "RESTORE",
  });
  expect(response.status).toBe(200);
  expect(
    db.raw
      .prepare(
        "SELECT count(*) AS n FROM budget_push_events WHERE topic='transactions'",
      )
      .get()?.n,
  ).toBe(0);
  await dispatchPush(env, ctx, initial());
  expect(fetch).toHaveBeenCalledOnce();
});

it("does not resume another household after device revocation and a fresh opt-in", async () => {
  const { call, env, ctx, fetch, control } = await setup();
  const second = sqlite("apps/budget/migrations");
  close.push(() => second.raw.close());
  second.raw.exec("INSERT INTO budget_identity VALUES(1,'two',1)");
  control.raw.exec(
    "UPDATE customers SET paid_until=unixepoch()+5000 WHERE id='guest'; INSERT INTO workspaces VALUES('two','https://two.example.test','guest'); INSERT INTO budget_households(id,owner,binding,state) VALUES('two','guest','BUDGET_DB_two','active'); INSERT INTO budget_members(household,person,name,role) VALUES('two','owner','Owner','viewer')",
  );
  env.BUDGET_DB_two = second as unknown as D1Database;
  const secondEndpoint = "/households/two/notifications/push";
  await call(endpoint, options);
  const deleted = await handle(
    new Request(origin + "/api/push-token", {
      method: "DELETE",
      headers: { Origin: origin, Cookie: "__Host-phooey_session=owner" },
    }),
    env,
  );
  expect(deleted.status).toBe(200);
  expect((await call(secondEndpoint, options)).status).toBe(200);
  await call(path + "/actions", edit, "web");
  await dispatchPush(env, ctx, initial());
  expect(fetch).not.toHaveBeenCalled();
  expect(await (await call(endpoint)).json()).toMatchObject({ topics: [] });
});
