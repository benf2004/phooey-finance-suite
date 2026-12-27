import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  budgetQuery,
  dashboardCash,
  dashboardKey,
  dashboardLayout,
} from "../src/client/dashboard";
import { selectedParts, registerRows } from "../src/client/format";
import { Context, type Workspace } from "../src/client/workspace";
import { Budget } from "../src/client/Budget";
import { canCancelBudgetChange, Plan } from "../src/client/Plan";
import { openPlan, clearDestination } from "../src/client/plan-navigation";
import { BalanceDetails, planTotals } from "../src/client/BalanceDetails";
import { MoneyMove, freeToMove, moveRows } from "../src/client/Targets";
import { Scheduled } from "../src/client/Scheduled";
import { planQuery, spendingPlan } from "../src/named";
import { calculate } from "../src/engine";
import { demo } from "../src/demo";
import { initial, starterCategories } from "../src/initial";

describe("personal dashboard", () => {
  it("opens with cash, categories and recent activity without setup-only widgets", () => {
    const day = "2027-01-03";
    for (const data of [demo(), initial(day)]) {
      const ctx = {
        data,
        day,
        today: day,
        result: calculate(data, day),
        household: { id: "demo" },
        session: { userId: "demo" },
        edit: true,
      } as Workspace;
      const html = renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <Budget />
          <Scheduled />
        </Context.Provider>,
      );
      expect(html).toContain("Cash balance");
      expect(html).toContain("Top spending categories");
      expect(html).toContain("Recent activity");
      expect(html).not.toContain("Category watchlist");
      expect(html).not.toContain("<h2>Upcoming</h2>");
      expect(html).toContain("Customize dashboard");
      expect(html).toContain("Savings envelopes");
      expect(html).toContain("Projects");
      if (!data.categories.length)
        expect(html).toContain("Use starter categories");
    }
  });
  it("can reorder, hide, resize and watch categories without sharing layouts between users or households", () => {
    const prefs = dashboardLayout(null);
    expect(prefs.widgets.filter((w) => w.visible).map((w) => w.name)).toEqual([
      "recent",
    ]);
    expect(prefs.widgets[0].size).toBe(12);
    prefs.widgets[0].visible = false;
    prefs.widgets[2].visible = true;
    prefs.widgets[2].size = 8;
    prefs.widgets.reverse();
    prefs.watch.push("food");
    expect(dashboardLayout(JSON.stringify(prefs))).toEqual(prefs);
    expect(dashboardLayout("invalid")).toEqual(dashboardLayout(null));
    expect(dashboardKey("one", "a")).not.toBe(dashboardKey("one", "b"));
    expect(dashboardKey("one", "a")).not.toBe(dashboardKey("two", "a"));
  });
  it("restricts budget drilldowns to posted, included allocations and loan interest", () => {
    const date = "2027-01-03";
    const d = initial(date);
    d.categories = starterCategories();
    const [home, , g, dining] = d.categories;
    d.targets = [
      {
        categoryId: g.id,
        from: "2027-01-01",
        amount: 15000,
        rollover: true,
        accounts: ["bank"],
      },
    ];
    d.accounts = ["bank", "card", "hidden"].map((id) => ({
      id,
      name: id,
      currency: "USD",
      date,
      kind: "cash",
      balance: 100000,
      excluded: id === "hidden",
    }));
    d.transactions = [
      {
        id: "mixed",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "card",
        type: "expense",
        splits: [
          { categoryId: g.id, amount: -800 },
          { categoryId: dining.id, amount: -1200 },
        ],
      },
      {
        id: "excluded",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "bank",
        categoryId: dining.id,
        type: "expense",
        excluded: true,
      },
      {
        id: "pending",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "bank",
        categoryId: dining.id,
        type: "expense",
        pending: true,
      },
      {
        id: "hidden",
        amount: -2000,
        date,
        payee: "Dinner",
        accountId: "hidden",
        categoryId: dining.id,
        type: "expense",
      },
      {
        id: "loan",
        amount: -3000,
        date,
        payee: "Loan",
        accountId: "bank",
        categoryId: home.id,
        type: "expense",
      },
    ];
    d.assets = [
      {
        id: "debt",
        name: "Home",
        kind: "loan",
        date,
        currency: "USD",
        cost: 20000,
        activity: [
          {
            id: "repay",
            kind: "repayment",
            transactionId: "loan",
            date,
            amount: 3000,
            interest: 300,
          },
        ],
      },
    ];
    const result = calculate(d, date);
    expect(result.spent).toBe(2300);
    expect(result.report.expenses).toBe(2300);
    for (const [id, spent] of [
      [dining.id, 1200],
      ["$outside", 800],
      [home.id, 300],
      [g.id, 0],
    ] as const) {
      const q = budgetQuery(d, result, [id]);
      const actual = registerRows(d, q)
        .flatMap((t) => selectedParts(t, q))
        .reduce((sum, s) => sum - s.amount, 0);
      expect(actual).toBe(spent);
      expect(result.rows.find((r) => r.categoryId === id)?.spent).toBe(spent);
    }
  });
});

