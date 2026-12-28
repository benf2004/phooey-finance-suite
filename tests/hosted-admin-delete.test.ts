import { afterEach, expect, it, vi } from "vitest";
import { issueSession } from "../apps/account/src/control";
import worker from "../apps/account/src/worker";
import { scheduled } from "../apps/budget/src/worker";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";

import { retryClosures } from "../apps/account/src/closure";
import { reconcile } from "../apps/account/src/billing";
import { accessList, changeRole } from "../apps/budget/src/server/access";

afterEach(() => vi.unstubAllGlobals());
const account = "https://account.phooey.foo";
const targetAuthId = "00000000-0000-4000-8000-000000000017";
const targetEmail = "temporary@example.test";
const targetSubject = "melody:" + app + "|" + targetAuthId;

async function setup() {
  const { db, env } = gatewayFixture();
  env.ACCOUNT_ORIGIN = account;
  const raw = db.raw;
  raw.exec("INSERT INTO account_admins(customer) VALUES('owner')");
  raw
    .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
    .run("target", targetSubject, targetEmail);
  raw
    .prepare("INSERT INTO login_identity_emails VALUES(?,?)")
    .run(targetSubject, targetEmail);
  raw.exec(
    "INSERT INTO login_keys VALUES('key','target','primary','key',0,'Synthetic key')",
  );
  raw.exec(
    "INSERT INTO login_identities VALUES('https://accounts.google.com|synthetic','target')",
  );
  raw.exec("INSERT INTO milestones VALUES('target','signup',date('now'))");
  const cookies = {
    admin: (await issueSession(env, "owner", account)).split(";")[0],
    target: (await issueSession(env, "target", account)).split(";")[0],
    finance: (await issueSession(env, "target", app)).split(";")[0],
  };
  const identity = vi.fn(async (req: Request) => {
    expect(req.url).toBe("https://finance-internal.invalid/account");
    expect(await req.json()).toEqual({ action: "close", authId: targetAuthId });
    return Response.json({ removed: true });
  });
  env.MELODY = { fetch: identity } as unknown as Fetcher;
  const pending: Promise<unknown>[] = [];
  const request = (path: string, init: RequestInit = {}) =>
    worker.fetch(
      new Request(account + path, {
        ...init,
        headers: { Cookie: cookies.admin, ...init.headers },
      }),
      env,
      {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      } as unknown as ExecutionContext,
    );
  const review = (id = "target", Cookie = cookies.admin) =>
    request("/admin?delete=" + id, { headers: { Cookie } });
  const ticket = async (id = "target") => {
    const res = await review(id);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Delete account permanently");
    return html.match(/name="ticket" value="([^"]+)"/)![1];
  };
  const post = (
    t: string,
    opts: {
      target?: string;
      cookie?: string;
      origin?: string;
      confirmation?: string;
      checks?: string[];
    } = {},
  ) =>
    request("/admin", {
      method: "POST",
      headers: {
        Origin: opts.origin ?? account,
        Cookie: opts.cookie ?? cookies.admin,
      },
      body: new URLSearchParams({
        action: "delete",
        target: opts.target ?? "target",
        ticket: t,
        confirmation: opts.confirmation ?? "DELETE ACCOUNT",
        ...Object.fromEntries((opts.checks ?? []).map((key) => [key, "yes"])),
      }),
    });
  return {
    db,
    raw,
    env,
    cookies,
    request,
    review,
    ticket,
    post,
    identity,
    pending,
  };
}

