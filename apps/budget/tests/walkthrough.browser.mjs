// Run from the repository root with node apps/budget/tests/walkthrough.browser.mjs.
// Use Budget’s real forms and change model with a synthetic, in-memory household.
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { watch: null, hmr: false, host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const { initial } = await server.ssrLoadModule("/src/initial.ts");
  const { applyDemo, demo } = await server.ssrLoadModule("/src/api.ts");
  const home = { id: "home", name: "Sample household", role: "owner" };
  const session = {
    hosted: true,
    budgetOnly: true,
    userId: "member",
    name: "Sample user",
    households: [home],
  };
  let data = initial();
  let visits = 0;
  let writes = 0;
  let tour = { status: "active", step: null, revision: 1 };
  let bank = { connected: false };
  const bankActions = [];
  const token = "synthetic-token-for-budget-test";
  const errors = [];
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().route("https://bridge.simplefin.org/**", (route) =>
    route.fulfill({
      body: "Simulated SimpleFIN Bridge",
      contentType: "text/html",
    }),
  );
  await page.route("**/api/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/bootstrap")
      return route.fulfill({ json: { hosted: true } });
    if (path === "/api/session") return route.fulfill({ json: session });
    if (path === "/api/households/home/data")
      return route.fulfill({ json: data });
    if (path === "/api/households/shared/data")
      return route.fulfill({ json: demo() });
    if (path.endsWith("/members") || path.endsWith("/invitations"))
      return route.fulfill({ json: [] });
    if (path.endsWith("/connections"))
      return route.fulfill({ json: { grants: [], audit: [], consent: null } });
    if (path.endsWith("/jobs")) {
      const jobs = bank.selected?.length
        ? [
            {
              id: "sample-sync",
              kind: "sync",
              status: "complete",
              updated: Math.floor(Date.now() / 1000),
              processed: 1,
              total: 1,
            },
          ]
        : [];
      return route.fulfill({ json: { jobs } });
    }
    if (path.endsWith("/connection")) {
      if (req.method() === "POST") {
        bankActions.push("connect");
        if (req.postDataJSON().token !== token) errors.push("Unexpected token");
        bank = {
          connected: true,
          generation: "sample-bank",
          status: "selecting",
          accounts: [
            {
              id: "sample-account",
              name: "Checking",
              currency: "USD",
              institution: "Sample Bank",
            },
          ],
        };
      }
      return route.fulfill({ json: bank });
    }
    if (path.endsWith("/connection/select")) {
      bankActions.push("select");
      const { accountIds } = req.postDataJSON();
      bank = { ...bank, status: "connected", selected: accountIds };
      data = { ...demo(), revision: data.revision + 1 };
      return route.fulfill({ json: { jobId: "sample-sync" } });
    }
    if (path.endsWith("/connection/refresh")) {
      bankActions.push("refresh");
      return route.fulfill({ json: { jobId: "sample-refresh" } });
    }
    if (path === "/api/households/home/actions") {
      writes++;
      const { action } = req.postDataJSON();
      data = applyDemo(data, action);
      return route.fulfill({ json: data });
    }
    if (path === "/api/walkthrough") {
      const input = req.postDataJSON();
      if (req.postData().includes(token))
        errors.push("Token leaked to walkthrough");
      if (input.action === "visit") visits++;
      else {
        if (input.revision !== tour.revision) errors.push("Stale progress");
        tour = {
          step: input.step ?? tour.step,
          revision: tour.revision + 1,
          status: {
            start: "active",
            resume: "active",
            progress: "active",
            finish: "completed",
            skip: "skipped",
            dismiss: "paused",
          }[input.action],
        };
      }
      return route.fulfill({ json: tour });
    }
    return route.abort();
  });
  const dialog = page.getByRole("dialog");
  const guide = page.locator(".web-tour-card, .web-tour-resume");
  const button = (name, scope = page) =>
    scope.getByRole("button", { name, exact: true });
  const follow = async (name) => button(name, guide).click();
  const capture = async (name) => {
    if (process.env.PHOOEY_REVIEW)
      await page.screenshot({
        path: `${process.env.PHOOEY_REVIEW}/budget-setup-${page.viewportSize().width}-${name}.png`,
        animations: "disabled",
      });
  };
  const spotlight = async (target) => {
    await expect(target).toHaveAttribute("data-walkthrough-active", "");
    const ring = page.locator(".web-tour-spotlight");
    await expect(ring).toBeVisible();
    await expect
      .poll(async () => {
        const box = await target.boundingBox();
        const light = await ring.boundingBox();
        const card = await guide.boundingBox();
        if (!box || !light || !card) return false;
        const centerX = box.x + box.width / 2;
        const centerY = box.y + box.height / 2;
        return (
          light.x <= centerX &&
          light.y <= centerY &&
          light.x + light.width >= centerX &&
          light.y + light.height >= centerY &&
          (card.y + card.height <= box.y ||
            card.y >= box.y + box.height ||
            card.x + card.width <= box.x ||
            card.x >= box.x + box.width)
        );
      })
      .toBe(true);
  };
  const fits = async (locator) => {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    expect(
      await locator.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  };

  await page.goto(origin + "/#budget");
  await expect(guide).toContainText("Add your first account");
  await expect(guide).toContainText("use SimpleFIN to import");
  await expect(page.locator(".home-setup")).toHaveCount(0);
  await spotlight(button("Add account"));
  await capture("start");
  await fits(guide);
  await button("Add account").click();
  await button("Checking account", dialog).click();
  await expect(dialog).toContainText("Step 1 of 6");
  await button("Add account", dialog).click();
  await expect(dialog.getByLabel("Account name")).toBeFocused();
  await capture("dialog");
  await button("Cancel", dialog).click();
  await expect(guide).toContainText("Step 1 of 6");
  expect(writes).toBe(0);
  await follow("Open account form");
  await button("Checking account", dialog).click();
  await dialog.getByLabel("Account name").fill("Household checking");
  await expect(dialog.getByLabel("Opening balance")).toHaveAttribute(
    "data-walkthrough-active",
    "",
  );
  await button("Add account", dialog).click();
  await expect(guide).toContainText("Sync with SimpleFIN");
  await expect(page).toHaveURL(origin + "/#budget");
  await spotlight(button("Connections"));
  await capture("saved");
  await follow("Go to Transactions");
  await expect(guide).toContainText("Record a purchase");
  await spotlight(button("Add transaction"));
  await button("Add transaction").click();
  await dialog.getByLabel("Amount (USD)", { exact: true }).fill("2.75");
  const payee = dialog.getByRole("combobox", { name: "Payee", exact: true });
  await payee.fill("Bus fare");
  await payee.press("Tab");
  await page.route(
    "**/api/households/home/actions",
    (route) => route.fulfill({ status: 400, json: { error: "Try again" } }),
    { times: 1 },
  );
  await button("Add transaction", dialog).click();
  await expect(dialog).toContainText("Try again");
  await expect(dialog).toContainText("Step 3 of 6");
  await expect(payee).toHaveValue("Bus fare");
  await button("Add transaction", dialog).click();
  await spotlight(button("Organize"));
  await button("Organize").click();
  await spotlight(button("Payees"));
  await button("Payees").click();
  await spotlight(button("Add payee"));
  await button("Add payee").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Bakery");
  await button("Save payee", dialog).click();
  await follow("Go to Budget");
  await spotlight(button("Set up budget"));
  await button("Set up budget").click();
  await button("Continue", dialog).click();
  await expect(dialog).toContainText("Step 5 of 6");
  await dialog.getByPlaceholder("Search or create a category").fill("Food");
  await button("Create category Food", dialog).click();
  await expect(dialog.getByLabel("Food limit")).toHaveAttribute(
    "data-walkthrough-active",
    "",
  );
  await dialog.getByLabel("Food limit").fill("150");
  await button("Save limit", dialog).click();
  await follow("Go to Reports");
  await expect(
    page.getByRole("group", { name: "Report", exact: true }),
  ).toBeVisible();
  await spotlight(button("Cash flow"));
  await button("Cash flow").click();
  await spotlight(button("Spending"));
  await follow("Finish");
  await expect.poll(() => tour.status).toBe("completed");
  await expect(guide).toHaveCount(0);
  expect(writes).toBe(4);
  expect(bankActions).toEqual([]);

  // Use synthetic responses for both Bridge and the bank API. The guide
  // must never submit a credential, select accounts or trigger a sync.
  data = initial();
  tour = { status: "active", step: null, revision: 1 };
  await page.goto(origin + "/#budget");
  await page.reload();
  await follow("Use SimpleFIN");
  await expect(page).toHaveURL(origin + "/#connections");
  const bridge = page.getByRole("link", { name: "SimpleFIN Bridge" });
  await spotlight(bridge);
  await capture("bridge");
  const popup = page.waitForEvent("popup");
  await bridge.click();
  await (await popup).close();
  const password = page.getByLabel("SimpleFIN setup token");
  await spotlight(password);
  await capture("token");
  await password.fill(token);
  await spotlight(button("Connect SimpleFIN"));
  await expect(guide).not.toContainText(token);
  expect(bankActions).toEqual([]);
  await page.route(
    "**/api/households/home/connection",
    (route) =>
      route.fulfill({ status: 400, json: { error: "Try a new token" } }),
    { times: 1 },
  );
  await button("Connect SimpleFIN").click();
  await expect(
    page.getByText("Try a new token", { exact: true }),
  ).toBeVisible();
  await expect(password).toHaveValue("");
  await page.setViewportSize({ width: 390, height: 844 });
  await spotlight(bridge);
  await capture("bridge");
  await follow("I have a setup token");
  await spotlight(password);
  await expect(password).toBeFocused();
  await password.fill(token);
  await spotlight(button("Connect SimpleFIN"));
  await follow("Skip step");
  await expect(page).toHaveURL(origin + "/#connections");
  await expect(password).toHaveValue(token);
  await follow("Back");
  await spotlight(button("Connect SimpleFIN"));
  await button("Connect SimpleFIN").click();
  await spotlight(page.getByRole("region", { name: "Bank accounts" }));
  await expect(guide).toContainText("Choose accounts to share");
  await page.getByRole("checkbox", { name: /Checking/ }).check();
  await spotlight(page.locator(".bank-footer"));
  await capture("save-sync");
  await page.setViewportSize({ width: 1280, height: 720 });
  await spotlight(page.locator(".bank-footer"));
  await capture("save-sync");
  await expect(guide).toContainText("Save and sync");
  expect(bankActions).toEqual(["connect"]);
  await page.route(
    "**/api/households/home/connection/select",
    (route) =>
      route.fulfill({ status: 400, json: { error: "Check the dates" } }),
    { times: 1 },
  );
  await button("Save and sync").click();
  await expect(
    page.getByText("Check the dates", { exact: true }),
  ).toBeVisible();
  await expect(guide).toContainText("Step 2 of 6");
  await button("Save and sync").click();
  await expect(guide).toContainText("Record a purchase");
  await expect(page).toHaveURL(origin + "/#connections");
  expect(bankActions).toEqual(["connect", "select"]);
  await follow("Skip walkthrough");
  await expect.poll(() => tour.status).toBe("skipped");

  tour = { status: "active", step: "simplefin", revision: 7 };
  await page.reload();
  await spotlight(button("Refresh now"));
  await capture("connected");
  await expect(guide).toContainText("Your bank is connected");
  expect(bankActions).toEqual(["connect", "select"]);
  await button("Refresh now").click();
  await expect(guide).toContainText("Record a purchase");
  expect(bankActions).toEqual(["connect", "select", "refresh"]);
  await follow("Skip walkthrough");
  await expect.poll(() => tour.status).toBe("skipped");

  // Household changes and silent role refreshes remount the workspace, but
  // neither is a new visit. Use the latest step and the new permissions.
  const shared = { id: "shared", name: "Shared budget", role: "viewer" };
  session.households.push(shared);
  tour = { status: "active", step: null, revision: 1 };
  await page.reload();
  await follow("Go to Accounts");
  await follow("Next");
  await expect(guide).toContainText("Your bank is connected");
  await expect.poll(() => tour.step).toBe("simplefin");
  const beforeSwitch = visits;
  await button("Settings").click();
  await button("Household & sharing").click();
  await page.getByRole("button", { name: /Shared budget/ }).click();
  await expect(guide).toContainText("Find a transaction");
  await follow("Go to Transactions");
  await expect(button("Add transaction")).toHaveCount(0);
  await follow("Next");
  await expect(guide).toContainText("Look up a payee");
  shared.role = "editor";
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(guide).toContainText("Manage your payees");
  expect(visits).toBe(beforeSwitch);
  await follow("Skip walkthrough");
  await expect.poll(() => tour.status).toBe("skipped");
  session.households.pop();

  // A new member can explore a populated household without duplicating setup.
  for (const role of ["viewer", "editor"]) {
    home.role = role;
    data = demo();
    tour = { status: "active", step: null, revision: 1 };
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(guide).toContainText("Step 1 of 5");
    await follow("Go to Accounts");
    await expect(guide).toContainText("Explore household accounts");
    await follow("Next");
    await follow("Go to Transactions");
    await fits(guide);
    if (role === "viewer") {
      await expect(button("Add transaction")).toHaveCount(0);
      await expect(guide).toContainText("Filters");
      await spotlight(button("Filters"));
      await follow("Next");
      await spotlight(button("More pages"));
      await capture("more");
      await follow("Go to Payees");
      await expect(button("Add payee")).toHaveCount(0);
      await expect(page.getByLabel("Search payees and aliases")).toBeVisible();
      await follow("Next");
      await follow("Go to Budget");
      await expect(guide).toContainText("Review spending limits");
      await follow("Next");
      await follow("Go to Reports");
      await follow("Finish");
      await expect.poll(() => tour.status).toBe("completed");
      await button("More pages").click();
      await button("Settings").click();
      await button("Replay walkthrough").click();
      await expect(guide).toContainText("Explore household accounts");
      await follow("Skip walkthrough");
    } else {
      await button("Add transaction").click();
      await payee.fill("Keep my edits");
      await payee.press("Tab");
      await fits(dialog.locator(".web-tour"));
      await button("Skip walkthrough", dialog).click();
      await expect(payee).toHaveValue("Keep my edits");
      await button("Cancel", dialog).click();
    }
    await expect.poll(() => tour.status).toBe("skipped");
    await expect(guide).toHaveCount(0);
  }
  expect(writes).toBe(4);

  // Restoring an editor's progress after a role change must use viewer actions.
  home.role = "viewer";
  tour = { status: "resume", step: "transaction", revision: 5 };
  await page.reload();
  await follow("Maybe later");
  await expect.poll(() => tour.status).toBe("paused");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Transactions", exact: true }),
  ).toBeVisible();
  await expect(guide).toHaveCount(0);
  await button("More pages").click();
  await button("Settings").click();
  await button("Resume walkthrough").click();
  await expect(guide).toContainText("Find a transaction");
  await follow("Go to Transactions");
  await expect(button("Add transaction")).toHaveCount(0);
  await follow("Skip walkthrough");
  await expect.poll(() => tour.status).toBe("skipped");

  home.role = "editor";
  data = initial();
  tour = { status: "manual", step: null, revision: 0 };
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(origin + "/#settings");
  await page.reload();
  await button("Start walkthrough").click();
  await fits(guide);
  await expect(button("Use SimpleFIN")).toHaveCount(0);
  await follow("Skip step");
  await expect(guide).toContainText("Transactions need an account");
  await follow("Next");
  await follow("Go to Payees");
  await fits(guide);
  await follow("Skip walkthrough");
  await expect.poll(() => tour.status).toBe("skipped");
  const beforeDemo = visits;
  await page.goto(origin + "/#demo/settings");
  await button("More pages").click();
  await expect(button("Exit sample")).toBeVisible();
  await expect(page.locator(".web-tour-settings")).toHaveCount(0);
  expect(visits).toBe(beforeDemo);
  expect(writes).toBe(4);
  expect(errors).toEqual([]);
} finally {
  await browser?.close();
  await server.close();
}
