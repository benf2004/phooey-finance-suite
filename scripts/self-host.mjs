import { bindMerchants } from "./merchant-bindings.mjs";
import { mailAddress } from "../packages/shared/budget-mail.ts";
// Fresh independent installations only. Never read the production launch manifest.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { install, identityConfig } from "./deploy-melody.mjs";
import {
  products,
  token,
  definition,
  registration,
  registerCell,
} from "./shard-provision.mts";
import { template } from "./shard-schema.mts";

const dir = resolve(".private/self-host");
const server = resolve(dir, "melody-source/server");
const file = (name) => resolve(dir, name);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, obj, flag = "w") =>
  writeFileSync(
    path,
    typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) + "\n",
    { mode: 0o600, flag },
  );
const databaseNames = ["control", "identity", ...products];
const name = (role) => "my-phooey-" + role;
const hex = z.string().regex(/^[a-f0-9]{32}$/);
export const settings = z
  .object({
    zone: z
      .hostname()
      .refine(
        (s) =>
          s.includes(".") &&
          s === s.toLowerCase() &&
          !/(^|\.)(phooey\.foo|workers\.dev)$/.test(s) &&
          s.length < 240,
      ),
    accountId: hex,
    merchantDatabaseId: z.uuid().optional(),
    databases: z
      .object(Object.fromEntries(databaseNames.map((p) => [p, z.uuid()])))
      .strict()
      .refine((d) => new Set(Object.values(d)).size === databaseNames.length),
    kv: hex,
    places: z.number().int().min(1).max(250),
    sender: z.email(),
    resendKey: z.string().trim().min(1),
    budgetMailAddress: z.string().trim(),
    budgetResendKey: z.string().trim().min(1).optional(),
    source: z
      .string()
      .regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[a-f0-9]{40}$/),
    googleLoginClient: z.string().default(""),
    appleLoginClient: z.string().default(""),
    appleSecret: z.string().default(""),
    stripe: z
      .object({
        bundle: z.string().min(1),
        finance: z.string().min(1),
        budget: z.string().min(1),
        secret: z.string().min(1),
        webhook: z.string().min(1),
      })
      .strict()
      .optional(),
  })
  .strict()
  // The private sign-in Worker sends Budget invitations even when the
  // optional household reminder and digest provider key is absent.
  .refine((s) => !!mailAddress("https://budget." + s.zone, s.budgetMailAddress), {
    path: ["budgetMailAddress"],
    message: "Enter the operator's legal name and physical postal address on one line.",
  })
  .refine((s) => !!s.appleLoginClient === !!s.appleSecret);

function init() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  save(
    file("site.json"),
    {
      zone: "",
      accountId: "",
      databases: Object.fromEntries(databaseNames.map((p) => [p, ""])),
      kv: "",
      places: 10,
      sender: "",
      resendKey: "",
      budgetMailAddress: "",
      source: "https://github.com/benf2004/phooey-finance/tree/" + sha,
    },
    "wx",
  );
  console.log("Complete .private/self-host/site.json and keep it private.");
}

export function newInstallation(site) {
  const random = () => randomBytes(32).toString("base64");
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const kv = {
    sessionSecret: randomBytes(32).toString("hex"),
    jwtPrivateSecret: pair.privateKey,
    jwtPublicSecret: pair.publicKey,
  };
  const ledger = random(),
    invoice = random();
  const keys = {
    portal: { ENCRYPTION_KEY: random() },
    finance: { LEDGER_WRAP_KEY: ledger, INVOICE_WRAP_KEY: invoice },
    invoicer: { INVOICE_WRAP_KEY: invoice },
    budget: { BUDGET_SECRET: randomBytes(32).toString("hex") },
  };
  const shards = Object.fromEntries(
    products.map((product) => {
      const id = token();
      const cells = Array.from({ length: site.places }, () =>
        registration(
          product,
          id,
          token(),
          product === "finance" ? ledger : invoice,
        ),
      );
      return [product, { id, product, capacity: site.places, cells }];
    }),
  );
  const { accountId, databases, zone, places, kv: namespace } = site;
  return { accountId, databases, zone, places, namespace, keys, kv, shards };
}

