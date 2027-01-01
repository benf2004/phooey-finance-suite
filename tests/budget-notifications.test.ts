import { readFileSync } from "node:fs";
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
  const mail = vi.fn(async (_message: EmailMessageBuilder) => ({
    messageId: "accepted",
  }));
  const env = {
    CONTROL: control,
    BUDGET_DB_one: db,
    BUDGET_SECRET: "s".repeat(48),
    BUDGET_ORIGIN: origin,
    BUDGET_EMAIL: { send: mail },
    BUDGET_MAIL_ADDRESS: "Example Operator, 1 Test Road, Fiction, UT 00000",
    BUDGET_SENDER_ADDRESS: "budget@example.test",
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
      emailRevision?: string;
      available: boolean;
      events: { text: string; topic: string }[];
    }>();
  };
  const payload = (index: number) => {
    const value = mail.mock.calls[index][0];
    return {
      ...value,
      text: value.text!,
      html: value.html!,
      headers: value.headers!,
      attachments: value.attachments!,
    };
  };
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
  env.BUDGET_EMAIL = undefined;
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

it("sends detailed reminders and one chart digest per local Monday via hosted maintenance", async () => {
  const { prefs, env, db, mail, messages, payload, data } = await setup();
  db.raw
    .prepare("INSERT INTO budget_settings VALUES(1,1,?)")
    .run(JSON.stringify(data.settings));
  db.raw
    .prepare(
      "INSERT INTO budget_records(collection,record_id,body,ledger,record_version) SELECT 'tags','private',?,active_ledger,1 FROM budget_generation",
    )
    .run(JSON.stringify(data.tags![0]));
  const add = db.raw.prepare(
    "INSERT INTO budget_records(collection,record_id,body,ledger,record_version) SELECT ?,?,?,active_ledger,1 FROM budget_generation",
  );
  add.run(
    "accounts",
    "cash",
    JSON.stringify({
      id: "cash",
      kind: "checking",
      currency: "USD",
      balance: 0,
      name: "Hidden checking",
      date: "2026-12-01",
    }),
  );
  add.run("categories", "food", JSON.stringify({ id: "food", name: "Food" }));
  add.run(
    "targets",
    "food",
    JSON.stringify({
      categoryId: "food",
      amount: 5000,
      rollover: false,
      from: "2026-12-01",
    }),
  );
  add.run(
    "transactions",
    "meal",
    JSON.stringify({
      id: "meal",
      type: "expense",
      categoryId: "food",
      date: "2026-12-24",
      accountId: "cash",
      amount: -1250,
      payee: "Hidden merchant",
    }),
  );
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
  expect(payload(0).from).toEqual({
    name: "phooey!",
    email: "budget@example.test",
  });
  expect(payload(0).to).not.toEqual(payload(1).to);
  for (const part of [payload(0).text, payload(0).html]) {
    expect(part).toContain("Review tag “Private receipt”");
    expect(part).toContain("Dec 21, 2026");
    expect(part).not.toMatch(/Hidden|\$12\.50|1 new reminder/);
  }
  expect(payload(0).text).toContain(origin + "/#notifications?household=one");
  expect(payload(0).html).toContain("Review reminders");
  await tick(monday);
  await tick("2026-12-29T01:00:00Z");
  expect(mail).toHaveBeenCalledTimes(3);
  expect(payload(2).to).toEqual(["owner@example.test"]);
  expect(payload(2).html).toContain(
    "/#reports?household=one&amp;week=2026-12-21",
  );
  expect(payload(2).text).toContain("/#reports?household=one&week=2026-12-21");
  expect(payload(2).text).toContain("/#notifications?household=one");
  const [logo] = payload(0).attachments;
  const [digestLogo, chart] = payload(2).attachments;
  expect(logo.content).toEqual(digestLogo.content);
  expect(logo.contentId).not.toBe(digestLogo.contentId);
  expect(payload(0).html).toContain(`src="cid:${logo.contentId}"`);
  for (const image of [digestLogo, chart]) {
    expect(payload(2).html).toContain(`src="cid:${image.contentId}"`);
  }
  for (const body of [payload(2).html, payload(2).text]) {
    expect(body).toContain("$37.50 left");
    expect(body).toContain("/#plan?household=one");
    expect(body).not.toContain("Hidden");
  }
  optout(payload(2));
  await tick("2027-01-04T17:00:00Z");
  expect(mail).toHaveBeenCalledTimes(4);
  expect(payload(3).text).not.toBe(payload(2).text);
});