it("offers deletion only for an eligible account and requires explicit confirmed, fresh admin session", async () => {
  const f = await setup();
  const directory = await (await f.request("/admin")).text();
  expect(directory).toContain(
    'aria-label="Delete account temporary@example.test"',
  );
  expect(directory).toContain("Administrator protected");
  expect((await f.review("owner")).status).toBe(409);
  expect((await f.review("target", f.cookies.target)).status).toBe(403);
  expect((await f.review("missing")).status).toBe(404);
  const ticket = await f.ticket();
  expect((await f.post(ticket, { confirmation: "DELETE" })).status).toBe(400);
  expect((await f.post(ticket, { origin: app })).status).toBe(403);
  expect((await f.post(ticket, { cookie: f.cookies.target })).status).toBe(403);
  f.raw.exec(
    "UPDATE sessions SET expires=unixepoch()+60 WHERE customer='owner'",
  );
  expect(await (await f.review()).text()).toContain("Sign in again");
  expect((await f.post(ticket)).status).toBe(403);
  expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  expect(f.identity).not.toHaveBeenCalled();
});

it("revokes only the target sessions and credentials, preserves workspaces and leaves an audited tombstone", async () => {
  const f = await setup();
  const ticket = await f.ticket();
  const res = await f.post(ticket);
  expect(res.status).toBe(303);
  expect(res.headers.get("Location")).toBe("/admin?deleted=1");
  expect(
    f.raw.prepare("SELECT * FROM sessions WHERE customer='target'").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT * FROM sessions WHERE customer='owner'").all(),
  ).toHaveLength(1);
  expect(
    f.raw
      .prepare(
        "SELECT stage,admin_actor,workspace,household FROM suite_closures WHERE customer='target'",
      )
      .get(),
  ).toMatchObject({ admin_actor: "owner", workspace: null, household: null });
  await Promise.all(f.pending);
  expect(f.identity).toHaveBeenCalledTimes(1);
  expect(
    f.raw
      .prepare("SELECT email,subject FROM customers WHERE id='target'")
      .get(),
  ).toMatchObject({ email: "", subject: "closed:target" });
  expect(
    f.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='target'")
      .get(),
  ).toMatchObject({ stage: "complete" });
  expect(
    f.raw
      .prepare("SELECT * FROM login_identities WHERE customer='target'")
      .all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT * FROM login_keys WHERE customer='target'").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='one'").get(),
  ).toMatchObject({ owner: "owner" });
  expect(await (await f.request("/admin?deleted=1")).text()).not.toContain(
    targetEmail,
  );
  expect((await f.post(ticket)).status).toBe(400);
  expect(() =>
    f.raw.exec(
      "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
    ),
  ).toThrow("Account deletion in progress");
  expect(() =>
    f.raw.exec("INSERT INTO suite_gifts(id,buyer) VALUES('gift','target')"),
  ).toThrow("Account deletion in progress");
  await expect(issueSession(f.env, "target", account)).rejects.toThrow(
    "Account closure in progress",
  );
});

it("rechecks the target's workspace, billing, separate login and admin status after review", async () => {
  for (const [sql, blocker] of [
    [
      "UPDATE customers SET stripe_customer='cus_synthetic' WHERE id='target'",
      "Billing or gift history",
    ],
    [
      "INSERT INTO suite_budget_invites VALUES('target','secondary@example.test','digest',unixepoch()+1000,1)",
      "Separate Budget sign-in",
    ],
    ["INSERT INTO account_admins VALUES('target')", "Administrator protected"],
    [
      "INSERT INTO budget_households(id,owner,binding,state) VALUES('home','target','BUDGET_DB_home','active')",
      "Budget access or household",
    ],
    [
      "INSERT INTO suite_gifts(id,buyer) VALUES('gift','target')",
      "Billing or gift history",
    ],
  ]) {
    const f = await setup();
    const ticket = await f.ticket();
    f.raw.exec(sql);
    expect((await f.post(ticket)).status).toBe(409);
    const admin = blocker === "Administrator protected";
    const invalid = blocker === "Budget access or household";
    expect((await f.review()).status).toBe(admin || invalid ? 409 : 200);
    const directory = await (await f.request("/admin")).text();
    if (admin) expect(directory).not.toContain("Delete account " + targetEmail);
    else expect(directory).toContain("Delete account " + targetEmail);
    expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
    expect(
      f.raw.prepare("SELECT * FROM sessions WHERE customer='target'").all(),
    ).toHaveLength(2);
    expect(f.identity).not.toHaveBeenCalled();
  }
});

