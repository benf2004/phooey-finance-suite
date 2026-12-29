import { readFileSync, readdirSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { HostedEnv } from "../apps/account/src/control";
import {
  runTrialUpgrades,
  trialUpgradeCron,
} from "../apps/account/src/trial-upgrades";
import worker from "../apps/account/src/worker";
import { sqlite } from "./fixtures/hosted";

afterEach(() => vi.restoreAllMocks());

function beforeRollout() {
  const db = sqlite("tests/fixtures");
  const { raw } = db;
  const dir = "apps/account/hosted/migrations/";
  const migration = "0035_bundle_trial_upgrades.sql";
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith(".sql") && name < migration)
      raw.exec(readFileSync(dir + name, "utf8"));
  }
  const ready = vi.fn(
    async (_req: Request) => new Response(null, { status: 204 }),
  );
  const env = {
    CONTROL: db,
    BUDGET_ORIGIN: "https://budget.example.test",
    BUDGET: { fetch: ready },
  } as unknown as HostedEnv;
  function add(id: string, plan = "budget", left = 86400) {
    raw
      .prepare("INSERT INTO customers(id,subject,email) VALUES(?,?,?)")
      .run(id, id, id + "@example.test");
    raw
      .prepare("INSERT INTO workspaces(id,origin,owner) VALUES(?,?,?)")
      .run(id, "@" + id, id);
    raw
      .prepare(
        "INSERT INTO budget_households(id,binding,state) VALUES(?,?,'ready')",
      )
      .run(id, "BUDGET_DB_" + id);
    raw
      .prepare(
        "INSERT INTO product_trials VALUES(?,?,unixepoch()-86400,unixepoch()+?)",
      )
      .run(id, plan, left);
  }
  const snapshot = () => {
    raw.exec(readFileSync(dir + migration, "utf8"));
    raw.exec(readFileSync(dir + "0036_signup_trials.sql", "utf8"));
  };
  const retry = () => {
    raw.exec("UPDATE bundle_trial_upgrades SET retry_after=0");
    return runTrialUpgrades(env);
  };
  const trial = (id: string) =>
    raw.prepare("SELECT * FROM product_trials WHERE customer=?").get(id);
  return { env, raw, ready, add, snapshot, retry, trial };
}

it("runs the rollout on the live portal schedule only", async () => {
  const { env, ready, add, snapshot, trial } = beforeRollout();
  add("web", "finance");
  snapshot();
  const event = { cron: trialUpgradeCron } as ScheduledController;
  await worker.scheduled(event, { ...env, PHOOEY_MAINTENANCE: "true" });
  expect(ready).not.toHaveBeenCalled();
  await worker.scheduled(event, env);
  expect(ready).toHaveBeenCalledOnce();
  expect(trial("web")?.plan).toBe("bundle");
});

it("upgrades only the remaining time of eligible web and native trials at cutover", async () => {
  const { env, raw, ready, add, snapshot, trial } = beforeRollout();
  add("web", "finance", 7200);
  add("mobile");
  add("expired", "finance", -1);
  add("already", "bundle");
  for (const id of [
    "admin",
    "manual",
    "paid",
    "gift",
    "apple",
    "free",
    "legacy",
  ])
    add(id);
  raw.exec(`
    INSERT INTO account_admins VALUES('admin');
    INSERT INTO free_accounts(customer,granted_by) VALUES('free','admin');
    UPDATE customers SET budget_trial_until=unixepoch()+3600 WHERE id='manual';
    UPDATE customers SET paid_until=unixepoch()+3600,subscription='paid' WHERE id='paid';
    UPDATE customers SET trial_ends_at=unixepoch()+3600 WHERE id='legacy';
    UPDATE customers SET gift_until=unixepoch()+3600 WHERE id='gift';
    INSERT INTO apple_customers(customer,token) VALUES('apple','test');
    INSERT INTO apple_terms VALUES('ord','Sandbox','apple','budget',unixepoch()+3600,1,1,1);
  `);
  const old = raw
    .prepare("SELECT * FROM product_trials ORDER BY customer")
    .all();
  const billing = raw.prepare("SELECT * FROM customers ORDER BY id").all();
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  const provider = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("unexpected provider request"));
  snapshot();
  expect(await runTrialUpgrades(env)).toEqual({
    upgraded: 2,
    skipped: 0,
    expired: 0,
    retry: 0,
  });
  expect(raw.prepare("SELECT * FROM customers ORDER BY id").all()).toEqual(
    billing,
  );
  for (const row of old) {
    const id = String(row.customer);
    expect(trial(id)).toEqual(
      ["web", "mobile"].includes(id) ? { ...row, plan: "bundle" } : row,
    );
  }
  add("later");
  expect(await runTrialUpgrades(env)).toBeUndefined();
  expect(trial("later")?.plan).toBe("budget");
  expect(ready).toHaveBeenCalledTimes(2);
  expect(provider).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({
      event: "bundle_trial_upgrades",
      upgraded: 2,
      skipped: 0,
      expired: 0,
      retry: 0,
    }),
  );
});