// Use the same namespace compiler and wrapped keys as the hosted provisioner.
// SQL is generated exclusively from random tokens and sealed keys, never user input.
export function bootstrap(shards) {
  const registry = [],
    sql = {};
  for (const product of products) {
    const s = shards[product],
      schema = template(product);
    assert(
      s.product === product &&
        s.cells.length === s.capacity &&
        Number.isSafeInteger(s.capacity),
    );
    const statements = definition(s);
    registry.push(
      "INSERT INTO storage_shards(id,product,status,capacity) VALUES('" +
        s.id +
        "','" +
        product +
        "','building'," +
        s.capacity +
        ")",
    );
    for (const row of s.cells) {
      assert(row[1] === s.id && row[2] === product);
      statements.push(...schema.namespace(row[0]));
      let i = 0;
      registry.push(
        registerCell.replaceAll("?", () => {
          const v = row[i++];
          if (v === null) return "NULL";
          assert(typeof v === "string" && /^[a-zA-Z0-9+/=.-]+$/.test(v));
          return "'" + v + "'";
        }),
      );
    }
    sql[product] = statements.join(";\n") + ";\n";
  }
  sql.registry = registry.join(";\n") + ";\n";
  return sql;
}

export function configurations(site, state) {
  const { accountId, databases, zone, places, kv } = site;
  assert.deepEqual(
    { accountId, databases, zone, places, kv },
    {
      accountId: state.accountId,
      databases: state.databases,
      zone: state.zone,
      places: state.places,
      kv: state.namespace,
    },
    "Restore the original installation settings and keys.",
  );
  const base = json("apps/account/hosted/worker.example.json");
  const { compatibility_date, compatibility_flags, limits, observability } =
    base;
  const common = {
    account_id: accountId,
    compatibility_date,
    compatibility_flags,
    limits,
    observability,
    workers_dev: false,
    preview_urls: false,
  };
  const origins = Object.fromEntries(
    Object.entries({
      ACCOUNT_ORIGIN: "account",
      APP_ORIGIN: "finance",
      BUDGET_ORIGIN: "budget",
      INVOICER_ORIGIN: "invoicer",
      PORTAL_ORIGIN: "getfinance",
      BUDGET_PROMO_ORIGIN: "getbudget",
      INVOICER_MARKETING_ORIGIN: "getinvoicer",
    }).map(([key, host]) => [key, "https://" + host + "." + zone]),
  );
  const account = origins.ACCOUNT_ORIGIN;
  const db = (role, binding) => ({
    binding,
    database_name: name(role),
    database_id: databases[role],
  });
  const control = {
    ...db("control", "CONTROL"),
    migrations_dir: resolve("apps/account/hosted/migrations"),
  };
  const service = (binding, role) => ({ binding, service: name(role) });
  const assets = (directory) => ({
    ...base.assets,
    directory: resolve(directory),
  });
  const portal = {
    ...common,
    name: name("portal"),
    main: resolve("apps/account/src/worker.ts"),
    routes: Object.values(origins).map((url) => ({
      pattern: new URL(url).hostname,
      custom_domain: true,
    })),
    d1_databases: [control],
    assets: assets("dist/client"),
    triggers: base.triggers,
    services: [
      service("MELODY", "identity"),
      service("BUDGET_INVITE_MAIL", "mail"),
      service("BUDGET", "budget"),
      service("FINANCE_GROUP_shards", "finance"),
      service("INVOICER_ASSETS", "invoicer"),
    ],
    vars: {
      ...origins,
      SHARDED: "true",
      PRODUCT_ROUTES: true,
      CANONICAL_APP: "true",
      MELODY_CLIENT: "phooey-finance",
      SEPARATE_SIGNINS: "true",
      BUDGET_INVITES: "true",
      SUPPORT_EMAIL: site.sender,
      BUDGET_SOURCE_URL: site.source,
      SOURCE_URL: site.source,
      GOOGLE_LOGIN_CLIENT: site.googleLoginClient,
      APPLE_LOGIN_CLIENT: site.appleLoginClient,
      STRIPE_PRICE: site.stripe?.bundle || "",
      STRIPE_FINANCE_PRICE: site.stripe?.finance || "",
      STRIPE_BUDGET_PRICE: site.stripe?.budget || "",
    },
  };
  const budgetMail = {
    BUDGET_ORIGIN: origins.BUDGET_ORIGIN,
    BUDGET_MAIL_ADDRESS: site.budgetMailAddress,
  };
  const mail = {
    ...common,
    name: name("mail"),
    main: resolve("deployment/budget-invite-mail/worker.ts"),
    observability: { enabled: false },
    vars: {
      ...budgetMail,
      ACCOUNT_ORIGIN: account,
      RESEND_SENDER_ADDRESS: site.sender,
    },
  };
  const configs = { portal, mail };
  for (const product of products) {
    const budget = product === "budget",
      finance = product === "finance",
      id = state.shards[product].id;
    const queue = name(product) + "-jobs";
    const config = {
      ...common,
      name: name(product),
      main: resolve(
        budget
          ? "apps/budget/src/worker.ts"
          : "apps/account/src/" +
              (finance ? "finance" : "invoice") +
              "-group.ts",
      ),
      d1_databases: [control, db(product, "SHARD_" + id)],
      triggers: { crons: ["* * * * *"] },
      assets: assets(
        finance ? "dist/client" : "apps/" + product + "/dist-hosted",
      ),
      vars: budget
        ? {
            SHARDED: "true",
            PORTAL: account,
            FINANCE_ORIGIN: origins.APP_ORIGIN,
            ...budgetMail,
            BUDGET_PROMO_ORIGIN: origins.BUDGET_PROMO_ORIGIN,
          }
        : {
            ...origins,
            SHARDED: "true",
            PRODUCT_MODE: "shared",
            PRODUCT_TARGET: "phooey-group-" + product + "-shards",
            MEMBERS: {},
            SOURCE_URL: site.source,
          },
    };
    if (budget)
      config.assets.run_worker_first = [
        "/ready/*",
        "/api/*",
        "/mcp",
        "/oauth/*",
        "/.well-known/*",
      ];
    if (finance) {
      config.vars.SHARED_QUEUE_NAME = queue;
      config.services = [service("INVOICER", "invoicer")];
    }
    if (budget || finance) {
      config.r2_buckets = [
        {
          binding: budget ? "FILES" : "SHARED_FILES",
          bucket_name: name(product) + "-files",
        },
      ];
      config.queues = {
        producers: [{ binding: budget ? "JOBS" : "SHARED_JOBS", queue }],
        consumers: [
          {
            queue,
            max_batch_size: budget ? 1 : 5,
            max_retries: budget ? 4 : 5,
          },
        ],
      };
    }
    configs[product] = config;
  }
  if (site.merchantDatabaseId) {
    assert(!Object.values(databases).includes(site.merchantDatabaseId));
    for (const role of ["portal", "budget", "finance"])
      bindMerchants(
        configs[role],
        site.merchantDatabaseId,
        name("portal"),
        role === "portal",
      );
  }
  return configs;
}