it("rejects a review ticket replay from another admin session, and SQL blocks closure of admins or skipping workspace erasure", async () => {
  const f = await setup();
  const t = await f.ticket();
  const other = (await issueSession(f.env, "owner", account)).split(";")[0];
  expect((await f.post(t, { cookie: other })).status).toBe(403);
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,stage,admin_actor) VALUES('owner','identity','owner')",
    ),
  ).toThrow("different administrator");
  f.raw.exec(
    "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
  );
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,stage,admin_actor) VALUES('target','identity','owner')",
    ),
  ).toThrow("reviewed assignment");
});

it("preserves another account's shared-address waitlist entry", async () => {
  const f = await setup();
  f.raw
    .prepare(
      "INSERT INTO customers(id,email,subject) VALUES('other',?,'other-subject')",
    )
    .run(targetEmail);
  f.raw
    .prepare("INSERT INTO waitlist(email,joined) VALUES(?,unixepoch())")
    .run(targetEmail);
  const t = await f.ticket();
  expect((await f.post(t)).status).toBe(303);
  await Promise.all(f.pending);
  expect(
    f.raw.prepare("SELECT email FROM customers WHERE id='other'").get(),
  ).toMatchObject({ email: targetEmail });
  expect(f.raw.prepare("SELECT email FROM waitlist").get()).toMatchObject({
    email: targetEmail,
  });
});

it("binds the exact assignment, household and guest memberships to the review", async () => {
  const f = await setup();
  let t = await f.ticket();
  f.raw.exec(
    "INSERT INTO workspaces VALUES('two','https://two.example.test','target')",
  );
  expect((await f.post(t)).status).toBe(409);
  const confirmation = "DELETE WORKSPACE";
  for (const change of [
    "UPDATE customers SET budget_trial_until=unixepoch()+3600 WHERE id='target'",
    "UPDATE workspaces SET owner=NULL WHERE id='two'; INSERT INTO workspaces VALUES('three','https://three.example.test','target')",
    "INSERT INTO budget_households(id,owner,binding,state) VALUES('three','target','BUDGET_DB_three','active')",
    "INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active'); INSERT INTO budget_members VALUES('one','target','Guest','editor',NULL)",
    "INSERT INTO budget_members VALUES('three','owner','Other','viewer',NULL)",
  ]) {
    const html = await (await f.review()).text();
    expect(html).toContain(confirmation);
    t = html.match(/name="ticket" value="([^"]+)"/)![1];
    f.raw.exec(change);
    expect((await f.post(t, { confirmation })).status).toBe(409);
  }
  expect(await (await f.review()).text()).toContain("shared custody");
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,stage,workspace,household,admin_actor) VALUES('target','workspace','three','three','owner')",
    ),
  ).toThrow("reviewed assignment");
  expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  expect(f.identity).not.toHaveBeenCalled();
});

it.each([
  "INSERT INTO budget_invites VALUES('pending','two','guest@example.test','editor',unixepoch()+900)",
  "INSERT INTO budget_grants(id,household,person,client,label,scopes,expires) VALUES('g','two','guest','test','test','[]',unixepoch()+900)",
  "UPDATE budget_households SET owner='owner' WHERE id='two'",
  "UPDATE customers SET subscription='sub' WHERE id='target'",
  "UPDATE product_routes SET state='draining' WHERE workspace='two'",
])(
  "protects unsafe assignments at confirmation and review: %s",
  async (change) => {
    const f = await setup();
    f.raw.exec(
      "INSERT INTO workspaces VALUES('two','https://two.example.test','target'); INSERT INTO budget_households(id,owner,binding,state) VALUES('two','target','BUDGET_DB_two','active')",
    );
    const t = (await (await f.review()).text()).match(
      /name="ticket" value="([^"]+)"/,
    )![1];
    f.raw.exec(change);
    expect((await f.post(t, { confirmation: "DELETE WORKSPACE" })).status).toBe(
      409,
    );
    expect((await f.review()).status).toBe(
      change.includes("draining") ? 409 : 200,
    );
    expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  },
);

