// Run with node apps/budget/tests/hub.browser.mjs. All sessions are local fixtures.
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createServer } from "vite";
import { checkBetaBadge } from "../../../tests/beta-badge.mjs";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { watch: null, hmr: false, host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  const { demo } = await server.ssrLoadModule("/src/demo.ts");
  const data = demo();
  const portal = "https://account.test";
  const session = {
    hosted: true,
    userId: "sample",
    name: "Sample",
    households: [{ id: "home", name: "Sample household", role: "owner" }],
    portal,
    accountUrl: portal + "/cloud/account?plan=budget",
    financeUrl: "https://finance.test",
  };
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/bootstrap")
      return route.fulfill({ json: { hosted: true, portal } });
    if (path === "/api/session") return route.fulfill({ json: session });
    if (path === "/api/households/home/data")
      return route.fulfill({ json: data });
    return route.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const hub = button("phooey! hub");
  const heading = page.getByRole("heading", { level: 1 });
  const links = page.locator("#hub-links").getByRole("link");
  for (const width of [1120, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(origin + "/#budget");
    await checkBetaBadge(page);
    if (width < 850) await button("More pages").click();
    await expect(hub).toHaveAttribute("aria-expanded", "false");
    await expect(links).toHaveCount(0);
    const before = await hub.boundingBox();
    const settings = await button("Settings").boundingBox();
    const signOut = await button("Sign out").boundingBox();
    expect(settings.y + settings.height).toBeLessThanOrEqual(before.y);
    expect(before.y + before.height).toBeLessThanOrEqual(signOut.y);
    await hub.click();
    await expect(hub).toHaveAttribute("aria-expanded", "true");
    await expect(heading).toHaveText("Dashboard");
    await expect(page).toHaveURL(origin + "/#budget");
    await expect(links).toHaveText(["Account settings", "Finance", "Invoicer", "Help"]);
    await expect(links.last()).toHaveAttribute("href", "https://docs.phooey.foo/budget/");
    await expect(links.last()).toHaveAttribute("target", "_blank");
    await expect(links.last()).toBeInViewport({ ratio: 1 });
    await expect(button("Dashboard")).toBeInViewport({ ratio: 1 });
    const flyout = page.locator("#hub-links");
    const box = await flyout.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(before.x + before.width - 1);
    expect(box.y).toBeLessThanOrEqual(before.y);
    expect(box.y + box.height).toBeGreaterThanOrEqual(before.y + before.height);
    expect(await hub.boundingBox()).toEqual(before);
    if (width < 850) {
      await page.setViewportSize({ width: 320, height: 600 });
      await expect(flyout).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width, height: 820 });
    }
    await expect(links.nth(0)).toHaveAttribute("href", session.accountUrl);
    await expect(links.nth(1)).toHaveAttribute(
      "href",
      session.financeUrl + "/cloud/open",
    );
    await expect(links.nth(2)).toHaveAttribute(
      "href",
      session.financeUrl + "/invoicer/",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await hub.press("Tab");
    await expect(links.first()).toBeFocused();
    await links.first().press("Escape");
    await expect(hub).toBeFocused();
    await expect(links).toHaveCount(0);
    if (width > 850) {
      await heading.hover();
      await hub.hover();
      await expect(links.first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(links).toHaveCount(0);
      await heading.hover();
      await hub.hover();
      await links.nth(1).hover();
      await expect(links.nth(1)).toBeVisible();
      await heading.hover();
      await expect(links).toHaveCount(0);
      await expect(button("Collapse sidebar")).toBeInViewport({ ratio: 1 });
      await button("Collapse sidebar").click();
      await hub.press("ArrowRight");
      await expect(links.first()).toBeFocused();
      await links.first().press("ArrowDown");
      await expect(links.nth(1)).toBeFocused();
      await heading.click();
      await expect(links).toHaveCount(0);
      await expect(button("Expand sidebar")).toBeVisible();
      await button("Switch to dark mode").click();
    } else {
      await button("Menu").click();
    }
  }

  await page.goto(origin + "/#hub");
  await expect(links).toHaveText(["Account settings", "Finance", "Invoicer", "Help"]);
  await expect(heading).toHaveText("Dashboard");
  delete session.financeUrl;
  await page.reload();
  await expect(heading).toHaveText("Dashboard");
  await button("More pages").click();
  await expect(hub).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "phooey! account" }),
  ).toHaveAttribute("href", session.accountUrl);

  session.budgetOnly = true;
  session.accountUrl = portal + "/cloud/signup/budget-email";
  await page.reload();
  await expect(heading).toHaveText("Dashboard");
  await button("More pages").click();
  await expect(hub).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Budget sign-in" }),
  ).toHaveAttribute("href", session.accountUrl);
} finally {
  await browser?.close();
  await server.close();
}
