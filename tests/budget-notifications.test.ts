import { afterEach, expect, it, vi } from "vitest";
import { database, sqlite } from "./fixtures/hosted";
import { hash } from "../apps/budget/src/server/helpers";
import { handle, queue, scheduled } from "../apps/budget/src/worker";
import { dispatch } from "../apps/budget/src/server/notify";
import { note } from "../apps/budget/src/server/notification-events";
import { initial } from "../apps/budget/src/initial";
import type { Env, Maintenance } from "../apps/budget/src/server/access";
import type { JobContext } from "../apps/budget/src/server/jobs-common";

const origin = "https://budget.example.test";
const base = "/households/one";
const endpoint = base + "/notifications";
const monday = "2026-12-28T16:00:00Z";
const close: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const cleanup of close.splice(0)) cleanup();
});

async function setup() {
  const control = database();
  const db = sqlite("apps/budget/migrations");
  close.push(
    () => db.raw.close(),
    () => control.raw.close(),
  );
  control.raw
    .exec(`INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active');
    INSERT INTO customers(id,email,subject) VALUES('guest','guest@example.test','guest');
    INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Guest','viewer');`);
  for (const id of ["owner", "guest"])
    control.raw
      .prepare("INSERT INTO sessions VALUES (?,?,?,253402300799)")
      .run(await hash(id), id, origin);
  db.raw.exec("INSERT INTO budget_identity VALUES(1,'one',1)");
  const messages: Maintenance[] = [];
  const env = {
    CONTROL: control,
    BUDGET_DB_one: db,
    BUDGET_SECRET: "s".repeat(48),
    BUDGET_ORIGIN: origin,
    RESEND_API_KEY: "mock",
    RESEND_SENDER_ADDRESS: "budget@example.test",
    FILES: { put: vi.fn() },
    JOBS: {
      sendBatch: async (batch: { body: Maintenance }[]) =>
        messages.push(...batch.map((x) => x.body)),
    },
  } as unknown as Env;
  const ctx = { db, householdId: "one" } as unknown as JobContext;
  const call = (
    path: string,
    body?: unknown,
    actor = "owner",
    method = body ? "POST" : "GET",
  ) =>
    handle(
      new Request(origin + "/api" + path, {
        method,
        headers: {
          Origin: origin,
          Cookie: "__Host-phooey_session=" + actor,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
    );
  const prefs = async (body?: unknown, actor?: string) => {
    const res = await call(endpoint, body, actor);
    expect(res.status).toBe(200);
    return res.json<{
      topics: string[];
      weeklyDigest: boolean;
      available: boolean;
      events: { text: string; topic: string }[];
    }>();
  };
  const mail = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ id: "accepted" }));
  const payload = (index: number) =>
    JSON.parse(String(mail.mock.calls[index][1]?.body));
  const key = (index: number) =>
    new Headers(mail.mock.calls[index][1]?.headers).get("Idempotency-Key");
  const data = initial("2026-12-21");
  data.settings.timeZone = "America/Los_Angeles";
  data.tags = [
    { id: "private", name: "Private receipt", reminder: "2026-12-21" },
  ];
  const run = () => dispatch(env, ctx, data);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(monday));
  return {
    env,
    db,
    control,
    ctx,
    call,
    prefs,
    messages,
    mail,
    payload,
    key,
    run,
    data,
  };
}

