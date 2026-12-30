import { it, expect, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sqlite, app, market } from "./fixtures/hosted";
import {
  reserve,
  issueSession,
  type HostedEnv,
} from "../apps/account/src/control";
import { headroom, claimShards } from "../apps/account/src/shards";
import { grantTrial } from "../apps/account/src/admin-trials";
import {
  provision,
  token,
  growth,
  type Query,
  type Inventory,
} from "../scripts/shard-provision.mts";
import { openCell, workspaceFiles } from "../packages/shards/storage";
import { type Product } from "../packages/shards/namespace";
import { session, type Env } from "../apps/budget/src/server/access";
import { verify } from "../apps/budget/src/server/storage";
import { businessStorage } from "../apps/account/src/shard-business";
import { billingInvoicer } from "../apps/account/src/billing-history";
import portal from "../apps/account/src/worker";
import finance, { type FinanceGroup } from "../apps/account/src/finance-group";
import invoice from "../apps/account/src/invoice-group";
import { type Group } from "../apps/account/src/product-routing";
import { bucketMarker } from "../apps/finance/src/server/file-identity";
import { hash } from "../apps/finance/src/server/util";

const ctx = { waitUntil() {} } as unknown as ExecutionContext;
const query =
  (db: DatabaseSync): Query =>
  async (sql, params) => {
    if (!params && sql.startsWith("CREATE ")) {
      db.exec(sql);
      return [];
    }
    return db.prepare(sql).all(...(params ?? []));
  };