it("removes a guest without erasing the host's household or another member's grants", async () => {
  const f = await setup();
  f.raw
    .exec(`INSERT INTO budget_households(id,owner,binding,state) VALUES('one','owner','BUDGET_DB_one','active');
 INSERT INTO budget_members VALUES('one','target','Guest','viewer',NULL),('one','friend','Friend','viewer',NULL);
 INSERT INTO budget_grants(id,household,person,client,label,scopes,expires) VALUES('a','one','target','test','test','[]',0),('b','one','friend','test','test','[]',0)`);
  const html = await (await f.review()).text();
  expect(html).toContain("Other owners keep their data");
  expect(html).not.toContain("Erase workspace");
  expect(
    (await f.post(html.match(/name="ticket" value="([^"]+)"/)![1])).status,
  ).toBe(303);
  await Promise.all(f.pending);
  expect(
    f.raw.prepare("SELECT owner,state FROM budget_households").get(),
  ).toMatchObject({ owner: "owner", state: "active" });
  expect(f.raw.prepare("SELECT person FROM budget_members").all()).toEqual([
    { person: "friend" },
  ]);
  expect(f.raw.prepare("SELECT person FROM budget_grants").all()).toEqual([
    { person: "friend" },
  ]);
  expect(f.raw.prepare("SELECT stage FROM suite_closures").get()?.stage).toBe(
    "complete",
  );
});

it("retires a complimentary workspace without a Budget household, with no fallback to identity-only deletion", async () => {
  const f = await setup();
  f.raw.exec(`INSERT INTO workspaces VALUES('two','@two',NULL);
 INSERT INTO free_accounts(customer,granted_by,plan) VALUES('target','owner','finance')`);
  const service = vi.fn(
    async (_req: Request) => new Response(null, { status: 204 }),
  );
  f.env.WORKSPACE_SERVICE_two = { fetch: service } as unknown as Fetcher;
  const html = await (await f.review()).text();
  expect(html).toContain("DELETE WORKSPACE");
  expect(html).not.toContain("Budget household");
  const ticket = html.match(/name="ticket" value="([^"]+)"/)![1];
  expect(
    (await f.post(ticket, { confirmation: "DELETE WORKSPACE" })).status,
  ).toBe(303);
  await Promise.all(f.pending);
  expect(service).toHaveBeenCalledOnce();
  const request = service.mock.calls[0][0];
  expect(request.url).toBe("https://closure-internal.invalid/workspace/two");
  expect(request.headers.get("X-Closure-Owner")).toBe("target");
  expect(
    f.raw.prepare("SELECT stage,admin_actor FROM suite_closures").get(),
  ).toMatchObject({ stage: "complete", admin_actor: "owner" });
  expect(
    f.raw.prepare("SELECT customer FROM free_accounts").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT id FROM available_workspaces").all(),
  ).toHaveLength(0);
  expect(f.identity).toHaveBeenCalledOnce();
});

it("protects pending Apple purchases that start after deletion review", async () => {
  const f = await setup();
  const ticket = await f.ticket();
  expect((await f.review()).status).toBe(200);
  f.raw.exec(
    "INSERT INTO apple_customers VALUES('target','test',unixepoch()+900)",
  );
  expect((await f.post(ticket)).status).toBe(409);
  expect(await (await f.review()).text()).toContain(
    "purchase may still be pending",
  );
  expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  expect(f.identity).not.toHaveBeenCalled();
});

type Setup = Awaited<ReturnType<typeof setup>>;
const complete = (f: Setup) =>
  f.raw
    .prepare(
      "SELECT stage,admin_actor FROM suite_closures WHERE customer='target'",
    )
    .get();
