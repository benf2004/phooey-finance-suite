import { phooeySender, senderBinding } from "../packages/shared/phooey-mail.ts";
import { bindMerchants } from "./merchant-bindings.mjs";
// Generate deployment configs only. This command never creates resources, uploads secrets, or deploys.
import { configureProducts } from "./product-groups.mjs";
import { logoKey } from "../packages/shared/logo-key.ts";
import { mailAddress } from "../packages/shared/budget-mail.ts";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const file = process.argv[2];
if (!file)
  throw Error(
    "Pass the path to your private hosted resource manifest. See docs/hosted-launch.md.",
  );
const m = JSON.parse(await readFile(file, "utf8"));
const logo = logoKey(m.logoDevPublishableKey);
if (m.logoDevPublishableKey && !logo)
  throw Error("Use a Logo.dev publishable key starting with pk_.");
const origin = (value) => {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.origin !== value)
    throw Error("Use a canonical HTTPS origin without a path.");
  return u.origin;
};
const base = JSON.parse(
  await readFile(resolve(root, "apps/account/hosted/worker.example.json"), "utf8"),
);
const out = resolve(process.argv[3] ?? resolve(root, ".private/hosted"));
await mkdir(out, { recursive: true, mode: 0o700 });
base.main = resolve(root, "apps/account/src/worker.ts");
base.assets.directory = resolve(root, "dist/client");
delete base.$schema;
const seen = new Set(),
  origins = new Set(),
  dbIds = new Set();
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function checkId(value) {
  value = String(value).toLowerCase();
  if (
    !uuid.test(value) ||
    dbIds.has(value) ||
    value === "a042ef56-cb1a-402a-b55b-375b31c08688"
  )
    throw Error("Each binding needs a distinct commercial database ID.");
  dbIds.add(value);
}
checkId(m.controlDatabaseId);
Object.assign(base.vars, {
  PORTAL_ORIGIN: origin(m.portalOrigin),
  APP_ORIGIN: m.appOrigin ? origin(m.appOrigin) : "",
  ACCOUNT_ORIGIN: m.accountOrigin ? origin(m.accountOrigin) : "",
  INVOICER_ORIGIN: m.invoicerOrigin ? origin(m.invoicerOrigin) : "",
  INVOICER_MARKETING_ORIGIN: m.invoicerMarketingOrigin ? origin(m.invoicerMarketingOrigin) : "",
  CANONICAL_APP: m.appOrigin ? "true" : "false",
  GOOGLE_LOGIN_CLIENT: m.googleLoginClient || "",
  APPLE_LOGIN_CLIENT: m.appleLoginClient || "",
  IDENTITY_ORIGIN: m.identityOrigin ? origin(m.identityOrigin) : "",
  IDENTITY_CLIENT: m.identityClient,
  STRIPE_PRICE: m.stripePrice,
  STRIPE_FINANCE_PRICE: m.stripeFinancePrice || "",
  STRIPE_UPGRADE_PORTAL: m.stripeUpgradePortal || "",
  STRIPE_BUDGET_PRICE: m.stripeBudgetPrice || "",
  STRIPE_PREVIOUS_PRICES: (m.previousStripePrices ?? []).join(","),
  SUPPORT_EMAIL: m.supportEmail || "",
});
base.vars.STRIPE_AUTOMATIC_TAX = m.automaticTax === true ? "true" : "false";
Object.assign(base.d1_databases[0], {
  database_id: m.controlDatabaseId,
  migrations_dir: resolve(root, "apps/account/hosted/migrations"),
});
if (!m.slots?.length) throw Error("Configure at least one beta workspace.");
const configs = [];

