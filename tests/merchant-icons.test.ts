import {
  savedIconStatus,
  refreshIcons,
} from "../packages/merchant-icons/refresh";
import { setOverride } from "../packages/merchant-icons/override";
import { dispatchHistory } from "../packages/merchant-icons/history";
import { readFileSync } from "node:fs";
import {
  budgetIconRescan,
  merchantUpgrade,
} from "../scripts/merchant-shard-upgrade.mts";
import { template } from "../scripts/shard-schema.mts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";
import { issueSession } from "../apps/account/src/control";
import {
  candidate,
  initialize,
  review,
  submission,
  work,
  serve,
  matches,
  type MerchantBindings,
} from "../packages/merchant-icons/catalog";
import {
  discover,
  normalize,
  favicon,
  publicDomain,
} from "../packages/merchant-icons/source";
import {
  scanFinance,
  financeIcons,
} from "../apps/finance/src/server/merchant-icons";
import {
  budgetIcons,
  hasBudgetDomain,
  scanBudget,
} from "../apps/budget/src/server/merchant-icons";
import type { AppEnv } from "../apps/finance/src/server/auth";
import type { Env } from "../apps/budget/src/server/access";

const pixel = new Uint8Array(16 * 16 * 4);
pixel.fill(255, 0, 256);
const webp = new TextEncoder().encode("RIFF0000WEBP");
function codec(size = 128, sample = pixel) {
  return {
    info: async () => ({ width: size, height: size }),
    input: () => ({
      transform: () => ({
        output: async ({ format }: { format: string }) => ({
          response: () => new Response(format === "rgba" ? sample : webp),
        }),
      }),
    }),
  } as unknown as ImagesBinding;
}
let db: ReturnType<typeof sqlite>, env: MerchantBindings, d1: D1Database;
const network =
  vi.fn<(url: URL, init?: RequestInit) => Response | Promise<Response>>();
const send = vi.fn();
const name = "Brightwater Coffee",
  domain = "brightwatercoffee.com";
const result = () => Response.json({ data: [{ name, domain }] });
const logo = () =>
  new Response(webp, { headers: { "Content-Type": "image/png" } });
const missing = () => new Response(null, { status: 404 });
beforeEach(async () => {
  db = sqlite("packages/merchant-icons");
  d1 = db as unknown as D1Database;
  env = {
    MERCHANT_DB: d1,
    MERCHANT_ICONS: {
      put: vi.fn(),
      get: async () => ({
        size: webp.length,
        body: webp,
        arrayBuffer: () => webp.buffer,
      }),
      delete: vi.fn(),
    } as unknown as R2Bucket,
    IMAGES: codec(),
  };
  vi.stubGlobal("fetch", network.mockReset());
  send.mockReset();
  await initialize(d1);
  expect(
    db.raw.prepare("SELECT count(*) n FROM merchant_images").get()?.n,
  ).toBe(308);
  db.raw.exec("UPDATE merchant_images SET due=NULL");
});
afterEach(() => {
  vi.unstubAllGlobals();
  db.raw.close();
});

