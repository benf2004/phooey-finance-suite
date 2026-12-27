import { chooseOption } from "../../../tests/choose-option.mjs";
// Local demo only. Open a temporary Vite process and an isolated browser.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { watch: null, hmr: false, host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({ channel: "chrome" });
  const output = fileURLToPath(
    new URL("../../test-results/dashboard/", import.meta.url),
  );
  await mkdir(output, { recursive: true });
  for (const width of [1440, 390, 768, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme: width === 768 || width === 1280 ? "dark" : "light",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(3500);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    async function pick(name, query, option) {
      await dialog.getByRole("combobox", { name, exact: true }).fill(query);
      await page.getByRole("option", { name: option, exact: true }).click();
    }
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const check = async (name) => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      assert.ok(overflow <= 1, name + " page overflow " + overflow);
      if (await dialog.isVisible()) {
        const oversize = await dialog.evaluate(
          (d) => d.scrollWidth - d.clientWidth,
        );
        assert.ok(oversize <= 1, name + " dialog overflow " + oversize);
      }
      assert.deepEqual(errors, []);
    };
    if (width === 768 || width === 1280) {
      await page.addInitScript(() =>
        localStorage.setItem("budget-theme:demo:demo", "dark"),
      );
    }
    await page.goto(origin + "/#demo/budget");
    await page
      .locator(".page-title")
      .getByRole("button", { name: "Customize dashboard" })
      .waitFor();
    if (new Date().getDate() > 1)
      await page.locator(".home-cash canvas").waitFor();
    assert.equal(await page.locator(".home-category").count(), 3);
    assert.equal(await page.locator(".home-grid .home-item").count(), 12);
    await check("dashboard overview");
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: output + width + ".png", fullPage: true });
    if (process.env.PHOOEY_PROMO_SHOTS === "1" && [1440, 390].includes(width)) {
      // Keep public previews on the unedited fixture, separate from the tests below.
      const preview = await browser.newPage({
        viewport: { width, height: width === 390 ? 796 : 900 },
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      for (const [route, ready] of [
        ["budget", ".home-widget"],
        ["plan", ".pp-stats"],
        ["transactions", ".register-scroll"],
        ["reports", ".rp-flow"],
        ["wealth", 'text="Net worth over time"'],
      ]) {
        await preview.goto(origin + "/#demo/" + route);
        await preview.locator(ready).first().waitFor({ timeout: 6000 });
        if (route === "budget" && new Date().getDate() > 1)
          await preview.locator(".home-cash canvas").waitFor();
        await preview.evaluate(() => document.fonts.ready);
        const name = route === "budget" ? "household" : "budget-" + route;
        const file = name + (width === 390 ? "-mobile" : "") + ".png";
        await preview.screenshot({
          path: fileURLToPath(
            new URL(
              "../../finance/public/business/assets/" + file,
              import.meta.url,
            ),
          ),
          animations: "disabled",
        });
      }
      await preview.close();
    }
    await page
      .locator(".home-category")
      .filter({ hasText: "Groceries" })
      .click();
    await page
      .getByRole("button", {
        name: "Change category for Market House, Groceries",
      })
      .waitFor();
    await button("Back to Dashboard").click();
    const range = page.getByRole("combobox", { name: "Date range" });
    const option = (name) => page.getByRole("option", { name, exact: true });
    await range.click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), [
      "This month",
      "Last month",
      "Last 3 months",
      "Last 6 months",
      "Last 12 months",
      "This quarter",
      "This year",
      "Previous year",
      "All time",
      "Custom",
    ]);
    await check("date menu");
    await page.screenshot({ path: output + width + "-menu.png" });
    await range.press("ArrowDown");
    await range.press("Enter");
    assert.match(await range.innerText(), /Last month/);
    assert.equal(
      await page.getByText("Market House", { exact: true }).count(),
      0,
    );
    await range.click();
    await option("All time").click();
    await page.getByRole("button", { name: /^Total spent/ }).click();
    await button("Back to Dashboard").click();
    assert.match(await range.innerText(), /All time/);
    await range.click();
    await option("Last 3 months").click();
    const spent = await page
      .locator(".home-stats button")
      .filter({ hasText: "Total spent" })
      .locator("strong")
      .innerText();
    await button("View reports").click();
    const expenses = page
      .locator(".rp-metrics > div")
      .filter({ hasText: "Expenses" });
    assert.equal(await expenses.locator("strong").innerText(), spent);
    assert.match(await range.innerText(), /Last 3 months/);
    await range.click();
    assert.equal(
      await option("Last 3 months").getAttribute("aria-selected"),
      "true",
    );
    await option("Custom").click();
    await dialog.getByLabel("From").fill("2020-02-01");
    await dialog.getByLabel("Through").fill("2020-02-12");
    await button("Apply").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Dashboard").click();
    assert.match(await range.innerText(), /2020/);
    await page.getByText("No transactions this period.").waitFor();
    await range.click();
    await range.press("Escape");
    assert.equal(await range.getAttribute("aria-expanded"), "false");
    await range.click();
    await option("This month").click();
    const limits = page
      .locator(".home-stats")
      .getByRole("button", { name: /^Spending limits/ });
    await limits.click();
    await dialog.getByRole("heading", { name: "Period breakdown" }).waitFor();
    await check("breakdown");
    await page.setViewportSize({
      width: width > 800 ? 390 : 1440,
      height: 900,
    });
    await page
      .locator(width > 800 ? "dialog:modal" : "dialog[open]:not(:modal)")
      .waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await limits.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width, height: 900 });
    await button("Customize dashboard").click();
    if (width === 1440) {
      await dialog
        .locator(".widget-grip")
        .nth(2)
        .dragTo(dialog.locator(".dashboard-edit").nth(1));
    } else {
      await button("Move Category watchlist up").click();
    }
    await dialog.getByLabel("Category watchlist", { exact: true }).check();
    await dialog.getByLabel("Groceries", { exact: true }).check();
    await check("dashboard");
    await button("Save layout").click();
    await page.getByRole("heading", { name: "Category watchlist" }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Category watchlist" }).waitFor();
    assert.equal(
      await page.locator(".home-grid h2").nth(1).innerText(),
      "Category watchlist",
    );
    await page
      .locator(".home-grid")
      .getByRole("button", { name: /^Groceries/ })
      .click();
    await page
      .locator(".pp-panel .pp-part[data-active=true]")
      .filter({ hasText: "Groceries" })
      .waitFor();
    await check("watched category");
    await page.screenshot({ path: output + width + "-plan.png" });
    await dialog
      .getByRole("button", { name: /^View Groceries direct spending/ })
      .click();
    const edit = button("Change category for Market House, Groceries");
    await edit.waitFor();
    assert.ok(
      await page
        .locator(".register-scroll")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      "The register must fit the visible workspace",
    );
    await page.screenshot({ path: output + width + "-register.png" });
    await edit.click();
    await page
      .getByRole("combobox", { name: "Category for Market House", exact: true })
      .fill("dining");
    await page.getByRole("option", { name: "Dining out", exact: true }).click();
    await page
      .locator(".corrected")
      .filter({ hasText: "Dining out" })
      .waitFor();
    await edit.waitFor({ state: "hidden" });
    await button("Undo").click();
    await edit.waitFor();
    await check("Undo");
    await button("Back to Budget").click();
    await page
      .locator(".pp-panel .pp-part[data-active=true]")
      .filter({ hasText: "Groceries" })
      .waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await button("Next period").click();
    await check("next period");
    await button("Today").click();
    await button("Dashboard").click();
    await button("Customize dashboard").click();
    for (const name of [
      "Upcoming",
      "Recent activity",
      "Category watchlist",
      "Savings envelopes",
    ])
      await dialog.getByLabel(name, { exact: true }).uncheck();
    await button("Save layout").click();
    await page.reload();
    await button("Choose sections").waitFor();
    await button("Customize dashboard").click();
    await button("Restore default layout").click();
    await button("Save layout").click();
    await page.getByRole("heading", { name: "Recent activity" }).waitFor();
    assert.equal(await page.locator(".home-grid h2").count(), 1);
    if (await button("Menu").isVisible()) await button("Menu").click();
    await button("Scheduled").click();
    await button("Add project").click();
    await dialog.getByLabel("Project", { exact: true }).fill("Travel");
    await dialog.getByLabel("Budget (USD)").fill("700");
    await dialog.getByLabel("Include expenses").fill("Market");
    await button("Add line").click();
    await pick("Category", "groc", "Groceries");
    await dialog.getByLabel("Limit", { exact: true }).fill("400");
    await check("project");
    await button("Save project").click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /Travel.*transactions/ }).waitFor();
    await check("scheduled");
    const menu = button("Menu");
    if (await menu.isVisible()) await menu.click();
    const wasDark = width === 768 || width === 1280;
    const toggle = button(
      wasDark ? "Switch to light mode" : "Switch to dark mode",
    );
    await toggle.click();
    await button("Settings").click();
    await button(
      "Preferences",
      page.getByRole("group", { name: "Settings sections" }),
    ).click();
    const theme = page.getByRole("combobox", { name: "Theme", exact: true });
    assert.equal(await theme.getAttribute("value"), wasDark ? "" : "dark");
    await chooseOption(theme, wasDark ? "dark" : "");
    if (await menu.isVisible()) await menu.click();
    await toggle.waitFor();
    await check("sidebar theme");
    await page.close();
    console.log(
      "Dashboard, Budget, register Undo and project browser checks passed at width " +
        width,
    );
  }
} finally {
  await browser?.close();
  await server.close();
}