function assigned(f: Setup) {
  f.raw.exec("INSERT INTO workspaces VALUES('two','@two','target')");
  const erase = vi.fn(async () => new Response(null, { status: 204 }));
  f.env.WORKSPACE_SERVICE_two = { fetch: erase } as unknown as Fetcher;
  return erase;
}
async function submitDeletion(
  f: Setup,
  checks: string[] = [],
  workspace = true,
) {
  const response = await f.post(await f.ticket(), {
    checks,
    confirmation: workspace ? "DELETE WORKSPACE" : "DELETE ACCOUNT",
  });
  expect(response.status).toBe(303);
  await Promise.all(f.pending);
}

it("protects all administrators from direct SQL, forged requests and self-service closure", async () => {
  const f = await setup();
  f.raw.exec("INSERT INTO account_admins VALUES('target')");
  expect((await f.review()).status).toBe(409);
  expect((await f.request("/cloud/closure")).status).toBe(409);
  expect(() =>
    f.raw.exec(
      "INSERT INTO suite_closures(customer,admin_actor,admin_review) VALUES('target','owner',1)",
    ),
  ).toThrow(/different administrator/);
  expect(() =>
    f.raw.exec("INSERT INTO suite_closures(customer) VALUES('target')"),
  ).toThrow(/Administrator/);
  expect(complete(f)).toBeUndefined();
});

it.each(["signup", "pending", "historical"])(
  "retires a %s account without an external billing write",
  async (mode) => {
    const f = await setup();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const erase = assigned(f);
    if (mode === "signup")
      f.raw.exec(
        "INSERT INTO product_trials VALUES('target','budget',unixepoch(),unixepoch()+800); UPDATE customers SET stripe_customer='cus_history',paid_until=1 WHERE id='target'",
      );
    if (mode === "pending")
      f.raw.exec("UPDATE customers SET pending_free=1 WHERE id='target'");
    if (mode === "historical")
      f.raw.exec("INSERT INTO apple_customers VALUES('target','old',0)");
    expect(await (await f.request("/admin")).text()).toContain(
      "Delete account " + targetEmail,
    );
    await submitDeletion(f, mode === "historical" ? ["apple"] : []);
    expect(complete(f)).toEqual({ stage: "complete", admin_actor: "owner" });
    expect(f.raw.prepare("SELECT * FROM product_trials").all()).toHaveLength(0);
    expect(erase).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("requires Apple acknowledgement, closes a renewing account and stores a receipt that cannot restore access", async () => {
  const f = await setup();
  assigned(f);
  f.raw.exec(
    "INSERT INTO apple_customers VALUES('target','old',0); INSERT INTO apple_terms VALUES('apple-1','Sandbox','target','budget',unixepoch()+900,1,123,123)",
  );
  const html = await (await f.review()).text();
  expect(html).toContain("apps.apple.com/account/subscriptions");
  expect(html).toContain("renewal enabled");
  expect(
    (await f.post(await f.ticket(), { confirmation: "DELETE WORKSPACE" }))
      .status,
  ).toBe(400);
  expect(complete(f)).toBeUndefined();
  await submitDeletion(f, ["apple"]);
  expect(complete(f)?.stage).toBe("complete");
  expect(
    f.raw.prepare("SELECT apple_terms FROM closure_billing_history").get()
      ?.apple_terms,
  ).toContain("apple-1");
  expect(f.raw.prepare("SELECT * FROM apple_terms").all()).toHaveLength(0);
  expect(() =>
    f.raw.exec("INSERT INTO apple_customers VALUES('target','late',0)"),
  ).toThrow(/closure/);
  expect(() =>
    f.raw.exec("INSERT INTO product_trials VALUES('target','budget',1,2)"),
  ).toThrow(/closure/);
});

it("checks Stripe assignment, retries a failed trial cancellation before erasing and ignores late subscription events", async () => {
  const f = await setup();
  const erase = assigned(f);
  Object.assign(f.env, { STRIPE_SECRET: "fixture", STRIPE_PRICE: "price" });
  f.raw.exec(
    "UPDATE customers SET stripe_customer='cus',subscription='sub',trial_ends_at=unixepoch()+900,paid_until=unixepoch()+900 WHERE id='target'",
  );
  let customer = "other",
    status = "trialing",
    deletes = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toMatch(/subscriptions\/sub$/);
    if (init.method === "DELETE") {
      if (++deletes === 1) return new Response(null, { status: 503 });
      status = "canceled";
    }
    return Response.json({ id: "sub", customer, status });
  });
  expect(await (await f.review()).text()).toContain("Stripe trial");
  expect(
    (await f.post(await f.ticket(), { confirmation: "DELETE WORKSPACE" }))
      .status,
  ).toBe(400);
  await submitDeletion(f, ["stripe"]);
  expect(complete(f)?.stage).toBe("billing");
  expect(deletes).toBe(0);
  expect(
    f.raw.prepare("SELECT * FROM sessions WHERE customer='target'").all(),
  ).toHaveLength(0);
  customer = "cus";
  await retryClosures(f.env);
  expect(complete(f)?.stage).toBe("billing");
  expect(erase).not.toHaveBeenCalled();
  expect(await (await f.request("/admin")).text()).toContain(
    "Waiting for billing",
  );
  await retryClosures(f.env);
  await retryClosures(f.env);
  expect(deletes).toBe(2);
  expect(erase).toHaveBeenCalledOnce();
  expect(complete(f)?.stage).toBe("complete");
  status = "active";
  await reconcile(f.env, "sub");
  expect(
    f.raw
      .prepare(
        "SELECT paid_until,subscription FROM customers WHERE id='target'",
      )
      .get(),
  ).toEqual({ paid_until: 0, subscription: null });
  expect(
    f.raw.prepare("SELECT subscription FROM closure_billing_history").get()
      ?.subscription,
  ).toBe("sub");
});

