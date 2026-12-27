import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { reconcile } from "../apps/account/src/billing";
import { issueSession } from "../apps/account/src/control";
import { accessList, type Env } from "../apps/budget/src/server/access";
import { app, gatewayFixture } from "./fixtures/hosted";

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const { db, env, request } = gatewayFixture();
  const { raw } = db;
  raw.exec(`INSERT INTO customers(id,subject,email) VALUES ('admin','admin','admin@example.test');
    INSERT INTO account_admins VALUES('admin');
    INSERT INTO budget_households(id,binding,state,owner) VALUES('one','BUDGET_DB_one','active','owner');
    UPDATE customers SET stripe_customer='cus',subscription='sub',plan='finance' WHERE id='owner'`);
  const ready = vi.fn(async () => new Response(null, { status: 204 }));
  Object.assign(env, {
    BUDGET_ORIGIN: "https://budget.example.test",
    BUDGET: { fetch: ready },
    STRIPE_PRICE: "bundle",
    STRIPE_BUDGET_PRICE: "budget",
    STRIPE_FINANCE_PRICE: "finance",
    STRIPE_SECRET: "synthetic",
  });
  const admin = (await issueSession(env, "admin", app)).split(";")[0];
  const owner = (await issueSession(env, "owner", app)).split(";")[0];
  const account = () =>
    raw.prepare("SELECT * FROM hosted_accounts WHERE id='owner'").get()!;
  const get = (url: string, Cookie = admin) =>
    request(app + url, { headers: { Cookie } });
  const post = (data: Record<string, string>, Cookie = admin, Origin = app) =>
    request(app + "/admin", {
      method: "POST",
      headers: { Cookie, Origin },
      body: new URLSearchParams(data),
    });
  const editor = () => get("/admin?plan=owner");
  const review = async (kind: string, plan: string, days = "") => {
    const html = await (await editor()).text();
    const version = html.match(/name="version" value="([^"]+)"/)?.[1] ?? "";
    return post({
      action: "review-plan",
      target: "owner",
      version,
      ...(kind === "cancel"
        ? { kind: "subscription", cancel: plan }
        : { kind, plan, days }),
    });
  };
  const ticket = async (kind: string, plan: string, days = "") => {
    const response = await review(kind, plan, days);
    const html = await response.text();
    expect(response.status, html).toBe(200);
    const token = html.match(/name="ticket" value="([^"]+)"/)?.[1];
    expect(token, html).toBeTruthy();
    return { token: token!, html };
  };
  const confirm = (ticket: string, cookie = admin) =>
    post({ action: "confirm-plan", ticket }, cookie);
  const price = (id: string) => ({
    id,
    active: true,
    unit_amount: id === "finance" ? 1500 : id === "budget" ? 1000 : 1900,
    currency: "usd",
    recurring: { interval: "year", interval_count: 1 },
  });
  const item = { id: "si", quantity: 1, price: price("finance") };
  const sub = {
    id: "sub",
    customer: "cus",
    status: "active",
    trial_end: 0,
    current_period_end: Number(account().paid_until),
    cancel_at_period_end: false,
    ended_at: null as number | null,
    items: { data: [item], has_more: false },
    latest_invoice: { status: "paid", billing_reason: "subscription_cycle" },
  };
  const writes: URLSearchParams[] = [];
  const network = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/v1/prices/"))
        return Response.json(price(path.split("/").at(-1)!));
      expect(path).toBe("/v1/subscriptions/sub");
      if (init?.method === "POST") {
        const form = new URLSearchParams(String(init.body));
        writes.push(form);
        expect(new Headers(init.headers).get("Idempotency-Key")).toMatch(
          /^admin-plan-/,
        );
        if (form.has("cancel_at_period_end")) sub.cancel_at_period_end = true;
        else item.price = price(form.get("items[0][price]")!);
      } else if (init?.method === "DELETE") {
        expect(init.body).toBeUndefined();
        writes.push(new URLSearchParams("method=DELETE"));
        sub.status = "canceled";
        sub.ended_at = Math.floor(Date.now() / 1000);
      }
      return Response.json(sub);
    });
  const unpaid = () =>
    raw.exec(
      "UPDATE customers SET stripe_customer=NULL,subscription=NULL,paid_until=0 WHERE id='owner'",
    );
  return {
    get,
    post,
    review,
    ticket,
    confirm,
    account,
    raw,
    ready,
    admin,
    owner,
    env,
    network,
    writes,
    sub,
    item,
    unpaid,
  };
}

