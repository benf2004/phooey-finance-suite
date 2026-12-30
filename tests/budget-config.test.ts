import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { billingCron } from "../apps/account/src/billing-payments";
import { trialUpgradeCron } from "../apps/account/src/trial-upgrades";

it("generates one private Budget service, verifies distinct DBs, and leaves existing registries intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "budget-manifest-"));
  const source = join(dir, "fixture.json");
  const slots = ["west", "east-a"].map((id) => ({
    id,
    origin: "https://" + id + ".test",
    databaseId: randomUUID(),
    invoiceDatabaseId: randomUUID(),
    budgetDatabaseId: randomUUID(),
  }));
  const manifest = {
    logoDevPublishableKey: "pk_test",
    merchantDatabaseId: undefined as string | undefined,
    appOrigin: "https://app.example.test",
    portalOrigin: "https://site.example.test",
    budgetOrigin: "https://budget.example.test",
    budgetSenderAddress: undefined as string | undefined,
    budgetMailAddress: "Example Co, 123 Example Road, Test City, NY 10001, USA",
    budgetPromoOrigin: "https://getbudget.example.test",
    budgetSourceUrl: "https://github.com/owner/suite/tree/" + "a".repeat(40),
    controlDatabaseId: randomUUID(),
    slots,
  };
  const generate = () => {
    writeFileSync(source, JSON.stringify(manifest));
    execFileSync(
      process.execPath,
      ["scripts/configure-hosted.mjs", source, dir],
      { stdio: "pipe" },
    );
  };
  const file = (name: string) =>
    JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
  try {
    generate();
    const budget = file("budget"),
      portal = file("portal");
    expect(budget.send_email).toBeUndefined();
    expect(budget.vars.BUDGET_SENDER_ADDRESS).toBeUndefined();
    manifest.budgetSenderAddress="sender@example.test";
    generate();
    expect(file("budget").send_email).toEqual([{name:"BUDGET_EMAIL",allowed_sender_addresses:["sender@example.test"]}]);
    expect(file("budget").vars.BUDGET_SENDER_ADDRESS).toBe("sender@example.test");
    expect(file("portal").send_email).toBeUndefined();
    manifest.budgetSenderAddress="sender@example.test\nBcc: outsiders@example.com";
    expect(generate).toThrow();
    manifest.budgetSenderAddress=undefined;
    expect(budget.vars.BUDGET_MAIL_ADDRESS).toBe(manifest.budgetMailAddress);
    expect(portal.vars).not.toHaveProperty("BUDGET_MAIL_ADDRESS");
    const address = manifest.budgetMailAddress;
    manifest.budgetMailAddress = "Example Co\n123 Example Road";
    expect(generate).toThrow();
    manifest.budgetMailAddress = address;
    expect(budget.vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(file("west").vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(file("east-a").vars.LOGO_DEV_PUBLISHABLE_KEY).toBe("pk_test");
    expect(portal.vars).not.toHaveProperty("LOGO_DEV_PUBLISHABLE_KEY");
    expect(file("west-invoicer").vars).not.toHaveProperty("LOGO_DEV_PUBLISHABLE_KEY");
    manifest.logoDevPublishableKey = "sk_invalid";
    expect(generate).toThrow();
    manifest.logoDevPublishableKey = "pk_test";
    expect(portal.vars.BUDGET_PROMO_ORIGIN).toBe(manifest.budgetPromoOrigin);
    expect(budget.vars.BUDGET_PROMO_ORIGIN).toBe(manifest.budgetPromoOrigin);
    expect(portal.vars.BUDGET_SOURCE_URL).toBe(manifest.budgetSourceUrl);
    expect(portal.routes).toContainEqual({
      pattern: "getbudget.example.test",
      custom_domain: true,
    });
    expect(portal.services).toContainEqual({
      binding: "BUDGET",
      service: budget.name,
    });
    expect(budget.workers_dev).toBe(false);
    expect(budget.routes).toBeUndefined();
    expect(portal.triggers.crons).toContain(billingCron);
    expect(file("west").triggers.crons).not.toContain(billingCron);
    expect(portal.triggers.crons).toContain(trialUpgradeCron);
    expect(budget.triggers.crons).not.toContain(trialUpgradeCron);
    expect(file("west").triggers.crons).not.toContain(trialUpgradeCron);
    expect(
      budget.d1_databases.map((d: { database_id: string }) => d.database_id),
    ).toEqual([
      manifest.controlDatabaseId,
      ...slots.map((s) => s.budgetDatabaseId),
    ]);
    expect(file("west").d1_databases).toHaveLength(2);
    const { raw } = sqlite("apps/account/hosted/migrations");
    const sql = readFileSync(join(dir, "register.sql"), "utf8");
    raw.exec(sql);
    raw.exec("UPDATE budget_households SET state='retired' WHERE id='west'");
    raw.exec(sql);
    expect(
      raw.prepare("SELECT count(*) n FROM budget_households").get()?.n,
    ).toBe(2);
    expect(
      raw.prepare("SELECT state FROM budget_households WHERE id='west'").get()
        ?.state,
    ).toBe("retired");
    raw.close();
    manifest.merchantDatabaseId = slots[1].databaseId;
    expect(generate).toThrow();
    manifest.merchantDatabaseId = randomUUID();
    generate();
    for (const worker of ["portal", "budget", "west", "east-a"]) {
      const config = file(worker);
      expect(config.d1_databases.at(-1)).toMatchObject({
        binding: "MERCHANT_DB",
        database_id: manifest.merchantDatabaseId,
      });
      expect(config.r2_buckets.at(-1).binding).toBe("MERCHANT_ICONS");
      expect(config.images.binding).toBe("IMAGES");
      expect(config.triggers.crons.includes("*/5 * * * *")).toBe(
        worker === "portal",
      );
    }
    expect(JSON.stringify(file("west-invoicer"))).not.toContain("MERCHANT_DB");
    Object.assign(manifest, {merchantCollector: "budget"});
    generate();
    expect(file("budget").vars.MERCHANT_COLLECTOR).toBe("budget");
    expect(file("portal").triggers.crons).not.toContain("*/5 * * * *");
    expect(file("portal").triggers.crons).toContain(trialUpgradeCron);
    const promo = manifest.budgetPromoOrigin;
    manifest.budgetPromoOrigin = manifest.budgetOrigin;
    expect(generate).toThrow();
    manifest.budgetPromoOrigin = promo;
    manifest.budgetSourceUrl = "https://github.com/owner/suite/tree/main";
    expect(generate).toThrow();
    manifest.budgetSourceUrl =
      "https://github.com/owner/suite/tree/" + "a".repeat(40);
    slots[1].budgetDatabaseId = slots[0].databaseId;
    expect(generate).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps the dedicated account custom domain on its private edge and retains provisioned reviewer bindings",()=>{
 const dir=mkdtempSync(join(tmpdir(),"account-edge-manifest-"));
 try{
  const slots=["beta01","reviewer01"].map(id=>({id,origin:"https://"+id+".example.test",databaseId:randomUUID(),invoiceDatabaseId:randomUUID(),budgetDatabaseId:randomUUID()}));
  const manifest={appOrigin:"https://finance.phooey.foo",portalOrigin:"https://getfinance.phooey.foo",accountOrigin:"https://account.phooey.foo",accountEdge:true,budgetOrigin:"https://budget.phooey.foo",melodyClient:"phooey-finance",separateBudgetLogin:true,budgetInviteMailService:"phooey-budget-invite-mail",controlDatabaseId:randomUUID(),slots};
  const source=join(dir,"fixture.json");writeFileSync(source,JSON.stringify(manifest));
  execFileSync(process.execPath,["scripts/configure-hosted.mjs",source,dir],{stdio:"pipe"});
  const file=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
  const portal=file("portal"),edge=file("account-edge"),budget=file("budget");
  expect(portal.routes).not.toContainEqual({pattern:"account.phooey.foo",custom_domain:true});
  expect(edge.routes).toEqual([{pattern:"account.phooey.foo",custom_domain:true}]);
  expect(edge.services).toEqual([{binding:"GATEWAY",service:"phooey-hosted-portal"}]);
  expect(portal.services).toContainEqual({binding:"WORKSPACE_SERVICE_reviewer01",service:"phooey-hosted-reviewer01"});
  expect(portal.services).toContainEqual({binding:"BUDGET_INVITE_MAIL",service:"phooey-budget-invite-mail"});
  expect(portal.vars.SEPARATE_SIGNINS).toBe("true");
  expect(budget.d1_databases.some((d:any)=>d.binding==="BUDGET_DB_reviewer01"&&d.database_id===slots[1].budgetDatabaseId)).toBe(true);
  const privateMail=JSON.parse(readFileSync("deployment/budget-invite-mail/wrangler.jsonc","utf8"));
  expect(budget.send_email).toEqual([{name:"BUDGET_EMAIL",allowed_sender_addresses:["budget@notify2.phooey.foo"]}]);
  expect(budget.vars.BUDGET_SENDER_ADDRESS).toBe("budget@notify2.phooey.foo");
  expect(privateMail.send_email).toEqual(budget.send_email);
  expect(privateMail.vars.BUDGET_SENDER_ADDRESS).toBe(budget.vars.BUDGET_SENDER_ADDRESS);
  expect(privateMail).toMatchObject({workers_dev:false,preview_urls:false,routes:[]});
  expect(budget.vars.PORTAL).toBe("https://account.phooey.foo");
  const mail=JSON.parse(readFileSync("deployment/budget-invite-mail/wrangler.jsonc","utf8"));
  expect(mail.vars.BUDGET_ORIGIN).toBe(budget.vars.BUDGET_ORIGIN);
 }finally{rmSync(dir,{recursive:true,force:true})}
});

it("pairs distinct Finance and Budget iOS clients with the same Google web audience", () => {
  const dir = mkdtempSync(join(tmpdir(), "finance-google-"));
  const source = join(dir, "fixture.json");
  const ios = (app: "finance" | "budget") => {
    const settings = readFileSync("apps/" + app + "/ios/GoogleSignIn.xcconfig", "utf8");
    const prefix = /^\w+_GOOGLE_CLIENT_PREFIX\s*=\s*(\d+-[a-z0-9]+)\s*$/m.exec(settings)?.[1];
    expect(prefix).toBeTruthy();
    return prefix + ".apps.googleusercontent.com";
  };
  const finance = ios("finance"), budget = ios("budget");
  const web = finance.split("-")[0] + "-web.apps.googleusercontent.com";
  const generate = (budgetGoogleServerClient: string, financeGoogleServerClient?: string) => {
    writeFileSync(source, JSON.stringify({
      appOrigin: "https://finance.example.test",
      portalOrigin: "https://site.example.test",
      budgetOrigin: "https://budget.example.test",
      melodyClient: "phooey-finance",
      budgetGoogleServerClient, financeGoogleServerClient,
      controlDatabaseId: randomUUID(),
      slots: [{
        id: "west", origin: "https://west.example.test", databaseId: randomUUID(),
        invoiceDatabaseId: randomUUID(), budgetDatabaseId: randomUUID(),
      }],
    }));
    execFileSync(process.execPath, ["scripts/configure-hosted.mjs", source, dir], { stdio: "pipe" });
    return JSON.parse(readFileSync(join(dir, "portal.json"), "utf8")).vars;
  };
  try {
    expect(finance).not.toBe(budget);
    expect(generate(web)).toMatchObject({
      FINANCE_GOOGLE_IOS_CLIENT: finance, FINANCE_GOOGLE_SERVER_CLIENT: web,
      BUDGET_GOOGLE_IOS_CLIENT: budget, BUDGET_GOOGLE_SERVER_CLIENT: web,
    });
    const other = "999-other.apps.googleusercontent.com";
    expect(generate(other)).not.toHaveProperty("FINANCE_GOOGLE_IOS_CLIENT");
    expect(generate(other, web).FINANCE_GOOGLE_SERVER_CLIENT).toBe(web);
    expect(() => generate(web, other)).toThrow();
    expect(() => generate(web, finance)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