it.each(["open", "complete"])(
  "settles an %s checkout including a subscription ahead of its first webhook",
  async (state) => {
    const f = await setup();
    Object.assign(f.env, { STRIPE_SECRET: "fixture", STRIPE_PRICE: "price" });
    f.raw.exec(
      "UPDATE customers SET stripe_customer='cus',checkout_id='cs',checkout_attempt='attempt' WHERE id='target';INSERT INTO workspaces VALUES('held','@held',NULL);INSERT INTO checkout_holds(customer,workspace) VALUES('target','held')",
    );
    const writes: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.method !== "GET") writes.push(init.method!);
      if (url.includes("/checkout/"))
        return Response.json({
          id: "cs",
          customer: "cus",
          mode: "subscription",
          status: init.method === "POST" ? "expired" : state,
          subscription: state === "complete" ? "sub" : null,
        });
      return Response.json({
        id: "sub",
        customer: "cus",
        status: init.method === "DELETE" ? "canceled" : "active",
      });
    });
    await submitDeletion(f, ["stripe"], false);
    expect(complete(f)?.stage).toBe("complete");
    expect(writes).toEqual([state === "open" ? "POST" : "DELETE"]);
    expect(f.raw.prepare("SELECT * FROM checkout_holds").all()).toHaveLength(0);
  },
);

it("preserves issued codes, recipients and payment references and expires only the buyer's pending link", async () => {
  const f = await setup();
  Object.assign(f.env, { STRIPE_SECRET: "fixture", STRIPE_PRICE: "price" });
  f.raw
    .exec(`INSERT INTO suite_gifts(id,buyer,checkout,payment,state,digest,recipient) VALUES
 ('issued','target','cs1','pi1','paid','code',NULL),
 ('unissued','target','cs2','pi2','paid',NULL,NULL),
 ('redeemed','target','cs3','pi3','claimed',NULL,'owner'),
 ('received','owner','cs4','pi4','claimed',NULL,'target'),
 ('pending','target','cs5',NULL,'pending',NULL,NULL)`);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toContain("checkout/sessions/cs5");
    return Response.json({
      id: "cs5",
      mode: "payment",
      status: init.method === "POST" ? "expired" : "open",
      metadata: { suite_gift: "pending" },
    });
  });
  await submitDeletion(f, ["gifts"], false);
  expect(complete(f)?.stage).toBe("complete");
  expect(
    f.raw
      .prepare(
        "SELECT buyer,recipient,state,digest FROM suite_gifts ORDER BY id",
      )
      .all(),
  ).toEqual([
    { buyer: null, recipient: null, state: "paid", digest: "code" },
    { buyer: null, recipient: null, state: "expired", digest: null },
    { buyer: "owner", recipient: null, state: "claimed", digest: null },
    { buyer: null, recipient: "owner", state: "claimed", digest: null },
    { buyer: null, recipient: null, state: "paid", digest: null },
  ]);
  expect(
    f.raw
      .prepare(
        "SELECT payment FROM suite_gifts g JOIN closure_gift_receipts r ON r.gift=g.id WHERE g.state='paid'",
      )
      .all(),
  ).toEqual([{ payment: "pi2" }]);
});