it("filters personal, sensitive and ambiguous descriptions before submission", () => {
  for (const raw of [
    "Jane Smith",
    "TRANSFER Jane’s Cafe",
    "Venmo Jo Market",
    "Health Clinic LLC",
    "Brave Therapy Inc",
    "First Bank LLC",
    "Dana @ Cafe",
    "First 1234 Market",
    "Dr Smith LLC",
    "123-456-7890",
    "shelter donations inc",
    "Farm Medical Supply",
    "ACME",
    "Starbucks",
  ])
    expect(candidate(raw), raw).toBeNull();
  expect(candidate("SQ *BRIGHTWATER COFFEE #1234")).toBe("BRIGHTWATER COFFEE");
});
it("resumes history, captures edits behind the cursor and deduplicates across both products", async () => {
  const f = sqlite("apps/finance/migrations"),
    b = sqlite("apps/budget/migrations");
  const finance = { ...env, DB: f, JOBS: { send } } as unknown as AppEnv;
  const budget = { ...env, DB: b, JOBS: { send } } as unknown as Env;
  f.raw.exec(
    "INSERT INTO accounts(id,name,currency) VALUES('bank','Current','USD')",
  );
  const entry = f.raw.prepare(
    "INSERT INTO transactions(id,account_id,posted,amount,type,description) VALUES(?,'bank','2020-01-01',-1500,?,?)",
  );
  for (let i = 0; i < 201; i++)
    entry.run(
      String(i).padStart(4, "0"),
      "expense",
      i === 200 ? "Rare Bakery" : i === 0 ? name : "Jane Smith",
    );
  entry.run("skip", "transfer", "Private Market");
  f.raw.exec(
    "INSERT INTO jobs(id,kind,status) VALUES('test','import','running')",
  );
  await scanFinance(finance);
  expect(send).not.toHaveBeenCalled();
  expect(f.raw.prepare("SELECT * FROM merchant_scan").get()).toBeUndefined();
  f.raw.exec("DELETE FROM jobs");
  await scanFinance(finance);
  expect(send).toHaveBeenCalledTimes(1);
  expect(f.raw.prepare("SELECT cursor FROM merchant_scan").get()?.cursor).toBe(
    "0199",
  );
  f.raw.exec(
    "UPDATE transactions SET description='Hidden Valley Grocers' WHERE id='0001'",
  );
  await scanFinance(finance);
  expect(
    f.raw.prepare("SELECT cursor FROM merchant_scan").get()?.cursor,
  ).toBeNull();
  expect(f.raw.prepare("SELECT * FROM merchant_dirty").get()).toBeUndefined();
  b.raw.exec(
    "INSERT INTO budget_identity(singleton,household) VALUES(1,'local')",
  );
  const save = b.raw.prepare(
    "INSERT INTO budget_records(collection,record_id,body) VALUES(?,?,?)",
  );
  save.run(
    "transactions",
    "old",
    JSON.stringify({ payee: "SQ *Brightwater Coffee #1000", type: "expense" }),
  );
  save.run(
    "transactions",
    "skip",
    JSON.stringify({ payee: "Ignore Bakery", type: "transfer" }),
  );
  save.run(
    "payees",
    "one",
    JSON.stringify({ id: "one", name: "Another Market", aliases: [] }),
  );
  save.run(
    "payees",
    "two",
    JSON.stringify({
      id: "two",
      name: "Custom Cafe",
      aliases: ["Hidden Cafe"],
      logo: "https://example.org/private",
    }),
  );
  save.run(
    "transactions",
    "hidden",
    JSON.stringify({ payee: "Hidden Cafe", type: "expense" }),
  );
  b.raw
    .prepare(
      "INSERT OR REPLACE INTO budget_settings(singleton,revision,body) VALUES(1,1,?)",
    )
    .run(JSON.stringify({ ignoredPayees: ["Private Market"] }));
  for (const record of [
    { payee: "Private Market" },
    { payee: "My Bakery", payeeEdited: true },
    { payee: "Personal Bakery", ruleFields: { payee: true } },
  ])
    save.run(
      "transactions",
      record.payee,
      JSON.stringify({ type: "expense", ...record }),
    );
  await scanBudget(budget, budget.DB!, "local");
  b.raw.exec(
    "INSERT INTO budget_jobs(id,kind,actor,payload) VALUES('test','sync','test','{}')",
  );
  save.run(
    "transactions",
    "future",
    JSON.stringify({ payee: "Future Bistro", type: "expense" }),
  );
  await scanBudget(budget, budget.DB!, "local");
  expect(b.raw.prepare("SELECT entry FROM merchant_dirty").get()?.entry).toBe(
    "future",
  );
  b.raw.exec("DELETE FROM budget_jobs");
  await scanBudget(budget, budget.DB!, "local");
  const labels = db.raw
    .prepare("SELECT name FROM merchants WHERE state='search' ORDER BY name")
    .all()
    .map((r) => r.name);
  expect(labels).toEqual([
    "Another Market",
    name,
    "Custom Cafe",
    "Future Bistro",
    "Hidden Valley Grocers",
    "Rare Bakery",
  ]);
  expect(network).not.toHaveBeenCalled();
  b.raw.exec("UPDATE budget_generation SET active_ledger='replacement'");
  expect(b.raw.prepare("SELECT cursor FROM merchant_scan").get()?.cursor).toBe(
    "",
  );
  f.raw.close();
  b.raw.close();
});
it("rechecks previously skipped Budget payees without fetching or deleting old logo URLs", async () => {
  const b = sqlite("apps/budget/migrations");
  const budget = { ...env, DB: b, JOBS: { send } } as unknown as Env;
  const saved = JSON.stringify({
    id: "shop",
    name,
    aliases: ["Bank label"],
    logo: "https://legacy.example.org/private.png",
  });
  b.raw.exec(
    "INSERT INTO budget_identity(singleton,household) VALUES(1,'local')",
  );
  b.raw
    .prepare(
      "INSERT INTO budget_records(collection,record_id,body) VALUES('payees','shop',?)",
    )
    .run(saved);
  b.raw.exec("INSERT INTO merchant_scan VALUES(1,NULL,8)");
  b.raw.exec(
    readFileSync(
      "apps/budget/migrations/0010_payee_icon_discovery.sql",
      "utf8",
    ),
  );
  expect(
    b.raw.prepare("SELECT cursor,version FROM merchant_scan").get(),
  ).toEqual({ cursor: "", version: 9 });
  await scanBudget(budget, budget.DB!, "local");
  expect(
    db.raw.prepare("SELECT name FROM merchants WHERE state='search'").all(),
  ).toEqual([{ name }]);
  const { id } = db.raw
    .prepare("SELECT id FROM merchants WHERE name=?")
    .get(name)!;
  await review(d1, String(id), 1, "approve", domain);
  network.mockImplementationOnce(missing).mockImplementationOnce(logo);
  await work(env);
  const icons = await budgetIcons(budget, budget.DB!, [name, "Bank label"]);
  expect(icons[0]).toBeTruthy();
  expect(icons[1]).toBe(icons[0]);
  expect(
    network.mock.calls.map(([url]) => String(url)).join(" "),
  ).not.toContain("legacy.example.org");
  expect(
    b.raw
      .prepare("SELECT body FROM budget_records WHERE record_id='shop'")
      .get()?.body,
  ).toBe(saved);
  b.raw.close();
});