it("keeps the digest private, independently opt-in, and removable during a sender outage", async () => {
  const { prefs, call, env, db, mail } = await setup();
  expect(await prefs()).toEqual({
    available: true,
    topics: [],
    weeklyDigest: false,
    events: [],
  });
  db.raw.exec(
    `INSERT INTO budget_notifications(person,topics) VALUES ('guest','["tags"]')`,
  );
  expect(await prefs(undefined, "guest")).toMatchObject({
    topics: ["tags"],
    weeklyDigest: false,
  });
  expect(await prefs({ weeklyDigest: true }, "guest")).toMatchObject({
    topics: ["tags"],
    weeklyDigest: true,
  });
  expect(
    await prefs({ topics: ["bills", "bills", "tags"] }, "guest"),
  ).toMatchObject({ topics: ["bills", "tags"], weeklyDigest: true });
  expect((await prefs()).weeklyDigest).toBe(false);
  for (const bad of [
    { topics: ["weeklyDigest"] },
    { weeklyDigest: "true" },
    { weeklyDigest: true, email: "else@example.test" },
    {},
  ]) {
    expect((await call(endpoint, bad)).status).toBe(400);
  }
  expect((await call(endpoint, undefined, "outsider")).status).toBe(401);
  env.RESEND_API_KEY = undefined;
  expect((await call(endpoint, { weeklyDigest: true })).status).toBe(400);
  expect(await prefs({ topics: ["tags"] }, "guest")).toMatchObject({
    available: false,
    topics: ["tags"],
    weeklyDigest: true,
  });
  expect(await prefs({ weeklyDigest: false }, "guest")).toMatchObject({
    topics: ["tags"],
    weeklyDigest: false,
  });
  expect((await prefs({ topics: [] }, "guest")).topics).toEqual([]);
  expect(db.raw.prepare("SELECT * FROM budget_notifications").all()).toEqual(
    [],
  );
  expect(mail).not.toHaveBeenCalled();
});

it("sends a separate count and one chart digest per local Monday via hosted maintenance", async () => {
  const { prefs, env, db, mail, messages, payload, key, data } = await setup();
  db.raw
    .prepare("INSERT INTO budget_settings VALUES(1,1,?)")
    .run(JSON.stringify(data.settings));
  db.raw
    .prepare(
      "INSERT INTO budget_records(collection,record_id,body,ledger,record_version) SELECT 'tags','private',?,active_ledger,1 FROM budget_generation",
    )
    .run(JSON.stringify(data.tags![0]));
  await prefs({ topics: ["tags"], weeklyDigest: true });
  await prefs({ topics: ["tags"] }, "guest");
  const tick = async (date: string) => {
    vi.setSystemTime(new Date(date));
    await scheduled(env, Date.now());
    expect(messages).toHaveLength(1);
    const ack = vi.fn(),
      retry = vi.fn();
    await queue(
      {
        messages: [{ body: messages.shift(), ack, retry }],
      } as unknown as MessageBatch<Maintenance>,
      env,
    );
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  };
  await tick("2026-12-28T15:00:00Z");
  expect(mail).toHaveBeenCalledTimes(2);
  expect(mail.mock.calls[0][0]).toBe("https://api.resend.com/emails");
  expect(mail.mock.calls[0][1]).toMatchObject({
    redirect: "manual",
    method: "POST",
  });
  expect(key(0)).toMatch(/^[\da-f]{64}$/);
  expect(key(0)).not.toBe(key(1));
  expect(payload(0).text).toContain("1 new reminder.");
  expect(payload(0).text).toContain(origin + "/#notifications?household=one");
  expect(payload(0).text).not.toContain("Private receipt");
  expect(payload(0).html).toBeUndefined();
  await tick(monday);
  await tick("2026-12-29T01:00:00Z");
  expect(mail).toHaveBeenCalledTimes(3);
  expect(payload(2).to).toEqual(["owner@example.test"]);
  expect(payload(2).html).toContain(
    "/#reports?household=one&amp;week=2026-12-21",
  );
  expect(payload(2).text).toContain("/#reports?household=one&week=2026-12-21");
  expect(payload(2).text).toContain("/#notifications?household=one");
  await tick("2027-01-04T17:00:00Z");
  expect(mail).toHaveBeenCalledTimes(4);
  expect(key(3)).not.toBe(key(2));
});

it("retries only failed mail, isolates recipients, and checks membership and consent again before the digest", async () => {
  const { prefs, mail, key, run, control, payload } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await prefs({ topics: ["tags"], weeklyDigest: true });
  await prefs({ weeklyDigest: true }, "guest");
  mail
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce(Response.redirect("https://example.test"));
  await run();
  expect(mail).toHaveBeenCalledTimes(3);
  expect(payload(2).to).toEqual(["guest@example.test"]);
  mail.mockImplementationOnce(async () => {
    await prefs({ weeklyDigest: false });
    return Response.json({ id: "ok" });
  });
  await run();
  expect(mail).toHaveBeenCalledTimes(4);
  expect(key(3)).toBe(key(0));
  await prefs({ weeklyDigest: true });
  await run();
  expect(key(4)).toBe(key(1));
  await run();
  expect(mail).toHaveBeenCalledTimes(5);
  control.raw.exec("DELETE FROM budget_members");
  vi.setSystemTime(new Date("2027-01-04T17:00:00Z"));
  await run();
  expect(mail).toHaveBeenCalledTimes(6);
  expect(payload(5).to).toEqual(["owner@example.test"]);
  control.raw.exec("UPDATE customers SET paid_until=0");
  vi.setSystemTime(new Date("2027-01-11T17:00:00Z"));
  await run();
  expect(mail).toHaveBeenCalledTimes(6);
});

