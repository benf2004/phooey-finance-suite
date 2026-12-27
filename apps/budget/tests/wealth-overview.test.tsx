import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Wealth } from "../src/client/Wealth";
import { Context, type Workspace } from "../src/client/workspace";
import { initial } from "../src/initial";
import type { Data } from "../src/model";

const today = "2026-12-26";

function overview(data: Data, edit = true) {
  const workspace = {
    data,
    today,
    edit,
    household: { id: "home" },
  } as Workspace;
  return renderToStaticMarkup(
    <Context.Provider value={workspace}>
      <Wealth />
    </Context.Provider>,
  );
}

it("only shows conversions needed by included balances, even with saved rates", () => {
  const data = initial(today);
  data.accounts = [
    {
      id: "cash",
      name: "Cash",
      kind: "cash",
      date: today,
      currency: "USD",
      balance: 1000,
    },
    {
      id: "foreign",
      name: "Savings",
      kind: "cash",
      date: today,
      currency: "CAD",
      balance: 2000,
      excluded: true,
    },
  ];
  data.rates = [
    {
      id: "old",
      date: today,
      source: "ecb",
      from: "EUR",
      to: "USD",
      value: "1.1000000000",
    },
    {
      id: "reverse",
      date: today,
      source: "manual",
      from: "USD",
      to: "CAD",
      value: "1.25",
    },
  ];
  const single = overview(data);
  expect(single).not.toContain("Exchange rates");
  expect(single).not.toContain("Refresh ECB rates");
  expect(single).not.toContain("Import prices");
  data.accounts[1].excluded = false;
  const multi = overview(data);
  expect(multi).toContain("1 USD = 1.25 CAD");
  expect(multi).not.toContain("1 EUR");
  expect(multi).toContain("Refresh ECB rates");
  data.accounts[1].archived = true;
  expect(overview(data)).not.toContain("Exchange rates");
});

it("keeps prices and rates readable without offering edits to viewers", () => {
  const data = initial(today);
  data.assets = [
    {
      id: "fund",
      kind: "holding",
      name: "Fund",
      date: today,
      currency: "EUR",
      cost: 1000,
      symbol: "FUND",
      units: "2",
    },
  ];
  data.prices = [
    { id: "p", assetId: "fund", date: today, amount: 500, source: "file" },
  ];
  data.rates = [
    {
      id: "r",
      date: today,
      source: "ecb",
      from: "EUR",
      to: "USD",
      value: "1.1000000000",
    },
  ];
  const viewer = overview(data, false);
  const editor = overview(data);
  expect(viewer).toContain("Fund · FUND");
  expect(viewer).toContain("1 EUR = 1.1 USD");
  for (const action of [
    "Import prices",
    "Refresh ECB rates",
    "Add rate",
    "Remove",
  ]) {
    expect(viewer).not.toContain(action);
    expect(editor).toContain(action);
  }
});
