import { expect, it } from "vitest";
import { applyActions } from "../src/actions";
import { applyDemo } from "../src/api";
import { backupEnvelope, planRestore } from "../src/backup";
import { demo } from "../src/demo";
import { initial } from "../src/initial";
import type { Payee, Transaction } from "../src/model";
import {
  findPayee,
  payeeDirectory,
  previewPayee,
  previewRun,
  savedPayees,
  statementPayee,
  unrecognizedPayees,
} from "../src/server/categorization";
import { previewCSV } from "../src/server/import-plan";

const date = "2026-03-01";
const payee: Payee = {
  id: "broker",
  name: "Robinhood",
  aliases: ["ROBINHOOD CCB"],
  aliasModes: { "ROBINHOOD CCB": "contains" },
  categoryId: "default",
  tags: ["Broker"],
  domain: "https://www.robinhood.com/accounts?ref=private",
};
function fixture() {
  const data = initial(date);
  data.accounts = [
    {
      id: "cash",
      currency: "USD",
      balance: 0,
      kind: "cash",
      name: "Cash",
      date,
    },
  ];
  data.categories = ["default", "rule", "hand"].map((id) => ({ id, name: id }));
  return data;
}
function purchase(id: string, name = "ACH Robinhood CCB 017"): Transaction {
  return {
    id,
    date,
    amount: -100,
    accountId: "cash",
    payee: name,
    type: "expense",
    source: "csv",
  };
}

it("keeps legacy boundaries, prefers explicit exact matches and leaves equal matches unresolved", () => {
  const old = { id: "old", name: "My broker", aliases: ["Robinhood"] };
  const rows = [old, { ...payee, name: "Stock purchase" }];
  expect(findPayee(rows, "Robinhood#17")).toBe(old);
  expect(findPayee(rows, "Robinhoods")).toBeUndefined();
  expect(findPayee(rows, "Robinhood CCB")).toBe(old);
  expect(findPayee(rows, " ACH  ROBINHOOD    CCB ")).toBe(rows[1]);
  const exact: Payee = {
    ...payee,
    name: "Options",
    aliasModes: { "ROBINHOOD CCB": "exact" },
  };
  expect(findPayee([old, exact], "Robinhood CCB")).toBe(exact);
  expect(
    statementPayee({ payees: [exact] }, "SQ *ROBINHOOD CCB #17").payeeId,
  ).toBeUndefined();
  const a: Payee = {
    id: "a",
    name: "First",
    aliases: ["card"],
    aliasModes: { card: "contains" },
  };
  const b: Payee = {
    id: "b",
    name: "Second",
    aliases: ["cash"],
    aliasModes: { cash: "contains" },
  };
  expect(findPayee([a, b], "cash card")).toBeUndefined();
});

it("recognizes the bank description before the first active rule, then fills remaining defaults", () => {
  const data = fixture();
  applyActions(data, [
    { kind: "payee", value: payee, ids: [] },
    {
      kind: "rule",
      value: {
        id: "paused",
        paused: true,
        priority: 0,
        match: "Robinhood",
        categoryId: "hand",
      },
    },
    {
      kind: "rule",
      value: {
        id: "active",
        priority: 1,
        match: "Robinhood",
        merchant: "ACH",
        categoryId: "rule",
        tags: ["Automatic"],
      },
    },
    {
      kind: "rule",
      value: {
        id: "later",
        priority: 2,
        match: "Robinhood",
        categoryId: "hand",
      },
    },
  ]);
  const imported = previewCSV(data, {
    accountId: "cash",
    text: "Date,Payee,Description,Amount\n2026-03-01,Payment,ACH Robinhood CCB 017,-1.00",
  }).rows[0].entry;
  expect(imported).toMatchObject({
    payee: "Robinhood",
    rawPayee: "ACH Robinhood CCB 017",
    payeeId: "broker",
    categoryId: "rule",
    ruleId: "active",
    tags: ["Automatic", "Broker"],
  });
  applyActions(data, {
    kind: "transaction",
    value: { ...purchase("new"), categoryId: "hand" },
  });
  expect(data.transactions[0].categoryId).toBe("hand");
  expect(data.payees?.[0].domain).toBe("robinhood.com");
});