it.each([false, true])(
  "reviews and changes an existing Stripe plan only on confirmation (trial %s)",
  async (trial) => {
    const f = await setup();
    const end = f.sub.current_period_end;
    if (trial) {
      f.sub.status = "trialing";
      f.sub.trial_end = end;
      f.raw.exec(
        "UPDATE customers SET trial_ends_at=paid_until WHERE id='owner'",
      );
    }
    const directory = await (await f.get("/admin")).text();
    expect(directory).toContain("Manage plan for owner@example.test");
    expect(directory).toContain(trial ? "Stripe trial ends" : "Paid through");
    expect(directory).not.toContain("Manage plan for admin@example.test");
    const { token, html } = await f.ticket("subscription", "budget");
    expect(html).toContain("Confirm Stripe plan change");
    expect(html).toContain("$15");
    expect(html).toContain("$10");
    expect(html).toContain("No charge or credit today");
    expect(f.writes).toHaveLength(0);
    expect(f.account().plan).toBe("finance");
    const result = await f.confirm(token);
    expect(result.status, await result.text()).toBe(303);
    expect(f.writes).toHaveLength(1);
    expect(Object.fromEntries(f.writes[0])).toEqual({
      "items[0][id]": "si",
      "items[0][price]": "budget",
      "items[0][quantity]": "1",
      proration_behavior: "none",
      billing_cycle_anchor: "unchanged",
      payment_behavior: "error_if_incomplete",
    });
    expect(f.account()).toMatchObject({
      plan: "budget",
      paid_until: end,
      trial_ends_at: trial ? end : 0,
      finance_until: 0,
      budget_until: end,
    });
    expect(
      f.raw
        .prepare("SELECT actor,customer,status FROM admin_plan_changes")
        .get(),
    ).toMatchObject({ actor: "admin", customer: "owner", status: "applied" });
    expect((await f.confirm(token)).status).toBe(400);
    expect(f.writes).toHaveLength(1);
  },
);

it("rejects forged, stolen, stale or repriced reviews and checks capacity before writing to Stripe", async () => {
  const f = await setup();
  expect((await f.get("/admin?plan=owner", f.owner)).status).toBe(403);
  expect((await f.get("/admin?plan=admin")).status).toBe(409);
  expect((await f.review("subscription", "none")).status).toBe(400);
  expect((await f.review("subscription", "invoicer")).status).toBe(400);
  expect(
    (await f.post({ action: "confirm-plan", ticket: "fake" })).status,
  ).toBe(400);
  expect(
    (await f.post({ action: "review-plan" }, f.admin, "https://bad.example"))
      .status,
  ).toBe(403);
  const preview = async () => (await f.ticket("subscription", "bundle")).token;
  const other = (await issueSession(f.env, "admin", app)).split(";")[0];
  expect((await f.confirm(await preview(), other)).status).toBe(403);
  const stale = await preview();
  f.raw.exec(
    "UPDATE customers SET billing_revision=billing_revision+1 WHERE id='owner'",
  );
  expect((await f.confirm(stale)).status).toBe(409);
  const repriced = await preview();
  f.item.price.unit_amount = 1600;
  expect((await f.confirm(repriced)).status).toBe(409);
  f.item.price.unit_amount = 1500;
  f.ready.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await f.confirm(await preview())).status).toBe(409);
  f.sub.cancel_at_period_end = true;
  expect((await f.review("subscription", "budget")).status).toBe(409);
  f.sub.cancel_at_period_end = false;
  const expired = await preview();
  f.raw.exec(
    "UPDATE sessions SET expires=unixepoch()+300 WHERE customer='admin'",
  );
  expect((await f.confirm(expired)).status).toBe(403);
  expect(f.writes).toHaveLength(0);
  expect(f.account().plan).toBe("finance");
});