const d1 = () => sqlite("tests/fixtures"); // empty migration directory
async function setup(
  capacity = 2,
  products: Product[] = ["finance", "invoicer", "budget"],
) {
  const control = sqlite("apps/account/hosted/migrations");
  const { raw } = control;
  for (const name of ["alice", "bob", "cara", "admin"])
    raw
      .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
      .run(name, name, name + "@example.test");
  raw.exec("INSERT INTO account_admins VALUES('admin')");
  const shared = {
    CONTROL: control as unknown as D1Database,
    SHARDED: "true",
    PRODUCT_MODE: "shared",
    MEMBERS: {},
    APP_ORIGIN: app,
    PORTAL_ORIGIN: market,
    INVOICER_ORIGIN: "https://invoice.example.test",
    CANONICAL_APP: "true",
    PRODUCT_ROUTES: true,
    LEDGER_WRAP_KEY: randomBytes(32).toString("base64"),
    INVOICE_WRAP_KEY: randomBytes(32).toString("base64"),
  };
  const shards: Record<string, ReturnType<typeof sqlite>> = {};
  for (const product of products) {
    const id = token(),
      db = d1();
    shards[product] = db;
    await provision(
      {
        control: query(raw),
        create: async () => query(db.raw),
        bindAndVerify: async () => {
          Object.assign(shared, { ["SHARD_" + id]: db });
        },
      },
      { id, product, capacity },
      product === "finance" ? shared.LEDGER_WRAP_KEY : shared.INVOICE_WRAP_KEY,
    );
  }
  const env = shared as unknown as HostedEnv;
  const inv = {
    ...shared,
    PRODUCT_TARGET: "phooey-group-invoicer-shards",
  } as unknown as Group;
  const group = {
    ...shared,
    PRODUCT_TARGET: "phooey-group-finance-shards",
    SHARED_FILES: {
      get: async (k: string) =>
        k === bucketMarker
          ? { size: 24, text: async () => "phooey-shared-finance-v1" }
          : null,
    },
    SHARED_JOBS: { send: vi.fn() },
    INVOICER: { fetch: (r: Request) => invoice.fetch(r, inv, ctx) },
  } as unknown as FinanceGroup;
  env.FINANCE_GROUP_shards = {
    fetch: (r: Request) => finance.fetch(r, group, ctx),
  } as unknown as Fetcher;
  return { env, raw, group, inv, shards };
}
it("holds all requested products atomically, isolates signup capacity, reclaims only unowned cells", async () => {
  const { env, raw } = await setup(1);
  const hold = (name: string, plan: "budget" | "finance" | "bundle") =>
    reserve(env, name, { plan, checkout: true });
  const first = await hold("alice", "budget");
  expect((await hold("alice", "budget")).id).toBe(first.id);
  await expect(hold("bob", "bundle")).rejects.toThrow(/paused/);
  expect(await headroom(env.CONTROL)).toEqual({
    budget: 0,
    finance: 1,
    bundle: 0,
  });
  expect(raw.prepare("SELECT count(*) n FROM workspaces").get()?.n).toBe(1);
  await hold("bob", "finance");
  raw.exec("DELETE FROM checkout_holds WHERE customer='alice'");
  expect(await headroom(env.CONTROL)).toEqual({
    budget: 1,
    finance: 0,
    bundle: 0,
  });
  const second = await hold("cara", "budget");
  expect(second.id).not.toBe(first.id);
  raw.exec(
    "UPDATE customers SET paid_until=unixepoch()+900 WHERE id IN ('cara','bob')",
  );
  expect(await headroom(env.CONTROL)).toEqual({
    budget: 0,
    finance: 0,
    bundle: 0,
  });
  expect(() => raw.exec("UPDATE shard_cells SET workspace=NULL")).toThrow(
    /reassign/,
  );
  expect(
    raw
      .prepare("SELECT count(*) n FROM product_schedule WHERE workspace=?")
      .get(second.id)?.n,
  ).toBe(0);
  await expect(claimShards(env, "cara", "bundle", false)).rejects.toThrow(
    /paused/,
  );
  expect(raw.prepare("pragma foreign_key_check").all()).toEqual([]);
});
it("allows just one last-slot claim and accepts a verified upgrade without moving the owner", async () => {
  const { env, raw } = await setup(1);
  const results = await Promise.allSettled(
    ["bob", "alice"].map((c) => claimShards(env, c, "budget", false)),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const first = raw.prepare("SELECT * FROM workspaces").get()!;
  expect(
    (await claimShards(env, String(first.owner), "bundle", false)).id,
  ).toBe(first.id);
  expect(
    raw
      .prepare("SELECT count(*) n FROM product_routes WHERE state='shared'")
      .get()?.n,
  ).toBe(2);
});
it("keeps Budget activation, deletes and admin grants independent of business storage", async () => {
  const { env, raw } = await setup(2, ["budget"]);
  env.BUDGET_ORIGIN = "https://budget.example.test";
  const admin = await env.CONTROL.prepare(
    "SELECT * FROM hosted_accounts WHERE id='admin'",
  ).first<import("../apps/account/src/control").Customer>();
  const a = env as unknown as Env;
  for (const id of ["alice", "bob"]) {
    await grantTrial(env, admin!, id + "@example.test", "budget", 30);
    const s = await session(a, { id, email: id + "@example.test", name: id });
    expect(s.households.length).toBe(1);
  }
  const [aId, bId] = ["alice", "bob"].map((id) =>
    String(raw.prepare("SELECT id FROM workspaces WHERE owner=?").get(id)!.id),
  );
  const [x, y] = await Promise.all(
    [aId, bId].map(
      async (id) => (await openCell(a, env.CONTROL, "budget", id)).db,
    ),
  );
  for (const [db, v] of [
    [x, "a"],
    [y, "b"],
  ] as const)
    await db
      .prepare("INSERT INTO budget_settings VALUES(1,1,?)")
      .bind(JSON.stringify({ v }))
      .run();
  await verify(x, aId);
  await expect(verify(x, bId)).rejects.toThrow();
  await x.batch([x.prepare("DELETE FROM budget_settings")]);
  expect(
    await y.prepare("SELECT body FROM budget_settings").first("body"),
  ).toBe('{"v":"b"}');
  expect(() => x.batch([y.prepare("DELETE FROM budget_settings")])).toThrow();
  expect(() => x.prepare("SELECT * FROM sqlite_schema")).toThrow();
  expect(() =>
    x.prepare('SELECT * FROM "PX_aaaaaaaaaaaaaaaa_budget_settings"'),
  ).toThrow();
  expect(() => x.prepare("SELECT 1; DELETE FROM budget_settings")).toThrow();
});
it("isolates real gateway and invoice requests, default IDs, FTS and table resets on one shard", async () => {
  const { env, group, inv, raw, shards } = await setup();
  const get = async (id: string, invoice = false) => {
    const origin = invoice ? env.INVOICER_ORIGIN! : app;
    const cookie = (await issueSession(env, id, origin)).split(";")[0];
    const res = await portal.fetch(
      new Request(origin + (invoice ? "/api/v1/businesses" : "/api/accounts"), {
        headers: { Cookie: cookie, "X-Phooey-Workspace": "forged" },
      }),
      env,
      ctx,
    );
    const value = await res.text();
    expect(res.status, value).toBe(200);
    expect(value).toContain(id + "-only");
    expect(value).not.toContain((id === "alice" ? "bob" : "alice") + "-only");
  };
  const ledgers: D1Database[] = [];
  for (const id of ["alice", "bob"]) {
    const w = await claimShards(env, id, "bundle", false);
    raw
      .prepare("UPDATE customers SET paid_until=unixepoch()+5000 WHERE id=?")
      .run(id);
    const { db, key } = await businessStorage(group, w.id, "finance");
    ledgers.push(db);
    expect(await hash(key)).toBe(
      raw
        .prepare(
          "SELECT fingerprint FROM product_routes WHERE workspace=? AND product='finance'",
        )
        .get(w.id)?.fingerprint,
    );
    const b = await businessStorage(inv, w.id, "invoicer");
    await b.db
      .prepare("UPDATE businesses SET name=? WHERE id='default'")
      .bind(id + "-only")
      .run();
    await db
      .prepare("INSERT INTO accounts(id,name) VALUES('same',?)")
      .bind(id + "-only")
      .run();
    await db
      .prepare(
        "INSERT INTO transactions(id,account_id,amount,description,posted,type) VALUES('t','same',20,?,'2026-12-21','income')",
      )
      .bind(id)
      .run();
  }
  for (const id of ["alice", "bob"]) {
    await get(id);
    await get(id, true);
  }
  expect(
    await ledgers[0]
      .prepare(
        "SELECT count(*) n FROM transaction_search WHERE transaction_search MATCH ?",
      )
      .bind("bob")
      .first("n"),
  ).toBe(0);
  expect(
    await ledgers[1]
      .prepare(
        "SELECT count(*) n FROM transaction_search WHERE transaction_search MATCH ?",
      )
      .bind("bob")
      .first("n"),
  ).toBe(1);
  await ledgers[0].prepare("DELETE FROM transactions").run();
  expect(
    await ledgers[1].prepare("SELECT count(*) n FROM transactions").first("n"),
  ).toBe(1);
  shards.finance.raw.exec("UPDATE shard_identity SET product='budget'");
  await expect(
    businessStorage(
      group,
      String(raw.prepare("SELECT id FROM workspaces LIMIT 1").get()?.id),
      "finance",
    ),
  ).rejects.toThrow(/Wrong product/);
});
it("routes a billing key to its selling business and replays the same paid invoice on a shared shard", async () => {
  const { env, inv, raw } = await setup(2, ["finance", "invoicer"]);
  const seller = await claimShards(env, "alice", "finance", false);
  const buyer = await claimShards(env, "bob", "finance", false);
  raw.exec(
    "UPDATE customers SET paid_until=unixepoch()+5000 WHERE id IN ('alice','bob')",
  );
  inv.ASSETS = {
    fetch: async (req: Request) =>
      new Response(
        readFileSync("apps/invoicer/public" + new URL(req.url).pathname),
      ),
  } as unknown as Fetcher;
  const origin = env.INVOICER_ORIGIN!;
  const cookie = (await issueSession(env, "alice", origin)).split(";")[0];
  const create = async (path: string, data: object, business = "default") => {
    const res = await portal.fetch(
      new Request(origin + "/api/v1/" + path, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
          "X-Business-Id": business,
        },
        body: JSON.stringify(data),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(201);
    return res.json() as Promise<Record<string, string>>;
  };
  const business = await create("businesses", { name: "Sample seller" });
  const { key } = await create(
    "keys",
    { name: "Billing", scope: "write" },
    business.id,
  );
  env.BILLING_INVOICER_KEY = key;
  const operation = {
    reference: "ch_sample",
    body: JSON.stringify({
      status: "issued",
      numbering: "monthly",
      date: "2026-12-31",
      billTo: { name: "Sample buyer" },
      items: [{ description: "Finance", quantity: "1", rate: "15" }],
      amountPaid: "15.00",
    }),
  };
  const result = await billingInvoicer(env, operation);
  expect(result.status).toBe(201);
  const saved = (await result.json()) as { id: string };
  expect(saved).toMatchObject({
    number: "2026-12-01",
    status: "paid",
    document: { business: { name: "Sample seller" } },
  });
  const replay = await billingInvoicer(env, operation);
  expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
  expect(await replay.json()).toEqual(saved);
  const receipt = await billingInvoicer(env, {
    invoice: saved.id,
    kind: "receipt",
  });
  expect(receipt.headers.get("Content-Disposition")).toContain(
    "receipt-2026-12-01.pdf",
  );
  const bytes = Buffer.from(await receipt.arrayBuffer());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  const merchant = await businessStorage(inv, seller.id, "invoicer");
  const customer = await businessStorage(inv, buyer.id, "invoicer");
  const rows = (db: D1Database) =>
    db.prepare("SELECT business_id,number FROM invoices").all();
  expect((await rows(merchant.db)).results).toEqual([
    { business_id: business.id, number: "2026-12-01" },
  ]);
  expect((await rows(customer.db)).results).toEqual([]);
});
it("confines shared bucket writes, lists and deletes to a single workspace", async () => {
  const objects = new Map<string, string>();
  const bucket = {
    put: async (k: string, v: string) => objects.set(k, v),
    delete: async (k: string) => objects.delete(k),
    list: async ({ prefix }: { prefix: string }) => ({
      objects: Array.from(objects.keys())
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key })),
    }),
  } as unknown as R2Bucket;
  const a = workspaceFiles(bucket, "alice"),
    b = workspaceFiles(bucket, "bob");
  await a.put("attachments/same", "a");
  await b.put("attachments/same", "b");
  expect((await a.list()).objects).toHaveLength(1);
  await a.delete("attachments/same");
  expect([...objects.values()]).toEqual(["b"]);
});
it("bounds creation and keeps unfinished capacity unavailable", async () => {
  expect(
    growth(
      { product: "budget", available: 50, assigned: 4900, provisioned: 4950 },
      250,
    ),
  ).toBe(50);
  const { env, raw } = await setup(1, []);
  const host = {
    control: query(raw),
    create: async () => query(new DatabaseSync(":memory:")),
    bindAndVerify: async () => {
      throw Error("probe failed");
    },
  };
  const s: Inventory = { product: "budget", capacity: 1, id: token() };
  await expect(provision(host, s)).rejects.toThrow(/probe failed/);
  expect((await headroom(env.CONTROL)).budget).toBe(0);
  await expect(provision(host, { ...s, id: token() })).rejects.toThrow(
    /UNIQUE/,
  );
});

