import { chooseOption } from "./choose-option.mjs";
// Run after the Finance and Budget web builds. Only the local demos are opened.
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { existsSync } from "node:fs";
const browser = await chromium.launch(
  existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
);
try {
  for (const [outDir, path] of [
    ["dist/client", "/dashboard-preview?view=accounts"],
    ["apps/budget/dist", "/#demo/accounts"],
  ]) {
    const server = await preview({
      configFile: false,
      build: { outDir },
      preview: { host: "127.0.0.1", port: 0, open: false },
    });
    try {
      const origin = "http://127.0.0.1:" + server.httpServer.address().port;
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await page.goto(origin + path);
      await page
        .getByRole("button", { name: "Add account", exact: true })
        .first()
        .click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toHaveAccessibleName("Create account");
      const budget = path.includes("#demo");
      const groups = dialog
        .getByRole("group")
        .filter({ has: page.getByRole("heading") });
      await expect(groups.getByRole("heading")).toHaveText([
        "Everyday money",
        "Credit",
        "Other holdings",
        ...(budget ? [] : ["Things you own"]),
      ]);
      const tiles = dialog.locator(".account-type-choices button");
      await expect(tiles).toHaveText([
        "General",
        "Cash",
        "Checking account",
        "Saving account",
        "Credit card",
        "Overdraft",
        "Bonus",
        "Insurance",
        "Investment",
        "Crypto",
        ...(budget ? [] : ["Asset", "Vehicle"]),
      ]);
      const choose = (name) =>
        dialog.getByRole("button", { name, exact: true }).click();
      const change = dialog.getByRole("button", {
        name: /Change account type/,
      });
      for (const [width, columns] of [
        [1280, 4],
        [320, 2],
        [390, 2],
      ]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(() => document.fonts.ready);
        const firstRow = await tiles.evaluateAll(
          (buttons) =>
            buttons.filter((b) => b.offsetTop === buttons[0].offsetTop).length,
        );
        expect(firstRow).toBe(columns);
        expect(
          await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
      }
      await choose("Checking account");
      await expect(change).toHaveAccessibleName(
        "Change account type, Checking account",
      );
      await change.click();
      await choose("Loan");
      await expect(change).toHaveAccessibleName("Change account type, Loan");
      await dialog.getByLabel("Account name").fill("My account");
      await change.click();
      await choose("Overdraft");
      await expect(dialog.getByLabel("Account name")).toHaveValue("My account");
      await expect(
        dialog.getByText("Credit limit", { exact: true }),
      ).toBeVisible();
      await change.click();
      await expect(
        dialog.getByRole("button", { name: "Overdraft" }),
      ).toHaveAttribute("aria-current", "true");
      await page.keyboard.press("Escape");
      await expect(change).toHaveAccessibleName(
        "Change account type, Overdraft",
      );
      if (budget) {
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "Add account", exact: true })
          .click();
        await choose("Add asset");
        await chooseOption(
          dialog.getByRole("combobox", { name: "Type" }),
          "vehicle",
        );
      } else {
        await change.click();
        await choose("Vehicle");
      }
      const depreciation = dialog.getByRole("combobox", {
        name: "Depreciation",
      });
      await depreciation.press("Space");
      await expect(dialog.getByLabel("Search options")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(depreciation).toBeFocused();
      await chooseOption(depreciation, "custom");
      await expect(dialog.locator("select")).toHaveCount(0);
      await expect(dialog.getByLabel("Annual loss (%)")).toBeVisible();
      await expect(dialog.getByLabel("Credit limit")).toHaveCount(0);
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (budget) {
        await dialog.getByLabel("Name", { exact: true }).fill("Test vehicle");
        await dialog.getByLabel("Opening value").fill("10000");
        await choose("Add asset");
        const row = page
          .locator(".asset-open")
          .filter({ hasText: "Test vehicle" });
        await expect(row).toContainText("10,000");
        await row.click();
        await choose("Update value");
        await dialog.getByLabel("Value", { exact: true }).fill("8500");
        await choose("Save value");
        await expect(dialog.locator(".asset-amount")).toHaveText("$8,500.00");
        await choose("Close dialog");
        await expect(row).toContainText("8,500");
        await page
          .getByRole("button", { name: "Accounts", exact: true })
          .click();
        await expect(
          page.getByRole("row").filter({ hasText: "Test vehicle" }),
        ).toHaveCount(0);
      } else {
        await page.keyboard.press("Escape");
      }
      await page
        .getByRole("button", { name: /^Edit .*checking/i })
        .first()
        .click();
      await change.click();
      await expect(tiles).toHaveCount(10);
      await expect(dialog.getByText("Things you own")).toHaveCount(0);
      await choose("Cash");
      await expect(change).toHaveAccessibleName("Change account type, Cash");
      await page.keyboard.press("Escape");
      expect(errors).toEqual([]);
      await page.close();
      console.log("Account types passed for " + path);
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}