it("restarts only affected Budget shard cells and invalidates in-flight scans", () => {
  const cells = ["a".repeat(16), "b".repeat(16)];
  for (const cell of cells) {
    const ns = "px_" + cell + "_";
    for (const sql of template("budget").namespace(cell)) db.raw.exec(sql);
    db.raw
      .prepare(
        "INSERT INTO " +
          ns +
          "budget_records(collection,record_id,body) VALUES('payees','shop',?)",
      )
      .run(
        JSON.stringify(
          cell === cells[0]
            ? { logo: "https://legacy.example.org/icon.png" }
            : { domain },
        ),
      );
    db.raw.exec("INSERT INTO " + ns + "merchant_scan VALUES(1,'partial',2)");
  }
  db.raw.exec(budgetIconRescan(cells));
  const states = cells.map((cell) =>
    db.raw
      .prepare("SELECT cursor,version FROM px_" + cell + "_merchant_scan")
      .get(),
  );
  expect(states).toEqual([
    { cursor: "", version: 3 },
    { cursor: "partial", version: 2 },
  ]);
});

it("keeps Budget domains and aliases local and checks the active household before serving", async () => {
  const b = sqlite("apps/budget/migrations");
  const budget = { ...env, DB: b, JOBS: { send } } as unknown as Env;
  b.raw.exec(
    "INSERT INTO budget_identity(singleton,household) VALUES(1,'local')",
  );
  const save = b.raw.prepare(
    "INSERT INTO budget_records(collection,record_id,body) VALUES(?,?,?)",
  );
  save.run(
    "payees",
    "one",
    JSON.stringify({
      id: "one",
      name,
      domain,
      logo: "https://legacy.example.org/logo.png",
      aliases: ["Unlisted Cafe"],
      aliasModes: { "Unlisted Cafe": "contains" },
    }),
  );
  save.run(
    "transactions",
    "old",
    JSON.stringify({ payee: "POS Unlisted Cafe", type: "expense" }),
  );
  await scanBudget(budget, budget.DB!, "local");
  network.mockImplementationOnce(missing).mockImplementationOnce(logo);
  await work(env);
  expect(
    db.raw.prepare("SELECT name FROM merchants WHERE state='search'").all(),
  ).toEqual([]);
  const [id, alias] = await budgetIcons(budget, budget.DB!, [
    name,
    "POS Unlisted Cafe",
  ]);
  expect(id).toBeTruthy();
  expect(alias).toBe(id);
  const read = () =>
    serve(env, id!, false, (d) => hasBudgetDomain(budget.DB!, d));
  expect((await read()).status).toBe(200);
  b.raw.exec("UPDATE budget_generation SET active_ledger='replacement'");
  expect((await read()).status).toBe(404);
  b.raw.close();
});
it("keeps a saved Finance domain override private and authorizes the asset locally", async () => {
  const f = sqlite("apps/finance/migrations");
  const finance = { ...env, DB: f, JOBS: { send } } as unknown as AppEnv;
  f.raw
    .prepare("INSERT INTO settings(key,value) VALUES('finance-payees',?)")
    .run(
      JSON.stringify([
        {
          name,
          domain,
          revision: 1,
          id: crypto.randomUUID(),
          category_id: null,
          tags: [],
          aliases: ["Unlisted Store"],
        },
      ]),
    );
  await scanFinance(finance);
  network.mockImplementationOnce(missing).mockImplementationOnce(logo);
  await work(env);
  expect(
    db.raw.prepare("SELECT * FROM merchants WHERE name=?").get(name),
  ).toBeUndefined();
  const [id] = await financeIcons(finance, ["Unlisted Store"]);
  expect(id).toBeTruthy();
  expect((await serve(env, id!)).status).toBe(404);
  expect((await serve(env, id!, false, async (d) => d === domain)).status).toBe(
    200,
  );
  expect(
    network.mock.calls.map(([url]) => new URL(String(url)).hostname),
  ).toEqual([domain, domain]);
  f.raw.close();
});
it("publishes a single exact match, caches the favicon and serves the same ID to both clients", async () => {
  env.LOGO_DEV_SECRET_KEY = "synthetic";
  await submission(d1, [name, name]).run();
  network
    .mockImplementationOnce(result)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(logo);
  await work(env);
  await work(env);
  const [id, dup] = await matches(d1, [name, "SQ *BRIGHTWATER COFFEE #300"]);
  expect(id).toBeTruthy();
  expect(dup).toBe(id);
  expect(network).toHaveBeenCalledTimes(3);
  expect(network.mock.calls[1][1]?.headers).toBeUndefined();
  expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(1);
  expect((await serve(env, id!)).headers.get("content-type")).toBe(
    "image/webp",
  );
  expect((await serve(env, id!, true)).status).toBe(200);
  expect(await review(d1, "brightwatercoffee", 2, "refresh", domain)).toBe(
    true,
  );
  network.mockImplementation(missing);
  await work(env);
  expect(await matches(d1, [name])).toEqual([id]);
});
it("uses the authenticated download API only after favicon discovery fails", async () => {
  env.LOGO_DEV_SECRET_KEY = "synthetic";
  await submission(d1, [name]).run();
  network
    .mockImplementationOnce(result)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(missing)
    .mockImplementationOnce(() =>
      Response.json({ data: { url: "https://downloads.example.org/tmp" } }),
    )
    .mockImplementationOnce(logo);
  await work(env);
  expect(String(network.mock.calls[7][0])).toContain(
    "https://api.logo.dev/v2/brands/logo?domain=" + domain,
  );
  expect(network.mock.calls[7][1]?.headers).toEqual({
    Authorization: "Bearer synthetic",
  });
  expect(network.mock.calls[8][1]?.headers).toBeUndefined();
  expect(
    db.raw
      .prepare("SELECT source FROM merchant_images WHERE domain=?")
      .get(domain)?.source,
  ).toBe("Logo.dev");
});
it.each([202, 402, 429])(
  "defers Logo.dev on %i and continues free favicon work",
  async (status) => {
    env.LOGO_DEV_SECRET_KEY = "synthetic";
    await submission(d1, [name]).run();
    db.raw.exec(
      "UPDATE merchant_images SET due=0 WHERE domain=(SELECT domain FROM merchant_images LIMIT 1)",
    );
    network
      .mockImplementationOnce(() =>
        Response.json(
          { metadata: { pending: { retry_after_seconds: 600 } } },
          { status, headers: status === 429 ? { "Retry-After": "600" } : {} },
        ),
      )
      .mockImplementationOnce(missing)
      .mockImplementationOnce(logo);
    await work(env);
    const row = db.raw
      .prepare("SELECT state,due-unixepoch() delay FROM merchants WHERE name=?")
      .get(name);
    expect(row?.state).toBe("search");
    expect(Number(row?.delay)).toBeGreaterThan(590);
    expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(1);
    expect(
      !!db.raw.prepare("SELECT 1 FROM merchant_meta WHERE k='resume'").get(),
    ).toBe(status !== 202);
  },
);
it("keeps ambiguous matches unpublished and rejects unsafe destinations and blank or undersized icons", async () => {
  network.mockImplementationOnce(() =>
    Response.json({
      data: [
        { name, domain },
        { name, domain: "alternate.com" },
      ],
    }),
  );
  expect(await discover(name, "secret")).toEqual({
    match: null,
    choices: [domain, "alternate.com"],
  });
  for (const host of [
    "127.0.0.1",
    "[::1]",
    "localhost",
    "host.local",
    "evil.test",
    "localhost.localdomain",
    "127.0.0.1.nip.io",
    "example.com/path",
  ])
    expect(publicDomain(host)).toBe(false);
  network.mockImplementation(() => Response.redirect("https://127.0.0.1/x"));
  expect(await favicon(domain, codec())).toBeNull();
  expect(
    network.mock.calls.some(([url]) => String(url).includes("127.0.0.1")),
  ).toBe(false);
  expect(await normalize(webp, codec(15))).toBeNull();
  for (const size of [16, 32])
    expect(await normalize(webp, codec(size))).toEqual(webp);
  expect(await normalize(webp, codec(96, new Uint8Array(1024)))).toBeNull();
});
it("restricts search, approval and rejection to admins and preserves decisions across later scans", async () => {
  const f = gatewayFixture();
  Object.assign(f.env, env);
  f.db.raw.exec(
    "INSERT INTO customers(id,subject,email) VALUES('admin','admin','admin@example.test'); INSERT INTO account_admins VALUES('admin')",
  );
  const Cookie = (await issueSession(f.env, "admin", app)).split(";")[0];
  const owner = (await issueSession(f.env, "owner", app)).split(";")[0];
  const url = app + "/admin?merchants&review&q=brightwater";
  await submission(d1, [name]).run();
  await work(env);
  expect((await f.request(url, { headers: { Cookie: owner } })).status).toBe(
    403,
  );
  db.raw
    .prepare("UPDATE merchants SET suggestions=? WHERE id='brightwatercoffee'")
    .run(domain + ", alternate.example");
  const page = await (await f.request(url, { headers: { Cookie } })).text();
  expect(page).toContain(name);
  expect(page.match(/Needs review/g)).toHaveLength(1);
  expect(page).toContain(`name="domain" value="${domain}"`);
  expect(page.match(/brightwatercoffee\.com/g)).toHaveLength(1);
  expect(page).toContain("alternate.example");
  const post = (Origin: string, action: string, revision: string) =>
    f.request(url, {
      method: "POST",
      headers: { Cookie, Origin },
      body: new URLSearchParams({
        id: "brightwatercoffee",
        action,
        revision,
        domain,
      }),
    });
  expect(
    (await post("https://another.example.org", "approve", "2")).status,
  ).toBe(403);
  expect((await post(app, "approve", "2")).headers.get("Location")).toContain(
    "saved=1",
  );
  expect((await post(app, "reject", "2")).status).toBe(409);
  expect((await post(app, "reject", "3")).status).toBeLessThan(400);
  await submission(d1, [name]).run();
  expect(
    db.raw.prepare("SELECT state FROM merchants WHERE name=?").get(name)?.state,
  ).toBe("rejected");
  f.db.raw.close();
});