it("previews only eligible historical rows and undoes the selected names without reverting the new alias", () => {
  const data = fixture();
  data.transactions = [
    {
      ...purchase("one"),
      rawPayee: "ACH Robinhood CCB 017",
      note: "Keep this",
      categoryId: "hand",
      tags: ["Manual"],
    },
    purchase("two"),
    { ...purchase("transfer"), type: "transfer" },
    { ...purchase("manual"), rawPayee: "Other", edited: true },
    { ...purchase("rule"), ruleFields: { payee: "old-rule" } },
    { ...purchase("linked"), payeeId: "other" },
  ];
  const originals = structuredClone(data.transactions);
  const preview = previewPayee(data, payee);
  expect(preview.map((c) => c.before.id)).toEqual(["one", "two", "transfer"]);
  expect(() =>
    applyActions(data, { kind: "payee", value: payee, ids: ["manual"] }),
  ).toThrow(/matches changed/);
  expect(data.payees).toBeUndefined();
  applyActions(data, { kind: "payee", value: payee, ids: [] });
  expect(data.transactions).toEqual(originals);
  applyActions(data, { kind: "payee", value: payee, ids: ["one"] });
  expect(data.transactions[0]).toEqual({
    ...originals[0],
    payee: "Robinhood",
    payeeId: "broker",
    edited: true,
  });
  expect(data.transactions.slice(1)).toEqual(originals.slice(1));
  const id = data.edits![0].id;
  applyActions(data, { kind: "undoRows", id });
  expect(data.transactions).toEqual(originals);
  expect(data.payees?.[0].aliasModes).toEqual(payee.aliasModes);
  applyActions(data, { kind: "redoRows", id });
  expect(data.transactions[0]).toEqual(preview[0].after);
});

it("keeps one-off edits safe from alias and rule runs and retains them through backup", () => {
  const data = fixture();
  data.transactions = [purchase("old"), purchase("other")];
  const rule = {
    id: "rename",
    match: "",
    merchant: "CCB",
    categoryId: "",
    setPayee: "Robinhood",
  };
  applyActions(data, [
    { kind: "payee", value: payee, ids: [] },
    { kind: "transaction", value: purchase("old", "Personal trade") },
    { kind: "rule", value: rule },
    { kind: "ignorePayees", names: ["Personal trade"], ignored: true },
  ]);
  const restored = planRestore(
    initial(date),
    backupEnvelope(data),
    "replace",
  ).next!;
  expect(restored.transactions[0]).toMatchObject({
    payeeEdited: true,
    rawPayee: "ACH Robinhood CCB 017",
    payee: "Personal trade",
  });
  expect(restored.payees).toEqual(data.payees);
  expect(restored.rules).toEqual(data.rules);
  expect(restored.settings.ignoredPayees).toEqual(["Personal trade"]);
  expect(previewPayee(restored, payee).map((c) => c.before.id)).toEqual([
    "other",
  ]);
  expect(previewRun(restored, rule).map((c) => c.before.id)).toEqual(["other"]);
  applyActions(restored, {
    kind: "applyRule",
    ruleId: "rename",
    ids: ["other"],
  });
  expect(restored.transactions[1].payee).toBe("Robinhood");
  expect(restored.transactions[1].tags).toBeUndefined();
  expect(restored.transactions[1].categoryId).toBeUndefined();
});

