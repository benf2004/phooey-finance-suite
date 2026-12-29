import { expect, it } from "vitest";
import { issueSession } from "../apps/account/src/control";
import { retryClosures } from "../apps/account/src/closure";
import account from "../apps/account/src/worker";
import type { Env } from "../apps/budget/src/server/access";
import { handle, scheduled } from "../apps/budget/src/worker";
import { app, fixture, sqlite } from "./fixtures/hosted";

async function retainedHousehold(withEditor = false) {
  const { db, env } = fixture();
  const origin = "https://budget.example.test";
  const raw = db.raw;
  raw.exec(`
    INSERT INTO customers(id,email,subject) VALUES
      ('admin','admin@example.test','admin'),('guest','guest@example.test','guest');
    INSERT INTO account_admins(customer) VALUES('admin');
    UPDATE customers SET budget_trial_until=unixepoch()+3600 WHERE id='owner';
    INSERT INTO budget_households(id,owner,label,binding,state)
      VALUES('one','owner','Family & friends','BUDGET_DB_one','active');
    INSERT INTO budget_members VALUES('one','guest','Guest','viewer',NULL);
    INSERT INTO budget_grants(id,household,person,client,label,scopes,expires)
      VALUES('g','one','guest','test','test','[]',unixepoch()+3600);
  `);
  if (withEditor)
    raw.exec(
      "INSERT INTO budget_members VALUES('one','editor','Editor','editor',NULL)",
    );
  // Use the real handoff trigger. This membership is now the only thing
  // keeping the ledger alive after the administrator closes the owner's account.
  raw.exec(
    "INSERT INTO suite_closures(customer,admin_actor,admin_review,workspace) VALUES('owner','admin',1,'one')",
  );
  const home = sqlite("apps/budget/migrations");
  home.raw.exec(`INSERT INTO budget_identity VALUES(1,'one',1);
    INSERT INTO budget_records(collection,record_id,body) VALUES('accounts','shared','{}')`);
  const budget = {
    CONTROL: db,
    BUDGET_DB_one: home,
    BUDGET_ORIGIN: origin,
    BUDGET_SECRET: "s".repeat(32),
    JOBS: { sendBatch: async () => {} },
    FILES: { list: async () => ({ objects: [], truncated: false }) },
  } as unknown as Env;
  const budgetCookie = (await issueSession(env, "guest", origin)).split(";")[0];
  const guestCookie = (await issueSession(env, "guest", app)).split(";")[0];
  const leave = (payload?: object) =>
    handle(
      new Request(origin + "/api/households/one/leave", {
        method: payload ? "POST" : "GET",
        headers: {
          Origin: origin,
          Cookie: budgetCookie,
          "Content-Type": "application/json",
        },
        body: payload && JSON.stringify(payload),
      }),
      budget,
    );
  const pending: Promise<unknown>[] = [];
  const request = (
    path: string,
    fields?: Record<string, string>,
    cookie = guestCookie,
  ) =>
    account.fetch(
      new Request(app + "/cloud/" + path, {
        headers: { Cookie: cookie, Origin: app },
        method: fields ? "POST" : "GET",
        body: fields && new URLSearchParams(fields),
      }),
      env,
      {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      } as unknown as ExecutionContext,
    );
  const state = () =>
    raw.prepare("SELECT state FROM budget_households WHERE id='one'").get()
      ?.state;
  const editorLeaves = () =>
    raw.exec("DELETE FROM budget_members WHERE person='editor'");
  return {
    env,
    db,
    raw,
    budget,
    home,
    leave,
    request,
    pending,
    state,
    editorLeaves,
  };
}

it("requires the last viewer to confirm the affected household and preserves grants on a stale leave", async () => {
  const f = await retainedHousehold(true);
  expect(await (await f.leave()).json()).toEqual({ retire: false });
  f.editorLeaves();
  expect((await f.leave({})).status).toBe(409);
  expect((await f.leave({ retire: "other" })).status).toBe(400);
  expect(f.state()).toBe("active");
  expect(f.raw.prepare("SELECT id FROM budget_grants").all()).toEqual([
    { id: "g" },
  ]);
  expect(await (await f.leave()).json()).toEqual({ retire: true });
  expect((await f.leave({ retire: "one" })).status).toBe(200);
  expect(f.state()).toBe("deleting");
  expect(f.raw.prepare("SELECT id FROM budget_grants").all()).toHaveLength(0);
});