export function clientSql(account) {
  const sql = readFileSync("apps/account/hosted/melody/client.sql", "utf8");
  const callback = "https://finance.phooey.foo/cloud/callback";
  assert(
    sql.includes(callback) && /^https:\/\/account\.[a-z0-9.-]+$/.test(account),
  );
  return sql.replace(callback, account + "/cloud/callback");
}

// Publish the unsubscribe endpoint before the private sign-in mail Worker.
const roles = ["identity", "invoicer", "finance", "budget", "mail", "portal"];
const configPath = (role) =>
  role === "identity"
    ? resolve(server, "self-host.json")
    : file(role + ".json");
const wr = (role, args, capture = false) =>
  execFileSync(
    resolve("node_modules/.bin/wrangler"),
    [...args, "--config", configPath(role)],
    {
      encoding: "utf8",
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    },
  );
function deploy(role, dry = false) {
  const args = ["deploy", "--minify"];
  if (dry) args.push("--dry-run");
  else args.push("--secrets-file", file(role + "-keys.json"));
  wr(role, args);
}
// A suite build replaces the gateway assets in dist/client. Refuse a mixed
// release or stale private settings if another build ran after the dry run.
function checkedInputs() {
  const hash = createHash("sha256");
  for (const path of [
    file("site.json"),
    file("installation.json"),
    ...roles.flatMap((role) => [configPath(role), file(role + "-keys.json")]),
    ...[
      "kv.json",
      "client.sql",
      "marker",
      "registry.sql",
      ...products.map((p) => p + ".sql"),
    ].map(file),
    "dist/client/index.html",
    "apps/invoicer/dist-hosted/index.html",
    "apps/budget/dist-hosted/index.html",
  ])
    hash.update(readFileSync(path));
  return hash.digest("hex");
}

// Keep household mail optional and separate from the account sign-in sender.
// Only the private Worker secrets file receives the operator-supplied key.
export function budgetSecrets(site, state) {
  return {
    ...state.keys.budget,
    ...(site.budgetResendKey && {
      RESEND_API_KEY: site.budgetResendKey,
      RESEND_SENDER_ADDRESS: site.sender,
    }),
  };
}

