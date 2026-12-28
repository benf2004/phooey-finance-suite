import { expect, it, vi } from "vitest";
import {
  challenge,
  completeSignIn,
  issueSession,
} from "../apps/account/src/control";
import { accessList, type Env } from "../apps/budget/src/server/access";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";

async function setup() {
  const { db, env, request } = gatewayFixture();
  const { raw } = db;
  env.DB = sqlite("apps/finance/migrations") as unknown as D1Database;
  raw.exec(`UPDATE customers SET paid_until=0;
    INSERT INTO customers(id,subject,email) VALUES('admin','admin','admin@example.test');
    INSERT INTO account_admins VALUES('admin');
    INSERT INTO budget_households(id,binding,state,owner) VALUES('one','BUDGET_DB_one','active','owner');
    INSERT INTO budget_members(household,person,name,role) VALUES('one','guest','Guest','viewer');`);
  const ready = vi.fn(async () => new Response(null, { status: 204 }));
  env.BUDGET_ORIGIN = "https://budget.example.test";
  env.BUDGET = { fetch: ready } as unknown as Fetcher;
  const admin = (await issueSession(env, "admin", app)).split(";")[0];
  const owner = (await issueSession(env, "owner", app)).split(";")[0];
  const get = (path: string, Cookie = owner) =>
    request(app + path, { headers: { Cookie } });
  const post = (body: URLSearchParams, Cookie = admin, Origin = app) =>
    request(app + "/admin", {
      method: "POST",
      headers: { Cookie, Origin },
      body,
    });
  const grant = (plan: string, days = "9", email = "Owner@example.test") =>
    post(new URLSearchParams({ action: "trial", email, plan, days }));
  const account = () =>
    raw.prepare("SELECT * FROM hosted_accounts WHERE id='owner'").get()!;
  const budget = (id = "owner") => accessList(env as unknown as Env, id);
  const spare = () =>
    raw.exec(`INSERT INTO workspaces VALUES('two','@two',NULL);
    INSERT INTO budget_households(id,binding,state) VALUES('two','BUDGET_DB_two','ready');`);
  return {
    raw,
    env,
    admin,
    owner,
    get,
    post,
    grant,
    account,
    budget,
    ready,
    spare,
  };
}

it.each([
  ["finance", true, false],
  ["budget", false, true],
  ["bundle", true, true],
] as const)(
  "grants %s only for the requested days and checks existing sessions at expiry",
  async (plan, business, household) => {
    const f = await setup();
    expect((await f.grant(plan)).status).toBe(303);
    const record = f.raw.prepare("SELECT * FROM admin_trial_grants").get()!;
    expect(record).toMatchObject({
      granted_by: "admin",
      customer: "owner",
      workspace: "one",
      plan,
      days: 9,
    });
    const end = Number(record.granted_at) + 9 * 86400;
    expect(f.account()).toMatchObject({
      finance_until: business ? end : 0,
      budget_until: household ? end : 0,
      paid_until: 0,
      trial_ends_at: 0,
      complimentary: 0,
      subscription: null,
      stripe_customer: null,
    });
    expect(f.ready).toHaveBeenCalledTimes(household ? 1 : 0);
    const html = await (await f.get("/cloud/account")).text();
    expect(html).toContain("trial ends");
    expect(html).not.toContain("Start my 30-day free trial");
    expect(html.includes("Open Finance dashboard")).toBe(business);
    expect(html.includes("Open Invoicer")).toBe(business);
    expect(html.includes("Open Budget")).toBe(household);
    expect(await f.budget()).toHaveLength(household ? 1 : 0);
    expect(await f.budget("guest")).toHaveLength(household ? 1 : 0);
    expect((await f.get("/invoicer/api/v1/invoices")).status).toBe(
      business ? 200 : 402,
    );
    expect((await f.get("/api/session")).status).toBe(business ? 200 : 402);
    const directory = await (await f.get("/admin", f.admin)).text();
    expect(directory).toContain(
      new Date(end * 1000).toISOString().slice(0, 10),
    );
    f.raw.exec(
      "UPDATE customers SET finance_trial_until=unixepoch(),budget_trial_until=unixepoch() WHERE id='owner'",
    );
    expect(await f.budget()).toHaveLength(0);
    expect(await f.budget("guest")).toHaveLength(0);
    expect((await f.get("/api/session")).status).toBe(402);
    expect((await f.get("/invoicer/api/v1/invoices")).status).toBe(402);
    const expired = await (await f.get("/cloud/account")).text();
    expect(expired).toContain("Continue to billing");
    expect(expired).not.toContain("Start my 30-day free trial");
  },
);

