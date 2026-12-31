import { template } from "../scripts/shard-schema.mts";
import { definition, token } from "../scripts/shard-provision.mts";
import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { refreshHeldCheckouts } from "../apps/account/src/billing";
import { issueSession, reserve } from "../apps/account/src/control";
import { hash, now } from "../apps/finance/src/server/util";
import { handle } from "../apps/budget/src/worker";
import type { Env } from "../apps/budget/src/server/access";
import { fixture, sqlite } from "./fixtures/hosted";

const portal = "https://account.phooey.foo";
const budget = "https://budget.example.test";
const destination = "/cloud/account?plan=budget";
const cookie = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-phooey_" + name + "="))!
    .split(";")[0];
const location = (res: Response) => res.headers.get("Location")!;
const post = (Cookie: string) => ({
  method: "POST",
  headers: { Origin: portal, Cookie, Accept: "text/html" },
});

afterEach(() => vi.restoreAllMocks());

function setup() {
  const f = fixture();
  const { db, env } = f;
  const home = sqlite("apps/budget/migrations");
  home.raw.exec("INSERT INTO budget_identity VALUES(1,'spare001',1)");
  const service = {
    BUDGET_DB_spare001: home,
    CONTROL: db,
    BUDGET_SECRET: "x".repeat(48),
    BUDGET_ORIGIN: budget,
    PORTAL: portal,
    FILES: {},
    JOBS: {},
  } as unknown as Env;
  const refill = vi.fn(async () => {
    db.raw
      .exec(`INSERT OR IGNORE INTO workspaces VALUES('spare001','@spare001',NULL);
      INSERT OR IGNORE INTO budget_households(id,state,binding) VALUES('spare001','ready','BUDGET_DB_spare001');`);
    return new Response(null, { status: 204 });
  });
  Object.assign(env, {
    ACCOUNT_ORIGIN: portal,
    BUDGET_ORIGIN: budget,
    MELODY_CLIENT: "test",
    MELODY: {
      fetch: async (req: Request) =>
        req.url.endsWith("/token")
          ? Response.json({ access_token: "token" })
          : Response.json({
              authId: "user",
              email: "new@example.test",
              emailVerified: true,
              socialAccountId: null,
              socialAccountType: null,
            }),
    },
    WORKSPACE_CAPACITY: { fetch: refill },
    BUDGET: { fetch: (req: Request) => handle(req, service) },
    STRIPE_PRICE: "suite",
    STRIPE_FINANCE_PRICE: "work",
    STRIPE_BUDGET_PRICE: "home",
    STRIPE_SECRET: "synthetic",
    STRIPE_WEBHOOK_SECRET: "synthetic",
  });
  const end = now() + 86400;
  const price = (id: string) => ({
    id,
    active: true,
    currency: "usd",
    unit_amount: id === "home" ? 1000 : 1500,
    recurring: { interval: "year", interval_count: 1 },
  });
  const sub = {
    id: "sub",
    customer: "cus",
    status: "trialing",
    trial_end: end,
    items: { data: [{ id: "si", quantity: 1, price: price("home") }] },
  };
  const providerSession = {
    status: "complete",
    customer: "cus",
    subscription: "sub",
  };
  const changes: URLSearchParams[] = [];
  const checkout: URLSearchParams[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const form = new URLSearchParams(String(init?.body));
    if (path === "/v1/prices/home") return Response.json(price("home"));
    if (path === "/v1/customers") return Response.json({ id: "cus" });
    if (path === "/v1/checkout/sessions") {
      checkout.push(form);
      return Response.json({
        id: "cs",
        url: "https://checkout.example.test/checkout",
      });
    }
    if (path === "/v1/checkout/sessions/cs")
      return Response.json(providerSession);
    if (path === "/v1/subscriptions/sub") {
      if (init?.method === "POST") {
        changes.push(form);
        sub.items.data[0].price = price(form.get("items[0][price]")!);
      }
      return Response.json(sub);
    }
    throw Error("Unexpected Stripe path " + path);
  });
  return {
    ...f,
    providerSession,
    service,
    refill,
    checkout,
    sub,
    changes,
    price,
    end,
  };
}

