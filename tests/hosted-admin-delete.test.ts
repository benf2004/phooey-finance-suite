import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { issueSession } from "../apps/account/src/control";
import worker from "../apps/account/src/worker";
import { app, gatewayFixture } from "./fixtures/hosted";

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
    expect(html).toContain("No financial workspace");
    return html.match(/name="ticket" value="([^"]+)"/)![1];
  };
  const post = (
    t: string,
    opts: {
      target?: string;
      cookie?: string;
      origin?: string;
      confirmation?: string;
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
    expect((await f.review()).status).toBe(409);
    expect(await (await f.request("/admin")).text()).toContain(blocker);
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
  expect((await f.review()).status).toBe(409);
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
    expect((await f.review()).status).toBe(409);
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

it("fails closed if StoreKit exists without its adapter and protects pending Apple purchases after review", async () => {
  const f = await setup();
  const ticket = await f.ticket();
  f.raw.exec(
    "CREATE TABLE apple_customers(customer TEXT PRIMARY KEY,token TEXT,pending_until INTEGER)",
  );
  expect((await f.review()).status).toBe(409);
  f.raw.exec(`DROP VIEW admin_provider_access;
   DROP VIEW hosted_accounts;
   CREATE VIEW hosted_accounts AS SELECT c.*,EXISTS(SELECT 1 FROM account_admins WHERE customer=c.id) AS is_admin,NULL AS free_plan,
   NULL AS trial_plan,0 AS trial_until,NULL AS apple_plan,0 AS apple_until FROM customers c;`);
  f.raw.exec(readFileSync("apps/account/hosted/admin-storekit.sql", "utf8"));
  expect((await f.review()).status).toBe(200);
  f.raw.exec(
    "INSERT INTO apple_customers VALUES('target','test',unixepoch()+900)",
  );
  expect((await f.post(ticket)).status).toBe(409);
  expect((await f.review()).status).toBe(409);
  expect(f.raw.prepare("SELECT * FROM suite_closures").all()).toHaveLength(0);
  expect(f.identity).not.toHaveBeenCalled();
});
