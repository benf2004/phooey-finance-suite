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
      const type = dialog.getByRole("combobox", { name: "Account type" });
      await expect(type.locator("option")).toHaveText([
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
        "Asset",
        "Vehicle",
        "Loan",
      ]);
      await type.selectOption("overdraft");
      await expect(
        dialog.getByText("Credit limit", { exact: true }),
      ).toBeVisible();
      await type.selectOption("vehicle");
      await dialog
        .getByRole("combobox", { name: "Depreciation" })
        .selectOption("custom");
      await expect(dialog.getByLabel("Annual loss (%)")).toBeVisible();
      await expect(dialog.getByLabel("Credit limit")).toHaveCount(0);
      expect(
        await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (path.includes("#demo")) {
        await dialog.getByLabel("Account name").fill("Test vehicle");
        await dialog.getByLabel("Purchase price").fill("10000");
        await dialog
          .getByRole("button", { name: "Add account", exact: true })
          .click();
        const row = page.getByRole("row").filter({ hasText: "Test vehicle" });
        await row.getByRole("button", { name: "Update value" }).click();
        await dialog.getByLabel("Value (USD)").fill("8500");
        await dialog.getByRole("button", { name: "Save value" }).click();
        await expect(row).toContainText("8,500");
      }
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