it("preserves the shared household for editors and viewers without transferring business data or elevating anyone", async () => {
  const f = await setup();
  const erase = assigned(f);
  f.raw
    .exec(`UPDATE customers SET budget_trial_until=unixepoch()+3600 WHERE id='target';
 INSERT INTO budget_households(id,owner,binding,state) VALUES('two','target','BUDGET_DB_two','active'),('one','owner','BUDGET_DB_one','active');
 INSERT INTO customers(id,subject,email) VALUES('friend','friend','friend@example.test');
 INSERT INTO budget_members VALUES('two','owner','Alice','viewer',NULL),('two','friend','Friend','editor',NULL);
 INSERT INTO budget_invites VALUES('digest','two','pending@example.test','viewer',unixepoch()+900);
 INSERT INTO budget_grants(id,household,person,client,label,scopes,expires) VALUES('g','two','friend','test','test','[]',unixepoch()+900)`);
  expect(
    (await f.post(await f.ticket(), { confirmation: "DELETE WORKSPACE" }))
      .status,
  ).toBe(400);
  const priorOwner = (
    await accessList(
      { CONTROL: f.env.CONTROL } as Parameters<typeof accessList>[0],
      "target",
      "two",
    )
  )[0];
  await submitDeletion(f, ["shared"]);
  expect(complete(f)?.stage).toBe("budget");
  expect(erase).toHaveBeenCalledOnce();
  const home = sqlite("apps/budget/migrations");
  home.raw.exec(`INSERT INTO budget_identity VALUES(1,'two',1);
    INSERT INTO budget_connection(singleton,actor,generation,secret,status) VALUES(1,'target','old','fixture','active');
    INSERT INTO budget_records(collection,record_id,body) VALUES('accounts','shared','{}')`);
  const budget = {
    CONTROL: f.env.CONTROL,
    BUDGET_DB_two: home,
    JOBS: { sendBatch: async () => {} },
    FILES: { list: async () => ({ objects: [], truncated: false }) },
  } as unknown as Parameters<typeof accessList>[0];
  await expect(
    changeRole(
      budget,
      new Request(account + "/api/households/two/members/friend", {
        method: "DELETE",
      }),
      priorOwner,
      "friend",
    ),
  ).rejects.toThrow(/Member not found/);
  await scheduled(budget);
  await retryClosures(f.env);
  expect(complete(f)?.stage).toBe("complete");
  expect(
    home.raw.prepare("SELECT * FROM budget_connection").all(),
  ).toHaveLength(0);
  expect(home.raw.prepare("SELECT * FROM budget_records").all()).toHaveLength(
    1,
  );
  expect(await accessList(budget, "target")).toEqual([]);
  expect(await accessList(budget, "owner", "two")).toMatchObject([
    { role: "viewer" },
  ]);
  expect(await accessList(budget, "owner", "one")).toMatchObject([
    { role: "owner" },
  ]);
  expect(await accessList(budget, "friend")).toMatchObject([
    { role: "editor" },
  ]);
  expect(f.raw.prepare("SELECT id FROM budget_grants").all()).toEqual([
    { id: "g" },
  ]);
  expect(f.raw.prepare("SELECT * FROM budget_invites").all()).toHaveLength(0);
  expect(() =>
    f.raw.exec(
      "INSERT INTO budget_members VALUES('two','late','Late','viewer',NULL)",
    ),
  ).toThrow(/membership closed/);
  expect(
    f.raw.prepare("SELECT owner FROM workspaces WHERE id='two'").get()?.owner,
  ).toBe("target");
  f.raw.exec("DELETE FROM budget_members WHERE person='owner'");
  expect(await accessList(budget, "friend")).toHaveLength(1);
  expect(
    (await f.post(await f.ticket("friend"), { target: "friend" })).status,
  ).toBe(400);
  expect(
    (
      await f.post(await f.ticket("friend"), {
        target: "friend",
        checks: ["retire"],
      })
    ).status,
  ).toBe(303);
  await Promise.all(f.pending);
  expect(
    f.raw.prepare("SELECT state FROM budget_households WHERE id='two'").get()
      ?.state,
  ).toBe("deleting");
  expect(
    f.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='friend'")
      .get()?.stage,
  ).toBe("budget");
  await scheduled(budget);
  await retryClosures(f.env);
  expect(
    f.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='friend'")
      .get()?.stage,
  ).toBe("complete");
  expect(home.raw.prepare("SELECT * FROM budget_records").all()).toHaveLength(
    0,
  );
});

