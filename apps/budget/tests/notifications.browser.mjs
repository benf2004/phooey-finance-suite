// Synthetic households, synthetic sign-in and an in-memory browser notification API.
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
  const { applyDemo, demo } = await server.ssrLoadModule("/src/api.ts");
  let data = demo();
  data.tags[1].reminder = "2025-02-15";
  data.bills = [];
  data.assets = [];
  const session = {
    hosted: true,
    budgetOnly: true,
    userId: "member",
    name: "Sample user",
    households: [
      { id: "home", name: "My household", role: "owner" },
      { id: "shared", name: data.settings.name, role: "editor" },
    ],
  };
  const prefs = {
    available: true,
    topics: [],
    weeklyDigest: false,
    events: [],
  };
  let signedIn = false,
    rejectNext = true;
  const errors = [],
    changes = [],
    redirects = [];
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    reducedMotion: "reduce",
    hasTouch: true,
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.alerts = [];
    window.Notification = class {
      static permission = "granted";
      static async requestPermission() {
        return this.permission;
      }
      constructor(_, opts) {
        this.body = opts.body;
        window.alerts.push(this);
      }
      close() {}
    };
  });
  await page.route("**/auth/login**", (route) => {
    const next = new URL(route.request().url()).searchParams.get("next");
    redirects.push(next);
    signedIn = true;
    return route.fulfill({ status: 302, headers: { Location: "/#" + next } });
  });
  await page.route("**/api/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/bootstrap")
      return route.fulfill({ json: { hosted: true, loginUrl: "/auth/login" } });
    if (path === "/api/session")
      return signedIn
        ? route.fulfill({ json: session })
        : route.fulfill({ status: 401, json: {} });
    if (path === "/api/walkthrough")
      return route.fulfill({
        json: { status: "completed", step: null, revision: 1 },
      });
    if (path === "/api/households/shared/data")
      return route.fulfill({ json: data });
    if (path === "/api/households/shared/actions") {
      data = applyDemo(data, req.postDataJSON().action);
      return route.fulfill({ json: data });
    }
    if (path === "/api/households/shared/notifications") {
      if (req.method() === "POST") {
        if (rejectNext) {
          rejectNext = false;
          return route.fulfill({ status: 503, json: { error: "Try again." } });
        }
        const change = req.postDataJSON();
        changes.push(change);
        Object.assign(prefs, change);
      }
      return route.fulfill({ json: prefs });
    }
    errors.push("Unexpected request " + path);
    return route.abort();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const checkbox = (name) => page.getByRole("checkbox", { name, exact: true });
  const digest = page.getByRole("switch", { name: "Weekly digest by email" });
  const tags = checkbox("Tag reminders by email");
  const inApp = checkbox("Tag reminders in app");
  const messages = () => page.evaluate(() => window.alerts.map((a) => a.body));
  const link = origin + "/#notifications?household=shared";
  await page.goto(link);
  await button("Continue with phooey! account").click();
  await expect(digest).toBeEnabled();
  await expect(digest).toHaveAccessibleDescription(
    /last week’s income and spending.*current spending limits.*Monday around 8 AM/,
  );
  await expect(digest).not.toContainText(data.settings.name);
  expect(redirects).toEqual(["notifications"]);
  expect(page.url()).toBe(link);
  await expect(digest).not.toBeChecked();
  await digest.click();
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t save email settings",
  );
  await expect(digest).not.toBeChecked();
  await digest.press("Space");
  await expect(digest).toBeChecked();
  await tags.click();
  await expect(tags).toBeChecked();
  expect(changes).toEqual([{ weeklyDigest: true }, { topics: ["tags"] }]);
  await expect(digest).toBeChecked();

  const { addDays, dateInZone } = await server.ssrLoadModule(
    "/src/engine-calendar.ts",
  );
  const { reminder } = await server.ssrLoadModule("/src/reminders.ts");
  const today = dateInZone(data.settings.timeZone);
  const yesterday = addDays(today, -1);
  prefs.events.push(
    reminder("joined", "household", "A member joined the household", today),
    reminder("invite", "invitations", "Household invitation created", today),
    reminder("removed", "household", "A member was removed", yesterday),
  );
  data.tags[1].reminder = today;
  await page.reload();
  await expect(page.locator(".reminder-day")).toHaveCount(2);
  await expect(page.locator(".reminder-day").first().locator("li")).toHaveCount(
    3,
  );
  await expect(page.locator(".reminder-day time").first()).toHaveAttribute(
    "datetime",
    today,
  );

  for (const width of [1280, 320, 390]) {
    await page.setViewportSize({ width, height: 890 });
    await expect(button("Reminders")).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: "Reminders", exact: true }),
    ).toBeVisible();
    const position = await button("Reminders").boundingBox();
    await page.goto(origin + "/#settings");
    await button("Preferences").click();
    await expect(button("Reminders")).not.toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await button("Reminders").boundingBox()).toEqual(position);
    await expect(page.locator(".reminder-shortcut b")).toHaveCount(0);
    await button("Reminders").click();
    await expect(digest).toBeChecked();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    if (process.env.PHOOEY_REVIEW)
      await page.screenshot({
        path: process.env.PHOOEY_REVIEW + "/notifications-" + width + ".png",
        fullPage: true,
      });
  }
  await page.setViewportSize({ width: 1280, height: 920 });
  await button("Switch to dark mode").click();
  await page
    .getByRole("button", { name: /^Dismiss A member joined/ })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: /^Dismiss Household invitation/ }),
  ).toBeFocused();
  await page.getByText("Dismissed (1)").click();
  if (process.env.PHOOEY_REVIEW)
    await page.screenshot({
      path: process.env.PHOOEY_REVIEW + "/dismissed-dark.png",
      fullPage: true,
    });
  await page.getByRole("button", { name: /^Restore A member joined/ }).click();
  await button("Switch to light mode").click();
  prefs.events.length = 0;
  await page
    .getByRole("button", { name: /^Dismiss Review tag/ })
    .press("Enter");
  data.tags[1].reminder = "2025-02-15";
  await page.reload();
  await expect(
    page.getByRole("button", { name: /^Dismiss Review tag/ }),
  ).toBeVisible();
  await expect(page.locator(".dismissed-reminders")).toHaveCount(0);
  await page.goto(origin + "/#settings");
  await button("Preferences").click();
  prefs.events.push({
    topic: "household",
    id: "new-member",
    text: "New member",
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button("1 new reminder")).toBeVisible();
  await button("1 new reminder").click();
  await expect(button("Review New member")).toBeVisible();
  await button("Dismiss New member").click();
  const tagDismiss = page.getByRole("button", { name: /^Dismiss Review tag/ });
  await tagDismiss.click();
  await expect(page.getByText("You’re all caught up.")).toBeVisible();
  await expect(page.locator(".dismissed-reminders summary")).toBeFocused();
  expect(data.tags[1].reminder).toBe("2025-02-15");
  await page.reload();
  await expect(page.getByText("Dismissed (2)")).toBeVisible();
  await expect(button("Review New member")).toHaveCount(0);
  await page.getByText("Dismissed (2)").click();
  await button("Restore New member").click();
  await page.getByRole("button", { name: /^Restore Review tag/ }).click();
  await expect(tagDismiss).toBeVisible();
  await expect(page.locator(".dismissed-reminders")).toHaveCount(0);
  await page.goto(origin + "/#reports?household=shared");
  await page.reload();
  await expect(button("Reminders")).toBeVisible();
  await button("Reminders").click();
  await expect(button("Review New member")).toBeVisible();
  prefs.events.pop();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button("Review New member")).toHaveCount(0);
  await inApp.uncheck();
  await page.evaluate(() => {
    window.Notification.permission = "denied";
  });
  await button("Enable browser alerts").click();
  await expect(
    page.getByText("Allow notifications in your browser settings."),
  ).toBeVisible();
  await page.evaluate(() => {
    window.Notification.permission = "granted";
  });
  await button("Enable browser alerts").click();
  await expect(button("Turn off browser alerts")).toBeVisible();
  expect(await messages()).toEqual([]);
  await inApp.check();
  await expect.poll(messages).toEqual(["1 new household reminder"]);
  await inApp.uncheck();
  await inApp.check();
  expect(await messages()).toHaveLength(1);
  await page.getByRole("link", { name: "Organize → Tags" }).click();
  await page.locator(".org-tag button").filter({ hasText: "Weekend" }).click();
  await button("Clear reminder date").click();
  await button("Save tag").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(data.tags[1].reminder).toBeUndefined();
  await page.evaluate(() => window.alerts[0].onclick());
  await expect(digest).toBeChecked();
  await expect(page.getByText("No reminders today.")).toBeVisible();
  await expect(button("Reminders")).toHaveAttribute("aria-current", "page");

  prefs.events.push({
    topic: "household",
    id: "event-1",
    text: "A member joined",
  });
  prefs.available = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(messages).toHaveLength(2);
  await expect(checkbox("Household changes by email")).toBeDisabled();
  await tags.click();
  await expect(tags).not.toBeChecked();
  await expect(digest).toBeChecked();
  await digest.tap();
  await expect(digest).not.toBeChecked();

  await expect(digest).toBeDisabled();
  prefs.available = true;
  prefs.emailRevision = "3ba06bc9-4722-4841-b205-e95088b73afa";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByText(/You unsubscribed from Budget email/),
  ).toBeVisible();
  await digest.click();
  await expect(digest).toBeChecked();
  expect(changes.at(-1)).toEqual({
    weeklyDigest: true,
    emailRevision: prefs.emailRevision,
  });

  signedIn = false;
  await page.goto(origin + "/#reports?household=shared&week=2026-12-28");
  await page.reload();
  await button("Continue with phooey! account").click();
  await expect(
    page.getByRole("combobox", { name: "Date range" }),
  ).toContainText(/Dec 28, 2026.*Jan 3, 2027/);
  expect(redirects).toEqual(["notifications", "reports"]);
  signedIn = false;
  await page.goto(origin + "/#plan?household=shared");
  await page.reload();
  await button("Continue with phooey! account").click();
  await expect(page.locator(".pp-root")).toBeVisible();
  expect(page.url()).toBe(origin + "/#plan?household=shared");
  expect(redirects.at(-1)).toBe("plan");
  await page.goto(origin + "/#notifications?household=expired");
  await expect(page.getByText("This household is unavailable")).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    "Budget notification controls, browser alerts and email links passed.",
  );
} finally {
  await browser?.close();
  await server.close();
}