function addBudgetShard({ db, env, service }: ReturnType<typeof setup>) {
  const id = token(),
    cell = token(),
    home = sqlite("tests/fixtures");
  home.raw.exec(
    [
      ...definition({ id, product: "budget", capacity: 1 }),
      ...template("budget").namespace(cell),
    ].join(";"),
  );
  db.raw
    .prepare("INSERT INTO storage_shards VALUES(?,'budget','ready',1)")
    .run(id);
  db.raw
    .prepare("INSERT INTO shard_cells(shard,cell,product) VALUES(?,?,'budget')")
    .run(id, cell);
  Object.assign(service, { SHARDED: "true", ["SHARD_" + id]: home });
  env.SHARDED = "true";
}

it.each([
  [null, "owner@example.test"],
  ["", "owner@example.test"],
  [" \t\u00a0", "owner@example.test"],
  ["Sam", "Sam"],
])("returns the Budget account label for display name %j", async (name, expected) => {
  const { request, env, db } = setup();
  db.raw.prepare("UPDATE customers SET display_name=? WHERE id='owner'").run(name);
  const Cookie = (await issueSession(env, "owner", budget)).split(";")[0];
  const response = await request(budget + "/api/session", { headers: { Cookie } });
  expect(await response.json()).toMatchObject({ name: expected });
});

async function verifyHousehold(
  request: ReturnType<typeof setup>["request"],
  success: Response,
  headers: { Cookie: string },
  assigned: string,
) {
  const enter = await request(location(success));
  const ticket = await request(location(enter), { headers });
  const accept = await request(location(ticket), {
    headers: { Cookie: cookie(enter, "budget_enter") },
  });
  expect(location(accept)).toBe("/#budget");
  const data = await request(budget + "/api/session", {
    headers: { Cookie: cookie(accept, "session") },
  });
  expect(await data.json()).toMatchObject({
    households: [{ id: assigned, role: "owner" }],
  });
}

