// Run after npm run build. All requests stay in this synthetic workspace.
import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";

const origin = "https://finance.test";
const base = process.env.PHOOEY_FINANCE_CLIENT || "dist/client";
const browser = await chromium.launch(
  existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
);
try {
  for (const width of [1200, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 820 },
      colorScheme: width === 390 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = [],
      writes = [],
      accounts = [],
      progress = [];
    let connection = null;
    let jobs = [];
    let rejectSync = true;
    let state = { status: "active", step: null, revision: 1 };
    let visits = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (req.isNavigationRequest())
        return route.fulfill({ path: base + "/index.html" });
      if (!path.startsWith("/api/"))
        return route.fulfill({ path: base + path });
      const respond = (json) => route.fulfill({ json });
      if (path === "/api/walkthrough") {
        progress.push(req.postDataJSON());
        const { action, step } = req.postDataJSON();
        if (action === "visit") {
          visits++;
        } else {
          const status =
            { skip: "skipped", finish: "completed", dismiss: "paused" }[
              action
            ] ?? "active";
          state = {
            status,
            step: step ?? state.step,
            revision: state.revision + 1,
          };
        }
        return respond(state);
      }
      if (path === "/api/payees/preview")
        return respond({ matches: [], conflicts: [] });
      if (req.method() !== "GET") {
        writes.push(path);
        if (path === "/api/sync/connect") {
          if (req.postDataJSON().token === "invalid-test-token")
            return route.fulfill({
              status: 400,
              json: { error: "Invalid token" },
            });
          connection = {
            generation: "first",
            selectionReady: false,
            selectedAccounts: [],
            accounts: [
              {
                id: "bank-id",
                name: "Bank checking",
                institution: "Example",
                currency: "USD",
              },
            ],
            importedAccounts: [],
          };
          return respond(connection);
        }
        if (path === "/api/sync/accounts") {
          connection.selectedAccounts = req.postDataJSON().accountIds;
          connection.selectionReady = true;
          return respond(connection);
        }
        if (path === "/api/sync") {
          if (rejectSync) {
            rejectSync = false;
            return route.fulfill({
              status: 400,
              json: { error: "Sync request failed" },
            });
          }
          connection.initial_sync_start =
            req.postDataJSON().start ?? "2024-01-01";
          jobs = [
            {
              id: "job",
              kind: "sync",
              status: "queued",
              created_at: "2024-01-01 12:00:00",
            },
          ];
          return respond({ id: "job" });
        }
        if (path === "/api/accounts") {
          const input = req.postDataJSON();
          if (input.name === "Rejected")
            return route.fulfill({
              status: 400,
              json: { error: "Try another name" },
            });
          accounts.push({
            ...input,
            id: "checking",
            source: "manual",
            archived: 0,
          });
        }
        return respond({ id: "saved" });
      }
      if (path === "/api/session")
        return respond({ hosted: true, username: "Example" });
      if (path === "/api/accounts") return respond(accounts);
      if (path === "/api/transactions")
        return respond({ items: [], total: 0, limit: 50, page: 1 });
      if (path === "/api/report")
        return respond({ ...Object.fromEntries(url.searchParams), groups: {} });
      if (path.startsWith("/api/taxes/"))
        return respond({
          profile: { stateMode: "none" },
          estimate: { federalSchedule: [] },
        });
      if (path === "/api/settings/attachment-compression")
        return respond({ preset: "balanced" });
      if (path === "/api/sync") return respond({ connection, jobs });
      return respond([]);
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const guide = page.locator(".web-tour-card");
    const spotlight = page.locator(".web-tour-spotlight");
    const highlighted = async (target) => {
      await expect(target).toBeInViewport();
      await expect(guide).toBeInViewport({ ratio: 1 });
      await expect(spotlight).toBeVisible();
      await expect
        .poll(async () => {
          const [focus, card, ring] = await Promise.all(
            [target, guide, spotlight].map((el) => el.boundingBox()),
          );
          if (!focus || !card || !ring) return false;
          const clear =
            card.x + card.width <= focus.x ||
            card.x >= focus.x + focus.width ||
            card.y + card.height <= focus.y ||
            card.y >= focus.y + focus.height;
          return (
            clear &&
            Math.abs(ring.x - focus.x) < 20 &&
            Math.abs(ring.y - focus.y) < 20 &&
            Math.abs(ring.width - focus.width) < 40 &&
            Math.abs(ring.height - focus.height) < 40
          );
        })
        .toBe(true);
    };
    const capture = async (name) => {
      if (process.env.PHOOEY_REVIEW)
        await page.screenshot({
          path:
            process.env.PHOOEY_REVIEW +
            "/finance-setup-" +
            width +
            "-" +
            name +
            ".png",
        });
    };
    const noOverflow = async () => {
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
    };
    const settings = async () => {
      if (width < 850) await button("More destinations").click();
      await page
        .getByRole("link", { name: "Example account settings" })
        .click();
      await expect(
        page.getByRole("heading", { name: "Settings", exact: true }),
      ).toBeVisible();
    };
    const openChecking = async (shortcut = false) => {
      await button(shortcut ? "Choose account type" : "Add account").click();
      await dialog.getByRole("button", { name: "Checking account" }).click();
      await expect(dialog).toHaveAccessibleName("Add account");
      await expect(dialog.getByLabel("Account name")).toHaveAttribute(
        "data-walkthrough",
        "account",
      );
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    };
    await page.goto(origin);
    await highlighted(
      page.locator('[data-walkthrough="nav-accounts"]:visible'),
    );
    await capture("start");
    await page.keyboard.press("Escape");
    await expect(spotlight).toBeHidden();
    await page.getByRole("button", { name: /Show walkthrough/ }).click();
    await highlighted(
      page.locator('[data-walkthrough="nav-accounts"]:visible'),
    );
    await button("Go to Accounts").press("Enter");
    await highlighted(button("Add account"));
    await noOverflow();
    await capture("accounts");
    await openChecking(true);
    const name = dialog.getByLabel("Account name");
    await name.fill("Keep this name");
    await expect(dialog.getByLabel("Current balance")).toHaveAttribute(
      "data-walkthrough",
      "account",
    );
    await capture("dialog");
    await dialog.getByRole("button", { name: "Skip step" }).click();
    await expect(name).toHaveValue("Keep this name");
    await expect.poll(() => state.step).toBe("simplefin");
    await dialog.getByRole("button", { name: "Skip walkthrough" }).click();
    await expect(name).toHaveValue("Keep this name");
    await expect.poll(() => state.status).toBe("skipped");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(button("Add account")).toBeVisible();
    await expect(button("Skip walkthrough")).toHaveCount(0);
    expect(writes).toEqual([]);

    await settings();
    await expect(button("Replay walkthrough")).toBeInViewport({ ratio: 1 });
    await capture("settings");
    await button("Replay walkthrough").click();
    await button("Go to Accounts").click();
    await openChecking();
    await button("Cancel").click();
    await expect(button("Skip step")).toBeVisible();
    await button("Skip step").click();
    await highlighted(button("Connect a bank"));
    await button("Skip step").click();
    await expect(
      page.getByText(/You need an account like checking/),
    ).toBeVisible();
    expect(writes).toEqual([]);
    await button("Next").click();
    await expect(button("Go to Payees")).toBeVisible();
    await button("Skip walkthrough").click();
    await expect.poll(() => state.status).toBe("skipped");

    await settings();
    await button("Replay walkthrough").click();
    await button("Go to Accounts").click();
    await openChecking();
    await name.fill("Rejected");
    await button("Save account").click();
    await expect(dialog.getByText("Try another name")).toBeVisible();
    expect(state.step).toBe("account");
    await name.fill("Studio checking");
    await button("Save account").click();
    await expect(button("Go to Transactions")).toBeVisible();
    await expect(button("Go to Connections")).toBeVisible();
    await expect(page).toHaveURL(origin + "/accounts");
    await expect(
      page.getByText("Studio checking", { exact: true }),
    ).toBeVisible();
    await capture("saved");
    await button("Go to Transactions").click();
    await highlighted(button("Add transaction"));
    await button("Open transaction form").click();
    await capture("transaction");
    await dialog.getByLabel("Amount", { exact: false }).first().fill("-25");
    await expect(
      dialog.getByLabel("Description", { exact: true }),
    ).toHaveAttribute("data-walkthrough", "transaction");
    await dialog.getByLabel("Description", { exact: true }).fill("Supplies");
    await expect(button("Save transaction")).toHaveAttribute(
      "data-walkthrough",
      "transaction",
    );
    await button("Save transaction").click();
    await expect(button("Go to Payees")).toBeVisible();
    await expect(page).toHaveURL(origin + "/transactions");
    await button("Go to Payees").click();
    await highlighted(button("New payee"));
    await button("New payee").click();
    await dialog.getByLabel("Payee name").fill("Studio supplies");
    await button("Save payee").click();
    await expect(button("Go to Overview")).toBeVisible();
    await expect(page).toHaveURL(origin + "/payees");
    await button("Go to Overview").click();
    await expect(page.getByRole("region", { name: "Cash flow" })).toBeVisible();
    await highlighted(page.locator(".explorer-filters"));
    await page.getByRole("combobox", { name: "Date range" }).click();
    await page.getByRole("option", { name: "This month" }).click();
    await highlighted(page.locator(".flow-metrics"));
    await capture("reports");
    await noOverflow();
    await button("Finish").click();
    await expect.poll(() => state.status).toBe("completed");
    await expect(button("Skip walkthrough")).toHaveCount(0);

    // An uncertain first visit must offer manual setup only, even on mobile.
    accounts.length = 0;
    state = { status: "manual", step: null, revision: 0 };
    await page.reload();
    await settings();
    await expect(button("Start walkthrough")).toBeInViewport({ ratio: 1 });
    await expect(button("Skip walkthrough")).toHaveCount(0);
    await button("Start walkthrough").click();
    await expect(button("Go to Accounts")).toBeVisible();
    await expect.poll(() => state.status).toBe("active");

    await button("Skip step").click();
    if (width < 850) {
      await highlighted(button("More destinations"));
      await button("More destinations").click();
      const connections = dialog.getByRole("link", { name: "Connections" });
      await expect(connections).toHaveAttribute("data-walkthrough-active", "");
      await connections.click();
    } else {
      const connections = page.getByRole("link", { name: "Connections" });
      await highlighted(connections);
      await connections.click();
    }
    await expect(page).toHaveURL(origin + "/connections");
    await button("Back").click();

    // SimpleFIN can replace manual setup. The guide must never make a bank
    // request, read the token into its copy, or treat a rejected save as done.
    await button("Use SimpleFIN").click();
    await expect(page).toHaveURL(origin + "/connections");
    const getToken = page.getByRole("link", { name: "Get a setup token" });
    const token = page.getByLabel("SimpleFIN setup token");
    await highlighted(getToken);
    await expect(button("I have a setup token")).toBeVisible();
    await capture("simplefin");
    if (width === 1200) {
      await getToken.evaluate((el) =>
        el.addEventListener("click", (event) => event.preventDefault(), {
          once: true,
        }),
      );
      await getToken.click();
    } else {
      await button("I have a setup token").click();
      await expect(token).toBeFocused();
    }
    await highlighted(token);
    await token.fill("invalid-test-token");
    await highlighted(button("Connect SimpleFIN"));
    await button("Minimize walkthrough").click();
    await expect(spotlight).toBeHidden();
    await expect(token).toHaveValue("invalid-test-token");
    await page.getByRole("button", { name: /Show walkthrough/ }).click();
    await highlighted(button("Connect SimpleFIN"));
    await expect(guide).not.toContainText("invalid-test-token");
    expect(writes.filter((path) => path.startsWith("/api/sync"))).toEqual([]);
    await button("Connect SimpleFIN").click();
    await expect(
      page.getByText("Invalid token", { exact: true }),
    ).toBeVisible();
    await highlighted(token);
    expect(state.step).toBe("simplefin");
    await token.fill("valid-test-token");
    await button("Connect SimpleFIN").click();
    await highlighted(page.getByRole("group", { name: "Accounts to import" }));
    await page.getByRole("checkbox", { name: /Bank checking/ }).check();
    await highlighted(
      page.locator('[data-walkthrough="simplefin"]:has(.sync-dates)'),
    );
    await page.getByLabel("Start date").fill("2024-01-01");
    await highlighted(button("Import selected"));
    await capture("import");
    expect(state.step).toBe("simplefin");
    await button("Import selected").click();
    await expect(page.getByText("Sync request failed")).toBeVisible();
    expect(state.step).toBe("simplefin");
    await button("Save & sync").click();
    await expect.poll(() => state.step).toBe("transaction");
    await expect(page).toHaveURL(origin + "/connections");
    await expect(guide).toContainText("Your bank import is running");
    await highlighted(page.locator(".bank-sync-queue"));
    await button("Skip walkthrough").click();
    await expect.poll(() => state.status).toBe("skipped");

    // Existing connections show current status and require an explicit sync.
    jobs = [];
    await settings();
    await button("Replay walkthrough").click();
    await button("Use SimpleFIN").click();
    await highlighted(page.locator(".bank-overview"));
    await expect(guide).toContainText("Manage accounts");
    await button("Manage accounts").click();
    await highlighted(button("Save & sync"));
    await button("Cancel").click();
    await highlighted(page.locator(".bank-overview"));
    await button("Sync now").click();
    await expect.poll(() => state.step).toBe("transaction");
    expect(JSON.stringify(progress)).not.toContain("test-token");
    expect(JSON.stringify(progress)).not.toContain("bank-id");

    state = { status: "resume", step: "payees", revision: 2 };
    await page.goto(origin);
    await button("Maybe later").click();
    await expect.poll(() => state.status).toBe("paused");
    await page.reload();
    await settings();
    await expect(button("Continue setup")).toHaveCount(0);
    await button("Resume walkthrough").click();
    await expect(button("Go to Payees")).toBeVisible();

    const visitCount = visits;
    await page.goto(origin + "/dashboard-preview?view=settings");
    await expect(page.getByRole("tab", { name: "Data" })).toBeVisible();
    await expect(page.getByText("Finance walkthrough")).toHaveCount(0);
    expect(visits).toBe(visitCount);
    expect(writes).toEqual([
      "/api/accounts",
      "/api/accounts",
      "/api/transactions",
      "/api/payees",
      "/api/sync/connect",
      "/api/sync/connect",
      "/api/sync/accounts",
      "/api/sync",
      "/api/sync/accounts",
      "/api/sync",
      "/api/sync",
    ]);
    expect(errors).toEqual([]);
    await page.close();
    console.log("Finance walkthrough passed", width);
  }
} finally {
  await browser.close();
}