it.each([true, false])(
  "keeps the separate principal isolated when deleting sponsor=%s",
  async (sponsor) => {
    const f = await setup();
    f.raw.exec(`DELETE FROM sessions WHERE customer='target';
 INSERT INTO customers(id,subject,email) VALUES('other','other','other@example.test');
 INSERT INTO suite_budget_logins(sponsor,personal,budget_audience,portal_audience) VALUES('${sponsor ? "target" : "other"}','${sponsor ? "other" : "target"}','budget','portal');`);
    if (sponsor) assigned(f);
    else f.raw.exec("INSERT INTO workspaces VALUES('two','@two','other')");
    f.raw
      .exec(`UPDATE customers SET budget_trial_until=unixepoch()+500 WHERE id='${sponsor ? "target" : "other"}';
 INSERT INTO budget_households(id,owner,binding,state) VALUES('two','${sponsor ? "other" : "target"}','BUDGET_DB_two','active')`);
    await submitDeletion(f, [], sponsor);
    const budget = { CONTROL: f.env.CONTROL } as Parameters<
      typeof accessList
    >[0];
    if (sponsor) {
      expect(complete(f)?.stage).toBe("complete");
      expect(await accessList(budget, "other")).toMatchObject([
        { role: "owner" },
      ]);
    } else {
      expect(await accessList(budget, "other")).toEqual([]);
      expect(complete(f)?.stage).toBe("budget");
      f.raw.exec(
        "UPDATE budget_households SET state='retired',owner=NULL WHERE id='two'",
      );
      await retryClosures(f.env);
      expect(complete(f)?.stage).toBe("complete");
    }
    expect(
      f.raw.prepare("SELECT email FROM customers WHERE id='other'").get()
        ?.email,
    ).toBe("other@example.test");
  },
);

it("revokes an outstanding Budget invitation and leaves other recipients' grants untouched", async () => {
  const f = await setup();
  f.raw
    .exec(`INSERT INTO suite_budget_invites VALUES('target','other@example.test','invitation',unixepoch()+600,1);
 INSERT INTO customers(id,subject,email) VALUES('recipient','recipient','recipient@example.test');
 INSERT INTO workspaces VALUES('three','@three',NULL);
 INSERT INTO free_accounts(customer,granted_by,plan) VALUES('recipient','target','finance')`);
  await submitDeletion(f, [], false);
  expect(complete(f)?.stage).toBe("complete");
  expect(
    f.raw.prepare("SELECT * FROM suite_budget_invites").all(),
  ).toHaveLength(0);
  expect(
    f.raw.prepare("SELECT customer,plan FROM free_accounts").all(),
  ).toEqual([{ customer: "recipient", plan: "finance" }]);
});
