// Run after npm run build and VITE_BUDGET_URL=https://budget.phooey.foo/auth/login npm --prefix apps/invoicer run build:hosted.
// Every request is fulfilled locally, including session and workspace data.
import { chromium, expect } from "@playwright/test";
import { checkBetaBadge } from "./beta-badge.mjs";

const accountUrl = "https://account.phooey.foo/cloud/account";
const budgetUrl = "https://budget.phooey.foo/auth/login";
const invoicerUrl = "https://invoicer.phooey.foo/auth/login";
const financeUrl = "https://finance.phooey.foo/";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const app of ["finance", "invoicer"]) {
    const finance = app === "finance";
    const base = finance ? "dist/client" : "apps/invoicer/dist-hosted";
    const origin = "https://" + app + ".test";
    const url = origin + (finance ? "/accounts" : "/");
    for (const width of [1120, 390, 320]) {
      const mobile = width < 850;
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        colorScheme: mobile ? "dark" : "light",
        reducedMotion: "reduce",
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let budgetAccess = true;
      let signedOut = false;
      let logoutPosts = 0;
      await page.route("**/*", (route) => {
        const request = new URL(route.request().url());
        if (request.origin !== origin) return route.abort();
        const path = request.pathname;
        if (path === (finance ? "/api/logout" : "/auth/logout") &&
            route.request().method() === "POST") {
          logoutPosts++;
          signedOut = true;
          return route.fulfill({ json: { ok: true } });
        }
        if (signedOut && path === "/")
          return route.fulfill({ contentType: "text/html", body: "<h1>Signed out</h1>" });
        if (signedOut && path === (finance ? "/api/session" : "/auth/session"))
          return route.fulfill({ status: 401, json: { error: "Session expired" } });
        if (path === "/api/session")
          return route.fulfill({
            json: {
              hosted: true,
              username: "Sample",
              accountUrl,
              invoicerUrl,
              budgetUrl: budgetAccess ? budgetUrl : undefined,
            },
          });
        if (path === "/auth/session")
          return route.fulfill({
            json: { accountUrl, budgetAccess, csrfToken: "" },
          });
        if (path === "/api/v1/settings")
          return route.fulfill({
            json: { settings: { business: { name: "Sample" } } },
          });
        if (path === "/api/v1/businesses")
          return route.fulfill({
            json: { items: [{ id: "default", name: "Sample" }] },
          });
        if (path.startsWith("/api/"))
          return route.fulfill({
            json: finance ? [] : { items: [], total: 0 },
          });
        if (request.href === url)
          return route.fulfill({ path: base + "/index.html" });
        if (/^\/(assets|fonts|business)\//.test(path) || path.endsWith(".svg"))
          return route.fulfill({ path: base + path });
        return route.abort();
      });
      await page.goto(url);
      await checkBetaBadge(page);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const hub = button("phooey! hub");
      const flyout = page.locator("#hub-links");
      const links = flyout.getByRole("link");
      const settings = page.getByRole("link", {
        name: finance ? "Sample account settings" : "Business settings",
        exact: true,
      });
      if (mobile) await button(finance ? "Toggle navigation" : "More").click();
      await expect(hub).toBeVisible();
      await expect(links).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const before = await hub.boundingBox();
      const top = await settings.boundingBox();
      const bottom = await button("Sign out").boundingBox();
      expect(top.y + top.height).toBeLessThanOrEqual(before.y);
      expect(before.y + before.height).toBeLessThanOrEqual(bottom.y);
      if (mobile) await hub.click();
      else await hub.hover();
      await expect(links).toHaveText([
        "Account settings",
        "Budget",
        finance ? "Invoicer" : "Finance",
        "Help",
      ]);
      expect(
        await links.evaluateAll((items) => items.map((item) => item.href)),
      ).toEqual([
        accountUrl,
        budgetUrl,
        finance ? invoicerUrl : financeUrl,
        `https://docs.phooey.foo/${app}/`,
      ]);
      await expect(links.last()).toHaveAttribute("target", "_blank");
      await expect(flyout).toBeInViewport({ ratio: 1 });
      const box = await flyout.boundingBox();
      if (width >= 390)
        expect(box.x).toBeGreaterThanOrEqual(before.x + before.width - 1);
      expect(await hub.boundingBox()).toEqual(before);
      if (process.env.HUB_SCREENSHOTS)
        await page.screenshot({
          path: process.env.HUB_SCREENSHOTS + "/" + app + "-" + width + ".png",
        });
      await hub.press("ArrowRight");
      await expect(links.first()).toBeFocused();
      await links.first().press("ArrowDown");
      await expect(links.nth(1)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(flyout).toHaveCount(0);
      await expect(hub).toBeFocused();
      if (!mobile) {
        await expect(button("Collapse sidebar")).toBeInViewport({ ratio: 1 });
        await button("Collapse sidebar").click();
        await hub.click();
        await expect(links.first()).toBeVisible();
        await expect(flyout).toBeInViewport({ ratio: 1 });
        await button("Expand sidebar").click();
        await expect(links).toHaveCount(0);
        budgetAccess = false;
        await page.reload();
        await hub.click();
        await expect(links).toHaveText([
          "Account settings",
          finance ? "Invoicer" : "Finance",
          "Help",
        ]);
      }
      await expect(page).toHaveURL(url);
      if (width === 320) {
        // A different product ended this tab's session while it was hidden.
        signedOut = true;
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      } else {
        if (!mobile) await page.keyboard.press("Escape");
        await button("Sign out").click();
      }
      await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible();
      expect(logoutPosts).toBe(width === 320 ? 0 : 1);
      expect(errors).toEqual([]);
      await page.close();
      console.log(app, width, "passed");
    }
  }
} finally {
  await browser.close();
}