it("allows a normal departure while another member keeps the shared ledger", async () => {
  const f = await retainedHousehold(true);
  expect((await f.leave({})).status).toBe(200);
  expect(f.state()).toBe("active");
  expect(f.raw.prepare("SELECT person FROM budget_members").all()).toEqual([
    { person: "editor" },
  ]);
});

const confirmation = "CLOSE MY ACCOUNT";
const ticket = (html: string) =>
  html.match(/name="ticket" value="([^"]+)"/)![1];

it("reviews last-member erasure in web and native account closure and rejects older clients without consent", async () => {
  const f = await retainedHousehold();
  const html = await (await f.request("closure")).text();
  expect(html).toContain("Family &amp; friends");
  expect(html).toContain('name="retire"');
  expect(html).not.toContain("Only your membership");
  expect(
    (await f.request("closure", { ticket: ticket(html), confirmation })).status,
  ).toBe(400);
  const native = (await (await f.request("native/closure")).json()) as {
    ticket: string;
  };
  expect(native).toMatchObject({ retiring: ["Family & friends"], others: 0 });
  expect(
    (await f.request("native/closure", { ticket: native.ticket, confirmation }))
      .status,
  ).toBe(400);
  expect(f.state()).toBe("active");
  expect(
    (
      await f.request("native/closure", {
        ticket: native.ticket,
        confirmation,
        retire: "yes",
      })
    ).status,
  ).toBe(200);
  await Promise.all(f.pending);
  expect(f.state()).toBe("deleting");
});

it("invalidates a closure review when an ordinary exit would now erase the ledger", async () => {
  const f = await retainedHousehold(true);
  const html = await (await f.request("closure")).text();
  expect(html).not.toContain('name="retire"');
  f.editorLeaves();
  const result = await f.request("closure", {
    ticket: ticket(html),
    confirmation,
    retire: "yes",
  });
  expect(result.status).toBe(409);
  expect(f.state()).toBe("active");
});

it("rechecks the last-member set in the same statement that starts closure", async () => {
  const f = await retainedHousehold(true);
  const html = await (await f.request("closure")).text();
  expect(html).toContain("Only your membership");
  const prepare = f.db.prepare;
  f.db.prepare = (query) => {
    // Race a second member leaving after the server verifies the review.
    if (query.includes("INSERT INTO suite_closures")) f.editorLeaves();
    return prepare(query);
  };
  expect(
    (await f.request("closure", { ticket: ticket(html), confirmation })).status,
  ).toBe(409);
  expect(f.state()).toBe("active");
  expect(f.raw.prepare("SELECT person FROM budget_members").all()).toEqual([
    { person: "guest" },
  ]);
});

it("keeps the self-service receipt pending until the last shared ledger is erased", async () => {
  const f = await retainedHousehold();
  const html = await (await f.request("closure")).text();
  const result = await f.request("closure", {
    ticket: ticket(html),
    confirmation,
    retire: "yes",
  });
  expect(result.status).toBe(303);
  const receipt = result.headers.get("set-cookie")!.split(";")[0];
  await Promise.all(f.pending);
  const status = () => f.request("closure/status", undefined, receipt);
  expect(f.state()).toBe("deleting");
  expect(
    f.raw
      .prepare("SELECT retiring FROM budget_custody WHERE household='one'")
      .get(),
  ).toEqual({ retiring: "guest" });
  await retryClosures(f.env);
  expect((await status()).status).toBe(202);
  await scheduled(f.budget);
  expect(f.state()).toBe("retired");
  expect(f.home.raw.prepare("SELECT * FROM budget_records").all()).toHaveLength(
    0,
  );
  await retryClosures(f.env);
  expect((await status()).status).toBe(200);
});