it("does not grant access if payment, expiry, ownership or the original terms change", async () => {
  const { env, raw, ready, add, snapshot, retry, trial } = beforeRollout();
  for (const id of [
    "checkout",
    "purchase",
    "revision",
    "closure",
    "owner",
    "changed",
    "expired",
  ])
    add(id);
  snapshot();
  raw.exec(`
    UPDATE customers SET checkout_id='checkout' WHERE id='checkout';
    INSERT INTO apple_customers VALUES('purchase','pending',unixepoch()+3600);
    INSERT INTO suite_closures(customer) VALUES('closure');
    UPDATE workspaces SET owner=NULL WHERE id='owner';
    UPDATE product_trials SET deadline=deadline+1 WHERE customer='changed';
    UPDATE product_trials SET started=1,deadline=2 WHERE customer='expired';
  `);
  ready.mockImplementationOnce(async () => {
    raw.exec(
      "UPDATE customers SET billing_revision=billing_revision+1 WHERE id='revision'",
    );
    return new Response(null, { status: 204 });
  });
  expect(await runTrialUpgrades(env)).toMatchObject({
    upgraded: 0,
    skipped: 4,
    retry: 3,
  });
  expect(ready).toHaveBeenCalledOnce();
  expect(trial("closure")).toBeUndefined();
  expect(trial("expired")?.deadline).toBe(2);
  expect(trial("revision")?.plan).toBe("budget");
  expect(
    raw.prepare("SELECT checkout_id FROM customers WHERE id='checkout'").get()
      ?.checkout_id,
  ).toBe("checkout");
  raw.exec(`
    UPDATE customers SET checkout_id=NULL,subscription='paid' WHERE id='checkout';
    UPDATE apple_customers SET pending_until=0;
    UPDATE bundle_trial_upgrades SET started=1,deadline=2 WHERE customer='purchase';
    UPDATE product_trials SET started=1,deadline=2 WHERE customer='purchase';
  `);
  expect(await retry()).toMatchObject({ upgraded: 1, skipped: 1, expired: 1 });
  expect(trial("checkout")?.plan).toBe("budget");
  expect(trial("revision")?.plan).toBe("bundle");
});

it("a purchase or reassignment during provisioning cannot upgrade the stale trial", async () => {
  const { env, raw, ready, add, snapshot, trial, retry } = beforeRollout();
  add("paid", "finance", 600);
  add("changed", "finance", 3600);
  snapshot();
  ready
    .mockImplementationOnce(async () => {
      raw.exec("UPDATE customers SET subscription='paid' WHERE id='paid'");
      return new Response(null, { status: 204 });
    })
    .mockImplementationOnce(async () => {
      raw.exec("UPDATE workspaces SET owner=NULL WHERE id='changed'");
      return new Response(null, { status: 204 });
    });
  expect(await runTrialUpgrades(env)).toMatchObject({ upgraded: 0, retry: 2 });
  expect(await retry()).toMatchObject({ upgraded: 0, skipped: 2 });
  expect(trial("paid")?.plan).toBe("finance");
  expect(trial("changed")?.plan).toBe("finance");
  expect(
    raw.prepare("SELECT id FROM workspaces WHERE owner='changed'").get(),
  ).toBeUndefined();
});

it("retries a failed probe without interrupting other trials or duplicating concurrent grants", async () => {
  const { env, raw, ready, add, snapshot, retry, trial } = beforeRollout();
  for (let i = 0; i < 11; i++) add("user" + i, "budget", 600 + i);
  snapshot();
  ready.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await runTrialUpgrades(env)).toMatchObject({ upgraded: 9, retry: 1 });
  expect(trial("user0")?.plan).toBe("budget");
  expect(trial("user10")?.plan).toBe("budget");
  await Promise.all([retry(), runTrialUpgrades(env)]);
  expect(ready).toHaveBeenCalledTimes(12);
  expect(
    raw
      .prepare(
        "SELECT count(*) n FROM bundle_trial_upgrades WHERE status='upgraded'",
      )
      .get()?.n,
  ).toBe(11);
  expect(await retry()).toBeUndefined();
});

it("leaves an owned Budget shard intact when the business pair is full, then assigns only missing cells", async () => {
  const { env, raw, add, snapshot, retry, trial } = beforeRollout();
  env.SHARDED = "true";
  add("original");
  raw.exec(`
    INSERT INTO storage_shards VALUES('0000000000000001','budget','ready',1),
      ('0000000000000002','finance','ready',1),('0000000000000003','invoicer','ready',1);
    INSERT INTO shard_cells VALUES('1000000000000001','0000000000000001','budget','original',NULL,NULL,NULL),
      ('1000000000000002','0000000000000002','finance',NULL,'ledger','ledgerhash','key');
  `);
  const old = trial("original");
  snapshot();
  expect(await runTrialUpgrades(env)).toMatchObject({ upgraded: 0, retry: 1 });
  expect(trial("original")).toEqual(old);
  expect(
    raw
      .prepare("SELECT workspace FROM shard_cells WHERE product='finance'")
      .get()?.workspace,
  ).toBeNull();
  raw.exec(
    `INSERT INTO shard_cells VALUES('1000000000000003','0000000000000003','invoicer',NULL,'bills','billhash','key')`,
  );
  expect(await retry()).toMatchObject({ upgraded: 1, retry: 0 });
  expect(trial("original")).toEqual({ ...old, plan: "bundle" });
  expect(
    raw
      .prepare("SELECT count(*) n FROM shard_cells WHERE workspace='original'")
      .get()?.n,
  ).toBe(3);
  expect(
    raw.prepare("SELECT owner FROM workspaces WHERE id='original'").get()
      ?.owner,
  ).toBe("original");
});