it("preserves saved modes, defaults, rule targets and original labels through merges", () => {
  const data = fixture();
  data.transactions = [purchase("old")];
  applyActions(data, [
    { kind: "payee", value: payee, ids: ["old"] },
    {
      kind: "payee",
      value: { id: "to", name: "Brokerage", aliases: ["Broker Inc"] },
      ids: [],
    },
    {
      kind: "rule",
      value: {
        id: "rename",
        match: "Special",
        categoryId: "",
        setPayee: "Robinhood",
      },
    },
    { kind: "mergePayees", from: "broker", to: "to" },
  ]);
  expect(data.payees).toHaveLength(1);
  expect(data.payees![0]).toMatchObject({
    aliasModes: { Robinhood: "exact", "ROBINHOOD CCB": "contains" },
    domain: "robinhood.com",
    categoryId: "default",
  });
  expect(data.rules[0].setPayee).toBe("Brokerage");
  expect(data.transactions[0]).toMatchObject({
    payeeId: "to",
    payee: "Brokerage",
    rawPayee: "ACH Robinhood CCB 017",
  });
  expect(findPayee(data.payees, "Broker Inc #14")?.id).toBe("to");
});

it("groups unrecognized names by frequency in the demo and can hide and restore them", () => {
  const data = demo();
  const pending = unrecognizedPayees(data);
  const { name, uses } = pending[0];
  expect(uses).toBeGreaterThan(1);
  expect(pending.every((p) => p.uses <= uses)).toBe(true);
  expect(pending.some((p) => p.name === "Juniper Café")).toBe(false);
  const hidden = applyDemo(data, {
    kind: "ignorePayees",
    names: [name.toLowerCase()],
    ignored: true,
  });
  expect(unrecognizedPayees(hidden, true)).toEqual([pending[0]]);
  expect(unrecognizedPayees(hidden)).toEqual(pending.slice(1));
  const restored = applyDemo(hidden, {
    kind: "ignorePayees",
    names: [name],
    ignored: false,
  });
  expect(unrecognizedPayees(restored)).toEqual(pending);
  const next = applyDemo(data, {
    kind: "payee",
    value: {
      id: "custom",
      name: "Chosen",
      aliases: [name],
      aliasModes: { [name]: "exact" },
    },
    ids: [],
  });
  expect(next.transactions).toEqual(data.transactions);
  expect(savedPayees(next).find((p) => p.id === "custom")).toMatchObject({
    uses,
    last: pending[0].last,
  });
});

it("searches the names used by the bank and the register without conflating different bank descriptions", () => {
  const data = fixture();
  const shop = { id: "shop", name: "Market", aliases: [] };
  data.payees = [payee, shop];
  data.transactions = [
    {
      ...purchase("a", "Deposit"),
      type: "transfer",
      rawPayee: "ACH ROBINHOOD CCB 07",
    },
    {
      ...purchase("b", "Deposit"),
      type: "transfer",
      rawPayee: "Local deposit",
    },
    {
      ...purchase("c", "Pocket money"),
      type: "transfer",
      rawPayee: "ACH ROBINHOOD CCB 07",
      payeeEdited: true,
    },
    purchase("d", "SQ *Market #27"),
    {
      ...purchase("e", "Old payee"),
      payeeId: "shop",
      rawPayee: "Market Place",
    },
  ];
  const rows = payeeDirectory(data);
  expect(rows.get("broker")).toMatchObject({
    uses: 1,
    names: ["Deposit", "ACH ROBINHOOD CCB 07"],
  });
  expect(rows.get("bank:deposit")).toMatchObject({
    uses: 1,
    names: ["Local deposit"],
  });
  expect(rows.get("bank:pocket money")).toMatchObject({
    uses: 1,
    names: ["ACH ROBINHOOD CCB 07"],
  });
  expect(rows.get("shop")).toMatchObject({
    uses: 2,
    names: ["SQ *Market #27", "Old payee", "Market Place"],
  });
  expect(previewPayee(data, shop).map((c) => c.before.id)).toEqual(["d", "e"]);
  expect([...rows.values()].flatMap((r) => r.history)).toHaveLength(5);
  data.payees = [];
  expect(payeeDirectory(data).get("bank:sq *market #27")?.names).toEqual([
    "Market",
  ]);
});
