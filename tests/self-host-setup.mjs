import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  settings,
  newInstallation,
  configurations,
  clientSql,
  bootstrap,
  activate,
  firstAdmin,
} from "../scripts/self-host.mjs";
import { products } from "../scripts/shard-provision.mts";
const site = settings.parse({
  zone: "family.example",
  accountId: "a".repeat(32),
  kv: "b".repeat(32),
  databases: Object.fromEntries(
    ["control", "identity", ...products].map((p) => [p, randomUUID()]),
  ),
  places: 2,
  sender: "account@family.example",
  budgetSenderAddress: "budget@notify.family.example",
  budgetMailAddress: "Example Family, 123 Example Road, Test City, NY 10001, USA",
  source: "https://github.com/example/repo/tree/" + "a".repeat(40),
});
const state = newInstallation(site);
test("both Budget senders use the operator's address and the same unsubscribe origin", () => {
  for (const budgetMailAddress of [undefined, "  ", "Example", "Name\n123 Example Rd", "a".repeat(501)]) {
    assert.throws(() => settings.parse({ ...site, budgetMailAddress }));
  }
  const configs = configurations(site, state);
  for (const worker of [configs.mail, configs.budget]) {
    assert.equal(worker.vars.BUDGET_MAIL_ADDRESS, site.budgetMailAddress);
    assert.equal(worker.vars.BUDGET_ORIGIN, configs.portal.vars.BUDGET_ORIGIN);
  }
  assert.equal(configs.portal.vars.BUDGET_MAIL_ADDRESS, undefined);
});
test("Budget mail uses sender-restricted Cloudflare bindings, separate from identity", () => {
  const defaults = configurations(site,state);
  const shared = configurations({...site, budgetSenderAddress:undefined,budgetHouseholdEmail:true},state);
  assert.deepEqual(shared.mail.send_email[0].allowed_sender_addresses,[site.sender]);
  assert.deepEqual(shared.budget.send_email, shared.mail.send_email);
  assert.throws(()=>settings.parse({...site, resendKey:"obsolete"}));
  assert.equal(defaults.budget.send_email, undefined);
  assert.throws(()=>settings.parse({...site, budgetResendKey:"obsolete"}));
  const configs= configurations(settings.parse({...site,budgetHouseholdEmail:true}),state);
  for (const worker of [defaults.mail, configs.mail, configs.budget]) {
    assert.deepEqual(worker.send_email, [{name:"BUDGET_EMAIL",allowed_sender_addresses:[site.budgetSenderAddress]}]);
    assert.equal(worker.vars.BUDGET_SENDER_ADDRESS,site.budgetSenderAddress);
    assert(!JSON.stringify(worker).includes("RESEND"));
  }
  assert.deepEqual(Object.keys(state.keys.budget),["BUDGET_SECRET"]);
  assert.equal(configs.portal.send_email,undefined);
});
test("the button builds the three-app Worker with all binding names and migrations", () => {
  const config = JSON.parse(readFileSync("deployment/suite/wrangler.jsonc"));
  const expected = JSON.parse(readFileSync("wrangler.suite.jsonc"));
  for (const field of ["$schema", "main"])
    expected[field] = "source/" + expected[field];
  expected.assets.directory = "source/dist/client";
  for (const db of expected.d1_databases)
    if (db.binding !== "MERCHANT_DB")
      db.migrations_dir = "source/" + db.migrations_dir;
  assert.deepEqual(config, expected);
  const { scripts } = JSON.parse(readFileSync("deployment/suite/package.json"));
  for (const db of config.d1_databases)
    assert.equal(
      scripts.deploy.includes("migrate -- " + db.binding + " --remote"),
      db.binding !== "MERCHANT_DB",
    );
});
test("only Finance, Budget and the portal share the independent icon catalog", () => {
  const merchantDatabaseId = randomUUID();
  const configs = configurations({ ...site, merchantDatabaseId }, state);
  for (const [role, cfg] of Object.entries(configs)) {
    const merchants = cfg.d1_databases?.find(
      (d) => d.binding === "MERCHANT_DB",
    );
    assert.equal(
      merchants?.database_id,
      role === "invoicer" || role === "mail" ? undefined : merchantDatabaseId,
    );
    assert(!JSON.stringify(cfg).includes("LOGO_DEV_SECRET_KEY"));
  }
  assert.throws(() =>
    configurations(
      { ...site, merchantDatabaseId: site.databases.control },
      state,
    ),
  );
});
test("only the gateway is public and the PKCE client is registered only on the operator's origin", () => {
  const configs = configurations(site, state);
  for (const [role, cfg] of Object.entries(configs)) {
    assert.equal(cfg.workers_dev, false);
    assert.equal(cfg.preview_urls, false);
    if (role !== "portal") assert(!cfg.routes);
    assert(!JSON.stringify(cfg).includes("phooey.foo"));
    assert(!JSON.stringify(cfg).includes("RESEND_API_KEY"));
  }
  assert.equal(configs.portal.routes.length, 7);
  assert.equal(
    configs.portal.vars.ACCOUNT_ORIGIN,
    configs.mail.vars.ACCOUNT_ORIGIN,
  );
  assert.equal(configs.portal.vars.ACCOUNT_ORIGIN, configs.budget.vars.PORTAL);
  const sql = clientSql(configs.portal.vars.ACCOUNT_ORIGIN);
  assert(
    sql.includes("https://account.family.example/cloud/callback") &&
      !sql.includes("phooey.foo"),
  );
  for (const p of products) {
    assert.deepEqual(
      configs[p].d1_databases.map((d) => d.database_id),
      [site.databases.control, site.databases[p]],
    );
    assert.equal(
      configs[p].d1_databases[1].binding,
      "SHARD_" + state.shards[p].id,
    );
  }
  assert.deepEqual(Object.keys(state.keys.invoicer), ["INVOICE_WRAP_KEY"]);
  assert.throws(() =>
    configurations({ ...site, zone: "other.example" }, state),
  );
  assert.throws(() => settings.parse({ ...site, zone: "phooey.foo" }));
  assert.throws(() =>
    settings.parse({
      ...site,
      databases: { ...site.databases, budget: site.databases.finance },
    }),
  );
});
test("fresh namespaces stay closed until all three probes pass, then the verified admin can claim a bundle", () => {
  const db = new DatabaseSync(":memory:");
  const dir = "apps/account/hosted/migrations";
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + "/" + f, "utf8"));
  const sql = bootstrap(state.shards);
  db.exec(sql.registry);
  for (const p of products) {
    const d = new DatabaseSync(":memory:");
    d.exec(sql[p]);
    assert.equal(
      d.prepare("SELECT shard FROM shard_identity").get().shard,
      state.shards[p].id,
    );
    d.close();
    db.exec(activate(state.shards));
    assert.equal(
      db.prepare("SELECT sum(available) n FROM shard_headroom").get().n,
      0,
    );
    db.prepare("INSERT INTO shard_probes VALUES(?,unixepoch())").run(
      state.shards[p].id,
    );
  }
  db.exec(activate(state.shards));
  const id = randomUUID(),
    other = randomUUID();
  const insert = db.prepare(
    "INSERT INTO customers(id,subject,email,pending_free) VALUES(?,?,?,?)",
  );
  insert.run(other, "invite", "other@family.example", 1);
  insert.run(id, "melody:example|owner", "owner@family.example", 0);
  assert.equal(db.prepare(firstAdmin(other)).get(), undefined);
  assert.equal(db.prepare(firstAdmin(id)).get().customer, id);
  db.exec("UPDATE customers SET pending_free=0");
  assert.equal(db.prepare(firstAdmin(other)).get(), undefined);
  db.prepare(
    "INSERT INTO shard_claim(customer,workspace,plan,hold) VALUES(?,'owner','bundle',0)",
  ).run(id);
  assert.deepEqual(
    db
      .prepare("SELECT available FROM shard_headroom")
      .all()
      .map((r) => r.available),
    [1, 1, 1],
  );
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM product_routes WHERE state='shared'")
      .get().n,
    2,
  );
  db.close();
});
