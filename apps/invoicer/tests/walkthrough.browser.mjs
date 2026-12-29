// From the repository root, build Invoicer and run node apps/invoicer/tests/walkthrough.browser.mjs.
import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const server = await preview({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  preview: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
});
const origin = "http://127.0.0.1:" + server.httpServer.address().port;
let browser;
try {
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? {}
      : {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        },
  );
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(7000);
    const errors = [],
      writes = [],
      requests = [],
      customers = [],
      invoices = [];
    const button = (name) => page.getByRole("button", { name, exact: true });
    const guide = page.getByRole("region", {
      name: "Invoicer walkthrough",
    });
    const capture = async (name) => {
      if (process.env.PHOOEY_REVIEW)
        await page.screenshot({
          path: `${process.env.PHOOEY_REVIEW}/invoicer-setup-${width}-${name}.png`,
          animations: "disabled",
        });
    };
    const checkStep = async (step) => {
      await expect(guide).toContainText("Step " + step + " of 5");
      await expect(button("Skip walkthrough")).toBeInViewport();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    };
    const spotlight = async (control) => {
      await expect(control).toHaveAttribute("data-walkthrough-active", "");
      await expect(control).toBeInViewport();
      await expect
        .poll(() =>
          control.evaluate((el) => {
            const ring = document
              .querySelector(".web-tour-spotlight")
              ?.getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return (
              !!ring &&
              ring.left < x &&
              ring.right > x &&
              ring.top < y &&
              ring.bottom > y &&
              el.contains(document.elementFromPoint(x, y))
            );
          }),
        )
        .toBe(true);
    };
    const settings = {
      business: { name: "", address: "", phone: "", email: "", taxId: "" },
      branding: {
        template: "classic",
        accentColor: "#aa422a",
        font: "sans",
        paper: "letter",
        labels: {},
        showShipping: false,
        showNotes: true,
        showTerms: true,
      },
      currency: "USD",
      locale: "en-US",
      numberPrefix: "INV-",
      nextNumber: 1,
      defaultPresetId: null,
    };
    let state = { status: "active", step: null, revision: 1 };
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const respond = (json) => route.fulfill({ json });
      const path = url.pathname;
      if (path === "/auth/session") return respond({ csrfToken: "example" });
      if (path === "/auth/walkthrough") {
        const input = req.postDataJSON();
        requests.push(input);
        if (req.headers()["x-csrf-token"] !== "example")
          errors.push("Missing CSRF token");
        if (input.action !== "visit") {
          if (input.revision !== state.revision) errors.push("Stale revision");
          state = {
            status:
              { finish: "completed", skip: "skipped" }[input.action] ||
              "active",
            step: input.step || state.step,
            revision: state.revision + 1,
          };
        }
        return respond(state);
      }
      if (!path.startsWith("/api/")) return route.continue();
      const list = (items) => respond({ items, total: items.length });
      if (req.method() !== "GET") writes.push(path);
      if (path === "/api/v1/businesses")
        return list([{ id: "default", name: "Example Studio" }]);
      if (path === "/api/v1/presets") return list([]);
      if (path === "/api/v1/settings") {
        if (req.method() === "PUT")
          Object.assign(settings, req.postDataJSON().settings);
        return respond({ settings, revision: 1 });
      }
      if (path === "/api/v1/customers") {
        if (req.method() === "GET") return list(customers);
        const customer = { ...req.postDataJSON(), id: "sample", revision: 1 };
        customers.push(customer);
        return respond(customer);
      }
      if (path === "/api/v1/invoices") {
        if (req.method() === "GET")
          return list(
            invoices.filter((i) =>
              ["all", i.status].includes(url.searchParams.get("status")),
            ),
          );
        const { status, ...document } = req.postDataJSON();
        const invoice = {
          id: "example",
          status,
          document,
          archivedAt: null,
          revision: 1,
          totals: { total: 0, balanceDue: 0, amountPaid: 0 },
        };
        invoices.push(invoice);
        return respond(invoice);
      }
      errors.push("Unexpected call to " + path);
      return route.abort();
    });

    // A person with unknown history opens the app normally and can start
    // the walkthrough in settings. Skipping setup must not create anything.
    if (width === 1280) {
      state = { status: "manual", step: null, revision: 0 };
      await page.goto(origin + "/settings");
      await expect(button("Start walkthrough")).toBeVisible();
      await expect(guide).toHaveCount(0);
      await button("Start walkthrough").click();
      await button("Skip step").click();
      await button("Skip step").click();
      await button("Start a new draft").click();
      await expect(button("Save draft")).toBeVisible();
      await spotlight(page.getByLabel("Bill to", { exact: true }));
      await button("Skip step").click();
      await button("Preview PDF").click();
      await expect(page.locator(".pdf-page").first()).toBeVisible({
        timeout: 15000,
      });
      await checkStep(5);
      await button("Skip walkthrough").click();
      await expect.poll(() => state.status).toBe("skipped");
      await expect(page.locator(".pdf-page").first()).toBeVisible();
      expect(writes).toEqual([]);
      requests.length = 0;
      state = { status: "active", step: null, revision: 1 };
    }
    await page.goto(origin);
    await checkStep(1);
    await capture("welcome");
    const businessLink = page.getByRole("link", { name: "Business settings" });
    if (width < 800) {
      await spotlight(button("More"));
      await button("More").click();
      const menu = page.getByRole("dialog", { name: "More" });
      await expect(menu.getByText("Step 1 of 5")).toBeVisible();
      await expect(businessLink).toHaveAttribute("data-walkthrough-active", "");
      await capture("more");
      await businessLink.click();
    } else {
      await spotlight(businessLink);
      await button("Go to Business settings").click();
    }
    const businessName = page.getByLabel("Name", { exact: true });
    await spotlight(businessName);
    await capture("business");
    await button("Enter name").click();
    await expect(businessName).toBeFocused();
    await businessName.fill("Example Studio");
    await spotlight(businessName);
    await button("Done typing").click();
    await spotlight(button("Save settings"));
    expect(writes).toEqual([]);
    await button("Save settings").click();
    await checkStep(2);
    await expect(page).toHaveURL(origin + "/settings");
    await spotlight(page.getByRole("link", { name: "Customers" }));
    await button("Go to Customers").click();
    await spotlight(button("Add customer"));
    await button("Add customer").click();
    const dialog = page.getByRole("dialog", { name: "Add customer" });
    await expect(dialog.getByText("Step 2 of 5")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await checkStep(2);
    await button("Open customer form").click();
    const customerName = dialog.getByLabel("Name", { exact: true });
    await expect(customerName).toHaveAttribute("data-walkthrough-active", "");
    await capture("customer");
    await customerName.fill("Example Client");
    await customerName.blur();
    await expect(button("Save customer")).toHaveAttribute(
      "data-walkthrough-active",
      "",
    );
    await button("Save customer").click();
    await expect(dialog).not.toBeVisible();
    await checkStep(3);
    await expect(page).toHaveURL(origin + "/customers");
    await spotlight(
      width < 800
        ? button("Start a new invoice")
        : page.getByRole("link", { name: "Invoices", exact: true }),
    );
    await button("Start a new draft").click();
    await spotlight(button("Choose customer"));
    await capture("recipient");
    await button("Open customer list").click();
    await spotlight(page.locator(".picker-menu"));
    await capture("picker");
    await page.getByRole("option", { name: /Example Client/ }).click();
    const description = page.getByLabel("Item 1 description");
    await spotlight(description);
    await capture("description");
    await description.fill("");
    await expect(button("Save draft")).toBeDisabled();
    await expect(guide).toContainText("Step 3 of 5");
    await description.fill("Consulting");
    await button("Done typing").click();
    const rate = page.getByLabel("Item 1 rate");
    await spotlight(rate);
    await rate.fill("120");
    await button("Done typing").click();
    await spotlight(button("Save draft"));
    await capture("save");
    expect(invoices).toHaveLength(0);
    await button("Save draft").click();
    await checkStep(4);
    await expect(page).toHaveURL(origin + "/invoices/example");
    await spotlight(button("Preview PDF"));
    if (width === 1280) {
      await button("Back").click();
      await checkStep(3);
      await expect(guide).toContainText("Your draft is saved");
      await spotlight(button("Preview PDF"));
    }
    await button("Show preview").click();
    await expect(page.locator(".pdf-page").first()).toBeVisible({
      timeout: 15000,
    });
    await checkStep(5);
    if (width === 1280) {
      await button("Back").click();
      await checkStep(4);
      await spotlight(button("Edit invoice"));
      await button("Return to invoice").click();
      await spotlight(button("Preview PDF"));
      await button("Show preview").click();
      await checkStep(5);
    }
    await button("Go to Invoices").click();
    await spotlight(button("Overdue"));
    await capture("payments");
    await button("Overdue").click();
    await expect(button("Overdue")).toHaveAttribute("aria-pressed", "true");
    await spotlight(button("Paid"));
    await button("Show paid invoices").click();
    await expect(button("Paid")).toHaveAttribute("aria-pressed", "true");
    await spotlight(button("All invoices"));
    await button("Finish").click();
    await expect.poll(() => state.status).toBe("completed");
    await expect(guide).toHaveCount(0);
    expect(invoices).toHaveLength(1);
    expect(invoices[0].status).toBe("draft");
    expect(requests.filter((r) => r.action === "visit")).toHaveLength(1);

    if (width < 800) await button("More").click();
    await page.getByRole("link", { name: "Business settings" }).click();
    await button("Replay walkthrough").click();
    await checkStep(1);
    await businessName.fill("Unsaved studio");
    await button("Skip step").click();
    await checkStep(2);
    await expect(button("Go to Customers")).toHaveCount(0);
    await button("Skip walkthrough").click();
    await expect(businessName).toHaveValue("Unsaved studio");
    await expect.poll(() => state.status).toBe("skipped");
    await page.reload();
    await expect(button("Replay walkthrough")).toBeVisible();
    await expect(guide).toHaveCount(0);
    await button("Replay walkthrough").click();
    await button("Skip step").click();
    await button("Go to Customers").click();
    await button("Add customer").click();
    await dialog
      .getByLabel("Name", { exact: true })
      .fill("Unfinished customer");
    await dialog.getByRole("button", { name: "Skip walkthrough" }).click();
    await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
      "Unfinished customer",
    );
    expect(writes).toEqual([
      "/api/v1/settings",
      "/api/v1/customers",
      "/api/v1/invoices",
    ]);
    expect(JSON.stringify(requests)).not.toMatch(
      /Example Studio|Example Client|Consulting|Unfinished customer/,
    );
    expect(errors).toEqual([]);
    await page.close();
  }
  console.log("Invoicer walkthrough checks passed.");
} finally {
  await browser?.close();
  await server.close();
}
