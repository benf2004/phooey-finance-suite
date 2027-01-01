import { expect, it } from "vitest";
import { calendarMonth } from "../../../packages/shared/transaction-calendar";
import { budgetCalendar } from "../src/client/calendar-data";
import { initial } from "../src/initial";
import { budgetPage } from "../src/routes";

function example() {
  const data = initial("2026-01-01");
  data.accounts = ["a", "b"].map((id) => ({
    id,
    name: id,
    balance: 10000,
    currency: "USD",
    date: "2026-01-01",
    kind: "cash",
  }));
  data.bills = [
    {
      id: "bill",
      accountId: "a",
      name: "Phone",
      from: "2026-01-01",
      due: "2026-01-05",
      amount: -2000,
      mode: "scheduled",
      repeat: { anchor: "2026-01-05", unit: "month", interval: 1 },
      skipped: ["2026-02-05"],
      changed: [{ date: "2026-03-05", amount: -1800 }],
    },
  ];
  return data;
}
it("uses recorded transactions only once, even if a bill was paid early, and respects reconciliation", () => {
  expect(budgetPage("calendar")).toBe("calendar");
  const data = example();
  data.transactions = [
    {
      id: "paid",
      accountId: "a",
      amount: -2000,
      type: "expense",
      date: "2026-01-04",
      payee: "Phone",
      occurrence: "bill:2026-01-05",
    },
    {
      id: "hold",
      accountId: "a",
      amount: -3000,
      type: "expense",
      date: "2026-01-06",
      payee: "Pending",
      pending: true,
    },
    {
      id: "pay",
      accountId: "a",
      amount: 5000,
      type: "income",
      date: "2026-01-30",
      payee: "Pay",
    },
  ];
  data.observations.push({ accountId: "a", date: "2026-01-06", balance: 7900 });
  const result = budgetCalendar(
    data,
    [data.accounts[0]],
    calendarMonth("2026-01"),
    "2026-01-08",
  );
  expect(result.days[4]).toMatchObject({ items: [], balance: 8000 });
  expect(result.days[5]).toMatchObject({ net: 0, balance: 7900 });
  expect(result).toMatchObject({
    income: 0,
    out: 2000,
    planned: 5000,
    endBalance: 12900,
  });
});
it("carries upcoming bills into later months, with skips and the revised amount in the editor", () => {
  const data = example();
  data.bills[0].title = "Family plan";
  const result = budgetCalendar(
    data,
    data.accounts,
    calendarMonth("2026-03"),
    "2026-01-02",
  );
  expect(result.days[0].balance).toBe(18000);
  expect(result.days[4].items[0]).toMatchObject({
    scheduled: true,
    label: "Family plan",
    payee: "Phone",
    amount: -1800,
    schedule: { bill: { amount: -1800 } },
  });
  expect(result).toMatchObject({ planned: -1800, endBalance: 16200 });
});
it("shows both sides of a planned transfer and only the selected side when filtered", () => {
  const data = example();
  data.bills[0].toAccountId = "b";
  const month = calendarMonth("2026-01");
  const all = budgetCalendar(data, data.accounts, month, "2026-01-05");
  expect(all.days[4].items).toHaveLength(2);
  expect(all).toMatchObject({ planned: 0, endBalance: 20000 });
  expect(
    budgetCalendar(data, [data.accounts[1]], month, "2026-01-05"),
  ).toMatchObject({ planned: 2000, endBalance: 12000 });
  expect(
    budgetCalendar(data, [data.accounts[1]], month, "2026-01-06"),
  ).toMatchObject({ planned: 0, endBalance: 10000 });
});