it.each([200, 502])(
  "keeps the old plan when Stripe does not verify the change (HTTP %i)",
  async (status) => {
    const f = await setup();
    const { token } = await f.ticket("subscription", "bundle");
    f.network.mockImplementation(async (input, init) => {
      if (String(input).includes("/prices/"))
        return Response.json({
          ...f.item.price,
          id: "bundle",
          unit_amount: 1900,
        });
      if (init?.method === "POST" && status === 502)
        return new Response(null, { status: 502 });
      return Response.json(f.sub);
    });
    expect((await f.confirm(token)).status).toBe(502);
    expect(
      f.raw.prepare("SELECT status FROM admin_plan_changes").get()?.status,
    ).toBe("unverified");
    expect(f.account().plan).toBe("finance");
    expect(f.account().budget_until).toBe(0);
  },
);

it("edits manual trials independently of the paid plan, including ending or shortening them", async () => {
  const f = await setup();
  f.raw.exec(
    "UPDATE customers SET budget_trial_until=unixepoch()+777777 WHERE id='owner'",
  );
  const end = f.account().budget_trial_until;
  const switchPlan = async (plan: string, days = "") => {
    const result = await f.confirm((await f.ticket("trial", plan, days)).token);
    expect(result.status, await result.text()).toBe(303);
  };
  await switchPlan("bundle");
  expect(f.account().finance_trial_until).toBe(end);
  await switchPlan("budget", "2");
  expect(f.account().budget_trial_until).toBeLessThan(Number(end));
  expect(f.account().finance_until).toBe(f.sub.current_period_end);
  await switchPlan("none");
  expect(f.account().budget_until).toBeLessThanOrEqual(
    Math.floor(Date.now() / 1000),
  );
  expect(f.account().plan).toBe("finance");
  expect(f.network).not.toHaveBeenCalled();
});

it("limits existing complimentary access by product across household, account and business routes", async () => {
  const f = await setup();
  f.unpaid();
  f.raw.exec(
    "INSERT INTO free_accounts(customer,granted_by) VALUES('owner','admin')",
  );
  expect(f.account().free_plan).toBe("bundle");
  const switchPlan = async (plan: string) => {
    const result = await f.confirm((await f.ticket("free", plan)).token);
    expect(result.status, await result.text()).toBe(303);
  };
  const budget = () => accessList(f.env as unknown as Env, "owner");
  await switchPlan("budget");
  expect(await budget()).toHaveLength(1);
  expect((await f.get("/invoicer/api/v1/invoices", f.owner)).status).toBe(402);
  expect(await (await f.get("/cloud/account", f.owner)).text()).toContain(
    "Complimentary account · Budget",
  );
  await switchPlan("finance");
  expect(await budget()).toHaveLength(0);
  expect((await f.get("/invoicer/api/v1/invoices", f.owner)).status).toBe(200);
  await switchPlan("none");
  expect(f.account().free_plan).toBeNull();
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='one'").get()?.owner,
  ).toBe("owner");
  expect(f.network).not.toHaveBeenCalled();
});

it("preserves existing paid, trial and complimentary access across the migration", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const dir = "apps/account/hosted/migrations/";
    const migration = "0024_admin_plans.sql";
    for (const file of readdirSync(dir)
      .filter((file) => file.endsWith(".sql") && file < migration)
      .sort())
      db.exec(readFileSync(dir + file, "utf8"));
    db.exec(`INSERT INTO customers(id,subject,email,plan,paid_until) VALUES
      ('admin','admin','admin@example.test','bundle',0),
      ('paid','paid','paid@example.test','budget',unixepoch()+3600),
      ('free','free','free@example.test','bundle',0),
      ('trial','trial','trial@example.test','bundle',0);
      INSERT INTO account_admins VALUES('admin');
      INSERT INTO workspaces VALUES('slot','@slot','free');
      INSERT INTO free_accounts(customer,granted_by) VALUES('free','admin');
      UPDATE customers SET finance_trial_until=unixepoch()+600 WHERE id='trial';`);
    const terms = () =>
      db
        .prepare(
          "SELECT id,finance_until,budget_until,is_admin,complimentary FROM hosted_accounts ORDER BY id",
        )
        .all();
    const before = terms();
    db.exec(readFileSync(dir + migration, "utf8"));
    expect(terms()).toEqual(before);
    db.exec(readFileSync(dir + "0025_subscription_cancellation.sql", "utf8"));
    expect(terms()).toEqual(before);
    expect(
      db.prepare("SELECT cancel_at FROM hosted_accounts WHERE id='paid'").get()
        ?.cancel_at,
    ).toBe(0);
    expect(
      db.prepare("SELECT free_plan FROM hosted_accounts WHERE id='free'").get()
        ?.free_plan,
    ).toBe("bundle");
    expect(
      db
        .prepare(
          "SELECT complimentary FROM budget_entitlements WHERE sponsor='free'",
        )
        .get()?.complimentary,
    ).toBe(1);
  } finally {
    db.close();
  }
});

