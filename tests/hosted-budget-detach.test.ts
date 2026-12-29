import { expect, it } from "vitest";
import {
  lockedCell,
  previewPaste,
  rowFromDraft,
} from "../apps/budget/src/client/sheet";
import { addDays, dateInZone } from "../apps/budget/src/engine-calendar";
import { balancesAt } from "../apps/budget/src/engine-reports";
import { applyEnvelope, envelopeSummary } from "../apps/budget/src/envelopes";
import type { Env } from "../apps/budget/src/server/access";
import { detachBankAccounts } from "../apps/budget/src/server/detach-bank";
import {
  fundScheduled,
  guardContribution,
} from "../apps/budget/src/server/funding";
import { applyLedger } from "../apps/budget/src/server/ledger";
import { storage } from "../apps/budget/src/server/storage";
import { scheduled } from "../apps/budget/src/worker";
import { sqlite } from "./fixtures/hosted";

const day = addDays(dateInZone("UTC"), -10);
const cash = {
  id: "cash",
  kind: "cash" as const,
  name: "Checking",
  date: day,
  currency: "USD",
  balance: 9000,
};
const funding = { id: "household" as const, accounts: ["cash"], days: 30 };

function fixture() {
  const control = sqlite("apps/account/hosted/migrations");
  const household = sqlite("apps/budget/migrations");
  control.raw.exec(`
    INSERT INTO customers(id,subject,email) VALUES('ex','ex','ex@example.test');
    INSERT INTO budget_households(id,owner,binding,state) VALUES('home','custody:home','BUDGET_DB_home','active');
    INSERT INTO budget_custody(household,source,principal,until_time,shared,cleanup)
      VALUES('home','ex','custody:home',unixepoch()+3600,1,1);`);
  household.raw.exec("INSERT INTO budget_identity VALUES(1,'home',1)");
  const env = {
    CONTROL: control,
    BUDGET_DB_home: household,
    JOBS: { sendBatch: async () => {} },
    FILES: { delete: async () => {} },
  } as unknown as Env;
  const db = env.BUDGET_DB_home!;
  return {
    env,
    db,
    control: control.raw,
    raw: household.raw,
    ...storage(db, "home", "editor"),
  };
}

it("detaches a departing owner's card without double-counting posted activity or blocking scheduled funding", async () => {
  const ctx = fixture();
  const data = await ctx.load();
  const today = dateInZone("UTC");
  data.accounts = [
    cash,
    {
      ...cash,
      id: "card",
      name: "Card",
      kind: "credit",
      providerId: "bank-card",
      balance: -800,
    },
  ];
  data.transactions = [
    {
      id: "charge",
      accountId: "card",
      type: "expense",
      date: day,
      amount: -300,
      payee: "Shop",
      source: "simplefin",
      providerId: "bank-charge",
    },
    {
      id: "pending",
      accountId: "card",
      type: "expense",
      date: day,
      amount: -200,
      payee: "Store",
      pending: true,
    },
  ];
  const prior = { accountId: "card", date: addDays(day, -1), balance: -500 };
  data.observations = [prior, { accountId: "card", date: day, balance: -800 }];
  data.categories = [{ id: "fuel", name: "Fuel" }];
  applyEnvelope(data, { kind: "funding", value: funding }, today);
  applyEnvelope(
    data,
    {
      kind: "envelope",
      value: {
        id: "road",
        name: "Travel",
        categories: ["fuel"],
        from: today,
        target: 5000,
        contribution: 1000,
        schedule: { anchor: today, interval: 1, unit: "month" },
      },
    },
    today,
  );
  await ctx.save(data);
  ctx.raw
    .exec(`INSERT INTO budget_connection(singleton,actor,generation,secret,status,mappings,last_success)
    VALUES(1,'ex','old','fixture','connected','{"bank-card":"card"}',unixepoch())`);
  await guardContribution(ctx.db, data);
  await scheduled(ctx.env);

  const after = await ctx.load();
  expect(after.accounts[0]).toEqual(cash);
  expect(after.accounts[1]).toEqual({
    ...cash,
    id: "card",
    name: "Card",
    kind: "credit",
    balance: -500,
  });
  expect(after.transactions).toEqual(data.transactions);
  expect(after.observations).toEqual([prior]);
  expect(
    ctx.raw.prepare("SELECT * FROM budget_connection").get(),
  ).toBeUndefined();
  applyLedger(after, {
    kind: "reconcile",
    accountId: "card",
    date: day,
    balance: -800,
  });
  expect(after.transactions).toEqual(data.transactions);
  await fundScheduled(ctx, after);
  expect((await ctx.load()).allocations).toMatchObject([
    { source: "automatic", amount: 1000 },
  ]);
});