it.each(["finance", "budget"] as const)(
  "upgrades existing %s cells without touching other namespaces",
  (product) => {
    const cell = "a".repeat(16),
      ns = "px_" + cell + "_";
    for (const sql of template(product).namespace(cell))
      if (
        !sql.startsWith("CREATE TABLE " + ns + "merchant_") &&
        !sql.startsWith("CREATE TRIGGER " + ns + "merchant_")
      )
        db.raw.exec(sql);
    const delta = merchantUpgrade(product, [cell]);
    db.raw.exec(delta);
    db.raw.exec(delta);
    db.raw.exec("INSERT INTO " + ns + "merchant_scan VALUES(1,NULL,1)");
    if (product === "budget")
      db.raw.exec(
        "INSERT INTO " +
          ns +
          "budget_records(collection,record_id,body) VALUES('transactions','id','{}')",
      );
    else {
      db.raw.exec(
        "INSERT INTO " +
          ns +
          "accounts(id,name,currency) VALUES('acct','Checking','USD')",
      );
      db.raw.exec(
        "INSERT INTO " +
          ns +
          "transactions(id,account_id,posted,amount,description,type) VALUES('id','acct','2020-01-01',-1,'Jane','expense')",
      );
    }
    expect(
      db.raw.prepare("SELECT entry FROM " + ns + "merchant_dirty").get()?.entry,
    ).toBe("id");
  },
);