it("keeps gifts and administrator privileges out of subscription edits", async () => {
  const f = await setup();
  f.raw.exec(
    "UPDATE customers SET gift_until=paid_until+31536000,paid_until=paid_until+31536000 WHERE id='owner'",
  );
  expect((await f.get("/admin?plan=owner")).status).toBe(409);
  expect(await (await f.get("/admin")).text()).toContain("Gift starts");
  f.raw.exec(
    "UPDATE customers SET gift_from=0,gift_until=0,paid_until=paid_until-31536000 WHERE id='owner'",
  );
  const { token } = await f.ticket("subscription", "bundle");
  f.ready.mockImplementationOnce(async () => {
    f.raw.exec("INSERT INTO account_admins VALUES('owner')");
    return new Response(null, { status: 204 });
  });
  expect((await f.confirm(token)).status).toBe(409);
  expect(f.writes).toHaveLength(0);
});

it("removes Finance entry points immediately when switching a manual trial to Budget", async () => {
  const f = await setup();
  f.unpaid();
  f.raw.exec(
    "UPDATE customers SET finance_trial_until=unixepoch()+3600 WHERE id='owner'",
  );
  const { token } = await f.ticket("trial", "budget");
  expect((await f.confirm(token)).status).toBe(303);
  const html = await (await f.get("/cloud/account", f.owner)).text();
  expect(html).toContain("Open Budget");
  expect(html).not.toContain("Open Finance dashboard");
  expect(html).not.toContain("Open Invoicer");
  expect((await f.get("/api/session", f.owner)).status).toBe(402);
});

it.each([false, true])(
  "keeps paid or trial access through the confirmed Stripe cutoff (trial %s)",
  async (trial) => {
    const f = await setup();
    const end = f.sub.current_period_end;
    if (trial) {
      f.sub.status = "trialing";
      f.sub.trial_end = end;
      f.raw.exec(
        "UPDATE customers SET trial_ends_at=paid_until WHERE id='owner'",
      );
    }
    const { token, html } = await f.ticket("cancel", "period_end");
    expect(html).toContain(
      trial
        ? "Confirm cancellation at trial end"
        : "Confirm cancellation at period end",
    );
    expect(html).toContain("No automatic refund");
    expect(f.writes).toHaveLength(0);
    const result = await f.post({
      action: "confirm-plan",
      ticket: token,
      cancel: "immediate",
    });
    expect(result.status, await result.text()).toBe(303);
    expect(f.writes.map((w) => Object.fromEntries(w))).toEqual([
      { cancel_at_period_end: "true" },
    ]);
    expect(f.account()).toMatchObject({
      subscription: "sub",
      cancel_at: end,
      paid_until: end,
      finance_until: end,
      trial_ends_at: trial ? end : 0,
    });
    expect((await f.get("/invoicer/api/v1/invoices", f.owner)).status).toBe(
      200,
    );
    expect(await (await f.get("/cloud/account", f.owner)).text()).toContain(
      "won’t renew",
    );
    expect(await (await f.get("/admin")).text()).toContain("Cancels ");
    expect((await f.review("cancel", "period_end")).status).toBe(409);
    expect((await f.review("subscription", "budget")).status).toBe(409);
    expect(
      f.raw
        .prepare(
          "SELECT cancellation,cancellation_at,status FROM admin_plan_changes",
        )
        .get(),
    ).toMatchObject({
      cancellation: "period_end",
      cancellation_at: end,
      status: "applied",
    });
    f.sub.status = "canceled";
    f.sub.ended_at = Math.floor(Date.now() / 1000);
    await reconcile(f.env, "sub");
    expect(f.account()).toMatchObject({
      cancel_at: 0,
      paid_until: f.sub.ended_at,
      trial_ends_at: 0,
    });
    expect((await f.get("/invoicer/api/v1/invoices", f.owner)).status).toBe(
      402,
    );
  },
);

