import { workerModules } from "./worker-modules.mts";
// Run after building the Finance client and hosted Worker. All accounts,
// sessions and fixtures are disposable; Miniflare has no outbound network.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";

const host = "127.0.0.1";
const listener = createServer();
await new Promise((done) => listener.listen(0, host, done));
const { port } = listener.address();
await new Promise((done) => listener.close(done));
const origin = `https://${host}:${port}`;
const sub = {
  id: "sub_test",
  customer: "cus_test",
  status: "active",
  current_period_end: Math.floor(Date.now() / 1000) + 86400,
  cancel_at_period_end: false,
  latest_invoice: { status: "paid" },
  items: {
    data: [
      {
        id: "si_test",
        quantity: 1,
        price: {
          id: "finance",
          unit_amount: 1500,
          currency: "usd",
          active: true,
          recurring: { interval: "year", interval_count: 1 },
        },
      },
    ],
  },
};
const writes = [];
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host,
    port,
    https: true,
    cf: false,
    workers: [
      {
        name: "portal",
        modules: workerModules(),
        compatibilityDate: "2026-11-12",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: { CONTROL: "control", MERCHANT_DB: "catalog" },
        r2Buckets: ["MERCHANT_ICONS"],
        images: { binding: "IMAGES" },
        outboundService: async (request) => {
          const url = new URL(request.url);
          if (
            url.origin !== "https://api.stripe.com" ||
            url.pathname !== "/v1/subscriptions/sub_test"
          )
            return new Response("External requests disabled", { status: 403 });
          if (request.method === "POST") {
            writes.push(await request.text());
            sub.cancel_at_period_end = true;
          } else if (request.method === "DELETE") {
            writes.push("DELETE");
            sub.status = "canceled";
            sub.ended_at = Math.floor(Date.now() / 1000);
          }
          return Response.json(sub);
        },
        assets: {
          directory: "dist/client",
          binding: "ASSETS",
          run_worker_first: true,
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        bindings: {
          BUDGET_ORIGIN: "https://budget.example.test",
          STRIPE_PRICE: "bundle",
          STRIPE_FINANCE_PRICE: "finance",
          STRIPE_SECRET: "synthetic",
          APP_ORIGIN: origin,
          PORTAL_ORIGIN: "https://example.test",
          CANONICAL_APP: "true",
        },
      },
    ],
  }),
);
let browser;
try {
  await mf.ready;
  const db = await mf.getD1Database("CONTROL");
  for (const file of (await readdir("apps/account/hosted/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = await readFile(
      "apps/account/hosted/migrations/" + file,
      "utf8",
    );
    await db.exec(sql.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
  }
  await db.batch([
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('admin','admin-fixture','admin@example.test')",
    ),
    db.prepare("INSERT INTO account_admins VALUES('admin')"),
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('protected','protected-fixture','protected@example.test')",
    ),
    db.prepare(
      "INSERT INTO workspaces VALUES('protected-slot','https://slot.example.test','protected')",
    ),
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('temporary','https://accounts.google.com|synthetic','temporary@example.test')",
    ),
  ]);
  const session = randomBytes(32).toString("base64url");
  await db
    .prepare("INSERT INTO sessions VALUES(?,?,?,unixepoch()+86400)")
    .bind(createHash("sha256").update(session).digest("hex"), "admin", origin)
    .run();
  browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
  );
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await context.addCookies([
    {
      name: "__Host-phooey_session",
      value: session,
      url: origin + "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const capture = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("header")).toHaveCount(1);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize().width);
    if (process.env.PREVIEW_DIR)
      await page.screenshot({
        path: process.env.PREVIEW_DIR + "/" + name + ".png",
        fullPage: name.startsWith("delete-") || name.startsWith("deletion-"),
      });
  };
  const sizes = async (name) => {
    for (const width of [1440, 1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
      await capture(name + "-" + width);
      expect(
        await page
          .locator(".admin-nav a")
          .evaluateAll(
            (links) =>
              links[0].getBoundingClientRect().right <=
              links[1].getBoundingClientRect().left,
          ),
      ).toBe(true);
      expect(
        (await page.locator(".admin-search button").boundingBox()).height,
      ).toBeLessThanOrEqual(44);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  await page.goto(origin + "/admin");
  await expect(
    page.getByRole("heading", { name: "Hosted accounts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Administrator protected" }),
  ).toBeVisible();
  // Seven synthetic rows mirror the mix of providers in the directory.
  await db.batch([
    db.prepare(`INSERT INTO customers(id,subject,email) VALUES
      ('signup','signup','signup@example.test'), ('stripe','stripe','stripe@example.test'),
      ('apple','apple','apple@example.test'), ('pending','pending','pending@example.test')`),
    db.prepare(
      "INSERT INTO workspaces VALUES('budget-home','@home','signup'),('apple-home','@apple','apple'),('stripe-home','@stripe','stripe')",
    ),
    db.prepare(
      "UPDATE customers SET stripe_customer='cus_old',paid_until=1 WHERE id='signup'",
    ),
    db.prepare(
      "INSERT INTO product_trials VALUES('signup','budget',unixepoch(),unixepoch()+604800)",
    ),
    db.prepare(
      "UPDATE customers SET stripe_customer='cus_trial',subscription='sub_trial',trial_ends_at=unixepoch()+604800,paid_until=unixepoch()+604800 WHERE id='stripe'",
    ),
    db.prepare("INSERT INTO apple_customers VALUES('apple','old-token',0)"),
    db.prepare("UPDATE customers SET pending_free=1 WHERE id='pending'"),
  ]);
  await page.reload();
  await expect(
    page.getByRole("link", { name: /^Delete account / }),
  ).toHaveCount(6);
  await expect(
    page.getByRole("link", { name: "Delete account admin@example.test" }),
  ).toHaveCount(0);
  await sizes("deletion-accounts");
  for (const id of ["signup", "stripe", "apple"]) {
    await page
      .getByRole("link", { name: "Delete account " + id + "@example.test" })
      .click();
    await expect(
      page.getByLabel("Type DELETE WORKSPACE to confirm"),
    ).toBeVisible();
    if (id !== "signup") {
      await expect(page.getByRole("checkbox")).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await capture("delete-" + id + "-390");
      await page.setViewportSize({ width: 1280, height: 900 });
      await capture("delete-" + id + "-1280");
      await page
        .getByLabel("Type DELETE WORKSPACE to confirm")
        .fill("DELETE WORKSPACE");
      await page
        .getByRole("button", { name: "Delete account permanently" })
        .click();
      await expect(page.getByRole("checkbox")).not.toBeChecked();
    }
    await page.getByRole("link", { name: "Cancel" }).click();
  }
  expect(writes).toEqual([]);
  await page
    .getByRole("link", { name: "Delete account protected@example.test" })
    .click();
  await expect(
    page.getByText("Erase workspace protected-slot", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Type DELETE WORKSPACE to confirm"),
  ).toBeVisible();
  await capture("delete-review");
  await page.getByRole("link", { name: "Cancel" }).click();
  await page
    .getByRole("link", { name: "Delete account temporary@example.test" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Delete account" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "No financial workspace, Budget records or billing data will be changed.",
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByLabel("Type DELETE ACCOUNT to confirm")
    .fill("DELETE ACCOUNT");
  await page
    .getByRole("button", { name: "Delete account permanently" })
    .click();
  await expect(page).toHaveURL(origin + "/admin?deleted=1");
  await expect(page.getByRole("status")).toContainText(
    "Access is revoked immediately",
  );
  await expect
    .poll(
      async () =>
        (
          await db
            .prepare(
              "SELECT stage FROM suite_closures WHERE customer='temporary'",
            )
            .first()
        ).stage,
    )
    .toBe("complete");
  await page.reload();
  await expect(
    page.getByRole("row", { name: /temporary@example.test/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: /protected@example.test/ }),
  ).toBeVisible();
  expect(
    await db
      .prepare("SELECT owner FROM workspaces WHERE id='protected-slot'")
      .first(),
  ).toMatchObject({ owner: "protected" });
  await page.locator("#grant summary").click();
  const trial = page.getByRole("form", { name: "Grant a free trial" });
  await trial.getByLabel("Email address").fill("protected@example.test");
  await trial.getByLabel("Finance and Invoicer", { exact: true }).check();
  await trial.getByLabel("Trial days").fill("17");
  await trial.getByRole("button", { name: "Grant trial" }).click();
  await expect(page.getByRole("status")).toContainText(
    "17-day trial of Finance and Invoicer",
  );
  await expect(
    page.getByRole("row", { name: /protected@example.test/ }),
  ).toContainText("Finance and Invoicer trial ends");
  await page.setViewportSize({ width: 375, height: 780 });
  await page.locator("#grant summary").click();
  await expect(trial.getByLabel("Trial days")).toBeVisible();
  await capture("grant");
  await page.locator("#grant summary").click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await page
    .getByRole("link", { name: "Manage plan for protected@example.test" })
    .click();
  await expect(
    page.getByLabel("Finance and Invoicer", { exact: true }),
  ).toBeChecked();
  await capture("plan");
  await page.getByLabel("Days from today").fill("5");
  await page.getByRole("button", { name: "Review change" }).click();
  await expect(
    page.getByText("Stripe billing stays unchanged.", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirm plan change" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Plan updated for protected@example.test.",
  );
  expect(
    await db
      .prepare(
        "SELECT finance_trial_until-unixepoch() AS remaining FROM customers WHERE id='protected'",
      )
      .first("remaining"),
  ).toBeLessThanOrEqual(5 * 86400);
  await db
    .prepare(
      "UPDATE customers SET stripe_customer='cus_test',subscription='sub_test',plan='finance',paid_until=? WHERE id='protected'",
    )
    .bind(sub.current_period_end)
    .run();
  await page.goto(origin + "/admin");
  const manage = page.getByRole("link", {
    name: "Manage plan for protected@example.test",
  });
  await manage.click();
  const timing = page.getByLabel("End of billing period", { exact: false });
  const immediate = page.getByLabel("Immediately", { exact: true });
  const review = page.getByRole("button", { name: "Review cancellation" });
  await expect(timing).toBeChecked();
  await immediate.check();
  await review.click();
  await expect(
    page.getByRole("button", { name: "Cancel subscription now" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Go back" }).click();
  await timing.check();
  await review.click();
  expect(writes).toEqual([]);
  await page
    .getByRole("button", { name: "Confirm cancellation at period end" })
    .click();
  await expect(page.getByRole("status")).toHaveText(
    "Cancellation scheduled for protected@example.test.",
  );
  expect(writes).toEqual(["cancel_at_period_end=true"]);
  await manage.click();
  await expect(immediate).toBeChecked();
  await review.click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await page.getByRole("button", { name: "Cancel subscription now" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Subscription canceled for protected@example.test.",
  );
  expect(writes).toEqual(["cancel_at_period_end=true", "DELETE"]);
  await expect(
    page.getByRole("row", { name: /protected@example.test/ }),
  ).toContainText("Finance and Invoicer trial ends");
  await db.batch([
    db.prepare(`INSERT INTO customers(id,subject,email,budget_trial_until)
       VALUES('abe','abe','abigail@example.test',unixepoch()+604800),('ben','ben','benjamin@example.test',0),
       ('cam','cam','camille@example.test',0),('dan','dan','daniel@example.test',0),('eve','eve','eve@example.test',0)`),
    db.prepare(
      "INSERT INTO workspaces VALUES('green','@green','abe'),('fox','@fox','ben'),('ash','@ash','dan'),('lake','@lake','eve')",
    ),
    db.prepare(
      "INSERT INTO free_accounts(customer,granted_by,plan) VALUES('ben','admin','finance'),('dan','admin','bundle'),('eve','admin','budget')",
    ),
    db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<63)
     INSERT INTO customers(id,subject,email) SELECT 'user'||i,'user'||i,'user'||i||'@example.test' FROM n`),
  ]);
  await page.goto(origin + "/admin");
  await sizes("accounts");
  await page.getByRole("searchbox").fill("user");
  await page.getByRole("button", { name: "Search" }).click();
  const rows = page.locator("[data-directory] > *");
  await expect(rows).toHaveCount(50);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(rows).toHaveCount(63);
  await rows
    .last()
    .getByRole("link", { name: /Delete account/ })
    .click();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("user");
  await expect(rows).toHaveCount(13);
  await page.getByRole("link", { name: "Merchant icons" }).click();
  const catalog = await mf.getD1Database("MERCHANT_DB");
  await catalog
    .prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<54)
    INSERT INTO merchants(id,name,state) SELECT 'maple'||i,'Maple Coffee '||i,'review' FROM n`,
    )
    .run();
  await page.reload();
  await sizes("icons");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(rows).toHaveCount(50);
  await rows
    .nth(26)
    .getByRole("button", { name: /Edit icon/ })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("searchbox").fill("maple");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("link", { name: /Needs review/ }).click();
  await expect(rows).toHaveCount(25);
  const more = page.getByRole("link", { name: "Load more" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(50);
  await expect(rows.nth(25).getByRole("textbox")).toBeFocused();
  await page.route("**/admin?*page=3", (route) => route.abort(), { times: 1 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(rows).toHaveCount(4);
  await expect(page.getByRole("searchbox")).toHaveValue("maple");
  await rows.first().getByRole("textbox").fill("maple.example.org");
  await rows.first().getByRole("button", { name: "Approve" }).click();
  await expect(page).toHaveURL(/review.*q=maple.*page=3.*saved=1#merchant-50/);
  await expect(rows).toHaveCount(3);
  await page.goto(origin + "/admin?q=camille");
  await page
    .getByRole("link", { name: "Grant access to camille@example.test" })
    .click();
  const free = page.getByRole("form", { name: "Complimentary access" });
  await expect(free.getByLabel("Email address")).toHaveValue(
    "camille@example.test",
  );
  await db.prepare("INSERT INTO workspaces VALUES('sun','@sun',NULL)").run();
  await free.getByLabel("Finance and Invoicer", { exact: true }).check();
  await free
    .getByRole("button", { name: "Grant complimentary access" })
    .click();
  await expect(page.getByRole("searchbox")).toHaveValue("camille");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Finance and Invoicer · Complimentary");
  expect(errors).toEqual([]);
  console.log(
    "PASS: admin review, deletion, grants, plan edits, cancellation, filtered scrolling, keyboard loading and network fallback",
  );
  await context.close();
} finally {
  await browser?.close();
  await mf.dispose();
}