it("dispatches a requested sweep only once, retrying a failed queue batch without triggering a bank sync", async () => {
  const f = gatewayFixture();
  const control = f.env.CONTROL;
  f.db.raw.exec(`INSERT INTO budget_households(id,binding,state,owner)
    VALUES('one','BUDGET_DB_one','active','owner'),('two','BUDGET_DB_two','ready',NULL);
    INSERT OR REPLACE INTO product_routes(workspace,product,state,target,generation,resource,fingerprint)
    VALUES('one','finance','shared','phooey-group-finance-shards',2,'test','test')`);
  const sendBatch = vi.fn();
  const queue = { sendBatch } as unknown as Queue;
  await dispatchHistory(d1, control, "budget", queue);
  expect(sendBatch).not.toHaveBeenCalled();
  db.raw.exec(
    "INSERT INTO merchant_meta VALUES('history:budget',0),('history:finance',0)",
  );
  sendBatch.mockRejectedValueOnce(Error("queue"));
  await expect(dispatchHistory(d1, control, "budget", queue)).rejects.toThrow();
  await dispatchHistory(d1, control, "budget", queue);
  expect(sendBatch).toHaveBeenLastCalledWith([
    { body: { kind: "merchants", householdId: "one" } },
  ]);
  await dispatchHistory(d1, control, "finance", queue);
  expect(sendBatch).toHaveBeenLastCalledWith([
    { body: { jobId: "merchant-discovery", workspace: "one", generation: 2 } },
  ]);
  await dispatchHistory(d1, control, "finance", queue);
  expect(sendBatch).toHaveBeenCalledTimes(3);
  f.db.raw.close();
});