it("ends a scheduled subscription immediately across all apps without depending on Budget capacity or deleting the workspace", async () => {
  const f = await setup();
  f.raw.exec("UPDATE customers SET plan='bundle' WHERE id='owner'");
  Object.assign(f.item.price, { id: "bundle", unit_amount: 1900 });
  const budget = () => accessList(f.env as unknown as Env, "owner");
  expect(await budget()).toHaveLength(1);
  expect(
    (await f.confirm((await f.ticket("cancel", "period_end")).token)).status,
  ).toBe(303);
  const { token, html } = await f.ticket("cancel", "immediate");
  expect(html).toContain("Cancel subscription now");
  expect(f.writes).toHaveLength(1);
  const response = await f.confirm(token);
  expect(response.status, await response.text()).toBe(303);
  expect(f.writes[1].get("method")).toBe("DELETE");
  expect(f.account()).toMatchObject({
    subscription: "sub",
    plan: "bundle",
    paid_until: f.sub.ended_at,
    cancel_at: 0,
  });
  expect(await budget()).toHaveLength(0);
  expect((await f.get("/api/session", f.owner)).status).toBe(402);
  expect((await f.get("/invoicer/api/v1/invoices", f.owner)).status).toBe(402);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='one'").get()?.owner,
  ).toBe("owner");
  expect((await f.confirm(token)).status).toBe(400);
  expect(f.writes).toHaveLength(2);
  expect(f.ready).not.toHaveBeenCalled();
});

it("cancels a Stripe trial immediately without ending an independent manual grant", async () => {
  const f = await setup();
  f.sub.status = "trialing";
  f.sub.trial_end = f.sub.current_period_end;
  f.raw.exec(
    "UPDATE customers SET trial_ends_at=paid_until,budget_trial_until=unixepoch()+3600 WHERE id='owner'",
  );
  const until = f.account().budget_trial_until;
  expect(
    (await f.confirm((await f.ticket("cancel", "immediate")).token)).status,
  ).toBe(303);
  expect(f.account()).toMatchObject({
    trial_ends_at: 0,
    budget_until: until,
    finance_until: f.sub.ended_at,
  });
  expect(await (await f.get("/admin?plan=owner")).text()).not.toContain(
    "Cancel subscription",
  );
  expect((await f.review("cancel", "immediate")).status).toBe(409);
});

it("rejects invalid timing, stale Stripe terms, mismatched customers and expired admin authentication before cancellation", async () => {
  const f = await setup();
  expect((await f.review("cancel", "later")).status).toBe(400);
  const preview = async () => (await f.ticket("cancel", "immediate")).token;
  const stale = await preview();
  f.sub.current_period_end++;
  expect((await f.confirm(stale)).status).toBe(409);
  f.sub.current_period_end--;
  const wrong = await preview();
  f.sub.customer = "other";
  expect((await f.confirm(wrong)).status).toBe(409);
  f.sub.customer = "cus";
  const expired = await preview();
  f.raw.exec(
    "UPDATE sessions SET expires=unixepoch()+300 WHERE customer='admin'",
  );
  expect((await f.confirm(expired)).status).toBe(403);
  expect(f.writes).toHaveLength(0);
});

it.each(["period_end", "immediate"])(
  "does not claim cancellation on an unverified %s Stripe response",
  async (mode) => {
    const f = await setup();
    const { token } = await f.ticket("cancel", mode);
    f.network.mockImplementation(async () => Response.json(f.sub));
    expect((await f.confirm(token)).status).toBe(502);
    expect(f.account()).toMatchObject({
      paid_until: f.sub.current_period_end,
      cancel_at: 0,
    });
    expect(
      f.raw.prepare("SELECT status FROM admin_plan_changes").get()?.status,
    ).toBe("unverified");
  },
);

it("clears the scheduled cutoff if renewal resumes in Stripe and invalidates a pending review", async () => {
  const f = await setup();
  f.sub.cancel_at_period_end = true;
  await reconcile(f.env, "sub");
  const { token } = await f.ticket("cancel", "immediate");
  f.sub.cancel_at_period_end = false;
  await reconcile(f.env, "sub");
  expect(f.account()).toMatchObject({
    cancel_at: 0,
    paid_until: f.sub.current_period_end,
  });
  expect((await f.confirm(token)).status).toBe(409);
  expect(f.writes).toHaveLength(0);
  expect(await (await f.get("/admin?plan=owner")).text()).toContain(
    "End of billing period",
  );
});