it("reserves a new address until verified signup, extends each term independently and revokes on closure", async () => {
  const f = await setup();
  f.spare();
  const email = "new@example.test";
  const response = await f.grant("budget", "21", email);
  expect(response.status).toBe(303);
  const confirmation = await (
    await f.get(response.headers.get("location")!, f.admin)
  ).text();
  expect(confirmation).toContain("21-day trial of Budget");
  expect(confirmation).toContain("signup link");
  expect(confirmation).toContain(
    "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbudget",
  );
  expect(confirmation).toContain("Awaiting signup");
  const row = () =>
    f.raw.prepare("SELECT * FROM hosted_accounts WHERE email=?").get(email)!;
  const pending = row();
  f.env.MELODY = {} as Fetcher;
  const ticket = await challenge(f.env, "signup", {
    subject: "verified",
    email,
    destination: "/cloud/account?plan=budget",
  });
  const profile = await (
    await f.get("/cloud/signup/profile", "__Host-phooey_signup=" + ticket)
  ).text();
  expect(profile).toContain("Budget trial ends");
  expect(profile).not.toContain("30-day free trial");
  expect(profile).not.toContain('name="businessName"');
  expect(pending.pending_free).toBe(1);
  expect(pending.finance_until).toBe(0);
  await completeSignIn(f.env, "other", "other@example.test");
  expect(row().pending_free).toBe(1);
  await completeSignIn(f.env, "verified", email);
  expect(row()).toMatchObject({
    id: pending.id,
    subject: "verified",
    pending_free: 0,
    budget_until: pending.budget_until,
  });
  expect((await f.grant("bundle", "2", email)).status).toBe(303);
  expect(row().budget_until).toBe(pending.budget_until);
  const finance = row().finance_until;
  expect(finance).toBeLessThan(Number(pending.budget_until));
  expect((await f.grant("budget", "42", email)).status).toBe(303);
  expect(row().finance_until).toBe(finance);
  expect(row().budget_until).toBeGreaterThan(Number(pending.budget_until));
  f.raw
    .prepare("INSERT INTO suite_closures(customer,workspace) VALUES(?,'two')")
    .run(pending.id);
  expect(row()).toMatchObject({ finance_until: 0, budget_until: 0 });
  expect((await f.grant("finance", "1", email)).status).toBe(409);
});

it("adds Budget alongside an existing Finance subscription without changing billing, even after reconciliation", async () => {
  const f = await setup();
  f.raw.exec(
    "UPDATE customers SET plan='finance',paid_until=unixepoch()+50000,stripe_customer='cus',subscription='sub',billing_revision=8 WHERE id='owner'",
  );
  const paid = f.account().paid_until;
  expect((await f.grant("budget", "7")).status).toBe(303);
  expect(f.account()).toMatchObject({
    plan: "finance",
    finance_until: paid,
    paid_until: paid,
    subscription: "sub",
    billing_revision: 8,
  });
  const end = f.account().budget_until;
  f.raw.exec(
    "UPDATE customers SET paid_until=0,trial_ends_at=0,billing_revision=9 WHERE id='owner'",
  );
  expect(f.account()).toMatchObject({ finance_until: 0, budget_until: end });
  expect(await f.budget()).toHaveLength(1);
});

it("fails closed for malformed forms, unauthorized requests, ambiguous emails and permanent access", async () => {
  const f = await setup();
  const body = new URLSearchParams({
    action: "trial",
    email: "owner@example.test",
    plan: "finance",
    days: "12",
  });
  expect((await f.post(body, f.owner)).status).toBe(403);
  expect((await f.post(body, f.admin, "https://elsewhere.test")).status).toBe(
    403,
  );
  for (const days of ["", "0", "-1", "1.5", "1e2", "3651"])
    expect((await f.grant("finance", days)).status).toBe(400);
  for (const plan of ["", "invoicer", "constructor"])
    expect((await f.grant(plan)).status).toBe(400);
  body.append("plan", "bundle");
  expect((await f.post(body)).status).toBe(400);
  body.delete("action");
  expect((await f.post(body)).status).toBe(400);
  expect((await f.grant("budget", "2", "admin@example.test")).status).toBe(409);
  f.raw.exec(
    "INSERT INTO customers(id,subject,email) VALUES('dup','dup','OWNER@example.test')",
  );
  expect((await f.grant("finance")).status).toBe(409);
  expect(
    f.raw.prepare("SELECT * FROM admin_trial_grants").get(),
  ).toBeUndefined();
  expect(f.raw.prepare("SELECT * FROM free_accounts").get()).toBeUndefined();
});