import { checkout, refreshCheckout } from "../apps/account/src/billing";
import { handle } from "../apps/budget/src/worker";
import { annualPrices, type Plan } from "../apps/account/src/pricing";
import type { Customer } from "../apps/account/src/control";
const surge = process.env.PHOOEY_SHARD_LOAD === "1";
for (const mode of ["budget", "mixed"]) {
  it(
    "opens each selected product after " +
      mode +
      " trial checkout, retries and refill",
    async () => {
      const n = surge ? 1000 : 6,
        size = surge ? 250 : 2,
        spare = size * 2;
      const products: Product[] =
        mode === "budget" ? ["budget"] : ["budget", "finance", "invoicer"];
      const { env, raw, group, inv } = await setup(1, []);
      const house = env as unknown as Env;
      Object.assign(env, {
        STOREKIT_ENVIRONMENT: "Sandbox",
        BUDGET_ORIGIN: "https://budget.example.test",
        BUDGET_SECRET: "x".repeat(48),
        FILES: {},
        JOBS: {},
        BUDGET: { fetch: (r: Request) => handle(r, house) },
        STRIPE_PRICE: "bundle",
        STRIPE_FINANCE_PRICE: "finance",
        STRIPE_BUDGET_PRICE: "budget",
        STRIPE_SECRET: "synthetic",
      });
      const databases: DatabaseSync[] = [];
      async function refill() {
        for (const product of products) {
          const room = raw
            .prepare("SELECT available FROM shard_headroom WHERE product=?")
            .get(product)!;
          if (Number(room.available) >= spare) continue;
          const id = token(),
            db = d1();
          databases.push(db.raw);
          await provision(
            {
              control: query(raw),
              create: async () => query(db.raw),
              bindAndVerify: async () => {
                for (const service of [env, group, inv])
                  Object.assign(service, { ["SHARD_" + id]: db });
              },
            },
            { id, product, capacity: size },
            product === "finance"
              ? group.LEDGER_WRAP_KEY
              : inv.INVOICE_WRAP_KEY,
          );
        }
      }
      const trials = new Map<string, Plan>();
      const price = (id: Plan) => ({
        id,
        active: true,
        currency: "usd",
        unit_amount: annualPrices[id] * 100,
        recurring: { interval: "year", interval_count: 1 },
      });
      const mock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input, init) => {
          const path = new URL(String(input)).pathname;
          const form = new URLSearchParams(String(init?.body));
          const id = path.split("/").pop()!;
          if (path.startsWith("/v1/prices/"))
            return Response.json(price(id as Plan));
          if (path === "/v1/customers")
            return Response.json({ id: form.get("metadata[phooey_customer]") });
          if (path === "/v1/checkout/sessions") {
            const user = form.get("customer")!;
            expect(form.get("subscription_data[trial_period_days]")).toBeNull();
            expect(trials.has(user)).toBe(false);
            trials.set(user, form.get("metadata[plan]") as Plan);
            return Response.json({
              id: user,
              url: "https://checkout.example.test/" + user,
            });
          }
          if (path.startsWith("/v1/checkout/sessions/"))
            return Response.json({
              status: "complete",
              customer: id,
              subscription: id,
            });
          if (path.startsWith("/v1/subscriptions/"))
            return Response.json({
              id,
              customer: id,
              status: "trialing",
              trial_end: Math.floor(Date.now() / 1000) + 86400,
              items: { data: [{ quantity: 1, price: price(trials.get(id)!) }] },
            });
          throw Error("Unexpected provider request");
        });
      try {
        await refill();
        await refill();
        const start = Date.now();
        for (let i = 0; i < n; i++) {
          if (i % size === 0) await refill();
          const id = "user" + i,
            email = id + "@example.test",
            plan: Plan =
              mode === "budget"
                ? "budget"
                : (["finance", "bundle", "budget"] as const)[i % 3];
          raw
            .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
            .run(id, id, email);
          const current = async () =>
            (await env.CONTROL.prepare(
              "SELECT * FROM hosted_accounts WHERE id=?",
            )
              .bind(id)
              .first<Customer>())!;
          await checkout(env, await current(), plan);
          const pending = await current();
          await refreshCheckout(env, pending);
          if (i % 10 === 0) await refreshCheckout(env, pending);
          expect((await current()).plan).toBe(plan);
          const result = await session(house, { id, email, name: id });
          expect(result.households.length).toBe(plan === "finance" ? 0 : 1);
          if (plan !== "finance") {
            const Cookie = (
              await issueSession(env, id, env.BUDGET_ORIGIN!)
            ).split(";")[0];
            const opened = await handle(
              new Request(
                env.BUDGET_ORIGIN +
                  "/api/households/" +
                  result.households[0].id +
                  "/data",
                { headers: { Cookie } },
              ),
              house,
            );
            expect(opened.status, await opened.text()).toBe(200);
          }
          if (plan !== "budget") {
            for (const [origin, path] of [
              [app, "/api/accounts"],
              [env.INVOICER_ORIGIN!, "/api/v1/businesses"],
            ]) {
              const Cookie = (await issueSession(env, id, origin)).split(
                ";",
              )[0];
              const res = await portal.fetch(
                new Request(origin + path, { headers: { Cookie } }),
                env,
                ctx,
              );
              expect(res.status, await res.text()).toBe(200);
            }
          }
        }
        await refill();
        expect(trials.size).toBe(n);
        expect(
          raw.prepare("SELECT count(*) n FROM checkout_holds").get()?.n,
        ).toBe(0);
        expect(
          raw.prepare("SELECT count(DISTINCT owner) n FROM workspaces").get()
            ?.n,
        ).toBe(n);
        for (const product of products)
          expect(
            raw
              .prepare("SELECT available FROM shard_headroom WHERE product=?")
              .get(product)?.available,
          ).toBeGreaterThanOrEqual(spare);
        if (surge)
          console.log(
            mode,
            n,
            "synthetic trials including refill",
            Date.now() - start,
            "ms",
          );
      } finally {
        mock.mockRestore();
        for (const db of databases) db.close();
        raw.close();
      }
    },
    600000,
  );
}

