import { expect, it } from "vitest";
import { applyActions } from "../src/actions";
import { backupEnvelope } from "../src/backup";
import {
  draftDetails,
  splitBalance,
  transactionAction,
  type Draft,
} from "../src/client/edits";
import { initial } from "../src/initial";
import type { Data, Transaction } from "../src/model";
import { projectSummary } from "../src/trackers";

const date = "2026-03-01";
const receipt: Transaction = {
  id: "purchase",
  type: "expense",
  accountId: "cash",
  amount: -12000,
  payee: "Shop",
  date,
};
function household() {
  const d = initial(date);
  for (const id of ["cash", "card"])
    d.accounts.push({
      id,
      name: id,
      kind: "cash",
      currency: "USD",
      date,
      balance: 0,
    });
  d.categories = ["food", "home"].map((id) => ({ id, name: id }));
  return d;
}

function tracked() {
  const d = household();
  d.transactions.push(receipt, { ...receipt, id: "bank" });
  applyActions(d, [
    {
      kind: "project",
      value: {
        id: "p",
        name: "Kitchen",
        start: date,
        limit: 20000,
        lines: [],
        entries: [receipt.id],
        match: "",
      },
    },
    {
      kind: "goal",
      value: {
        id: "g",
        name: "Savings",
        target: 30000,
        balance: 0,
        contribution: 0,
        entries: ["bank", receipt.id],
      },
    },
  ]);
  return d;
}
function renameTrackers(d: Data) {
  applyActions(d, [
    { kind: "project", value: { ...d.projects![0], name: "Updated project" } },
    { kind: "goal", value: { ...d.goals![0], name: "Updated goal" } },
  ]);
}

it("transfers project and goal links to a kept duplicate and reverses exactly", () => {
  const d = tracked();
  applyActions(d, { kind: "mergeDuplicate", keep: "bank", remove: receipt.id });
  expect(projectSummary(d, d.projects![0]).spent).toBe(12000);
  expect(d.projects![0].entries).toEqual(["bank"]);
  expect(d.goals![0].entries).toEqual(["bank"]);
  renameTrackers(d);
  const saved: Data = JSON.parse(JSON.stringify(d));
  const id = saved.edits![0].id;
  applyActions(saved, { kind: "undoRows", id });
  expect(saved.projects![0].entries).toEqual([receipt.id]);
  expect(saved.projects![0].name).toBe("Updated project");
  expect(saved.goals![0].entries).toEqual(["bank", receipt.id]);
  applyActions(saved, { kind: "redoRows", id });
  expect(saved.projects![0].entries).toEqual(["bank"]);
  expect(saved.goals![0].entries).toEqual(["bank"]);
  renameTrackers(saved);
});

it("respects later assignment edits when undoing and redoing a merge", () => {
  const d = tracked();
  applyActions(d, { kind: "mergeDuplicate", keep: "bank", remove: receipt.id });
  const id = d.edits![0].id;
  applyActions(d, { kind: "goal", value: { ...d.goals![0], entries: [] } });
  applyActions(d, { kind: "undoRows", id });
  expect(d.goals![0].entries).toEqual([]);
  applyActions(d, {
    kind: "goal",
    value: { ...d.goals![0], entries: [receipt.id] },
  });
  applyActions(d, { kind: "redoRows", id });
  expect(d.goals![0].entries).toEqual(["bank"]);
  applyActions(d, { kind: "undoRows", id });
  expect(d.goals![0].entries).toEqual([receipt.id]);
});

it("retains assignments on restore and removes them on permanent deletion", () => {
  const d = tracked();
  applyActions(d, { kind: "trashRows", ids: [receipt.id] });
  renameTrackers(d);
  applyActions(d, { kind: "restoreRows", id: d.trash![0].id });
  expect(d.projects![0].entries).toEqual([receipt.id]);
  expect(d.goals![0].entries).toEqual(["bank", receipt.id]);
  applyActions(d, { kind: "trashRows", ids: [receipt.id] });
  applyActions(d, { kind: "purgeRows", id: d.trash![0].id });
  expect(d.projects![0].entries).toEqual([]);
  expect(d.goals![0].entries).toEqual(["bank"]);
  renameTrackers(d);
});

it("cleans up retained links when purging older trash records", () => {
  const d = tracked();
  d.transactions = d.transactions.filter((row) => row.id !== receipt.id);
  d.trash = [{ id: "old", date, rows: [receipt] }];
  applyActions(d, { kind: "purgeRows", id: "old" });
  expect(d.projects![0].entries).toEqual([]);
  expect(d.goals![0].entries).toEqual(["bank"]);
  renameTrackers(d);
});

function funded(fields: Partial<Transaction> = {}) {
  const d = household();
  applyActions(d, {
    kind: "fundPayment",
    value: { ...receipt, ...fields },
    payments: [
      { accountId: "cash", amount: 7000 },
      { accountId: "card", amount: 5000 },
    ],
  });
  return d;
}

it.each([
  [10200, 5950, 4250],
  [10201, 5951, 4250],
  [1, 1, undefined],
])(
  "allocates %i foreign minor units once, including rounding",
  (amount, cash, card) => {
    const d = funded({ originalCurrency: "EUR", originalAmount: amount });
    expect(d.transactions.map((t) => t.originalAmount)).toEqual([cash, card]);
    expect(d.transactions.map((t) => t.originalCurrency)).toEqual([
      "EUR",
      card ? "EUR" : undefined,
    ]);
    expect(
      d.transactions.reduce((s, t) => s + (t.originalAmount ?? 0), 0),
    ).toBe(amount);
    expect(() => backupEnvelope(d)).not.toThrow();
  },
);

function editNote(current: Transaction): Draft {
  return {
    ...draftDetails(current, "USD"),
    current,
    id: current.id,
    accountId: current.accountId,
    type: current.type,
    date,
    payee: current.payee,
    pending: current.pending ?? false,
    value: "70.00",
    categoryId: "",
    to: "",
    note: "Receipt filed",
    currency: "USD",
  };
}

it("lets the web editor save one funded allocation without losing its split details", () => {
  const d = funded({
    pending: false,
    splits: [
      { categoryId: "food", amount: -8000, tags: ["Market"], note: "Dinner" },
      { categoryId: "home", amount: -4000 },
    ],
  });
  const draft = editNote(d.transactions[0]);
  expect(draft.parts).toHaveLength(1);
  expect(splitBalance(draft, "USD").valid).toBe(true);
  applyActions(d, transactionAction(draft));
  expect(d.transactions[0]).toMatchObject({
    note: draft.note,
    splits: [
      { categoryId: "food", amount: -7000, tags: ["Market"], note: "Dinner" },
    ],
  });
  const ordinary = { ...draft, current: undefined };
  expect(splitBalance(ordinary, "USD").valid).toBe(false);
  expect(() => transactionAction(ordinary)).toThrow(/at least two/);
});

it("treats an omitted pending flag as posted while still blocking a one-leg status change", () => {
  const d = funded();
  expect(d.transactions[0].pending).toBeUndefined();
  const draft = editNote(d.transactions[0]);
  applyActions(d, transactionAction(draft));
  expect(d.transactions[0].note).toBe(draft.note);
  expect(() =>
    applyActions(d, transactionAction({ ...draft, pending: true })),
  ).toThrow(/all payment accounts/);
});
