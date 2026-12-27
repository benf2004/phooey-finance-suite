// Synthetic households only. Run with node tests/redesign.browser.mjs.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { strict as assert } from "node:assert";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { mkdir, readFile } from "node:fs/promises";
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", watch: null, hmr: false, port: 0 },
});
let browser;
try {
  await server.listen();
  const base =
    "http://127.0.0.1:" + server.httpServer.address().port + "/#demo/";
  browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch({ executablePath: process.env.BUDGET_WEBKIT_PATH })
    : await chromium.launch({ channel: "chrome" });
  const output = fileURLToPath(new URL("../test-results/", import.meta.url));
  if (process.env.SAVE_SHOTS) await mkdir(output, { recursive: true });
  for (const width of [1360, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 910 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const check = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      assert.deepEqual(errors, []);
      const overflow = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...[...document.querySelectorAll("dialog[open]")].map(
            (d) => d.scrollWidth - d.clientWidth,
          ),
        ),
      );
      assert(overflow < 2, name + " overflowed by " + overflow);
      if (process.env.SAVE_SHOTS)
        await page.screenshot({ path: output + width + "-" + name + ".png" });
    };
    const role = (role, name, scope = page) =>
      scope.getByRole(role, { name, exact: true });
    const button = (name, scope) => role("button", name, scope);
    const dialog = page.getByRole("dialog");
    const combo = (name) => role("combobox", name, dialog);
    const close = async () => {
      await button("Close dialog", dialog).click();
      await dialog.waitFor({ state: "hidden" });
    };
    if (width === 390)
      await page.addInitScript(() =>
        localStorage.setItem("budget-theme:demo:demo", "dark"),
      );
    try {
      await page.goto(base + "organize");
      await button("Expand Housing").click();
      assert.equal(
        await page.getByRole("button", { name: /^Choose period,/ }).count(),
        0,
      );
      assert.equal(await button("Previous period").count(), 0);
      assert.equal(await button("Next period").count(), 0);
      await button("Expand Repairs").click();
      await check("categories");
      await button("Add subcategory under Housing").click();
      await page.getByLabel("Subcategory name").fill("Landscaping");
      await button("Save category").click();
      await button("Rename Housing › Landscaping").click();
      await page
        .getByLabel("Rename Landscaping", { exact: true })
        .fill("Gardening");
      await button("Save category").click();
      await button("Rename Housing › Gardening")
        .and(page.locator(":focus"))
        .waitFor();
      await button("Expand Utilities").click();
      await button("Expand Housing").waitFor();
      const search = role("searchbox", "Search categories");
      await search.fill("plumbing");
      await button("Rename Housing › Repairs › Plumbing").waitFor();
      await search.clear();
      await button("Collapse Utilities").waitFor();
      // A browsed Budget period must never date a move or change the tree.
      await page.goto(base + "plan");
      await button("Next period").click();
      await button("Today").waitFor();
      await page.goto(base + "organize");
      await search.fill("Gardening");
      await button("Actions for Gardening").click();
      await button("Move or edit").click();
      await combo("Parent").fill("Utilities");
      await role("option", "Utilities").click();
      const currentStart = await page.evaluate(() => {
        const date = new Date();
        date.setDate(1);
        return date.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        });
      });
      assert.ok((await dialog.innerText()).includes(currentStart));
      assert.equal(await dialog.locator('input[type="date"]').count(), 0);
      await button("Save category", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      await page.goto(base + "plan");
      await button("Today").click();
      await button("Previous period").click();
      await button("Today").waitFor();
      await page.goto(base + "organize");
      await search.fill("Gardening");
      await button("Rename Utilities › Gardening").waitFor();
      await page.goto(base + "plan");
      await button("Today").click();
      await page.goto(base + "organize");
      await button("Payees").click();
      await role("searchbox", "Search payees").fill("juniper coffee");
      await page
        .locator(".org-payee")
        .filter({ hasText: "Juniper Café" })
        .click();
      await check("payee");
      await close();
      await role("searchbox", "Search payees").clear();
      await check("payees");
      await button("Rules").click();
      await page.getByRole("switch").first().click();
      await page
        .getByRole("switch")
        .first()
        .and(page.locator("[aria-checked=false]"))
        .waitFor();
      await check("rules");
      await button("Tags").click();
      await page.locator(".org-tag").first().waitFor();
      await check("tags");
      await page.goto(base + "wealth");
      await page.getByText("Everyday checking").first().waitFor();
      await check("wealth");
      const sampleRange = role("group", "One-time sync");
      const syncPeriod = role("combobox", "Date range", sampleRange);
      const overviewGrid = await page.locator(".worth-grid").boundingBox();
      const picker = await syncPeriod.boundingBox();
      const activity = await role("group", "Recent bank syncs").boundingBox();
      assert(overviewGrid.y + overviewGrid.height <= picker.y);
      assert(picker.y + picker.height <= activity.y);
      await syncPeriod.click();
      await role("option", "Last 7 days").click();
      assert.equal(await syncPeriod.getAttribute("value"), "week");
      await button("Sync range", sampleRange).click();
      await page.getByText(/Simulated sync ·/).waitFor();
      await page.getByText("Earlier syncs (2)").waitFor();
      assert(
        await button("Add account").evaluate((el) =>
          el.classList.contains("primary"),
        ),
      );
      assert(
        await button("Add asset").evaluate((el) =>
          el.classList.contains("secondary"),
        ),
      );
      await page
        .locator(".worth-groups button")
        .filter({ hasText: "Everyday checking" })
        .click();
      await role("heading", "Edit account", dialog).waitFor();
      assert.equal(
        await dialog.getByLabel("Account name").inputValue(),
        "Everyday checking",
      );
      const group = combo("Account group");
      const showOptions = () =>
        dialog
          .locator("summary")
          .filter({ hasText: "Account options" })
          .click();
      await showOptions();
      await group.click();
      await role("option", "New group").click();
      const groupName = dialog.getByLabel("Group name", { exact: true });
      await groupName.fill("   ");
      assert(await button("Create group", dialog).isDisabled());
      await groupName.fill("  Household  ");
      await check("new-account-group");
      await button("Create group", dialog).click();
      await group.waitFor();
      assert.equal(await group.inputValue(), "Household");
      await dialog.getByText(/will be saved with this account/).waitFor();
      await check("selected-account-group");
      await button("Save account", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      // A newly opened account must not erase the household's earlier points.
      await button("Add account").click();
      await button("Credit card", dialog).click();
      await dialog.getByLabel("Account name").fill("New test card");
      await dialog.getByLabel("Opening balance").fill("-50");
      await showOptions();
      await group.click();
      await role("option", "Household").waitFor();
      await check("account-groups");
      await group.fill("Work");
      await role("option", "Create group “Work”").click();
      assert.equal(await group.inputValue(), "Work");
      await group.click();
      await role("option", "No group").click();
      assert.equal(await group.inputValue(), "");
      await group.click();
      await role("option", "Household").click();
      await group.click();
      await role("option", "New group").click();
      await groupName.fill("Never saved");
      await button("Cancel", dialog).click();
      assert.equal(await group.inputValue(), "Household");
      await group.click();
      await role("option", "New group").click();
      await groupName.fill("  household  ");
      await button("Use existing group", dialog).click();
      assert.equal(await group.inputValue(), "Household");
      assert.equal(
        await dialog.getByLabel("Account name").inputValue(),
        "New test card",
      );
      assert.equal(
        await dialog.getByLabel("Opening balance").inputValue(),
        "-50",
      );
      await button("Add account", dialog).click();
      await page.locator(".worth-groups").getByText("New test card").click();
      await showOptions();
      assert.equal(await group.inputValue(), "Household");
      await group.click();
      assert.equal(await role("option", "Household").count(), 1);
      await group.press("Escape");
      await close();
      await button("Accounts", page.locator(".worth-tabs")).click();
      const household = role("rowgroup", "Household");
      const heading = household.getByRole("button", {
        name: /Household.*2 accounts/,
      });
      await heading.waitFor();
      const groupTotal = household.locator(".account-group-total strong");
      const checking = await household
        .getByRole("row")
        .filter({ hasText: "Everyday checking" })
        .locator("td.credit")
        .innerText();
      const expected = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(Number(checking.replace(/[$,]/g, "")) - 50);
      assert.equal(await groupTotal.innerText(), expected);
      await page.getByText(/Simulated sync ·/).waitFor();
      await check("accounts-expanded");
      await heading.click();
      assert.equal(await heading.getAttribute("aria-expanded"), "false");
      assert.equal(await groupTotal.innerText(), expected);
      assert.equal(await household.getByRole("row").count(), 1);
      await role("rowgroup", "Reserves")
        .getByText("Savings", { exact: true })
        .waitFor();
      await check("accounts-collapsed");
      await heading.press("Enter");
      assert.equal(await household.getByRole("row").count(), 3);
      await button("Edit New test card", household).click();
      await showOptions();
      await group.click();
      await role("option", "No group").click();
      await button("Save account", dialog).click();
      await role("rowgroup", "Ungrouped")
        .getByText("New test card", { exact: true })
        .waitFor();
      assert.equal(await groupTotal.innerText(), checking);
      await button("Overview").click();
      await role("img", "Net worth history").waitFor();
      await page
        .locator(".worth-metrics")
        .getByText(/Estimated since/)
        .waitFor();
      await page.getByText("Balances by date", { exact: true }).click();
      const estimates = page
        .locator(".worth-graph button")
        .filter({ hasText: "Estimated" });
      assert.equal(await estimates.count(), 6);
      await estimates.last().click();
      await dialog.getByText(/No balance history for New test card/).waitFor();
      await close();
      await page.getByText("Balances by date", { exact: true }).click();
      await check("estimated-wealth");
      await page
        .locator(".worth-items button")
        .filter({ hasText: "Home loan" })
        .click();
      await check("loan");
      await button("Schedule", dialog).click();
      await dialog.getByText("Months 1–12 of 240").waitFor();
      await button("Next", dialog).click();
      await dialog.getByText("Months 13–24 of 240").waitFor();
      await check("schedule");
      await button("Payment history", dialog).click();
      await button("Record payment", dialog).click();
      await combo("Match ledger entry").fill("42.50");
      await page.getByRole("option", { name: /Market House/ }).click();
      await check("payment");
      await button("Cancel", dialog).click();
      const principal = dialog.locator(".asset-amount");
      const original = await principal.innerText();
      await button("Record payment", dialog).click();
      await dialog.getByLabel("Amount", { exact: true }).fill("1000");
      await dialog.getByLabel("Interest included").fill("1001");
      await dialog.getByText(/Interest must be between/).waitFor();
      await dialog.getByLabel("Interest included").fill("100");
      await dialog.locator(".payment-split").getByText("$900.00").waitFor();
      await check("principal-preview");
      await button("Record payment", dialog).click();
      await dialog.getByText(/\$900.00 principal/).waitFor();
      assert.notEqual(await principal.innerText(), original);
      await dialog
        .getByRole("button", { name: /Edit Payment on/ })
        .first()
        .click();
      await dialog.getByLabel("Interest included").fill("250");
      await button("Save payment", dialog).click();
      await dialog.getByText(/\$750.00 principal/).waitFor();
      await dialog
        .getByRole("button", { name: /Remove Payment on/ })
        .first()
        .click();
      await button("Remove", dialog).click();
      await principal.waitFor();
      assert.equal(await principal.innerText(), original);
      await close();
      await button("Assets & loans").click();
      const assetSearch = page.getByRole("searchbox", {
        name: "Search assets and loans",
      });
      await assetSearch.waitFor();
      assert(page.url().endsWith("#demo/assets"));
      await check("assets");
      await role("heading", "Accounts & assets").waitFor();
      if (width === 1360)
        await button("Accounts", page.locator("#navigation")).waitFor();
      await button("Add account").click();
      await button("Add a loan", dialog).click();
      await dialog.getByLabel("Name", { exact: true }).fill("Test loan");
      await dialog.getByLabel("Principal", { exact: true }).fill("800");
      await dialog.getByLabel("Term in months").fill("8");
      await button("Add loan", dialog).click();
      const trial = page
        .locator(".asset-open")
        .filter({ hasText: "Test loan" });
      await trial.click();
      await dialog.getByText("$100.00").waitFor();
      await button("Details", dialog).click();
      await button("Remove loan", dialog).click();
      await button("Remove", dialog).click();
      await trial.waitFor({ state: "hidden" });
      await assetSearch.fill("nothing here");
      await page.getByText(/No matches. Try a different/).waitFor();
      await assetSearch.fill("PARK");
      assert.equal(await page.locator(".asset-open").count(), 1);
      await button("Update price").click();
      await dialog.getByLabel("Price per unit").waitFor();
      await close();
      await assetSearch.fill("");
      await role("combobox", "Filter by type").click();
      await role("option", "Loans").click();
      assert.equal(await page.locator(".asset-open").count(), 1);
      await button("Record payment").click();
      await dialog.getByLabel("Interest included").waitFor();
      await close();
      await page.locator(".asset-open").click();
      assert.equal(await principal.innerText(), original);
      await close();
      await button("Growth & retirement").click();
      await page.getByLabel("Annual contribution").fill("1500");
      const final = page.locator(
        ".worth-years tbody tr:last-child td:last-child",
      );
      const last = await final.innerText();
      await page.getByLabel("Annual spending in retirement").fill("40000");
      assert.equal(await final.innerText(), last);
      assert.equal(
        await page.locator(".growth-grid .worth-total strong").innerText(),
        last,
      );
      await check("growth");
      await button("Overview").click();
      assert.equal(await button("Prices & rates").count(), 0);
      assert.equal(await role("heading", "Exchange rates").count(), 0);
      await page
        .locator(".worth-groups button")
        .filter({ hasText: "Broad market fund" })
        .click();
      await dialog.getByText("Valuation history").waitFor();
      await check("investment");
      await button("Activity", dialog).click();
      await dialog.getByText("Purchase · 20 units").waitFor();
      await button("Details", dialog).click();
      await dialog.getByText("Change this period").waitFor();
      await button("Valuation history", dialog).click();
      await button("Update price", dialog).click();
      await dialog.getByLabel("Price per unit").fill("121");
      await button("Save price", dialog).click();
      await dialog.getByText("$16,940.00").waitFor();
      await dialog
        .getByRole("button", { name: /Edit price on/ })
        .first()
        .click();
      await dialog.getByLabel("Price per unit").fill("120");
      await button("Save price", dialog).click();
      await dialog.getByText("$16,800.00").waitFor();
      await dialog
        .getByRole("button", { name: /Remove price on/ })
        .first()
        .click();
      await button("Remove", dialog).click();
      await dialog.getByText("$16,240.00").waitFor();
      await close();
      await button("Import prices").click();
      await page.locator("input[type=file]").setInputFiles({
        name: "prices.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "Symbol,Date,Price,Currency\nBAD,2026-12-02,20,USD",
        ),
      });
      await dialog.getByText(/Choose a symbol and currency/).waitFor();
      assert(await button("Save prices").isDisabled());
      await check("prices");
      const asOf = page.getByLabel("Value as of");
      const today = await asOf.inputValue();
      await dialog.locator("input[type=file]").setInputFiles({
        name: "valid.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "Symbol,Date,Price,Currency\nPARK," + today + ",125,USD",
        ),
      });
      await button("Save prices").click();
      await page.getByText(/140 × \$125/).waitFor();
      await button("Add asset").click();
      assert(
        await dialog.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return (
            el.matches(":modal") &&
            Math.abs(box.x * 2 + box.width - innerWidth) < 2 &&
            Math.abs(box.y * 2 + box.height - innerHeight) < 2
          );
        }),
      );
      await combo("Type").click();
      assert.equal(
        await dialog.locator('[role="option"] > svg:first-child').count(),
        6,
      );
      await check("asset-types");
      await page.keyboard.press("Escape");
      await dialog.getByLabel("Name", { exact: true }).fill("Euro fund");
      await combo("Currency").fill("EUR");
      await page.getByRole("option", { name: /EUR/ }).first().click();
      await dialog.getByLabel("Total cost").fill("500");
      await dialog.getByLabel("Opening unit price").fill("50");
      await dialog.getByLabel("Units", { exact: true }).fill("10");
      await button("Add asset", dialog).click();
      const rates = page.locator(".worth-rates");
      await button("Add rate", rates).click();
      await dialog.getByLabel("1 EUR in USD").fill("1.1");
      await button("Save changes", dialog).click();
      await rates
        .locator("summary")
        .filter({ hasText: "1 EUR = 1.1 USD" })
        .waitFor();
      await page
        .locator(".worth-groups button")
        .filter({ hasText: "Euro fund" })
        .getByText("$550.00")
        .waitFor();
      await rates.locator("summary").scrollIntoViewIfNeeded();
      await check("exchange-rates");
      const previous = new Date(today);
      previous.setUTCDate(previous.getUTCDate() - 1);
      await asOf.fill(previous.toISOString().slice(0, 10));
      await rates.waitFor({ state: "detached" });
      await button("Today").click();
      await rates.locator("summary").click();
      await rates.getByText(/In use/).waitFor();
      await check("rate-history");
      await button("Remove", rates).click();
      await rates.getByText("No rate recorded").waitFor();
      await page.goto(base + "settings");
      await button("Preferences").click();
      await check("preferences");
      assert.equal(
        await button("Connections", page.locator("main")).count(),
        0,
      );
      if (width === 390) await button("More pages").click();
      await button("Connections").click();
      await role("heading", "Assistant connections").waitFor();
      assert.equal(page.url(), base + "connections");
      assert(!/Bank sync/i.test(await page.locator("main").innerText()));
      await page.goBack();
      await role("heading", "Settings").waitFor();
      await button("Data").click();
      await button("Excel template").waitFor();
      await check("data");
      const downloaded = async (name) => {
        const result = page.waitForEvent("download");
        await button(name + " template").click();
        return readFile(await (await result).path());
      };
      const csv = await downloaded("CSV"),
        workbook = unzipSync(await downloaded("Excel"));
      const values = [
        "2026-12-09",
        "Juniper Books",
        "-24.50",
        "Groceries",
        "",
        "Savings",
        "USD",
      ];
      const fileName = "xl/worksheets/sheet1.xml";
      const sheet = strFromU8(workbook[fileName]);
      assert.equal(sheet.match(/<row /g).length, 1);
      const cells = values
        .map(
          (value, i) =>
            '<c r="' +
            String.fromCharCode(65 + i) +
            '2" t="inlineStr"><is><t>' +
            value +
            "</t></is></c>",
        )
        .join("");
      workbook[fileName] = strToU8(
        sheet.replace(
          "</sheetData>",
          '<row r="2">' + cells + "</row></sheetData>",
        ),
      );
      await button("Import file").click();
      await button("Try a sample file").click();
      const preview = async (file) => {
        await page.getByLabel("Statement", { exact: true }).setInputFiles(file);
        await button("Preview transactions").click();
        const table = role("table", "File preview");
        await table.getByText("Juniper Books", { exact: true }).waitFor();
        assert.match(await table.innerText(), /Savings.*Groceries/);
      };
      await preview({
        name: "test.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: Buffer.from(zipSync(workbook)),
      });
      await button("Import 1 transaction").click();
      await button("Import another file").click();
      await preview({
        name: "test.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv.toString().trim() + "\n" + values.join(",")),
      });
      assert(!(await role("checkbox", "Include row 2").isChecked()));
      await button("Undo import").click();
      await page
        .getByText("Sample import undone.", { exact: false })
        .first()
        .waitFor();
      await page.goto(base + "transactions");
      await page.setViewportSize({ width, height: width === 390 ? 650 : 720 });
      const books = button("North Books").first();
      await books.click();
      const tags = combo("Tags");
      await tags.fill("Books");
      await tags.press("Enter");
      await button("Remove tag Books", dialog).waitFor();
      await tags.fill("books");
      await tags.press("Enter");
      assert.equal(await dialog.locator(".tag-remove").count(), 1);
      await tags.fill("Weekend");
      await tags.press("Enter");
      await button("Remove tag Books", dialog).click();
      await dialog.locator(".entry-advanced > summary").click();
      const template = dialog.getByLabel("Template name", { exact: true });
      await template.scrollIntoViewIfNeeded();
      await check("transaction-details");
      assert(
        await template.evaluate((field) => {
          const form = field.form;
          const body = form.querySelector(".dialog-body");
          const footer = form.querySelector(".actions").getBoundingClientRect();
          return (
            field.getBoundingClientRect().bottom <= footer.top + 1 &&
            body.getBoundingClientRect().bottom <= footer.top + 1 &&
            footer.bottom <= innerHeight &&
            body.scrollWidth <= body.clientWidth + 1
          );
        }),
        "The last field must be reachable above the visible footer",
      );
      await tags.fill("Reading");
      await button("Save transaction", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      await books.click();
      await button("Remove tag Weekend", dialog).waitFor();
      await button("Remove tag Reading", dialog).waitFor();
      assert.equal(await button("Remove tag Books", dialog).count(), 0);
      await close();
      await page.setViewportSize({ width, height: 910 });
      await button("Add transaction").click();
      await button("Refund", dialog).click();
      await combo("Original purchase").fill("42.50");
      const choice = page.getByRole("option", { name: /Market House/ });
      await choice.waitFor();
      await check("refund");
      await combo("Original purchase").press("Escape");
      await dialog.waitFor();
      await combo("Original purchase").fill("42.50");
      await combo("Original purchase").press("ArrowDown");
      await combo("Original purchase").press("Enter");
      assert.equal(await combo("Payee").inputValue(), "Market House");
      await button("Expense", dialog).click();
      await combo("Match scheduled item").fill("Internet 65");
      await page
        .getByRole("option", { name: /Internet/ })
        .first()
        .click();
      await combo("Match scheduled item").click();
      await page.getByRole("option", { name: "No match" }).click();
      await close();
      await page.route(/\/src\/demo\.ts(\?.*)?$/, async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        await route.fulfill({
          response,
          body:
            source.replace("export function demo(", "function sample(") +
            "\nexport function demo(){const d=sample();d.transactions=Array.from({length:137},(_,i)=>({...d.transactions[0],payee:'Purchase '+String(i+1).padStart(3,'0'),id:'t'+i}));return d;}",
        });
      });
      await page.reload();
      await page.getByText("137 transactions", { exact: true }).waitFor();
      const rows = page.locator(".transaction-list tbody tr");
      const scrollDown = (selector) =>
        page
          .locator(selector)
          .evaluate((el) => el.scrollTo(0, el.scrollHeight));
      assert.equal(await rows.count(), 50);
      assert.equal(await button("Next page").count(), 0);
      await scrollDown(".register-scroll");
      await rows.nth(99).waitFor();
      assert.equal(await rows.count(), 100);
      const quick = rows.nth(50).locator(".quick-category");
      await quick.click();
      await page
        .getByRole("combobox", { name: /Category for Purchase/ })
        .fill("dining");
      await role("option", "Dining out").click();
      await button("Undo").click();
      assert.equal(await rows.count(), 100);
      const selectAll = role("checkbox", "Select loaded transactions");
      await selectAll.check();
      await scrollDown(".register-scroll");
      await rows.nth(136).waitFor();
      assert.equal(await rows.count(), 137);
      assert.equal(await rows.locator("input:checked").count(), 100);
      assert(!(await selectAll.isChecked()));
      await button("Spreadsheet").click();
      await page.locator(".compact-sheet").waitFor();
      await check("sheet");
      const entries = page.locator(
        ".compact-sheet tbody button[aria-label^='Open Purchase']",
      );
      assert.equal(await entries.count(), 137);
      assert.equal(await entries.last().innerText(), "137");
      const payee = (await entries.last().getAttribute("aria-label")).slice(5);
      await entries.last().click();
      assert.equal(await combo("Payee").inputValue(), payee);
      await close();
      const transactionSearch = page.getByLabel("Search transactions");
      await transactionSearch.fill("Purchase 123");
      await entries.nth(1).waitFor({ state: "detached" });
      assert.equal(await entries.count(), 1);
      await transactionSearch.clear();
      await entries.nth(49).waitFor();
      assert.equal(await entries.count(), 50);
      await scrollDown(".compact-sheet .sheet-scroll");
      await entries.nth(99).waitFor();
      assert.equal(await entries.last().innerText(), "100");
      console.log("Budget redesign checks passed at", width);
    } catch (e) {
      console.error(
        "Errors",
        errors,
        "Current view",
        (await page.locator("body").innerText()).slice(-1300),
      );
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