it("checks web and mobile household access again after viewer removal and during maintenance", async () => {
  const { env, raw } = await setup(2, ["budget"]);
  const origin = "https://budget.example.test";
  Object.assign(env, {
    BUDGET_ORIGIN: origin,
    BUDGET_SECRET: "x".repeat(48),
    FILES: {},
    JOBS: {},
  });
  const budget = env as unknown as Env;
  const slot = await claimShards(env, "alice", "budget", false);
  raw.exec(
    "UPDATE customers SET plan='budget',paid_until=unixepoch()+900 WHERE id='alice'",
  );
  await session(budget, { id: "alice", name: "Alice" });
  const cookie = (await issueSession(env, "bob", origin)).split(";")[0];
  raw
    .prepare(
      "INSERT INTO sessions VALUES('budget-ios:bob','bob',?,unixepoch()+900)",
    )
    .run(origin);
  raw
    .prepare(
      "INSERT INTO budget_mobile_access VALUES('budget-ios:bob',?,unixepoch()+900)",
    )
    .run(await hash("mobile"));
  const mobile = "__Host-phooey_session=mobile";
  const visit = (Cookie: string, edit = false) =>
    handle(
      new Request(
        origin + "/api/households/" + slot.id + (edit ? "/reset" : "/data"),
        { method: edit ? "POST" : "GET", headers: { Origin: origin, Cookie } },
      ),
      budget,
    );
  expect((await visit(cookie)).status).toBe(404);
  raw
    .prepare("INSERT INTO budget_members VALUES(?,'bob','Bob','viewer',NULL)")
    .run(slot.id);
  expect((await visit(cookie)).status).toBe(200);
  expect((await visit(mobile)).status).toBe(200);
  expect((await visit(mobile, true)).status).toBe(403);
  raw.exec("DELETE FROM budget_members WHERE person='bob'");
  expect((await visit(mobile)).status).toBe(404);
  expect((await visit(cookie)).status).toBe(404);
  env.PHOOEY_MAINTENANCE = "true";
  expect((await visit(cookie)).status).toBe(503);
  expect(
    (await portal.fetch(new Request(market + "/cloud/signup"), env, ctx))
      .status,
  ).toBe(503);
});
it("admission follows product headroom and keeps a held place during checkout", async () => {
  const { canPlace } = await import("../apps/account/src/shards");
  const { env, raw } = await setup(1);
  await claimShards(env, "alice", "budget", true);
  expect(await canPlace(env, "alice", "budget")).toBe(true);
  expect(await canPlace(env, "bob", "budget")).toBe(false);
  expect(await canPlace(env, "bob", "finance")).toBe(true);
  expect(await canPlace(env, "bob", "bundle")).toBe(false);
  raw.exec("DELETE FROM checkout_holds");
  expect(await canPlace(env, "bob", "bundle")).toBe(true);
  const files = workspaceFiles({} as R2Bucket, "alice", [
    "sync",
    "imports",
    "exports",
    "backups",
  ]);
  expect(() => files.get("sync/bob/jobs")).toThrow(/household/);
  expect(() => files.delete(["imports/alice/job", "backups/bob/job"])).toThrow(
    /household/,
  );
});