it("drains 20 hosted domains with bounded concurrency and preserves the rest", async () => {
  db.raw.exec("UPDATE merchant_images SET due=0");
  let outstanding = 0,
    peak = 0;
  network.mockImplementation((url) => {
    if (url.pathname === "/") return missing();
    peak = Math.max(peak, ++outstanding);
    return new Promise<Response>((resolve) =>
      setTimeout(() => {
        outstanding--;
        resolve(logo());
      }, 2),
    );
  });
  await work(env, "hosted");
  expect(peak).toBe(3);
  expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(20);
  expect(
    db.raw
      .prepare(
        "SELECT count(*) n FROM merchant_images WHERE due=0 AND lease=''",
      )
      .get()?.n,
  ).toBe(288);
});

it("stops hosted lookups on a provider pause while collecting favicons", async () => {
  env.LOGO_DEV_SECRET_KEY = "synthetic";
  await submission(d1, [name, "Another Market", "Earth Cafe"]).run();
  db.raw.exec(
    "UPDATE merchant_images SET due=0 WHERE domain IN (SELECT domain FROM merchant_images LIMIT 6)",
  );
  let searches = 0;
  network.mockImplementation((url) => {
    if (url.hostname === "api.logo.dev") {
      searches++;
      return searches === 1
        ? result()
        : new Response(null, {
            status: 429,
            headers: { "retry-after": "800" },
          });
    }
    return url.pathname === "/" ? missing() : logo();
  });
  await work(env, "hosted");
  expect(searches).toBe(2);
  expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(7);
  expect(
    db.raw
      .prepare("SELECT count(*) n FROM merchants WHERE state='search'")
      .get()?.n,
  ).toBe(2);
});

it("normalizes full URLs in the admin form without losing storefront subdomains", async () => {
  const { merchantDomain } =
    await import("../apps/account/src/merchant-domain");
  for (const bad of [
    "javascript:alert(1)",
    "user@example.com",
    "https://user:pass@example.com/",
    "http://127.0.0.1",
    "http://router.local/x",
    "https://foo.com:8080",
    "https://evil.test",
    "ftp://domain.com/",
    "=bad.org",
  ]) {
    expect(merchantDomain(bad), bad).toBe("");
  }
  expect(merchantDomain("HTTP://WWW.Store.Example.CO.UK/a?key=private#x")).toBe(
    "store.example.co.uk",
  );
  expect(merchantDomain("www.example.com/path")).toBe("example.com");
  const f = gatewayFixture();
  Object.assign(f.env, env);
  f.db.raw.exec(
    "INSERT INTO customers(id,subject,email) VALUES('admin','admin','admin@example.test'); INSERT INTO account_admins VALUES('admin')",
  );
  const Cookie = (await issueSession(f.env, "admin", app)).split(";")[0];
  await submission(d1, [name]).run();
  const res = await f.request(app + "/admin?merchants", {
    method: "POST",
    headers: { Cookie, Origin: app },
    body: new URLSearchParams({
      action: "approve",
      id: "brightwatercoffee",
      revision: "1",
      domain: "https://www.brightwatercoffee.com/shop?ref=test#menu",
    }),
  });
  expect(res.status).toBe(303);
  expect(
    db.raw
      .prepare("SELECT domain FROM merchants WHERE id='brightwatercoffee'")
      .get()?.domain,
  ).toBe(domain);
  f.db.raw.close();
});