it("rolls back the signup and reservation if Budget or the selected slot becomes unavailable", async () => {
  const f = await setup();
  const grant = () => f.grant("bundle", "8", "pending@example.test");
  expect((await grant()).status).toBe(409);
  f.spare();
  f.ready.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await grant()).status).toBe(409);
  f.ready.mockImplementationOnce(async () => {
    f.raw.exec(
      "UPDATE product_routes SET state='draining' WHERE workspace='two'",
    );
    return new Response(null, { status: 204 });
  });
  expect((await grant()).status).toBe(409);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='two'").get()?.owner,
  ).toBeNull();
  expect(
    f.raw.prepare("SELECT * FROM customers WHERE pending_free=1").get(),
  ).toBeUndefined();
  expect(
    f.raw.prepare("SELECT * FROM admin_trial_grants").get(),
  ).toBeUndefined();
});

it("refills for an admin trial without taking another customer's checkout hold", async () => {
  const f = await setup();
  f.spare();
  f.raw
    .exec(`INSERT INTO customers(id,email,subject) VALUES('held','held@example.test','held');
    INSERT INTO checkout_holds(customer,workspace) VALUES('held','two');`);
  const refill = vi.fn(async () => {
    f.raw.exec(`INSERT INTO workspaces VALUES('three','@three',NULL);
      INSERT INTO budget_households(id,binding,state) VALUES('three','BUDGET_DB_three','ready');`);
    return new Response(null, { status: 204 });
  });
  f.env.WORKSPACE_CAPACITY = { fetch: refill } as unknown as Fetcher;
  expect((await f.grant("budget", "9", "new@example.test")).status).toBe(303);
  expect(refill).toHaveBeenCalledOnce();
  expect(
    f.raw.prepare("SELECT workspace FROM admin_trial_grants").get()?.workspace,
  ).toBe("three");
  expect(
    f.raw.prepare("SELECT workspace FROM checkout_holds").get()?.workspace,
  ).toBe("two");
});

it.each(["budget", "finance", "bundle"])(
  "grants ongoing %s access without granting other products or changing Stripe",
  async (plan) => {
    const f = await setup();
    const post = () =>
      f.post(
        new URLSearchParams({
          action: "free",
          plan,
          email: "owner@example.test",
        }),
      );
    expect((await post()).status).toBe(303);
    expect(f.account()).toMatchObject({
      free_plan: plan,
      complimentary: Number(plan === "bundle"),
      subscription: null,
      paid_until: 0,
    });
    expect(await f.budget()).toHaveLength(plan === "finance" ? 0 : 1);
    expect(
      Number(f.account().finance_until) > 0 || !!f.account().complimentary,
    ).toBe(plan !== "budget");
    expect(
      f.raw.prepare("SELECT granted_by FROM free_accounts").get()?.granted_by,
    ).toBe("admin");
    expect((await post()).status).toBe(303);
    expect(
      (
        await f.post(
          new URLSearchParams({
            action: "free",
            plan: plan === "finance" ? "budget" : "finance",
            email: "owner@example.test",
          }),
        )
      ).status,
    ).toBe(409);
  },
);

it("rolls back free grants for changed slots and billed accounts", async () => {
  const f = await setup();
  const post = (email: string, plan = "budget") =>
    f.post(new URLSearchParams({ action: "free", plan, email }));
  f.spare();
  f.ready.mockImplementationOnce(async () => {
    f.raw.exec(
      "UPDATE product_routes SET state='draining' WHERE workspace='two'",
    );
    return new Response(null, { status: 204 });
  });
  expect((await post("new@example.test")).status).toBe(409);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='two'").get()?.owner,
  ).toBeNull();
  expect(
    f.raw
      .prepare("SELECT id FROM customers WHERE email='new@example.test'")
      .get(),
  ).toBeUndefined();
  f.raw.exec("UPDATE customers SET subscription='sub' WHERE id='owner'");
  expect((await post("owner@example.test")).status).toBe(409);
  expect((await post("owner@example.test", "unknown")).status).toBe(400);
  expect(f.raw.prepare("SELECT * FROM free_accounts").all()).toHaveLength(0);
});