it("lists only newly claimed details per recipient and escapes names without including amounts", async () => {
  const { prefs, data, run, payload, mail } = await setup();
  await prefs({ topics: ["tags", "bills", "prices"] });
  await prefs({ topics: ["tags"] }, "guest");
  await run();
  data.bills.push({
    id: "rent",
    name: "Rent · <b>A&B</b>",
    amount: -12345,
    accountId: "bank",
    mode: "scheduled",
    due: "2026-12-29",
    from: "2026-12-01",
    reminderDays: 1,
  });
  data.assets = [
    {
      id: "watch",
      kind: "watch",
      name: "Sample stock",
      currency: "USD",
      date: "2026-12-01",
      cost: 0,
      alert: 6789,
    },
  ];
  data.prices = [
    {
      id: "price",
      assetId: "watch",
      amount: 7000,
      date: "2026-12-27",
      source: "manual",
    },
  ];
  await run();
  await run();
  expect(mail).toHaveBeenCalledTimes(3);
  expect(payload(2).to).toEqual(["owner@example.test"]);
  expect(payload(2).text).toContain("Rent · <b>A&B</b>");
  expect(payload(2).html).toContain("Rent · &lt;b&gt;A&amp;B&lt;/b&gt;");
  for (const part of [payload(2).text, payload(2).html]) {
    expect(part).toContain("Payment due Dec 29, 2026");
    expect(part).toContain("Sample stock · price target reached");
    expect(part).toContain("Dec 27, 2026");
    expect(part).not.toMatch(/Private receipt|-12345|123\.45|67\.89|70\.00/);
  }
});

it("retries only failed mail, isolates recipients, and checks membership and consent again before the digest", async () => {
  const { prefs, mail, run, control, payload } = await setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await prefs({ topics: ["tags"], weeklyDigest: true });
  await prefs({ weeklyDigest: true }, "guest");
  mail
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ messageId: "" });
  await run();
  expect(mail).toHaveBeenCalledTimes(3);
  expect(payload(2).to).toEqual(["guest@example.test"]);
  mail.mockImplementationOnce(async () => {
    await prefs({ weeklyDigest: false });
    return { messageId: "ok" };
  });
  await run();
  expect(mail).toHaveBeenCalledTimes(4);
  // Retries have fresh MIME IDs, but must preserve every image and reference.
  function normalized(index: number) {
    const message = payload(index);
    let html = message.html;
    const attachments = message.attachments.map((image) => {
      html = html.replaceAll("cid:" + image.contentId, "cid:" + image.filename);
      return { ...image, contentId: image.filename };
    });
    return { ...message, html, attachments };
  }
  expect(normalized(3)).toEqual(normalized(0));
  await prefs({ weeklyDigest: true });
  await run();
  expect(normalized(4)).toEqual(normalized(1));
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

it("emails only activity since each topic was enabled, even across preference edits and more than 30 events", async () => {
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
  for (const part of [payload(0).text, payload(0).html]) {
    expect(part.match(/A member’s role changed/g)).toHaveLength(31);
    expect(part).toContain("Household invitation canceled");
    expect(part).not.toMatch(/invitation created|member joined|guest@example/);
  }
});

it("uses the same household date for activity in the feed and email across UTC midnight", async () => {
  const { db, prefs, data, run, payload } = await setup();
  db.raw
    .prepare("INSERT INTO budget_settings VALUES(1,1,?)")
    .run(JSON.stringify(data.settings));
  await prefs({ topics: ["household"] });
  // Use the database clock for the activity window independently of the fake job time.
  const midnight = new Date();
  midnight.setTime(
    Number(db.raw.prepare("SELECT unixepoch() AS now").get()?.now) * 1000,
  );
  midnight.setUTCHours(1, 0, 0, 0);
  db.raw
    .prepare("UPDATE budget_notifications SET enabled_at=?")
    .run(midnight.getTime() / 1000 - 1);
  db.raw
    .prepare(
      "INSERT INTO budget_events(id,topic,created) VALUES('joined:one','household',?)",
    )
    .run(midnight.getTime() / 1000);
  const previous = new Date(midnight.getTime() - 86400000);
  const date = previous.toISOString().slice(0, 10);
  expect((await prefs()).events[0].text).toBe(
    "A member joined the household · " + date,
  );
  await run();
  expect(payload(0).text).toContain(
    previous.toLocaleDateString("en-US", {
      dateStyle: "medium",
      timeZone: "UTC",
    }),
  );
});