it("lets editors post a detached bank hold without changing imported history", async () => {
  const ctx = fixture();
  const data = await ctx.load();
  const hold = {
    id: "hold",
    accountId: cash.id,
    date: day,
    type: "expense" as const,
    amount: -200,
    payee: "Store",
    source: "simplefin" as const,
    providerId: "bank-hold",
    pending: true,
  };
  data.accounts = [{ ...cash, providerId: "bank-cash" }];
  data.transactions = [hold];
  const post = {
    kind: "transaction" as const,
    value: { ...hold, pending: false },
  };
  expect(lockedCell(hold, "pending", data)).toBe(true);
  expect(
    previewPaste(data, [hold], ["pending"], [["Posted"]], day)[0].error,
  ).toMatch(/protected/);
  applyLedger(data, post);
  expect(data.transactions[0].pending).toBe(true);
  await ctx.save(data);
  await detachBankAccounts(ctx.db, "home");

  const detached = await ctx.load();
  const row = detached.transactions[0];
  expect(row.pending).toBe(true);
  expect(lockedCell(row, "pending", detached)).toBe(false);
  expect(lockedCell(row, "amount", detached)).toBe(true);
  expect(() =>
    applyLedger(detached, { ...post, value: { ...post.value, amount: -201 } }),
  ).toThrow(/bank controls/);
  const cell = rowFromDraft(detached, row, { pending: "Posted" }, day);
  const [paste] = previewPaste(detached, [row], ["pending"], [["Posted"]], day);
  expect(paste.error).toBe("");
  expect(paste.value).toEqual(cell);
  const spreadsheet = structuredClone(detached);
  applyLedger(spreadsheet, { kind: "editRows", rows: [cell], label: "Post" });
  expect(spreadsheet.transactions[0]).toMatchObject(post.value);

  applyLedger(detached, post);
  await ctx.save(detached);
  const saved = await ctx.load();
  expect(saved.transactions[0]).toMatchObject(post.value);
  expect(balancesAt(saved, saved.accounts, saved.transactions, day).cash).toBe(
    8800,
  );
  expect(lockedCell(saved.transactions[0], "pending", saved)).toBe(true);
  applyLedger(saved, { kind: "transaction", value: hold });
  expect(saved.transactions[0].pending).toBe(false);
});

it("repairs previously disconnected accounts after expiry, retaining funding review and subsequent edits", async () => {
  const ctx = fixture();
  ctx.control.exec("UPDATE budget_custody SET until_time=0");
  const data = await ctx.load();
  data.accounts = [{ ...cash, providerId: "bank-cash" }];
  data.transactions = [
    {
      id: "posted",
      date: day,
      amount: -1000,
      type: "expense",
      accountId: "cash",
      payee: "Rent",
    },
  ];
  applyEnvelope(data, { kind: "funding", value: funding }, day);
  await ctx.save(data);
  await expect(guardContribution(ctx.db, data)).rejects.toThrow(
    /refresh linked/,
  );
  await scheduled(ctx.env);

  const after = await ctx.load();
  expect(after.accounts).toEqual([{ ...cash, balance: 10000 }]);
  expect(balancesAt(after, after.accounts, after.transactions, day).cash).toBe(
    9000,
  );
  expect(envelopeSummary(after, day).issues).toContain(
    "Confirm the account type for Checking.",
  );
  applyEnvelope(after, { kind: "funding", value: funding }, day);
  expect(envelopeSummary(after, day).available).toBe(9000);
  applyLedger(after, {
    kind: "reconcile",
    accountId: "cash",
    date: day,
    balance: 8700,
  });
  expect(after.transactions.at(-1)).toMatchObject({
    amount: -300,
    payee: "Balance adjustment",
  });
  await ctx.save(after, await guardContribution(ctx.db, after));
  ctx.control.exec("UPDATE budget_custody SET cleanup=1");
  await scheduled(ctx.env);
  expect(await ctx.load()).toEqual(after);
});

it("rolls back a conversion while a bank connection still exists", async () => {
  const ctx = fixture();
  const data = await ctx.load();
  data.accounts = [{ ...cash, providerId: "bank-cash" }];
  await ctx.save(data);
  ctx.raw.exec(
    "INSERT INTO budget_connection(singleton,actor,generation,secret,status) VALUES(1,'other','new','fixture','connected')",
  );
  await expect(detachBankAccounts(ctx.db, "home")).rejects.toThrow();
  expect(await ctx.load()).toEqual(data);
});

it("carries forward a closing snapshot when the derived opening is outside the ledger limits", async () => {
  const ctx = fixture();
  const data = await ctx.load();
  data.accounts = [{ ...cash, providerId: "bank-cash", balance: 1e12 }];
  data.transactions = [
    {
      id: "posted",
      date: day,
      amount: -1,
      type: "expense",
      accountId: "cash",
      payee: "Fee",
    },
  ];
  await ctx.save(data);
  await detachBankAccounts(ctx.db, "home");

  const after = await ctx.load();
  const next = addDays(day, 1);
  expect(after.accounts).toEqual([{ ...cash, date: next, balance: 1e12 }]);
  for (const date of [day, next])
    expect(
      balancesAt(after, after.accounts, after.transactions, date).cash,
    ).toBe(1e12);
});

it("preserves the bank snapshot when a later observation anchors reconciliation", async () => {
  const ctx = fixture();
  const data = await ctx.load();
  const later = addDays(day, 3);
  data.accounts = [{ ...cash, providerId: "bank-cash" }];
  data.observations = [{ accountId: "cash", date: later, balance: 8400 }];
  await ctx.save(data);
  await detachBankAccounts(ctx.db, "home");

  const after = await ctx.load();
  expect(balancesAt(after, after.accounts, [], day).cash).toBe(9000);
  expect(balancesAt(after, after.accounts, [], later).cash).toBe(8400);
  applyLedger(after, {
    kind: "reconcile",
    accountId: "cash",
    date: later,
    balance: 8400,
  });
  expect(after.transactions).toEqual([]);
});
