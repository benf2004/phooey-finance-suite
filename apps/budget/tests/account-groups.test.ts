import { expect, it } from "vitest";
import { groupedBalances } from "../src/client/account-groups";
import { initial } from "../src/initial";
import type { Account } from "../src/model";

const day = "2026-12-27";
const checking: Account = {
  id: "checking",
  name: "Checking",
  kind: "checking",
  currency: "USD",
  groupId: "Home",
  balance: 12000,
  date: day,
};

it("adds signed posted balances by group and currency, with ungrouped accounts last", () => {
  const data = initial(day);
  data.accounts = [
    { ...checking, id: "plain", groupId: undefined },
    checking,
    {
      ...checking,
      id: "card",
      kind: "credit",
      balance: -3200,
      creditLimit: 50000,
    },
    { ...checking, id: "other", groupId: "Auto", excluded: true, balance: 730 },
    { ...checking, id: "archived", archived: true },
    { ...checking, id: "euros", currency: "EUR", balance: 8400 },
  ];
  const expense = {
    id: "expense",
    accountId: checking.id,
    type: "expense" as const,
    amount: -100,
    date: day,
    payee: "Bus",
  };
  data.transactions = [
    expense,
    { ...expense, id: "future", date: "2026-12-28" },
    { ...expense, id: "pending", pending: true },
  ];
  const groups = groupedBalances(data, data.accounts, day, "USD");
  expect(groups.map((g) => [g.name, g.total, g.rows.length])).toEqual([
    ["Auto", 730, 1],
    ["Home", 8700, 3],
    ["", 12000, 1],
  ]);
  expect(groupedBalances(data, data.accounts, day, "EUR")).toMatchObject([
    { name: "Home", total: 8400 },
  ]);
});

it("keeps a missing balance distinct from a zero total", () => {
  const data = initial(day);
  data.accounts = [
    checking,
    { ...checking, id: "unknown", date: "2027-01-01" },
    { ...checking, id: "empty", groupId: "Savings", balance: 0 },
  ];
  const [home, savings] = groupedBalances(data, data.accounts, day, "USD");
  expect(home.total).toBeNull();
  expect(savings.total).toBe(0);
});
