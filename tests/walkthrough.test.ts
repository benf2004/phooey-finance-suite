import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { issueSession } from "../apps/account/src/control";
import { handle } from "../apps/budget/src/worker";
import type { Env } from "../apps/budget/src/server/access";
import { walkthrough } from "../packages/shared/walkthrough-server";
import {
  createWalkthroughQueue,
  type WalkthroughRequest,
  type WalkthroughState,
} from "../packages/shared/walkthrough-state";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";

const visit = { action: "visit" };
const post = (
  origin: string,
  cookie: string,
  body: unknown = visit,
): RequestInit => ({
  method: "POST",
  headers: {
    Origin: origin,
    Cookie: cookie,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(body),
});
async function state(response: Promise<Response>) {
  const res = await response;
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  return res.json() as Promise<WalkthroughState>;
}

it("isolates hosted products and claims a reminder only once across concurrent visits", async () => {
  const { env, request } = gatewayFixture();
  const invoice = (env.INVOICER_ORIGIN = "https://invoicer.example.test");
  const financeUrl = app + "/api/walkthrough";
  const invoiceUrl = invoice + "/auth/walkthrough";
  const first = (await issueSession(env, "owner", app)).split(";")[0];
  const second = (await issueSession(env, "owner", app)).split(";")[0];
  const invoiceCookie = (await issueSession(env, "owner", invoice)).split(
    ";",
  )[0];
  const finance = (body: unknown = visit, cookie = first) =>
    request(financeUrl, post(app, cookie, body));
  expect((await finance(visit, "")).status).toBe(401);
  expect((await request(financeUrl, post(invoice, first))).status).toBe(403);
  expect((await request(invoiceUrl, post(app, invoiceCookie))).status).toBe(
    403,
  );
  expect((await request(invoiceUrl, post(invoice, first))).status).toBe(401);
  expect(await state(finance())).toEqual({
    status: "active",
    step: "account",
    revision: 1,
  });
  expect(
    (await finance({ action: "progress", step: "draft", revision: 1 })).status,
  ).toBe(400);
  expect(
    await state(
      finance({ action: "progress", step: "transaction", revision: 1 }),
    ),
  ).toEqual({
    status: "active",
    step: "transaction",
    revision: 2,
  });
  const visits = await Promise.all([
    state(finance()),
    state(finance(visit, second)),
  ]);
  expect(visits.map((v) => v.status).sort()).toEqual(["paused", "resume"]);
  expect(visits.every((v) => v.step === "transaction")).toBe(true);
  expect(
    await state(finance({ action: "dismiss", revision: 2 })),
  ).toMatchObject({ status: "paused" });
  expect(
    await state(finance({ action: "resume", revision: 2 }, second)),
  ).toMatchObject({ status: "active", step: "transaction" });
  expect(
    await state(finance({ action: "skip", revision: 2 }, second)),
  ).toMatchObject({ status: "skipped" });
  expect(
    await state(finance({ action: "progress", step: "payees", revision: 2 })),
  ).toMatchObject({ status: "skipped" });
  expect(await state(finance())).toEqual({
    status: "skipped",
    step: null,
    revision: 3,
  });
  expect(
    await state(request(invoiceUrl, post(invoice, invoiceCookie))),
  ).toEqual({
    status: "active",
    step: "business",
    revision: 1,
  });
  expect(
    await state(finance({ action: "start", step: "account", revision: 3 })),
  ).toMatchObject({ status: "active", revision: 4 });
  await state(finance({ action: "finish", revision: 4 }));
  expect(await state(finance())).toEqual({
    status: "completed",
    step: null,
    revision: 5,
  });
});

it("discards queued walkthrough actions when another tab has moved ahead", async () => {
  const db = sqlite("apps/finance/migrations") as unknown as D1Database;
  const requests: WalkthroughRequest[] = [];
  const send = (input: WalkthroughRequest) => {
    requests.push(input);
    return state(walkthrough(db, "admin", "finance", input));
  };
  const first = await send({ action: "visit" });
  const stale = createWalkthroughQueue(first);
  const other = createWalkthroughQueue(first);
  // Normal consecutive clicks in one tab should build on each other.
  const [payees, reports] = await Promise.all([
    other(send, "progress", "payees", "active"),
    other(send, "progress", "reports", "active"),
  ]);
  expect(payees.revision).toBe(first.revision + 1);
  expect(reports.revision).toBe(payees.revision + 1);
  requests.length = 0;
  const results = await Promise.all([
    stale(send, "progress", "simplefin", "active"),
    stale(send, "progress", "transaction", "active"),
    stale(send, "skip", "transaction", "skipped"),
  ]);
  expect(requests).toEqual([
    { action: "progress", step: "simplefin", revision: first.revision },
  ]);
  for (const result of results)
    expect(result).toEqual({ ...reports, status: "paused" });
  expect(await stale(send, "resume", "reports", "active")).toEqual(reports);
  expect(await stale(send, "finish", "reports", "completed")).toMatchObject({
    status: "completed",
    revision: reports.revision + 1,
  });
});

it.each(["budget", "finance", "invoicer"] as const)(
  "only saves SimpleFIN progress in products with bank connections (%s)",
  async (product) => {
    const db = sqlite(
      "apps/" + product + "/migrations",
    ) as unknown as D1Database;
    const run = (input: unknown) =>
      walkthrough(db, product === "budget" ? "owner" : "admin", product, input);
    const { revision } = await state(run(visit));
    const progress = run({ action: "progress", step: "simplefin", revision });
    if (product === "invoicer") {
      expect((await progress).status).toBe(400);
      return;
    }
    await state(progress);
    const reminder = await state(run(visit));
    expect(reminder).toMatchObject({ status: "resume", step: "simplefin" });
    expect(
      await state(run({ action: "resume", revision: reminder.revision })),
    ).toMatchObject({ status: "active", step: "simplefin" });
  },
);

it("allows personal progress for a Budget viewer without requiring a writable household", async () => {
  const { db, env } = gatewayFixture();
  const origin = "https://budget.example.test";
  db.raw
    .exec(`INSERT INTO customers(id,email,subject) VALUES('viewer','viewer@example.test','viewer');
    INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','DB','active');
    INSERT INTO budget_members(household,person,name,role) VALUES('one','viewer','Example','viewer');`);
  const viewer = (await issueSession(env, "viewer", origin)).split(";")[0];
  const owner = (await issueSession(env, "owner", origin)).split(";")[0];
  const budget = {
    CONTROL: env.CONTROL,
    BUDGET_ORIGIN: origin,
    BUDGET_SECRET: "s".repeat(32),
  } as Env;
  const run = (cookie: string, body: unknown = visit) =>
    handle(
      new Request(origin + "/api/walkthrough", post(origin, cookie, body)),
      budget,
    );
  expect((await run("")).status).toBe(401);
  expect(await state(run(viewer))).toMatchObject({
    status: "active",
    step: "account",
  });
  expect(
    await state(run(viewer, { action: "skip", revision: 1, person: "owner" })),
  ).toMatchObject({ status: "skipped" });
  expect(await state(run(owner))).toMatchObject({
    status: "active",
    step: "account",
  });
  db.raw.exec("UPDATE budget_members SET role='editor' WHERE person='viewer'");
  expect(await state(run(viewer))).toMatchObject({ status: "skipped" });
  db.raw.exec("DELETE FROM budget_members WHERE person='viewer'");
  expect((await run(viewer)).status).toBe(403);
});

function upgrade(
  dir: string,
  before: (db: ReturnType<typeof sqlite>["raw"]) => void,
) {
  const db = sqlite("tests/fixtures");
  const apply = (file: string) =>
    db.raw.exec(readFileSync(dir + "/" + file, "utf8"));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  files.filter((f) => !f.endsWith("_web_walkthroughs.sql")).forEach(apply);
  before(db.raw);
  apply(files.find((f) => f.endsWith("_web_walkthroughs.sql"))!);
  return db as unknown as D1Database;
}

it.each(["finance", "invoicer", "budget"] as const)(
  "distinguishes fresh %s installs from existing empty databases",
  async (product) => {
    const dir = "apps/" + product + "/migrations";
    const person = product === "budget" ? "owner" : "admin";
    const fresh = sqlite(dir) as unknown as D1Database;
    const existing = upgrade(dir, (raw) => {
      if (product === "budget")
        raw.exec(
          "INSERT INTO budget_identity(singleton,household) VALUES(1,'local')",
        );
    });
    expect(
      await state(walkthrough(fresh, person, product, visit)),
    ).toMatchObject({ status: "active" });
    expect(
      await state(walkthrough(existing, person, product, visit)),
    ).toMatchObject({ status: "manual" });
    const step = product === "invoicer" ? "business" : "account";
    expect(
      await state(
        walkthrough(existing, person, product, {
          action: "start",
          step,
          revision: 0,
        }),
      ),
    ).toMatchObject({ status: "active", step });
  },
);

it("leaves existing hosted access manual and welcomes a new Budget invitee just once", async () => {
  const control = upgrade("apps/account/hosted/migrations", (raw) => {
    raw.exec(`INSERT INTO customers(id,email,subject) VALUES('legacy','old@example.test','old'),('guest','guest@example.test','guest');
      INSERT INTO budget_households(id,owner,binding,state) VALUES('old','legacy','DB','active');`);
  });
  const status = (person: string) =>
    state(walkthrough(control, person, "budget", visit));
  expect(
    await state(walkthrough(control, "legacy", "invoicer", visit)),
  ).toMatchObject({ status: "manual" });
  expect((await status("legacy")).status).toBe("manual");
  await control
    .prepare(
      "INSERT INTO budget_members(household,person,name,role) VALUES('old','guest','Guest','viewer')",
    )
    .run();
  expect((await status("guest")).status).toBe("active");
  await walkthrough(control, "guest", "budget", {
    action: "finish",
    revision: 1,
  });
  await control
    .prepare("DELETE FROM budget_members WHERE person='guest'")
    .run();
  await control
    .prepare(
      "INSERT INTO budget_members(household,person,name,role) VALUES('old','guest','Guest','editor')",
    )
    .run();
  expect((await status("guest")).status).toBe("completed");
});

it("recognizes a first workspace and household assigned to a pre-existing login", async () => {
  const control = upgrade("apps/account/hosted/migrations", (raw) => {
    raw.exec(`INSERT INTO customers(id,email,subject) VALUES('guest','guest@example.test','guest');
      INSERT INTO workspaces(id,origin) VALUES('slot','@slot');
      INSERT INTO budget_households(id,binding,state) VALUES('slot','DB','ready');`);
  });
  await control
    .prepare("UPDATE workspaces SET owner='guest' WHERE id='slot'")
    .run();
  await control
    .prepare(
      "UPDATE budget_households SET owner='guest',state='active' WHERE id='slot'",
    )
    .run();
  for (const app of ["finance", "invoicer", "budget"] as const)
    expect(
      await state(walkthrough(control, "guest", app, visit)),
    ).toMatchObject({
      status: "active",
    });
});
