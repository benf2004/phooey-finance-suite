// Run with node apps/budget/tests/hub.browser.mjs. All sessions are local fixtures.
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
  const hub = button("Other products");
  const heading = page.getByRole("heading", { level: 1 });
  const links = page.getByRole("main").getByRole("link");
  for (const width of [1120, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(origin + "/#budget");
    if (width < 850) await button("More pages").click();
    await expect(
      page
        .locator("aside")
        .getByRole("link", { name: /account|finance|invoicer/i }),
    ).toHaveCount(0);
    await hub.click();
    await expect(heading).toHaveText("phooey! hub");
    await expect(page).toHaveURL(origin + "/#hub");
    await expect(links).toHaveText([/phooey! account/, /Finance/, /Invoicer/]);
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
    if (width > 850) {
      await button("Collapse sidebar").click();
      await expect(hub).toHaveAttribute("aria-current", "page");
      await button("Switch to dark mode").click();
    } else {
      await expect(heading).toBeFocused();
    }
    await page.goBack();
    await expect(heading).toHaveText("Dashboard");
  }

  delete session.financeUrl;
  await page.goto(origin + "/#hub");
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