it("round trips only unresolved names, previews safely, and skips stale or forged approvals", async () => {
  const f = gatewayFixture();
  Object.assign(f.env, env);
  f.db.raw.exec(
    "INSERT INTO customers(id,subject,email) VALUES('admin','admin','admin@example.test'); INSERT INTO account_admins VALUES('admin')",
  );
  const Cookie = (await issueSession(f.env, "admin", app)).split(";")[0];
  const owner = (await issueSession(f.env, "owner", app)).split(";")[0];
  const url = app + "/admin?merchants&bulk";
  const download = url + "&download=0";
  const post = (
    body: FormData | URLSearchParams,
    apply = false,
    origin = app,
  ) =>
    f.request(url + (apply ? "&apply" : ""), {
      method: "POST",
      body,
      headers: { Cookie, Origin: origin },
    });
  const upload = (csv: string) => {
    const form = new FormData();
    form.set("file", new Blob([csv], { type: "text/csv" }), "filled.csv");
    return post(form);
  };
  await submission(d1, [
    name,
    "Forest Cafe",
    "Hidden Hardware",
    "Blank Coffee",
    "Twice Books",
    "New Market",
    "Old Bakery",
  ]).run();
  await work(env);
  await review(d1, "hiddenhardware", 2, "reject", "");
  await review(d1, "oldbakery", 2, "approve", "already.org");
  db.raw.exec(
    "UPDATE merchants SET state='search',lease='inflight' WHERE id='forestcafe'",
  );
  expect(
    (await f.request(download, { headers: { Cookie: owner } })).status,
  ).toBe(403);
  const exported = await f.request(download, { headers: { Cookie } });
  expect(exported.headers.get("Content-Type")).toContain("text/csv");
  expect(exported.headers.get("Cache-Control")).toContain("no-store");
  const csv = await exported.text();
  expect(csv).toContain('"merchant","domain"');
  expect(csv).toContain('"Forest Cafe",""');
  expect(csv).not.toMatch(
    /Hidden Hardware|Old Bakery|already.org|owner|admin@|inflight|brightwatercoffee/,
  );
  expect((await upload("bad,fields\n1,2")).status).toBe(400);
  expect((await upload('merchant,domain\n"oops')).status).toBe(400);
  const response = await upload(
    '\uFEFFmerchant,domain\r\n"Brightwater Coffee","https://www.brightwatercoffee.com/p?a=1,2#x"\nForest Cafe,forest.org\nOld Bakery,bad.org\nHidden Hardware,bad.org\nBlank Coffee,\nTwice Books,one.org\nTwice Books,two.org\nNew Market,127.0.0.1\nUnknown,unknown.org',
  );
  const html = await response.text();
  expect(response.status, html).toBe(200);
  expect(html).toContain("2 ready · 1 blank · 6 skipped");
  expect(html).toContain("brightwatercoffee.com");
  expect(html).not.toContain("?a=1");
  expect(
    db.raw
      .prepare("SELECT domain FROM merchants WHERE id='brightwatercoffee'")
      .get()?.domain,
  ).toBeNull();
  const selected = new URLSearchParams();
  for (const [, raw] of html.matchAll(/name="match" value="([^"]+)"/g))
    selected.append("match", raw.replaceAll("&quot;", '"'));
  expect(selected.getAll("match")).toHaveLength(2);
  expect((await post(selected, true, "https://other.example.org")).status).toBe(
    403,
  );
  const forged = new URLSearchParams({
    match: JSON.stringify(["forestcafe", 2, "localhost"]),
  });
  expect((await post(forged, true)).status).toBe(400);
  await review(d1, "forestcafe", 2, "reject", "");
  const applied = await post(selected, true);
  expect(applied.headers.get("Location"), await applied.text()).toContain(
    "updated=1&skipped=1",
  );
  expect(
    db.raw
      .prepare(
        "SELECT domain,state FROM merchants WHERE id='brightwatercoffee'",
      )
      .get(),
  ).toEqual({ domain, state: "verified" });
  expect(
    db.raw.prepare("SELECT due FROM merchant_images WHERE domain=?").get(domain)
      ?.due,
  ).toBe(0);
  expect(
    db.raw
      .prepare("SELECT domain FROM merchant_images WHERE domain='forest.org'")
      .get(),
  ).toBeUndefined();
  expect((await post(selected, true)).headers.get("Location")).toContain(
    "updated=0&skipped=2",
  );
  expect(network).not.toHaveBeenCalled();
  f.db.raw.close();
});