function build(site, state) {
  save(file("checked"), "pending");
  const configs = configurations(site, state);
  const account = configs.portal.vars.ACCOUNT_ORIGIN;
  const vars = {
    ...process.env,
    VITE_BUDGET_SOURCE_URL: site.source,
    VITE_FINANCE_URL: configs.portal.vars.APP_ORIGIN + "/",
    VITE_BUDGET_URL: configs.portal.vars.BUDGET_ORIGIN + "/auth/login",
  };
  const npm = (...args) =>
    execFileSync("npm", args, { stdio: "inherit", env: vars });
  npm("run", "build");
  // Some public pages have absolute links in their static HTML. Keep sign-in
  // and product navigation on this installation, including the Invoicer demo.
  const pages = resolve("dist/client/business");
  for (const entry of readdirSync(pages, { recursive: true })) {
    if (!entry.endsWith(".html")) continue;
    const path = resolve(pages, entry);
    const html = readFileSync(path, "utf8")
      .replaceAll(
        "https://finance.phooey.foo/cloud/signup",
        account + "/cloud/signup",
      )
      .replace(
        /https:\/\/(getfinance|getbudget|getinvoicer|finance|budget|invoicer|account)\.phooey\.foo\//g,
        (_, host) => "https://" + host + "." + site.zone + "/",
      );
    writeFileSync(path, html);
  }
  for (const app of ["budget", "invoicer"])
    npm("--prefix", "apps/" + app, "run", "build:hosted");
  install(dir);
  configs.identity = identityConfig({
    server,
    name: name("identity"),
    issuer: account,
    app: account,
    providers: {
      googleLoginClient: site.googleLoginClient,
      appleLoginClient: site.appleLoginClient,
      RESEND_SENDER_ADDRESS: site.sender,
    },
    kv: { id: site.kv },
    db: { uuid: site.databases.identity },
  });
  configs.identity.account_id = site.accountId;
  const mail = { RESEND_API_KEY: site.resendKey };
  const keys = { ...state.keys, budget: budgetSecrets(site, state), mail, identity: { ...mail } };
  if (site.appleSecret)
    keys.identity.APPLE_AUTH_CLIENT_SECRET = site.appleSecret;
  if (site.stripe)
    Object.assign(keys.portal, {
      STRIPE_SECRET: site.stripe.secret,
      STRIPE_WEBHOOK_SECRET: site.stripe.webhook,
    });
  for (const role of roles) {
    save(configPath(role), configs[role]);
    save(file(role + "-keys.json"), keys[role]);
    deploy(role, true);
  }
  save(
    file("kv.json"),
    Object.entries(state.kv).map(([key, value]) => ({ key, value })),
  );
  save(file("client.sql"), clientSql(account));
  save(file("marker"), "phooey-shared-finance-v1");
  for (const [key, sql] of Object.entries(bootstrap(state.shards)))
    save(file(key + ".sql"), sql);
  save(file("checked"), checkedInputs());
  console.log(
    "Six dry runs passed. Review the account, routes and bindings before installing.",
  );
}

function query(role, binding, sql) {
  const res = JSON.parse(
    wr(
      role,
      ["d1", "execute", binding, "--remote", "--json", "--command", sql],
      true,
    ),
  );
  assert(res.length && res.every((r) => r.success));
  return res.at(-1).results;
}
const control = (sql) => query("portal", "CONTROL", sql);
function storage(site, state) {
  // Fail before writing anything if a user pasted the wrong ID or reused storage.
  const dbs = JSON.parse(wr("portal", ["d1", "list", "--json"], true));
  for (const role of databaseNames) {
    assert(
      dbs.some((d) => d.name === name(role) && d.uuid === site.databases[role]),
      "Check D1 ID for " + role,
    );
    const binding =
      role === "control"
        ? "CONTROL"
        : role === "identity"
          ? "DB"
          : "SHARD_" + state.shards[role].id;
    const tables = query(
      role === "control" ? "portal" : role,
      binding,
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' LIMIT 1",
    );
    assert(!tables.length, "Expected empty database for " + role);
  }
  if (site.merchantDatabaseId) {
    assert(
      dbs.some(
        (d) =>
          d.name === name("portal") + "-merchants" &&
          d.uuid === site.merchantDatabaseId,
      ),
      "Check merchant database",
    );
    assert(
      !query(
        "portal",
        "MERCHANT_DB",
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'sqlite_*' LIMIT 1",
      ).length,
      "Expected empty merchant database",
    );
  }
  const kv = JSON.parse(wr("identity", ["kv", "namespace", "list"], true));
  assert(
    kv.some((k) => k.id === site.kv && k.title === name("identity")),
    "Check identity namespace",
  );
  assert(
    !JSON.parse(
      wr(
        "identity",
        ["kv", "key", "list", "--binding", "KV", "--remote"],
        true,
      ),
    ).length,
    "Expected empty KV",
  );
  const load = (role, binding, key) =>
    wr(role, [
      "d1",
      "execute",
      binding,
      "--remote",
      "--file",
      file(key + ".sql"),
    ]);
  wr("portal", ["d1", "migrations", "apply", "CONTROL", "--remote"]);
  wr("identity", ["d1", "migrations", "apply", "DB", "--remote"]);
  load("identity", "DB", "client");
  wr("identity", [
    "kv",
    "bulk",
    "put",
    file("kv.json"),
    "--binding",
    "KV",
    "--remote",
  ]);
  wr("finance", [
    "r2",
    "object",
    "put",
    name("finance") + "-files/.phooey-workspace-v1",
    "--file",
    file("marker"),
    "--remote",
  ]);
  for (const product of products)
    load(product, "SHARD_" + state.shards[product].id, product);
  load("portal", "CONTROL", "registry");
}

