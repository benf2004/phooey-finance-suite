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
      accounts = [];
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
      if (path === "/api/sync") return respond({ connection: null, jobs: [] });
      return respond([]);
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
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
    const openChecking = async () => {
      await button("Add account").click();
      await dialog.getByRole("button", { name: "Checking account" }).click();
      await expect(dialog).toHaveAccessibleName("Add account");
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
    };
    await page.goto(origin);
    await button("Go to Accounts").press("Enter");
    await expect(button("Add account")).toBeVisible();
    await noOverflow();
    await capture("accounts");
    await openChecking();
    const name = dialog.getByLabel("Account name");
    await name.fill("Keep this name");
    await capture("dialog");
    await dialog.getByRole("button", { name: "Skip step" }).click();
    await expect(name).toHaveValue("Keep this name");
    await expect.poll(() => state.step).toBe("transaction");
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
    await expect(page).toHaveURL(origin + "/accounts");
    await expect(
      page.getByText("Studio checking", { exact: true }),
    ).toBeVisible();
    await capture("saved");
    await button("Go to Transactions").click();
    await button("Add transaction").click();
    await capture("transaction");
    await dialog.getByLabel("Amount", { exact: false }).first().fill("-25");
    await dialog.getByLabel("Description", { exact: true }).fill("Supplies");
    await button("Save transaction").click();
    await expect(button("Go to Payees")).toBeVisible();
    await expect(page).toHaveURL(origin + "/transactions");
    await button("Go to Payees").click();
    await button("New payee").click();
    await dialog.getByLabel("Payee name").fill("Studio supplies");
    await button("Save payee").click();
    await expect(button("Go to Overview")).toBeVisible();
    await expect(page).toHaveURL(origin + "/payees");
    await button("Go to Overview").click();
    await expect(page.getByRole("region", { name: "Cash flow" })).toBeVisible();
    await capture("reports");
    await noOverflow();
    await button("Finish").click();
    await expect.poll(() => state.status).toBe("completed");
    await expect(button("Skip walkthrough")).toHaveCount(0);

    // An uncertain first visit must offer manual setup only, even on mobile.
    state = { status: "manual", step: null, revision: 0 };
    await page.reload();
    await settings();
    await expect(button("Start walkthrough")).toBeInViewport({ ratio: 1 });
    await expect(button("Skip walkthrough")).toHaveCount(0);
    await button("Start walkthrough").click();
    await expect(button("Go to Accounts")).toBeVisible();
    await expect.poll(() => state.status).toBe("active");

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
    ]);
    expect(errors).toEqual([]);
    await page.close();
    console.log("Finance walkthrough passed", width);
  }
} finally {
  await browser.close();
}
