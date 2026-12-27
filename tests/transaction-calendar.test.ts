import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  calendarMonth,
  visibleCalendarItems,
} from "../packages/shared/transaction-calendar";
import { calendarAccountScope } from "../packages/shared/TransactionCalendar";
import { readCalendar } from "../apps/finance/src/server/calendar";
import {
  financeCalendar,
  type CalendarData,
} from "../apps/finance/src/shared/calendar";
import { createPreviewApi } from "../apps/finance/src/client/preview-api";
import type { Account } from "../apps/finance/src/shared/models";
import { workspaceReturnPath } from "../apps/finance/src/shared/workspace-return";

describe("Transaction calendar", () => {
  it("toggles a subset of accounts and resets without mixing currencies", () => {
    const accounts = [
      { id: "e", name: "Travel", currency: "EUR" },
      { id: "a", name: "Checking", currency: "USD" },
      { id: "b", name: "Savings", currency: "USD" },
      { id: "c", name: "Credit", currency: "USD" },
    ];
    let scope = calendarAccountScope(accounts, "USD");
    function toggle(value: string) {
      scope = calendarAccountScope(accounts, "USD", scope.toggle(value));
      return scope.included.map((a) => a.id);
    }
    expect(scope.values).toEqual(["currency:USD"]);
    expect(toggle("account:a")).toEqual(["a"]);
    expect(toggle("account:c")).toEqual(["a", "c"]);
    expect(scope.choice.label).toBe("2 USD accounts");
    expect(scope.values).toEqual(["account:a", "account:c"]);
    expect(toggle("account:a")).toEqual(["c"]);
    expect(scope.choice.accountId).toBe("c");
    expect(toggle("account:c")).toEqual(["a", "b", "c"]);
    expect(toggle("account:b")).toEqual(["b"]);
    expect(toggle("account:e")).toEqual(["e"]);
    expect(toggle("currency:USD")).toEqual(["a", "b", "c"]);
  });

  it("uses the last row for a transaction whenever the full list fits", () => {
    const visible = (items: number, height: number) =>
      visibleCalendarItems(items, height, 18, 3);
    expect(visible(3, 60)).toBe(3);
    expect(visible(4, 60)).toBe(2);
    expect(visible(5, 80.75)).toBe(2);
    expect(visible(5, 81)).toBe(3);
    expect(visible(4, 81)).toBe(4);
    expect(visible(12, 102)).toBe(4);
  });

  it("pads complete Sunday weeks including leap days and year boundaries", () => {
    const feb = calendarMonth("2024-02");
    expect(feb.leading).toEqual([28, 29, 30, 31]);
    expect(feb.dates).toHaveLength(29);
    expect(feb.trailing).toEqual([1, 2]);
    expect(calendarMonth("2026-02").trailing).toEqual([]);
    expect(calendarMonth("2026-12").next).toBe("2027-01-01");
    expect(calendarMonth("2027-01").previous).toBe("2026-12-01");
    expect(
      workspaceReturnPath(new URL("https://example.test/calendar?account=x")),
    ).toBe("/calendar");
  });

  it("reconstructs the opening on either side of a Finance balance date and filters each day's activity", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      for (const name of readdirSync("apps/finance/migrations")
        .filter((n) => n.endsWith(".sql"))
        .sort())
        db.exec(readFileSync("apps/finance/migrations/" + name, "utf8"));
      db.exec(`
        INSERT INTO accounts(id,name,balance,balance_at,archived) VALUES
          ('a','Cash',900,'2026-04-01T10:00:00Z',0),
          ('b','Other',500,'2026-02-27',0), ('c','Archived',200,NULL,1);
        INSERT INTO transactions(id,account_id,posted,amount,description,type,pending,deleted) VALUES
          ('march','a','2026-03-01',-300,'Tea','expense',0,0),
          ('hold','a','2026-03-01',-400,'Pending','expense',1,0),
          ('deleted','a','2026-03-02',-100,'Deleted','expense',0,1),
          ('planned','a','2026-03-31',100,'Refund','income',0,0),
          ('april','a','2026-04-01',-100,'Bread','expense',0,0),
          ('before','b','2026-02-28',200,'Gift','income',0,0),
          ('second','b','2026-03-10',-500,'Paper','expense',0,0),
          ('archived','c','2026-03-10',-999,'Hidden','expense',0,0);
        INSERT INTO splits(id,transaction_id,amount,type) VALUES
          ('s1','march',-100,'expense'),('s2','march',-200,'expense');
      `);
      const d1 = {
        prepare(sql: string) {
          return {
            bind: (...values: string[]) => ({
              results: db.prepare(sql).all(...values),
            }),
          };
        },
        batch: (queries: unknown[]) => queries,
      } as unknown as D1Database;
      const today = "2026-03-15";
      const data = await readCalendar(d1, "2026-03", today);
      expect(data.items).toHaveLength(4);
      const accounts = db
        .prepare("SELECT * FROM accounts WHERE archived=0 ORDER BY id")
        .all() as unknown as Account[];
      const show = (scope: Account[]) =>
        financeCalendar(
          data,
          scope,
          calendarMonth("2026-03"),
          today,
          (t) => t.description,
        );
      const result = show(accounts);
      expect(result).toMatchObject({
        out: 800,
        income: 0,
        planned: 100,
        net: -800,
        endBalance: 1200,
      });
      expect(result.days[0]).toMatchObject({ net: -300, balance: 1600 });
      expect(result.days[0].items).toHaveLength(2);
      expect(result.days[0].items.find((i) => i.id === "march")?.label).toBe(
        "Split · 2",
      );
      expect(show([accounts[1]])).toMatchObject({
        out: 500,
        planned: 0,
        endBalance: 200,
      });
      await expect(readCalendar(d1, "2026-13", today)).rejects.toThrow();
    } finally {
      db.close();
    }
  });

  it("keeps the demo's calendar in sync with the register even after an edit", () => {
    const date = "2026-12-26";
    const api = createPreviewApi(date);
    const accounts = api("/accounts") as Account[];
    const read = () =>
      api("/calendar?month=2026-12&today=" + date) as CalendarData;
    const data = read();
    expect(data.items).toHaveLength(
      (api("/transactions?from=2026-12-01&to=2026-12-31") as { total: number })
        .total,
    );
    expect(
      financeCalendar(
        data,
        accounts,
        calendarMonth("2026-12"),
        date,
        (t) => t.description,
      ).endBalance,
    ).toBe(accounts.reduce((sum, a) => sum + a.balance, 0));
    api("/transactions", {
      method: "POST",
      body: JSON.stringify({
        account_id: accounts[0].id,
        posted: date,
        description: "Tea",
        amount: -125,
        type: "expense",
      }),
    });
    expect(read().items.length).toBe(data.items.length + 1);
  });
});