export function activate(shards) {
  const ids = products
    .map((p) => {
      const { id } = shards[p];
      assert(/^[0-9a-f]{16}$/.test(id));
      return "'" + id + "'";
    })
    .join(",");
  // One atomic transition, gated on a fresh successful probe of every private Worker.
  return (
    "UPDATE storage_shards SET status='ready' WHERE status='building' AND id IN (" +
    ids +
    ") AND 3=(SELECT count(*) FROM storage_shards s JOIN shard_probes p ON s.id=p.shard WHERE s.id IN (" +
    ids +
    ") AND p.checked BETWEEN unixepoch()-300 AND unixepoch() AND s.capacity=(SELECT count(*) FROM shard_cells WHERE shard=s.id AND workspace IS NULL))"
  );
}
export function firstAdmin(id) {
  assert(
    z.uuid().safeParse(id).success,
    "Enter the Account ID shown on your own account page.",
  );
  return (
    "INSERT INTO account_admins(customer) SELECT id FROM customers WHERE id='" +
    id +
    "' AND pending_free=0 AND EXISTS(SELECT 1 FROM login_identities WHERE customer=customers.id) AND NOT EXISTS(SELECT 1 FROM account_admins) RETURNING customer"
  );
}

if (import.meta.main) {
  process.umask(0o077);
  const [action, arg] = process.argv.slice(2);
  if (action === "init") init();
  else {
    const site = settings.parse(json(file("site.json")));
    const path = file("installation.json");
    if (action === "check") {
      if (!existsSync(path)) save(path, newInstallation(site), "wx");
      build(site, json(path));
    } else {
      const state = json(path),
        configs = configurations(site, state);
      assert(
        process.env.CLOUDFLARE_ACCOUNT_ID === site.accountId,
        "Set CLOUDFLARE_ACCOUNT_ID to the account you verified.",
      );
      assert(
        readFileSync(file("checked"), "utf8") === checkedInputs(),
        "Repeat check before continuing.",
      );
      for (const role of roles) {
        const cfg = json(configPath(role));
        assert(cfg.name === name(role) && cfg.account_id === site.accountId);
        if (role !== "identity")
          assert.deepEqual(
            cfg,
            configs[role],
            "Settings changed. Repeat check.",
          );
        else
          assert(
            cfg.vars.AUTH_SERVER_URL === configs.portal.vars.ACCOUNT_ORIGIN &&
              cfg.d1_databases[0].database_id === site.databases.identity &&
              cfg.kv_namespaces[0].id === site.kv,
          );
      }
      if (action === "storage") storage(site, state);
      else if (action === "services") {
        const registered = control(
          "SELECT id,product,capacity FROM storage_shards",
        );
        assert(
          registered.length === 3 &&
            products.every((p) =>
              registered.some(
                (s) =>
                  s.product === p &&
                  s.id === state.shards[p].id &&
                  s.capacity === site.places,
              ),
            ),
          "Check the installation against the original storage registry.",
        );
        for (const role of roles.slice(0, -1)) deploy(role);
      } else if (action === "publish") {
        control(activate(state.shards));
        const ready = control(
          "SELECT id,product FROM storage_shards WHERE status='ready'",
        );
        assert(
          ready.length === 3 &&
            products.every((p) =>
              ready.some((r) => r.product === p && r.id === state.shards[p].id),
            ),
          "Private Worker checks pending. Check logs and retry publish.",
        );
        deploy("portal");
        console.log(
          "Open " + configs.portal.vars.ACCOUNT_ORIGIN + "/cloud/signup",
        );
      } else if (action === "admin") {
        assert(
          control(firstAdmin(arg))[0]?.customer === arg,
          "No change. Check your verified Account ID and existing administrators.",
        );
        console.log(
          "Administrator access granted. Reload " +
            configs.portal.vars.ACCOUNT_ORIGIN +
            "/cloud/account",
        );
      } else
        throw Error("Choose init, check, storage, services, publish or admin.");
    }
  }
}