it("retries a failed saved domain without leaking images, evicting the last icon or interrupting a lease", async () => {
  const { refreshIcons, savedIconStatus } =
    await import("../packages/merchant-icons/refresh");
  const own = async (d: string) => d === domain;
  db.raw
    .prepare(
      "INSERT INTO merchant_images(domain,due,reason) VALUES(?,NULL,'No result')",
    )
    .run(domain);
  const status = (retry = false) => savedIconStatus(env, domain, retry, own);
  expect((await status()).state).toBe("missing");
  expect(
    (await savedIconStatus(env, domain, true, async () => false)).state,
  ).toBe("unavailable");
  expect((await status()).state).toBe("missing");
  expect((await status(true)).state).toBe("pending");
  network.mockImplementationOnce(missing).mockImplementationOnce(logo);
  await work(env);
  const ready = await status();
  expect(ready).toMatchObject({ state: "ready", source: "Favicon" });
  expect(ready.asset).toBeTruthy();
  await refreshIcons(env, [domain, domain, "invalid", "127.0.0.1"]);
  expect(await status()).toMatchObject({
    state: "pending",
    asset: ready.asset,
  });
  db.raw
    .prepare(
      "UPDATE merchant_images SET lease='job',due=unixepoch()+120 WHERE domain=?",
    )
    .run(domain);
  await status(true);
  expect(
    db.raw
      .prepare("SELECT lease FROM merchant_images WHERE domain=?")
      .get(domain)?.lease,
  ).toBe("job");
  expect(
    db.raw
      .prepare("SELECT count(*) n FROM merchant_images WHERE custom=1")
      .get()?.n,
  ).toBe(1);
});

it("falls back to www only after the bare host misses", async () => {
  network.mockImplementation((url) =>
    url.hostname === "www." + domain && url.pathname === "/favicon.ico"
      ? logo()
      : missing(),
  );
  expect(await favicon(domain, codec(32))).toEqual(webp);
  expect(network.mock.calls.map(([url]) => url.hostname)).toEqual([
    domain,
    domain,
    domain,
    ...Array(3).fill("www." + domain),
  ]);
});

it.each([404, 429, 200])(
  "keeps safe website and provider details after Logo.dev %i",
  async (status) => {
    env.LOGO_DEV_SECRET_KEY = "synthetic";
    await refreshIcons(env, [domain]);
    network.mockImplementation((url) =>
      url.hostname === "api.logo.dev"
        ? Response.json(
            { data: { invalid: "secret-provider-body" } },
            { status },
          )
        : new Response(null, { status: 403 }),
    );
    await work(env);
    const reason = String(
      db.raw
        .prepare("SELECT reason FROM merchant_images WHERE domain=?")
        .get(domain)?.reason,
    );
    expect(reason).toContain("Website: page HTTP 403");
    expect(reason).toContain(
      status === 200
        ? "Logo.dev API returned no image URL"
        : "Logo.dev API HTTP " + status,
    );
    expect(reason).not.toMatch(/synthetic|secret-provider-body|https:/);
    expect(
      (await savedIconStatus(env, domain, false, async () => true)).state,
    ).toBe(status === 429 ? "failed" : "missing");
  },
);

it("protects an admin upload from a running collector, save and retry", async () => {
  await submission(d1, [name]).run();
  await review(d1, "brightwatercoffee", 1, "approve", domain);
  network
    .mockImplementationOnce(async () => {
      const file = new File([webp], "mark.webp", { type: "image/webp" });
      expect(await setOverride(env, "brightwatercoffee", 2, domain, file)).toBe(
        true,
      );
      return missing();
    })
    .mockImplementation(logo);
  await work(env);
  const [asset] = await matches(d1, [name]);
  expect(asset).toBeTruthy();
  expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(2);
  expect(env.MERCHANT_ICONS!.delete).not.toHaveBeenCalledWith("icons/" + asset);
  await review(d1, "brightwatercoffee", 3, "approve", domain);
  expect(
    await savedIconStatus(env, domain, true, async () => true),
  ).toMatchObject({ state: "ready", asset, source: "Manual" });
  await work(env);
  expect(env.MERCHANT_ICONS!.put).toHaveBeenCalledTimes(2);
  network.mockImplementationOnce(missing);
  expect(await setOverride(env, "brightwatercoffee", 4, domain, null)).toBe(
    true,
  );
  await work(env);
  expect(
    await savedIconStatus(env, domain, false, async () => true),
  ).toMatchObject({ state: "ready", source: "Favicon" });
});