it("clears only the authenticated household including staged files on a shared shard", async () => {
  const { env, raw } = await setup(2, ["budget"]);
  const origin = "https://budget.example.test";
  const objects = new Set<string>();
  Object.assign(env, {
    BUDGET_ORIGIN: origin,
    BUDGET_SECRET: "x".repeat(48),
    JOBS: {},
    FILES: {
      list: async ({ prefix }: { prefix: string }) => ({
        objects: [...objects]
          .filter((k) => k.startsWith(prefix))
          .map((key) => ({ key })),
      }),
      delete: async (keys: string[]) => keys.forEach((k) => objects.delete(k)),
    },
  });
  const house = env as unknown as Env;
  const ids: string[] = [];
  for (const id of ["alice", "bob"]) {
    const slot = await claimShards(env, id, "budget", false);
    ids.push(slot.id);
    raw
      .prepare(
        "UPDATE customers SET plan='budget',paid_until=unixepoch()+900 WHERE id=?",
      )
      .run(id);
    await session(house, { id, name: id });
    objects.add("imports/" + slot.id + "/sample.csv");
  }
  const Cookie = (await issueSession(env, "alice", origin)).split(";")[0];
  const url = origin + "/api/households/";
  const data = await handle(
    new Request(url + ids[0] + "/data", { headers: { Cookie } }),
    house,
  );
  const { settings, revision } = await data.json<{
    settings: { name: string };
    revision: number;
  }>();
  const clear = async (id: string) =>
    handle(
      new Request(url + id + "/clear", {
        method: "POST",
        headers: { Cookie, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ name: settings.name, revision }),
      }),
      house,
    );
  expect((await clear(ids[1])).status).toBe(404);
  const ok = await clear(ids[0]);
  expect(ok.status, await ok.text()).toBe(200);
  expect([...objects]).toEqual(["imports/" + ids[1] + "/sample.csv"]);
  const other = await openCell(house, env.CONTROL, "budget", ids[1]);
  expect(
    await other.db.prepare("SELECT revision FROM budget_settings").first(),
  ).toBeNull();
});