function register(name, url, config) {
  if (url === "https://finance.phooey.foo")
    throw Error("Use a new commercial hostname for this deployment.");
  if (origins.has(url)) throw Error("Workspace origins must be distinct.");
  origins.add(url);
  config.name = "phooey-hosted-" + name;
  if (new URL(url).hostname.endsWith(".workers.dev")) {
    if (!new URL(url).hostname.startsWith(config.name + "."))
      throw Error("The workers.dev address must match the Worker name.");
    config.workers_dev = true;
  } else
    config.routes = [{ pattern: new URL(url).hostname, custom_domain: true }];
  configs.push([name, config]);
}
register("portal", m.portalOrigin, structuredClone(base));
// Retry billing documents independently of the optional merchant collector.
configs[0][1].triggers.crons.push("4-59/5 * * * *");
configs[0][1].vars.SUITE_GIFT_CHECKOUT = m.giftCheckout === true ? "true" : "false";
if (m.melodyClient) {
  if (!m.appOrigin) throw Error("Configure the Finance app domain for Melody.");
  const gateway = configs[0][1];
  gateway.vars.MELODY_CLIENT = m.melodyClient;
  // Existing Phooey manifests store Melody's web client under Budget. Both
  // apps use that audience, but Google must identify each iOS app separately.
  const server = m.financeGoogleServerClient ?? m.budgetGoogleServerClient;
  if (server) {
    const google = await readFile(resolve(root, "apps/finance/ios/GoogleSignIn.xcconfig"), "utf8");
    const prefix = /^FINANCE_GOOGLE_CLIENT_PREFIX\s*=\s*(\d+-[a-z0-9]+)\s*$/m.exec(google)?.[1];
    const client = prefix + ".apps.googleusercontent.com";
    const project = /^(\d+)-[a-z0-9]+\.apps\.googleusercontent\.com$/.exec(server)?.[1];
    if (project && prefix?.startsWith(project + "-") && client !== server) {
      gateway.vars.FINANCE_GOOGLE_IOS_CLIENT = client;
      gateway.vars.FINANCE_GOOGLE_SERVER_CLIENT = server;
    } else if (m.financeGoogleServerClient) {
      throw Error("Use a Finance iOS client and a distinct web client from the same Google project.");
    }
  }
  gateway.services = [{ binding: "MELODY", service: "phooey-finance-melody" }];
}
if (m.appOrigin) {
  const app = origin(m.appOrigin);
  if (origins.has(app)) throw Error("Use separate marketing and app domains.");
  origins.add(app);
  if (m.attachAppDomain !== false)
    (configs[0][1].routes ??= []).push({ pattern: new URL(app).hostname, custom_domain: true });
}
if (m.accountEdge === true && !m.accountOrigin) throw Error("An account edge requires the dedicated account origin.");
if (m.accountOrigin) {
  const account = origin(m.accountOrigin);
  if (account !== "https://account.phooey.foo") throw Error("Use the dedicated Phooey Account domain.");
  if (!m.appOrigin || origins.has(account)) throw Error("Account requires a distinct Finance app domain.");
  origins.add(account);
  if (m.accountEdge === true) {
    configs.push(["account-edge", {
      name: "phooey-account-entry-stage",
      main: resolve(root,"deployment/account-edge/worker.ts"),
      compatibility_date: base.compatibility_date,
      workers_dev:false, preview_urls:false,
      routes:[{pattern:new URL(account).hostname,custom_domain:true}],
      services:[{binding:"GATEWAY",service:"phooey-hosted-portal"}],
      observability:{enabled:false},
    }]);
  } else (configs[0][1].routes ??= []).push({ pattern: new URL(account).hostname, custom_domain: true });
}
for (const host of [m.invoicerOrigin,m.invoicerMarketingOrigin].filter(Boolean)) {
  if (origins.has(origin(host))) throw Error("Use distinct Finance and Invoicer domains.");
  origins.add(origin(host));
  (configs[0][1].routes ??= []).push({pattern:new URL(origin(host)).hostname,custom_domain:true});
}
if(m.budgetPromoOrigin&&!m.budgetOrigin)throw Error("Enable Budget before adding its promo origin.");
const registry = [];
let budget;
if (m.budgetOrigin) {
  const host=origin(m.budgetOrigin), gateway=configs[0][1];
  if (!m.appOrigin || origins.has(host)) throw Error('Budget requires a separate domain and a suite app domain.');
  origins.add(host);
  gateway.vars.BUDGET_ORIGIN=host;
  if (m.budgetMailAddress !== undefined &&
      (typeof m.budgetMailAddress !== "string" || !mailAddress(host, m.budgetMailAddress)))
    throw Error("Set budgetMailAddress to the operator's legal name and physical postal address on one line.");
  // One-time expansion of active trials. Independent of the merchant collector.
  gateway.triggers.crons.push("2-59/5 * * * *");
  const google = await readFile(resolve(root, "apps/budget/ios/GoogleSignIn.xcconfig"), "utf8");
  const prefix = /^BUDGET_GOOGLE_CLIENT_PREFIX\s*=\s*(\d+-[a-z0-9]+)\s*$/m.exec(google)?.[1];
  if (prefix && m.budgetGoogleServerClient) {
    if (gateway.vars.FINANCE_GOOGLE_IOS_CLIENT === prefix + ".apps.googleusercontent.com")
      throw Error("Finance and Budget require distinct Google iOS clients.");
    gateway.vars.BUDGET_GOOGLE_IOS_CLIENT = prefix + ".apps.googleusercontent.com";
    gateway.vars.BUDGET_GOOGLE_SERVER_CLIENT = m.budgetGoogleServerClient;
  }
  if (m.budgetPromoOrigin) {
    const promo=origin(m.budgetPromoOrigin);
    if(origins.has(promo))throw Error("Choose a separate Budget promo domain.");
    origins.add(promo);
    gateway.vars.BUDGET_PROMO_ORIGIN=promo;
    (gateway.routes??=[]).push({pattern:new URL(promo).hostname,custom_domain:true});
  }
  if(m.budgetSourceUrl){
    if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[a-f0-9]{40}$/.test(m.budgetSourceUrl))
      throw Error("Set budgetSourceUrl to the public GitHub tree at the full release commit.");
    gateway.vars.BUDGET_SOURCE_URL=m.budgetSourceUrl;
  }
  (gateway.routes??=[]).push({pattern:new URL(host).hostname,custom_domain:true});
  (gateway.services??=[]).push({binding:'BUDGET',service:'phooey-hosted-budget'});
  if (m.cloudReserve?.length)
    gateway.services.push({ binding: "WORKSPACE_CAPACITY", service: "phooey-workspace-capacity" });
  const sender = m.budgetSenderAddress ?? (host === "https://budget.phooey.foo" ? phooeySender.email : undefined);
  if (sender !== undefined && (typeof sender !== "string" || sender.length > 254 ||
      !/^[a-z0-9_+-]+(?:[.][a-z0-9_+-]+)*@[a-z0-9-]+(?:[.][a-z0-9-]+)+$/i.test(sender) ||
      !mailAddress(host, m.budgetMailAddress)))
    throw Error("Budget mail requires a verified sender mailbox and the operator's postal address.");
  const queue='phooey-hosted-budget-jobs';
  budget={
    name:'phooey-hosted-budget',main:resolve(root,'apps/budget/src/worker.ts'),
    compatibility_date:base.compatibility_date,compatibility_flags:base.compatibility_flags,
    workers_dev:false,preview_urls:false,
    ...(sender && {send_email:senderBinding("BUDGET_EMAIL",sender)}),
    // Checkout and gift redemption require a 204 from the private readiness
    // handler. The SPA fallback would return index.html with status 200.
    assets:{...base.assets,html_handling:'auto-trailing-slash',run_worker_first:['/ready/*','/api/*','/mcp','/oauth/*','/.well-known/*'],directory:resolve(root,'apps/budget/dist-hosted')},
    vars: {
      BUDGET_ORIGIN: host,
      ...(sender && { BUDGET_SENDER_ADDRESS: sender }),
      ...(m.budgetMailAddress && { BUDGET_MAIL_ADDRESS: m.budgetMailAddress.trim() }),
      ...(logo && { LOGO_DEV_PUBLISHABLE_KEY: logo }),
      BUDGET_PROMO_ORIGIN: gateway.vars.BUDGET_PROMO_ORIGIN,
      PORTAL: m.accountOrigin || m.appOrigin,
      FINANCE_ORIGIN: m.appOrigin,
    },
    d1_databases:[structuredClone(base.d1_databases[0])],
    r2_buckets:[{binding:'FILES',bucket_name:'phooey-hosted-budget-files'}],
    queues:{producers:[{binding:'JOBS',queue}],consumers:[{queue,max_batch_size:1,max_retries:4}]},
    triggers:{crons:['* * * * *']},observability:base.observability,limits:base.limits
  };
  configs.push(['budget',budget]);
}
// The optional separate sign-in uses the same account and billing service,
// with a distinct Budget-only principal. Never enable the old prototype on
// the legacy Finance identity host; the persisted audience is immutable.
if (m.separateBudgetLogin === true) {
  if (!m.accountOrigin || !m.budgetOrigin || !m.melodyClient ||
      typeof m.budgetInviteMailService !== "string" ||
      !/^[a-z][a-z0-9-]{0,62}$/.test(m.budgetInviteMailService) ||
      /^phooey-hosted-|^phooey-finance-melody$/.test(m.budgetInviteMailService))
    throw Error("Separate Budget login requires the account host, Budget, identity provider and a dedicated verified invitation email service.");
  const gateway = configs[0][1];
  Object.assign(gateway.vars, { SEPARATE_SIGNINS: "true", BUDGET_INVITES: "true" });
  (gateway.services ??= []).push({ binding: "BUDGET_INVITE_MAIL", service: m.budgetInviteMailService });
} else if (m.budgetInviteMailService) {
  throw Error("Do not configure the invitation service until enabling separate Budget sign-ins.");
}
for (const slot of m.slots) {
  if (
    !/^[a-z][a-z0-9-]{0,23}$/.test(slot.id) ||
    ["portal", "resources", "providers", "portal-secrets", "factor-encryption", "budget-secret", "budget-bootstrap", "account-edge"].includes(slot.id) ||
    /-(?:finance|invoice|workspace)-secret$/.test(slot.id) || (budget && slot.id === "budget") ||
    seen.has(slot.id)
  )
    throw Error("Invalid or duplicated workspace ID.");
  seen.add(slot.id);
  checkId(slot.databaseId);
  const config = structuredClone(base),
    prefix = "phooey-hosted-" + slot.id;
  if (budget) {
    checkId(slot.budgetDatabaseId);
    config.vars.BUDGET_ORIGIN = origin(m.budgetOrigin);
    const binding='BUDGET_DB_'+slot.id.replaceAll('-','_');
    budget.d1_databases.push({binding,database_name:prefix+'-budget',database_id:slot.budgetDatabaseId,migrations_dir:resolve(root,'apps/budget/migrations')});
    registry.push(`INSERT INTO budget_households(id,binding,state) VALUES('${slot.id}','${binding}','ready') ON CONFLICT(id) DO NOTHING;`);
  }
  config.vars.WORKSPACE_ID = slot.id;
  if (logo) config.vars.LOGO_DEV_PUBLISHABLE_KEY = logo;
  config.vars.DEDICATED_FENCE = true;
  if (m.appOrigin && slot.shared?.mode !== "shared") {
    config.vars.CANONICAL_APP = "true";
    (configs[0][1].services ??= []).push({
      binding: "WORKSPACE_SERVICE_" + slot.id.replaceAll("-", "_"),
      service: prefix,
    });
  }
  config.d1_databases.push({
    binding: "DB",
    database_name: prefix + "-ledger",
    database_id: slot.databaseId,
    migrations_dir: resolve(root, "apps/finance/migrations"),
  });
  config.triggers.crons.push("47 6,18 * * *");
  config.r2_buckets = [{ binding: "FILES", bucket_name: prefix + "-files" }];
  // Closure refuses unverified or shared buckets. The slot Worker checks
  // this dedicated assignment and the control-plane owner before erasing.
  config.vars.SUITE_FILES_BUCKET = config.r2_buckets[0].bucket_name;
  config.vars.SUITE_HAS_INVOICER = String(Boolean(slot.invoiceDatabaseId));
  config.queues = {
    producers: [{ binding: "JOBS", queue: prefix + "-jobs" }],
    consumers: [{ queue: prefix + "-jobs", max_batch_size: 1, max_retries: 3 }],
  };
  if (slot.invoiceDatabaseId) {
    checkId(slot.invoiceDatabaseId);
    const invoiceName = prefix + "-invoicer";
    config.services = [{ binding: "INVOICER", service: invoiceName }];
    if (!(configs[0][1].services || []).some(s => s.binding === "INVOICER_ASSETS")) (configs[0][1].services ??= []).push({binding:"INVOICER_ASSETS",service:invoiceName});
    configs.push([slot.id + "-invoicer", {
      name: invoiceName, main: resolve(root, "apps/invoicer/src/worker/index.ts"),
      compatibility_date: base.compatibility_date, compatibility_flags: base.compatibility_flags,
      workers_dev: false, preview_urls: false,
      vars: { BUNDLE_PREFIX: m.invoicerOrigin ? `/w/${slot.id}` : "/invoicer", KEY_NAMESPACE: slot.id, PUBLIC_ORIGIN: m.invoicerOrigin || "" },
      assets: { ...base.assets, directory: resolve(root, "apps/invoicer/dist-hosted") },
      d1_databases: [{ binding: "DB", database_name: invoiceName, database_id: slot.invoiceDatabaseId, migrations_dir: resolve(root, "apps/invoicer/migrations") }]
    }]);
  }
  if (slot.origin === undefined && slot.shared) {
    // A migration descriptor only. The managed service stays private even
    // during a rollback to a dedicated deployment.
    config.name = prefix;
    configs.push([slot.id, config]);
  } else register(slot.id, origin(slot.origin), config);
  if (slot.shared === undefined) registry.push(
    "INSERT INTO workspaces(id,origin) VALUES('" +
      slot.id +
      "','" +
      slot.origin.replaceAll("'", "''") +
      "') ON CONFLICT(id) DO NOTHING;",
  );
}
if (new Set(configs.map(([,c])=>c.name)).size!==configs.length) throw Error("Duplicate service name");
await configureProducts({m,configs,root,out});
if (m.merchantDatabaseId) {
  checkId(m.merchantDatabaseId);
  if (m.merchantCollector === "budget") {
    if (!budget) throw Error("The selected merchant collector needs Budget.");
    budget.vars.MERCHANT_COLLECTOR = "budget";
  }
  for (const [name, config] of configs)
    if (
      config.main === base.main ||
      config === budget ||
      config.main === resolve(root, "apps/account/src/finance-group.ts")
    )
      bindMerchants(
        config,
        m.merchantDatabaseId,
        "phooey-hosted",
        name === "portal" && m.merchantCollector !== "budget",
      );
}
for (const [name, config] of configs)
  await writeFile(
    resolve(out, name + ".json"),
    JSON.stringify(config, null, 2) + "\n",
    { mode: 0o600 },
  );
await writeFile(resolve(out, "register.sql"), registry.join("\n") + "\n", {
  mode: 0o600,
});
console.log(
  "Created private portal and workspace configurations. Follow the migration and launch steps in docs/hosted-launch.md.",
);