it("counts only activity since each topic was enabled, even across preference edits and more than 30 events", async () => {
  const { prefs, mail, ctx, run, payload } = await setup();
  await note(ctx.db, "invited");
  await prefs({ topics: ["invitations"] });
  await note(ctx.db, "joined");
  await note(ctx.db, "revoked");
  await prefs({ topics: ["invitations", "household"] });
  for (let i = 0; i < 31; i++) await note(ctx.db, "role");
  expect((await prefs()).events).toHaveLength(30);
  await run();
  await run();
  expect(mail).toHaveBeenCalledTimes(1);
  expect(payload(0).text).toContain("32 new reminders.");
});

it("reports invite and membership changes without disclosing recipients and forgets removed members", async () => {
  const { call, prefs, control, run, mail } = await setup();
  control.raw.exec("DELETE FROM budget_members");
  const invite = async () => {
    const res = await call(base + "/invitations", {
      email: "guest@example.test",
      role: "viewer",
    });
    return (await res.json<{ url: string }>()).url.split("#invite=")[1];
  };
  const first = await invite();
  expect(
    (
      await call(
        base + "/invitations/" + (await hash(first)),
        undefined,
        "owner",
        "DELETE",
      )
    ).status,
  ).toBe(200);
  expect(
    (await call("/decline", { token: await invite() }, "guest")).status,
  ).toBe(200);
  expect(
    (await call("/accept", { token: await invite() }, "guest")).status,
  ).toBe(200);
  await prefs({ weeklyDigest: true }, "guest");
  expect(
    (await call(base + "/members/guest", undefined, "owner", "DELETE")).status,
  ).toBe(200);
  const { events } = await prefs();
  expect(events.map((e) => e.text.split(" · ")[0])).toEqual([
    "A member was removed",
    "A member joined the household",
    "Household invitation created",
    "Household invitation declined",
    "Household invitation created",
    "Household invitation canceled",
    "Household invitation created",
  ]);
  expect((await call(endpoint, undefined, "guest")).status).toBe(404);
  await run();
  expect(mail).not.toHaveBeenCalled();
});

it("uses the household Monday across daylight saving and sends to the current verified address", async () => {
  const { prefs, control, run, mail, payload } = await setup();
  await prefs({ weeklyDigest: true });
  control.raw.exec(
    "UPDATE customers SET email='new@example.test' WHERE id='owner'",
  );
  for (const date of ["2027-03-15T06:59:00Z", "2027-03-15T14:59:00Z"]) {
    vi.setSystemTime(new Date(date));
    await run();
  }
  expect(mail).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2027-03-15T15:00:00Z"));
  await run();
  expect(payload(0).to).toEqual(["new@example.test"]);
  expect(payload(0).text).toContain("&week=2027-03-08");
  vi.setSystemTime(new Date("2027-03-23T07:01:00Z"));
  await run();
  expect(mail).toHaveBeenCalledTimes(1);
});

it("keeps a single alert for a long-lived tag until its date changes", async () => {
  const { prefs, data, db, run, mail } = await setup();
  await prefs({ topics: ["tags"] });
  await run();
  db.raw.exec("UPDATE budget_deliveries SET sent=unixepoch()-31622400");
  await run();
  expect(mail).toHaveBeenCalledTimes(1);
  data.tags![0].reminder = "2026-12-28";
  await run();
  expect(mail).toHaveBeenCalledTimes(2);
  expect(db.raw.prepare("SELECT event FROM budget_deliveries").all()).toEqual([
    { event: "tag:private:2026-12-28" },
  ]);
});
