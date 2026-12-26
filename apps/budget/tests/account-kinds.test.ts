import { expect, it } from "vitest";
import { applyActions } from "../src/actions";
import { backupEnvelope } from "../src/backup";
import { calculate } from "../src/engine";
import { initial } from "../src/initial";
import { fundingCash } from "../src/envelope-cash";
import { previewCSV } from "../src/server/import-plan";
import type { Account } from "../src/model";
import {
  defaultVehicle,
  vehicleValue,
} from "../../../packages/shared/account-kinds";

const date = "2024-01-01";
function setup(...kinds: Account["kind"][]) {
  const data = initial(date);
  for (const kind of kinds)
    applyActions(data, {
      kind: "account",
      value: {
        id: kind,
        kind,
        name: kind,
        currency: "USD",
        date,
        balance: 10000,
        vehicle: kind === "vehicle" ? defaultVehicle : undefined,
      },
    });
  return data;
}

it("combines all everyday balances, never credit limits, and treats both credit types as debt", () => {
  const data = setup(
    "checking",
    "savings",
    "cash",
    "general",
    "credit",
    "overdraft",
  );
  for (const account of data.accounts.slice(4))
    applyActions(data, {
      kind: "account",
      value: {
        ...account,
        balance: -2500,
        creditLimit: 10000,
        includeCredit: true,
      },
    });
  expect(calculate(data, date)).toMatchObject({ cash: 40000, netWorth: 35000 });
  expect(backupEnvelope(data).data.accounts).toHaveLength(6);
  applyActions(data, {
    kind: "funding",
    value: {
      id: "household",
      accounts: ["cash", "savings", "checking", "general"],
      days: 30,
    },
  });
  expect(fundingCash(data, date).cash).toBe(40000);
});

it.each(["bonus", "insurance", "investment", "crypto"] as const)(
  "keeps %s activity in reports, outside the spending plan",
  (kind) => {
    const data = setup(kind, "checking");
    applyActions(data, {
      kind: "transaction",
      value: {
        id: "payment",
        accountId: kind,
        type: "expense",
        date,
        amount: -500,
        payee: "Shop",
      },
    });
    expect(calculate(data, date)).toMatchObject({
      cash: 10000,
      netWorth: 19500,
      spent: 0,
      report: { expenses: 500 },
    });
    expect(() =>
      applyActions(data, {
        kind: "plan",
        value: {
          type: "accounts",
          id: "choice",
          period: date,
          accounts: [kind],
        },
      }),
    ).toThrow();
    expect(() =>
      applyActions(data, {
        kind: "transfer",
        from: kind,
        to: "checking",
        date,
        amount: 50,
      }),
    ).not.toThrow();
    expect(() =>
      applyActions(data, {
        kind: "funding",
        value: { id: "household", accounts: [kind], days: 30 },
      }),
    ).toThrow(/cash accounts/);
  },
);

it.each(["real_asset", "vehicle"] as const)(
  "revalues %s by date without posting a transaction",
  (kind) => {
    const data = setup(kind, "checking");
    const quote = {
      kind: "reconcile" as const,
      accountId: kind,
      balance: 6000,
      date: "2025-01-01",
    };
    applyActions(data, quote);
    applyActions(data, { ...quote, balance: 7000 });
    expect(data.transactions).toEqual([]);
    expect(data.observations).toHaveLength(1);
    expect(calculate(data, date).netWorth).toBe(20000);
    expect(calculate(data, quote.date).netWorth).toBe(17000);
    expect(calculate(data, "2026-01-01").netWorth).toBe(
      kind === "vehicle" ? 15600 : 17000,
    );
    expect(backupEnvelope(data).data.observations[0].balance).toBe(7000);
    expect(() =>
      applyActions(data, {
        kind: "transaction",
        value: {
          id: "t",
          accountId: kind,
          type: "income",
          date,
          amount: 40,
          payee: "Salary",
        },
      }),
    ).toThrow(/dated values/);
    expect(() =>
      applyActions(data, {
        kind: "transfer",
        from: "checking",
        to: kind,
        amount: 40,
        date,
      }),
    ).toThrow(/dated values/);
    expect(() =>
      previewCSV(data, {
        accountId: kind,
        text: "Date,Amount,Payee\n2024-01-01,1,Shop",
      }),
    ).toThrow();
    expect(() =>
      applyActions(data, {
        kind: "account",
        value: { ...data.accounts[0], kind: "checking" },
      }),
    ).toThrow(/separate/);
  },
);

it("prorates class curves by calendar year, compounds and respects the salvage floor", () => {
  expect(vehicleValue(10000, date, "2024-07-02", defaultVehicle)).toBe(9000);
  expect(vehicleValue(10000, date, "2026-01-01", defaultVehicle)).toBe(6800);
  expect(
    vehicleValue(10000, date, "2025-01-01", {
      ...defaultVehicle,
      category: "truck",
      pattern: "slow",
    }),
  ).toBe(8950);
  expect(
    vehicleValue(10000, date, "2030-01-01", {
      ...defaultVehicle,
      pattern: "custom",
      rate: 90,
      floor: 20,
    }),
  ).toBe(2000);
});