it("identifies legacy invitation events as creations", async () => {
  const { ctx, prefs } = await setup();
  await ctx.db
    .prepare("INSERT INTO budget_events(id,topic) VALUES(?, 'invitations')")
    .bind(crypto.randomUUID())
    .run();
  expect((await prefs()).events[0].text).toMatch(
    /^Household invitation created · /,
  );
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

function optout(message: {
  headers: Record<string, string>;
  text: string;
  html: string;
  from: EmailMessageBuilder["from"];
}) {
  const link = message.headers["List-Unsubscribe"].slice(1, -1);
  expect(link).toMatch(
    /^https:\/\/budget\.example\.test\/api\/unsubscribe\?token=[0-9a-f]{64}$/,
  );
  expect(message.headers["List-Unsubscribe-Post"]).toBe(
    "List-Unsubscribe=One-Click",
  );
  expect(message.from).toEqual({
    name: "phooey!",
    email: "budget@example.test",
  });
  for (const part of [message.text, message.html]) {
    expect(part).toContain(link);
    expect(part).toContain("Unsubscribe from all optional Budget email");
    expect(part).toContain("Example Operator, 1 Test Road");
  }
  return link;
}
function stop(
  env: Env,
  url: string,
  body: BodyInit = new URLSearchParams({ "List-Unsubscribe": "One-Click" }),
) {
  return handle(new Request(url, { method: "POST", body }), env);
}

it("keeps personalized links out of cached reports and stops all households immediately without a login", async () => {
  const { env, call, control, prefs, mail, run, data, payload } = await setup();
  data.settings.name = 'Family <script> & "friends"';
  await prefs({ topics: ["tags", "bills"], weeklyDigest: true });
  await prefs({ weeklyDigest: true }, "guest");
  await run();
  expect(mail).toHaveBeenCalledTimes(3);
  const link = optout(payload(0));
  expect(optout(payload(1))).toBe(link);
  expect(optout(payload(2))).not.toBe(link);
  expect(payload(1).html).toContain(
    "Family &lt;script&gt; &amp; &quot;friends&quot;",
  );
  expect(payload(2).html).not.toContain(link);
  expect(payload(0).html).toContain("Private receipt");
  expect(payload(2).html).not.toContain("Private receipt");
  const other = sqlite("apps/budget/migrations");
  close.push(() => other.raw.close());
  env.BUDGET_DB_two = other as unknown as D1Database;
  control.raw.exec(
    "UPDATE customers SET paid_until=253402300799 WHERE id='guest'; INSERT INTO workspaces VALUES('two','https://two.example.test','guest'); INSERT INTO budget_households(id,owner,binding,state) VALUES('two','guest','BUDGET_DB_two','active'); INSERT INTO budget_members(household,person,name,role) VALUES('two','owner','Other viewer','viewer')",
  );
  other.raw.exec("INSERT INTO budget_identity VALUES(1,'two',1)");
  const second = "/households/two/notifications";
  expect((await call(second, { weeklyDigest: true })).status).toBe(200);
  const scan = await handle(new Request(link), env);
  expect(scan.status).toBe(200);
  expect(scan.headers.get("Cache-Control")).toContain("no-store");
  expect(scan.headers.get("Referrer-Policy")).toBe("no-referrer");
  const html = await scan.text();
  const logo = readFileSync(
    "apps/budget/src/client/assets/phooey.svg",
    "utf8",
  ).trim();
  expect(html).toContain(logo);
  expect(html).not.toMatch(/<img|<script|<link/i);
  expect(scan.headers.get("Content-Security-Policy")).toContain(
    "default-src 'none'",
  );
  expect(html).toContain('form method="post"');
  expect(html).not.toContain("owner@example.test");
  expect((await prefs()).weeklyDigest).toBe(true);
  vi.setSystemTime(new Date("2027-02-08T16:00:00Z"));
  const response = await stop(env, link);
  expect(response.status).toBe(200);
  const done = await response.text();
  expect(done).toContain("You’re unsubscribed");
  expect(done).toContain(logo);
  const { emailRevision, topics, weeklyDigest } = await prefs();
  expect(emailRevision).toBeTruthy();
  expect(topics).toEqual([]);
  expect(weeklyDigest).toBe(false);
  expect(await (await call(second)).json()).toMatchObject({
    topics: [],
    weeklyDigest: false,
  });
  expect((await call(endpoint, { topics: ["tags"] })).status).toBe(409);
  data.tags![0].reminder = "2027-02-08";
  await run();
  expect(mail).toHaveBeenCalledTimes(4);
  expect(payload(3).to).toEqual(["guest@example.test"]);
  // A fresh opt-in can only restore the requested channel in this household.
  expect(await prefs({ weeklyDigest: true, emailRevision })).toMatchObject({
    topics: [],
    weeklyDigest: true,
  });
  await run();
  expect(mail).toHaveBeenCalledTimes(5);
  expect(optout(payload(4))).toBe(link);
  expect(await (await call(second)).json()).toMatchObject({
    weeklyDigest: false,
  });
  expect(await prefs({ topics: ["bills"], emailRevision })).toMatchObject({
    topics: ["bills"],
    weeklyDigest: true,
  });
  expect(await prefs({ weeklyDigest: false, emailRevision })).toMatchObject({
    topics: ["bills"],
    weeklyDigest: false,
  });
  expect(await prefs({ topics: [], emailRevision })).toMatchObject({
    topics: [],
    weeklyDigest: false,
  });
  await prefs({ topics: ["tags"], emailRevision });
  const form = new FormData();
  form.set("List-Unsubscribe", "One-Click");
  expect((await stop(env, link, form)).status).toBe(200);
  expect((await stop(env, link)).status).toBe(200);
  expect((await prefs()).topics).toEqual([]);
  expect(
    (await call(endpoint, { weeklyDigest: true, emailRevision })).status,
  ).toBe(409);
  await run();
  expect(mail).toHaveBeenCalledTimes(5);
});

it("skips email limits for rejected requests, manual links and unconfigured mail", async () => {
  const { call, mail, control, env } = await setup();
  const path = base + "/invitations";
  const input = { email: "invitee@example.test", send: true, role: "viewer" };
  expect((await call(path, { ...input, role: "invalid" })).status).toBe(400);
  expect((await call(path, input, "guest")).status).toBe(403);
  const link = await call(path, { ...input, send: false });
  expect(await link.json()).toMatchObject({ delivery: "link" });
  env.BUDGET_EMAIL = undefined;
  expect(await (await call(path, input)).json()).toMatchObject({
    delivery: "failed",
    url: expect.stringContaining("#invite="),
  });
  expect(mail).not.toHaveBeenCalled();
  expect(control.raw.prepare("SELECT * FROM rate_limits").all()).toEqual([]);
});

it("limits household email attempts across recipients, including concurrent requests and provider failures", async () => {
  const { call, mail, db } = await setup();
  const invite = (email: string, send = true) =>
    call(base + "/invitations", { email, role: "viewer", send });
  const address = "invitee@example.test";
  mail.mockRejectedValueOnce(new Error("Provider unavailable"));
  expect(await (await invite(address)).json()).toMatchObject({
    delivery: "failed",
  });
  for (let i = 0; i < 3; i++)
    expect((await invite(`member${i}@example.test`)).status).toBe(200);
  const last = await Promise.all([
    invite("a@example.test"),
    invite("b@example.test"),
  ]);
  expect(last.map((r) => r.status).sort()).toEqual([200, 429]);
  expect(mail).toHaveBeenCalledTimes(5);
  expect(db.raw.prepare("SELECT id FROM budget_events").all()).toHaveLength(5);

  vi.setSystemTime(Date.parse(monday) + 3_599_000);
  const limited = await invite(address);
  expect(limited.status).toBe(429);
  expect(await limited.json()).toMatchObject({
    error: expect.stringContaining("link"),
  });
  expect(await (await invite(address, false)).json()).toMatchObject({
    delivery: "link",
  });
  expect(mail).toHaveBeenCalledTimes(5);
  vi.setSystemTime(Date.parse(monday) + 3_600_000);
  expect(await (await invite(address)).json()).toMatchObject({
    delivery: "sent",
  });
  expect(mail).toHaveBeenCalledTimes(6);
});

it("honors an external invitee's opt-out across case variants, separately from invite expiry and acceptance", async () => {
  const { env, call, mail, payload, control } = await setup();
  const invite = async (email: string) =>
    (
      await call(base + "/invitations", { email, role: "editor", send: true })
    ).json<{ url: string; delivery: string }>();
  const first = await invite("Outside@example.test");
  expect(first.delivery).toBe("sent");
  const link = optout(payload(0));
  for (const part of [payload(0).text, payload(0).html]) {
    expect(part).toContain("an editor");
    expect(part).toContain("24 hours");
    expect(part).toContain(first.url);
  }
  expect(link).not.toContain(first.url.split("#invite=")[1]);
  control.raw.exec("DELETE FROM budget_invites");
  expect((await stop(env, link)).status).toBe(200);
  expect((await invite("OUTSIDE@example.test")).delivery).toBe("failed");
  expect(mail).toHaveBeenCalledTimes(1);
  expect((await invite("else@example.test")).delivery).toBe("sent");
  expect(optout(payload(1))).not.toBe(link);
  expect(mail).toHaveBeenCalledTimes(2);
  expect(
    JSON.stringify(
      control.raw.prepare("SELECT * FROM budget_email_recipients").all(),
    ),
  ).not.toContain("@");
});

it("rejects forged links, ambiguous tokens and malformed posts without changing settings", async () => {
  const { env, prefs, run, payload } = await setup();
  await prefs({ weeklyDigest: true });
  await run();
  const link = optout(payload(0));
  const fake = origin + "/api/unsubscribe?token=" + "a".repeat(64);
  for (const url of [fake, link + "&token=other", link.slice(0, -1)]) {
    expect((await stop(env, url)).status).toBe(400);
  }
  expect((await stop(env, link.replace("budget.", "fake."))).status).toBe(403);
  expect(
    (await stop(env, link, new URLSearchParams({ confirm: "no" }))).status,
  ).toBe(400);
  expect((await stop(env, link, "List-Unsubscribe=One-Click")).status).toBe(
    400,
  );
  expect(
    (await stop(env, link, new URLSearchParams({ x: "x".repeat(4097) })))
      .status,
  ).toBe(413);
  expect((await prefs()).weeklyDigest).toBe(true);
  env.BUDGET_MAIL_ADDRESS = undefined;
  expect((await prefs()).available).toBe(false);
  expect((await stop(env, link)).status).toBe(200);
  expect((await prefs()).weeklyDigest).toBe(false);
});

it("claims each scheduled event once across competing jobs and recovers abandoned leases", async () => {
  const { prefs, mail, run, db } = await setup();
  await prefs({ topics: ["tags"], weeklyDigest: true });
  db.raw
    .prepare("INSERT INTO budget_deliveries VALUES (?,?,?)")
    .run("owner", "weekly:2026-12-28", -Date.now());
  // A second queue delivery starts while the first is awaiting Cloudflare.
  const overlap = async () => {
    await run();
    return { messageId: "accepted" };
  };
  mail.mockImplementationOnce(overlap);
  await run();
  expect(mail).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 601000);
  mail.mockImplementationOnce(overlap);
  await run();
  expect(mail).toHaveBeenCalledTimes(2);
  expect(
    db.raw
      .prepare("SELECT count(*) n FROM budget_deliveries WHERE sent>0")
      .get()?.n,
  ).toBe(2);
});

it("retries a quota rejection without forwarding provider details or mailing via HTTP", async () => {
  const { prefs, mail, run } = await setup();
  await prefs({ weeklyDigest: true });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const network = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected network"));
  mail.mockRejectedValueOnce(
    Object.assign(new Error("private@example.test"), {
      code: "E_DAILY_LIMIT_EXCEEDED",
    }),
  );
  await run();
  expect(log.mock.calls).toEqual([
    ["budget.email.rejected", "E_DAILY_LIMIT_EXCEEDED"],
  ]);
  await run();
  await run();
  expect(mail).toHaveBeenCalledTimes(2);
  expect(network).not.toHaveBeenCalled();
});