it.each([false, true])(
  "preserves Budget through signup retry and opens the household on a card-free bundle (sharded=%s)",
  async (sharded) => {
    const f = setup();
    const { request, db, checkout, refill, service } = f;
    if (sharded) {
      addBudgetShard(f);
      // A free Budget slot alone cannot serve the full trial.
      const unavailable = await request(
        portal + "/cloud/signup?next=" + encodeURIComponent(destination),
      );
      expect(unavailable.status).toBe(503);
      db.raw.exec(`
        INSERT INTO storage_shards VALUES('0000000000000001','finance','ready',1),
          ('0000000000000002','invoicer','ready',1);
        INSERT INTO shard_cells VALUES('1000000000000001','0000000000000001','finance',NULL,'ledger','ledgerhash','key'),
          ('1000000000000002','0000000000000002','invoicer',NULL,'bills','billhash','key');
      `);
    }
    const entry = await request(budget + "/auth/login?signup=1");
    const prompt = await request(location(entry));
    const start = await request(portal + location(prompt));
    const retry = await request(portal + "/cloud/signup", {
      headers: { Cookie: cookie(start, "signup_plan") },
    });
    expect(location(retry)).toBe(location(prompt));
    const auth = await request(portal + location(retry));
    const state = new URL(location(auth)).searchParams.get("state");
    const callback = await request(
      portal + "/cloud/callback?code=test&state=" + state,
      { headers: { Cookie: cookie(auth, "login") } },
    );
    const proof = cookie(callback, "signup");
    const page = await request(portal + location(callback), {
      headers: { Cookie: proof },
    });
    const html = await page.text();
    expect(html).toContain(
      "Try Budget, Finance and Invoicer free for 30 days.",
    );
    expect(html).not.toMatch(/Choose your plan|name="plan"/);
    const done = await request(portal + location(callback), {
      ...post(proof),
      body: new URLSearchParams({
        displayName: "New",
        flow: await hash(proof.split("=")[1]),
      }),
    });
    expect(location(done)).toBe(portal + "/cloud/signup/continue");
    const session = cookie(done, "session");
    const headers = { Cookie: session };
    const trial = () =>
      db.raw
        .prepare(
          `SELECT w.id, t.plan, t.started, t.deadline, c.budget_until, c.finance_until, c.stripe_customer, c.subscription
       FROM hosted_accounts c JOIN product_trials t ON t.customer=c.id
       JOIN workspaces w ON w.owner=c.id WHERE c.email='new@example.test'`,
        )
        .get();
    expect(trial()).toBeUndefined();
    expect(refill).not.toHaveBeenCalled();
    if (sharded) {
      // An outage after account creation must not consume any of the 30 days.
      service.BUDGET_SECRET = "";
      const failed = await request(location(done), { headers });
      expect(failed.status).toBe(503);
      expect(await failed.text()).toContain('href="/cloud/signup/continue"');
      expect(
        db.raw.prepare("SELECT * FROM product_trials").get(),
      ).toBeUndefined();
      service.BUDGET_SECRET = "x".repeat(48);
    }
    const success = await request(location(done), { headers });
    expect(location(success), await success.text()).toBe(
      budget + "/auth/login",
    );
    const current = trial()!;
    expect(current).toMatchObject({
      plan: "bundle",
      deadline: Number(current.started) + 30 * 86400,
      budget_until: current.deadline,
      finance_until: current.deadline,
      stripe_customer: null,
      subscription: null,
    });
    if (sharded) {
      expect(
        db.raw
          .prepare("SELECT count(*) n FROM shard_cells WHERE workspace=?")
          .get(current.id)?.n,
      ).toBe(3);
      expect(refill).not.toHaveBeenCalled();
    } else {
      expect(current.id).toBe("spare001");
      expect(refill).toHaveBeenCalledOnce();
    }
    await verifyHousehold(request, success, headers, String(current.id));
    await request(location(done), { headers });
    expect(trial()).toEqual(current);
    expect(checkout).toHaveLength(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "keeps a Budget-only checkout on hold until Stripe confirms payment (sharded=%s)",
  async (sharded) => {
    const f = setup();
    const { request, env, db, checkout, refill, end, providerSession } = f;
    if (sharded) addBudgetShard(f);
    db.raw.exec(
      "INSERT INTO customers(id,email,subject) VALUES ('new','new@example.test','new')",
    );
    const session = (await issueSession(env, "new", portal)).split(";")[0];
    const headers = { Cookie: session };
    const link = await request(
      portal + "/cloud/checkout?plan=budget",
      post(session),
    );
    expect(location(link), await link.text()).toBe(
      "https://checkout.example.test/checkout",
    );
    if (sharded) expect(refill).not.toHaveBeenCalled();
    else
      expect(refill).toHaveBeenCalledExactlyOnceWith(
        "https://capacity-internal.invalid/refill",
        { method: "POST" },
      );
    expect(checkout[0].get("line_items[0][price]")).toBe("home");
    expect(checkout[0].get("subscription_data[trial_period_days]")).toBeNull();
    const assigned = sharded
      ? String(
          db.raw.prepare("SELECT workspace FROM checkout_holds").get()!
            .workspace,
        )
      : "spare001";
    const owner = () =>
      db.raw.prepare("SELECT owner FROM workspaces WHERE id=?").get(assigned)!
        .owner;
    expect(owner()).toBeNull();
    expect(
      db.raw.prepare("SELECT count(*) n FROM available_workspaces").get()?.n,
    ).toBe(0);
    providerSession.status = "open";
    const pending = await request(checkout[0].get("success_url")!, { headers });
    expect(await pending.text()).toContain("Checking your Budget subscription");
    expect(owner()).toBeNull();
    providerSession.status = "complete";
    const success = await request(checkout[0].get("success_url")!, { headers });
    expect(location(success)).toBe(budget + "/auth/login");
    expect(
      db.raw
        .prepare(
          "SELECT id,budget_until,finance_until FROM hosted_accounts WHERE subscription='sub'",
        )
        .get(),
    ).toEqual({ id: owner(), budget_until: end, finance_until: 0 });
    expect(
      db.raw.prepare("SELECT * FROM checkout_holds").get(),
    ).toBeUndefined();
    await verifyHousehold(request, success, headers, assigned);
    expect(
      location(await request(checkout[0].get("success_url")!, { headers })),
    ).toBe(budget + "/auth/login");
    expect(checkout).toHaveLength(1);
  },
);

it("lets a Finance trial owner explicitly correct the plan without resetting the trial or assigning another slot", async () => {
  const { db, request, env, refill, changes, checkout, sub, price, end } =
    setup();
  db.raw
    .exec(`INSERT INTO budget_households(id,state,binding) VALUES('one','ready','BUDGET_DB_one');
    UPDATE customers SET plan='finance',stripe_customer='cus',subscription='sub',trial_ends_at=${end},paid_until=${end}`);
  // The existing slot is permanent. Its readiness is checked on the switch.
  env.BUDGET = {
    fetch: async (req: Request) =>
      new Response(null, {
        status: req.url.endsWith("/ready/one") ? 204 : 503,
      }),
  } as Fetcher;
  const Cookie = (await issueSession(env, "owner", portal)).split(";")[0];
  const entry = await request(budget + "/auth/login?signup=1");
  expect(
    location(await request(location(entry), { headers: { Cookie } })),
  ).toBe(destination);
  const page = await request(portal + destination, { headers: { Cookie } });
  expect(await page.text()).toContain("Switch my trial to Budget");
  expect(changes).toHaveLength(0);
  const change = () => request(portal + "/cloud/switch-trial", post(Cookie));
  sub.items.data[0].price = price("work");
  sub.customer = "other";
  expect((await change()).status).toBe(409);
  sub.customer = "cus";
  sub.status = "active";
  expect((await change()).status).toBe(409);
  sub.status = "trialing";
  expect(location(await change())).toBe(destination);
  expect(refill).not.toHaveBeenCalled();
  expect(changes.map((form) => Object.fromEntries(form))).toEqual([
    {
      "items[0][id]": "si",
      "items[0][price]": "home",
      "items[0][quantity]": "1",
      proration_behavior: "none",
    },
  ]);
  expect(checkout).toHaveLength(0);
  expect(
    db.raw
      .prepare(
        "SELECT plan,trial_ends_at,finance_until,budget_until FROM hosted_accounts",
      )
      .get(),
  ).toEqual({
    plan: "budget",
    trial_ends_at: end,
    finance_until: 0,
    budget_until: end,
  });
  expect((await change()).status).toBe(409);
  expect(changes).toHaveLength(1);
});

it("releases only unused holds after a failed probe or matching signed checkout expiry", async () => {
  const { env, db, request, service, checkout } = setup();
  db.raw.exec(
    "INSERT INTO customers(id,email,subject) VALUES ('new','new@example.test','new')",
  );
  const session = (await issueSession(env, "new", portal)).split(";")[0];
  const start = () =>
    request(portal + "/cloud/checkout?plan=budget", post(session));
  service.BUDGET_SECRET = "";
  const failed = await start();
  expect(failed.status).toBe(503);
  expect(await failed.text()).toContain('href="/cloud/account?plan=budget"');
  const held = () =>
    db.raw.prepare("SELECT workspace FROM checkout_holds").get()?.workspace;
  expect(held()).toBeUndefined();
  expect(checkout).toHaveLength(0);
  service.BUDGET_SECRET = "x".repeat(48);
  expect((await start()).status).toBe(303);
  expect(held()).toBe("spare001");
  db.raw.exec(`UPDATE checkout_holds SET started=0;
    INSERT INTO customers(id,email,subject) VALUES ('other','other@example.test','other')`);
  await expect(reserve(env, "other", { checkout: true })).rejects.toThrow(
    /occupied/,
  );
  const expire = async (id: string, customer: string) => {
    const body = JSON.stringify({
      type: "checkout.session.expired",
      data: { object: { id, customer } },
    });
    const time = now();
    const signature = createHmac("sha256", "synthetic")
      .update(time + "." + body)
      .digest("hex");
    expect(
      (
        await request(portal + "/cloud/webhook", {
          method: "POST",
          body,
          headers: { "Stripe-Signature": "t=" + time + ",v1=" + signature },
        })
      ).status,
    ).toBe(200);
  };
  await expire("cs", "wrong");
  await expire("old", "cus");
  expect(held()).toBe("spare001");
  await expire("cs", "cus");
  expect(held()).toBeUndefined();
  expect((await reserve(env, "other")).id).toBe("spare001");
  await expire("cs", "cus");
  expect(
    db.raw.prepare("SELECT owner FROM workspaces WHERE id='spare001'").get()
      ?.owner,
  ).toBe("other");
});

it("recovers missed checkout events and preserves in-flight sessions until Stripe confirms expiry", async () => {
  const { env, db, request, providerSession } = setup();
  db.raw.exec(
    "INSERT INTO customers(id,email,subject) VALUES('new','new@example.test','new')",
  );
  const session = (await issueSession(env, "new", portal)).split(";")[0];
  expect(
    (await request(portal + "/cloud/checkout?plan=budget", post(session)))
      .status,
  ).toBe(303);
  providerSession.status = "open";
  db.raw.exec("UPDATE checkout_holds SET started=0");
  await refreshHeldCheckouts(env);
  expect(
    db.raw.prepare("SELECT count(*) n FROM available_workspaces").get()?.n,
  ).toBe(0);
  providerSession.status = "expired";
  db.raw.exec("UPDATE checkout_holds SET started=0");
  await refreshHeldCheckouts(env);
  expect(db.raw.prepare("SELECT id FROM available_workspaces").get()?.id).toBe(
    "spare001",
  );
});

it("reuses a pending slot on duplicate requests and reclaims an unpublished attempt without touching permanent owners", async () => {
  const { env, db, refill } = setup();
  await refill();
  db.raw.exec(
    `INSERT INTO customers(id,email,subject) VALUES ('a','a@example.test','a'),('b','b@example.test','b')`,
  );
  const hold = (id: string) => reserve(env, id, { checkout: true });
  expect((await hold("a")).id).toBe((await hold("a")).id);
  db.raw.exec(
    "UPDATE checkout_holds SET started=0; UPDATE customers SET checkout_attempt='lost' WHERE id='a'",
  );
  expect((await hold("b")).id).toBe("spare001");
  expect(
    db.raw.prepare("SELECT checkout_attempt FROM customers WHERE id='a'").get()
      ?.checkout_attempt,
  ).toBeNull();
  expect(() =>
    db.raw.exec("UPDATE workspaces SET owner='a' WHERE id='spare001'"),
  ).toThrow(/held/);
  expect(
    db.raw.prepare("SELECT owner FROM workspaces WHERE id='one'").get()?.owner,
  ).toBe("owner");
});

it("skips a broken unassigned household without exposing it or making another checkout", async () => {
  const { env, db, request, refill, checkout } = setup();
  await refill();
  db.raw.exec(`INSERT INTO workspaces VALUES('broken','@broken',NULL);
    INSERT INTO budget_households(id,state,binding) VALUES('broken','ready','BUDGET_DB_broken');
    INSERT INTO customers(id,email,subject) VALUES('new','new@example.test','new')`);
  const session = (await issueSession(env, "new", portal)).split(";")[0];
  const result = await request(
    portal + "/cloud/checkout?plan=budget",
    post(session),
  );
  expect(result.status).toBe(303);
  expect(checkout).toHaveLength(1);
  expect(
    db.raw.prepare("SELECT workspace FROM checkout_holds").get()?.workspace,
  ).toBe("spare001");
  expect(
    db.raw.prepare("SELECT owner FROM workspaces WHERE id='broken'").get()
      ?.owner,
  ).toBeNull();
});