describe("dashboard actions", () => {
  const day = "2027-01-03";
  function sample(edit: boolean) {
    const data = initial(day);
    data.categories = [
      { id: "parent", name: "Food" },
      { id: "child", name: "Coffee", parentId: "parent" },
      { id: "other", name: "Clothes" },
      { id: "unused", name: "Travel" },
    ];
    data.accounts = [
      {
        id: "cash",
        name: "Cash",
        kind: "cash",
        currency: "USD",
        date: day,
        balance: 50000,
      },
    ];
    data.targets = [
      {
        categoryId: "parent",
        amount: 3000,
        from: "2027-01-01",
        rollover: true,
      },
      { categoryId: "other", amount: 5000, from: "2027-01-01", rollover: true },
    ];
    data.transactions = [
      {
        id: "coffee",
        type: "expense",
        amount: -3500,
        accountId: "cash",
        categoryId: "child",
        date: day,
        payee: "Cafe",
      },
    ];
    const result = calculate(data, day);
    return {
      data,
      result,
      day,
      today: day,
      household: { id: "demo" },
      session: { userId: "demo" },
      edit,
    } as Workspace;
  }
  it("uses known closing cash balances through today, including reconciliations and reconstructed history", () => {
    const { data } = sample(true);
    const [cash] = data.accounts;
    data.accounts.push(
      { ...cash, id: "hidden", excluded: true },
      { ...cash, id: "closed", archived: true },
      { ...cash, id: "other", currency: "EUR" },
      { ...cash, id: "card", kind: "credit" },
    );
    const [purchase] = data.transactions;
    data.transactions.push(
      { ...purchase, id: "pending", pending: true },
      { ...purchase, id: "hidden-expense", excluded: true, amount: -100 },
    );
    let result = calculate(data, day);
    expect(dashboardCash(data, result, day)).toEqual([
      { date: "2027-01-01", amount: null },
      { date: "2027-01-02", amount: null },
      { date: day, amount: 46400 },
    ]);
    data.transactions.push({ ...purchase, id: "prior", date: "2027-01-02" });
    data.observations.push({ accountId: cash.id, date: day, balance: 12345 });
    result = calculate(data, day);
    expect(dashboardCash(data, result, day).map((p) => p.amount)).toEqual([
      53500,
      50000,
      result.cash,
    ]);
    expect(result.cash).toBe(12345);
    expect(dashboardCash(data, result, "2026-12-31")).toEqual([]);
    const range = calculate(data, day, {
      start: "2026-01-01",
      end: "2027-01-03",
    });
    const points = dashboardCash(data, range, day);
    expect(points.length).toBeLessThanOrEqual(93);
    expect(points[0].date).toBe("2026-01-01");
    expect(points.at(-1)).toEqual({ date: day, amount: 12345 });
  });

  it("ranks in-budget allocations once across shared limits and opens just the selected split", () => {
    const { data } = sample(true);
    data.targets[0].limits = [{ categoryId: "child", amount: 2000 }];
    data.transactions[0].splits = [
      { categoryId: "child", amount: -1000 },
      { categoryId: "parent", amount: -300 },
      { categoryId: "other", amount: -200 },
      { categoryId: "unused", amount: -2000 },
    ];
    const result = calculate(data, day);
    const rows = spendingPlan(data, result).budgetCategories;
    expect(rows.map((r) => [r.name, r.spent])).toEqual([
      ["Coffee", 1000],
      ["Food", 300],
      ["Clothes", 200],
    ]);
    expect(rows.reduce((sum, r) => sum + r.spent, 0)).toBe(
      result.planned!.spent,
    );
    const query = planQuery(data, result, rows[0]);
    expect(
      registerRows(data, query).flatMap((t) => selectedParts(t, query)),
    ).toEqual([{ categoryId: "child", amount: -1000 }]);
  });

  it("uses the selected dates for spending and activity, and only shows limits for a whole period", () => {
    const ctx = sample(true);
    ctx.data.transactions.push({
      ...ctx.data.transactions[0],
      id: "earlier",
      payee: "Corner shop",
      date: "2026-12-31",
      amount: -1200,
    });
    const render = (start: string, end: string) =>
      renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <Budget dates={{ start, end }} />
        </Context.Provider>,
      );
    const last = render("2026-12-01", "2026-12-31");
    expect(last).toContain("View period spending, $12.00");
    expect(last).toContain("Corner shop");
    expect(last).not.toContain("Cafe");
    const both = render("2026-12-31", day);
    expect(both).toContain("Total spent<strong>$47.00");
    expect(both).toContain("Corner shop");
    expect(both).toContain("Cafe");
    expect(both).not.toContain("Rollover");
    expect(render(day, day)).toContain("Total spent<strong>$35.00");
  });

  it("keeps shared purchases in a single target and only exposes edits to editors", () => {
    for (const edit of [false, true]) {
      const ctx = sample(edit);
      expect(planTotals(ctx.result.rows)).toMatchObject({
        target: 8000,
        spent: 3500,
        remaining: 4500,
      });
      const html = renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <Budget />
          <Plan />
        </Context.Provider>,
      );
      expect(html).toContain("View Food spending, $35.00");
      expect(html).not.toContain("View Coffee spending, $35.00");
      expect(html).toContain("View period spending, $35.00");
      expect(html).toContain("Food balance details, -$5.00 left");
      expect(html).not.toContain("Edit limit for Coffee");
      expect(html.includes("Edit limit for Food")).toBe(edit);
      expect(html).not.toContain("Edit limit for Travel");
      expect(html.includes("New limit")).toBe(edit);
      expect(html.includes("Period &amp; accounts")).toBe(edit);
      expect(html.includes("Move limit")).toBe(edit);
    }
  });
  it("shows flexible limits under their parent and keeps the budget total independent of them", () => {
    const ctx = sample(true);
    const { data } = ctx;
    data.categories[1].name = "Dining out";
    data.categories.push({ id: "cafe", parentId: "child", name: "Coffee" });
    data.targets[0].amount = 60000;
    data.targets[0].limits = [
      { categoryId: "cafe", amount: 9000 },
      { categoryId: "child", amount: 20000 },
    ];
    const purchase = data.transactions[0];
    data.transactions = [
      { ...purchase, categoryId: "cafe", amount: -4000 },
      { ...purchase, id: "market", categoryId: "parent", amount: -50000 },
    ];
    const result = calculate(data, day);
    expect(result.planned).toMatchObject({
      target: 65000,
      spent: 54000,
      remaining: 11000,
    });
    const prefs = dashboardLayout(null);
    prefs.widgets.find((w) => w.name === "watch")!.visible = true;
    prefs.watch = ["child"];
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(prefs) });
    openPlan(() => {}, "child");
    try {
      for (const edit of [true, false]) {
        const html = renderToStaticMarkup(
          <Context.Provider value={{ ...ctx, demo: true, result, edit }}>
            <Plan />
            <Budget />
          </Context.Provider>,
        );
        expect(html).toContain("Spending limits");
        expect(html).toContain("Dining out within Food");
        expect(html).toContain("Coffee within Dining out");
        expect(html.indexOf("Dining out within Food")).toBeLessThan(
          html.indexOf("Coffee within Dining out"),
        );
        expect(html).toContain("Limited by Food");
        expect(html).toContain("View Dining out spending, $40.00");
        expect(html).toContain("Dining out balance details, $60.00 left");
        expect(html).toContain("Coffee balance details, $50.00 left");
        expect(html).toContain("Subcategory limits");
        expect(html).toContain("$40.00 of $200.00");
        expect(html).toMatch(/Dining out<small[^>]*>\$60\.00 left/);
        expect(html.includes("Edit limit for Dining out")).toBe(edit);
        expect(html).not.toMatch(
          /Split limit|Combine limits|Add budget|Spending budgets/,
        );
      }
    } finally {
      vi.unstubAllGlobals();
      clearDestination();
    }
  });
  it("does not offer to combine siblings when one already has a nested limit", () => {
    const ctx = sample(true);
    ctx.data.categories[0].parentId = "unused";
    ctx.data.categories[2].parentId = "unused";
    function render() {
      return renderToStaticMarkup(
        <Context.Provider value={{ ...ctx, result: calculate(ctx.data, day) }}>
          <Plan />
        </Context.Provider>,
      );
    }
    openPlan(() => {}, "other");
    try {
      expect(render()).toContain("Combine limits");
      ctx.data.targets[0].limits = [{ categoryId: "child", amount: 700 }];
      expect(render()).not.toContain("Combine limits");
    } finally {
      clearDestination();
    }
  });
  it("protects both sides of a scheduled move into a parent limit", () => {
    const { data } = sample(true);
    const from = "2027-02-01";
    data.targets.push(
      {
        ...data.targets[0],
        from,
        limits: [{ categoryId: "child", amount: 500 }],
      },
      { ...data.targets[0], from, categoryId: "child", inactive: true },
    );
    data.plans = [
      {
        id: "nest",
        period: from,
        type: "nest",
        categoryId: "parent",
        lines: [{ categoryId: "child", root: "child", rollover: true }],
      },
    ];
    expect(canCancelBudgetChange(data, "parent", from, day)).toBe(false);
    expect(canCancelBudgetChange(data, "child", from, day)).toBe(false);
  });
  it("previews the selected deficit without allocating reserved funds", () => {
    const ctx = sample(true);
    const source = ctx.result.rows.find((r) => r.categoryId === "other")!;
    const preview = () =>
      renderToStaticMarkup(
        <Context.Provider value={ctx}>
          <MoneyMove to="parent" />
        </Context.Provider>,
      );
    expect(preview()).toContain('value="5.00"');
    source.reserved = 4825;
    expect(preview()).toContain('value="1.75"');
    source.reserved = 5000;
    expect(preview()).toContain("No unreserved money");
    expect(ctx.data.plans).toBeUndefined();
  });
  it("offers only unreserved money from eligible categories and keeps details read-only for viewers", () => {
    const ctx = sample(true);
    const { rows } = ctx.result;
    const clothes = rows.find((r) => r.categoryId === "other")!;
    const food = rows.find((r) => r.categoryId === "parent")!;
    clothes.reserved = 1900;
    expect(freeToMove(clothes)).toBe(3100);
    expect(
      moveRows(rows, ctx.data.categories).map((r) => r.categoryId),
    ).not.toContain("child");
    const details = (row: typeof clothes, edit = true) =>
      renderToStaticMarkup(
        <Context.Provider value={{ ...ctx, edit }}>
          <BalanceDetails
            name={row.name}
            categoryId={row.categoryId}
            totals={planTotals([row])}
            onView={() => {}}
          />
        </Context.Provider>,
      );
    expect(details(clothes)).toContain("Move up to $31.00");
    expect(details(clothes)).toContain("$19.00 reserved for bills");
    expect(details(food)).toContain("Cover overspending");
    expect(details(food, false)).toContain("View transactions");
    expect(details(food, false)).not.toContain("Cover overspending");
    clothes.reserved = 5000;
    expect(details(food)).not.toContain("Cover overspending");
  });
});
