import { afterEach, beforeEach, expect, it } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { Ledger } from "../apps/finance/src/server/ledger";
import {
  previewPayee,
  savePayee,
  readPayees,
  payeeNames,
} from "../apps/finance/src/server/payees";
import { undoHistory } from "../apps/finance/src/server/payee-history";
import { backup, restore } from "../apps/finance/src/server/files";
import { handleMcp } from "../apps/finance/src/server/mcp";
import type { AppEnv } from "../apps/finance/src/server/auth";
import { payeeUpgrade } from "../scripts/payee-shard-upgrade.mts";

let ledger: Ledger, db: ReturnType<typeof sqlite>;
const draft = {
  account_id: "a",
  merchant: "ACH  ROBINHOOD   CCB 300",
  description: "Original bank text",
  type: "expense",
  amount: -1250,
  posted: "2026-11-05",
};
const imported = { auto: true, source: "csv" };
const payee = {
  name: "Robinhood",
  aliases: ["Robinhood CCB"],
  aliasModes: { "Robinhood CCB": "contains" },
  domain: "https://www.robinhood.com/path?ref=0",
  category_id: "books",
  tags: ["Books"],
};
const create = () => ({ id: crypto.randomUUID(), revision: 0, value: payee });
beforeEach(() => {
  db = sqlite("apps/finance/migrations");
  db.raw.exec(
    "INSERT INTO accounts(id,name,currency) VALUES('a','Checking','USD'); INSERT INTO categories(id,name,type) VALUES ('books','Books','expense')",
  );
  ledger = new Ledger(db as unknown as D1Database);
});
afterEach(() => db.raw.close());

it("previews, selects and undoes individual labels and keeps the original searchable", async () => {
  const first = await ledger.saveTransaction(draft, imported);
  const second = await ledger.saveTransaction(draft, imported);
  const edited = await ledger.saveTransaction(draft, imported);
  await ledger.editTransactionField(
    edited.id,
    { field: "payee", value: "Mine" },
    edited.revision,
  );
  const change = create();
  expect((await previewPayee(ledger, change)).matches).toHaveLength(2);
  expect(await payeeNames(ledger.db)).toMatchObject([
    { uses: 3, payeeId: null },
  ]);
  const saved = await savePayee(ledger, { ...change, items: [first] });
  expect(saved.payee?.domain).toBe("robinhood.com");
  expect(await ledger.transaction(first.id)).toMatchObject({
    ...draft,
    display_payee: payee.name,
    category_id: null,
    tags: ["Business"],
  });
  expect((await ledger.transaction(second.id)).display_payee).toBe(
    "ACH ROBINHOOD CCB 300",
  );
  expect((await ledger.transaction(edited.id)).display_payee).toBe("Mine");
  expect((await ledger.transactions({ q: "Original" })).total).toBe(3);
  expect((await ledger.transactions({ q: "Mine" })).total).toBe(1);
  expect(await payeeNames(ledger.db)).toMatchObject([
    { uses: 3, payeeId: change.id },
  ]);
  expect(
    await ledger.transaction(
      (await ledger.saveTransaction(draft, imported)).id,
    ),
  ).toMatchObject({
    display_payee: payee.name,
    category_id: "books",
    tags: ["Books"],
  });
  await undoHistory(ledger, saved.undoId!);
  expect((await ledger.transaction(first.id)).display_payee).toBe(
    "ACH ROBINHOOD CCB 300",
  );
  await expect(undoHistory(ledger, saved.undoId!)).rejects.toThrow();
});
it("rolls back rename and remembered defaults on stale matches, and remembers in one edit", async () => {
  const current = await ledger.saveTransaction(draft, imported);
  const another = await ledger.saveTransaction(draft, imported);
  const change = create();
  const edit = { field: "payee" as const, value: "Robinhood" };
  await expect(
    ledger.editTransactionField(current.id, edit, 1, undefined, {
      ...change,
      items: [{ ...another, revision: 2 }],
    }),
  ).rejects.toThrow("Preview");
  expect((await readPayees(ledger.db)).rows).toHaveLength(0);
  expect((await ledger.transaction(current.id)).revision).toBe(1);
  await ledger.editTransactionField(current.id, edit, 1, undefined, {
    ...change,
    items: [current, another],
  });
  expect(await ledger.transaction(current.id)).toMatchObject({
    merchant: draft.merchant,
    payee_manual: 1,
    display_payee: "Robinhood",
  });
  expect(await ledger.transaction(another.id)).toMatchObject({
    merchant: draft.merchant,
    payee_manual: 0,
    display_payee: "Robinhood",
  });
  expect((await readPayees(ledger.db)).rows).toHaveLength(1);
});
it("runs the first rule after recognition, preserves explicit values and only applies selected history", async () => {
  const change = create();
  await savePayee(ledger, { ...change, items: [] });
  const sample = await ledger.saveTransaction(draft, imported);
  const rule = {
    name: "Payee rule",
    priority: 1,
    match_field: "payee",
    pattern: "robinhood",
    set_payee: "Investments",
    tags: ["Retirement"],
  };
  const saved = await ledger.saveRule(rule);
  await ledger.saveRule({ ...rule, priority: 2, set_payee: "Ignored" });
  const next = await ledger.saveTransaction(draft, imported);
  expect(await ledger.transaction(next.id)).toMatchObject({
    display_payee: "Investments",
    tags: ["Retirement"],
    category_id: null,
  });
  expect((await ledger.previewRule(rule)).matches).toMatchObject([
    { id: sample.id },
  ]);
  const result = await ledger.applyRule(saved.id, [sample]);
  expect(await ledger.transaction(sample.id)).toMatchObject({
    display_payee: "Investments",
    tags: ["Books", "Retirement"],
    category_id: "books",
  });
  await undoHistory(ledger, result.undoId!);
  expect(await ledger.transaction(sample.id)).toMatchObject({
    display_payee: "Robinhood",
    tags: ["Books"],
    category_id: "books",
  });
  await ledger.editCatalogCell("rules", saved.id, "category_id", null, "books");
  await ledger.editCatalogCell("rules", saved.id, "category_id", "books", null);
  await ledger.editCatalogCell(
    "rules",
    saved.id,
    "set_payee",
    "Investments",
    "Personal",
  );
  expect((await ledger.rules())[0]).toMatchObject({
    category_id: null,
    set_payee: "Personal",
  });
});
it("preserves legacy aliases, rename rules and future-only choices across backup/restore", async () => {
  const initial = await ledger.saveTransaction(
    { ...draft, merchant: "OLD" },
    imported,
  );
  const historical = await ledger.saveTransaction(draft, imported);
  const legacy = {
    ...create(),
    value: {
      ...payee,
      name: "Legacy",
      aliases: ["OLD"],
      aliasModes: undefined,
    },
  };
  await savePayee(ledger, legacy);
  const change = create();
  await savePayee(ledger, { ...change, items: [] });
  await ledger.saveRule({
    name: "Rename",
    pattern: "Original",
    set_payee: "Legacy",
  });
  const merge = {
    ...change,
    revision: 1,
    merge: [{ id: legacy.id, revision: 1 }],
  };
  await savePayee(ledger, { ...merge, items: [] });
  const data = await backup(ledger);
  const fresh = sqlite("apps/finance/migrations");
  try {
    const restored = new Ledger(fresh as unknown as D1Database);
    await restore(restored, data);
    expect((await restored.transaction(initial.id)).display_payee).toBe(
      "Legacy",
    );
    expect((await restored.transaction(historical.id)).display_payee).toBe(
      "ACH ROBINHOOD CCB 300",
    );
    expect((await restored.rules())[0].set_payee).toBe("Robinhood");
    expect((await readPayees(restored.db)).rows[0].aliases).toContain("OLD");
  } finally {
    fresh.raw.close();
  }
});
it("migrates an old Finance shard in place and retains disabled rule IDs", () => {
  const cell = "0123456789abcdef",
    ns = "px_" + cell + "_";
  db.raw.exec(`CREATE TABLE ${ns}accounts(id TEXT PRIMARY KEY);
    CREATE TABLE ${ns}transactions(id TEXT PRIMARY KEY);
    CREATE TABLE ${ns}categories(id TEXT PRIMARY KEY);
    INSERT INTO ${ns}categories VALUES ('books');
    CREATE TABLE ${ns}rules AS SELECT id,name,priority,enabled,pattern,match_field,account_id,min_amount,max_amount,direction,category_id,created_at FROM rules;
    INSERT INTO ${ns}rules VALUES ('a','legacy',8,0,'old','merchant',NULL,NULL,NULL,'any','books','2026-01-01');`);
  db.raw.exec(payeeUpgrade([cell]));
  expect(db.raw.prepare("SELECT * FROM " + ns + "rules").get()).toMatchObject({
    id: "a",
    enabled: 0,
    priority: 8,
    category_id: "books",
    tags: "[]",
    set_payee: "",
  });
});
it("advertises payee and rule tools, with separate read and write scopes", async () => {
  const call = async (method: string, params: unknown, write = false) => {
    const request = new Request("https://finance.test/mcp", {
      method: "POST",
      headers: {
        Host: "finance.test",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const response = await handleMcp(
      request,
      { DB: ledger.db } as AppEnv,
      { waitUntil: () => {} } as unknown as ExecutionContext,
      {
        actor: "test",
        kind: "token",
        scopes: write ? ["rules:write"] : ["finance:read"],
      },
    );
    return response.text();
  };
  const tools = await call("tools/list", {});
  for (const name of [
    "list_payees",
    "preview_payee",
    "save_payee",
    "undo_payee_changes",
    "save_rule",
    "delete_rule",
  ])
    expect(tools).toContain(name);
  const params = {
    name: "save_payee",
    arguments: { ...create(), request_key: "payee-test" },
  };
  expect(await call("tools/call", params)).toContain("Permission required");
  const bulk = {
    ...params,
    arguments: { ...params.arguments, items: [{ id: "a", revision: 1 }] },
  };
  expect(await call("tools/call", bulk, true)).toContain("transactions:write");
  expect(await call("tools/call", params, true)).toContain("robinhood.com");
  expect((await readPayees(ledger.db)).rows).toHaveLength(1);
});
it("creates a saved payee alongside a rename-only rule and retains optional actions for existing clients", async () => {
  const draftRule = {
    name: "Broker",
    pattern: "Original",
    set_payee: "Robinhood",
    create_payee: true,
    tags: ["Portfolio"],
  };
  const saved = await ledger.saveRule(draftRule);
  const directory = await readPayees(ledger.db);
  expect(directory.rows).toMatchObject([{ name: "Robinhood", aliases: [] }]);
  const payee = directory.rows[0];
  await savePayee(ledger, {
    ...payee,
    value: {
      ...payee,
      category_id: "books",
      aliases: ["Broker"],
      aliasModes: { Broker: "starts" },
    },
    items: [],
  });
  await savePayee(ledger, {
    ...payee,
    revision: 2,
    value: { ...payee, category_id: "books", aliases: ["Broker"] },
  });
  expect((await readPayees(ledger.db)).rows[0].aliasModes).toEqual({
    Broker: "starts",
  });
  const tx = await ledger.saveTransaction(draft, imported);
  expect(await ledger.transaction(tx.id)).toMatchObject({
    display_payee: "Robinhood",
    tags: ["Portfolio"],
    category_id: "books",
  });
  await ledger.saveRule(
    { name: "Renamed", pattern: "Original", category_id: "books" },
    saved.id,
  );
  expect((await ledger.rules())[0]).toMatchObject({
    name: "Renamed",
    tags: ["Portfolio"],
    set_payee: "Robinhood",
  });
  await ledger.saveRule({ ...draftRule, enabled: false }, saved.id);
  expect((await readPayees(ledger.db)).rows).toHaveLength(1);
});
it("keeps ambiguous aliases, manual labels, ignored payees and rule actions out of merchant discovery", async () => {
  const { scanFinance } =
    await import("../apps/finance/src/server/merchant-icons");
  const shared = sqlite("packages/merchant-icons");
  try {
    const env = {
      DB: ledger.db,
      MERCHANT_DB: shared,
      MERCHANT_ICONS: {},
      IMAGES: {},
      JOBS: { send: async () => {} },
    } as unknown as AppEnv;
    for (const [name, alias] of [
      ["A", "Laurel"],
      ["B", "Market"],
    ]) {
      await savePayee(ledger, {
        ...create(),
        value: {
          ...payee,
          name,
          aliases: [alias],
          aliasModes: { [alias]: "contains" },
        },
        items: [],
      });
    }
    await savePayee(ledger, {
      ...create(),
      value: {
        ...payee,
        name: "Ignored Bakery",
        ignored: true,
        aliases: [],
        aliasModes: {},
        domain: "",
      },
      items: [],
    });
    await ledger.saveRule({
      name: "Private rule",
      pattern: "Hidden",
      match_field: "merchant",
      set_payee: "Rule Bakery",
    });
    for (const merchant of [
      "Laurel Market",
      "Laurel Cafe",
      "Ignored Bakery",
      "Hidden Bakery",
      "Public Bistro",
    ])
      await ledger.saveTransaction({ ...draft, merchant }, imported);
    const manual = await ledger.saveTransaction(
      { ...draft, merchant: "Raw Bakery" },
      imported,
    );
    await ledger.editTransactionField(
      manual.id,
      { field: "payee", value: "Private Bakery" },
      manual.revision,
    );
    await scanFinance(env);
    expect(
      shared.raw
        .prepare("SELECT name FROM merchants WHERE state='search'")
        .all(),
    ).toEqual([{ name: "Public Bistro" }]);
  } finally {
    shared.raw.close();
  }
});
it("uses the same guarded history and rules logic inside the hosted namespace", async () => {
  const { template } = await import("../scripts/shard-schema.mts");
  const { scopedDatabase } = await import("../packages/shards/namespace");
  const cell = "abcde12345abcde1";
  for (const sql of template("finance").namespace(cell)) db.raw.exec(sql);
  const scoped = new Ledger(scopedDatabase(ledger.db, cell, "finance"));
  await scoped.db
    .prepare(
      "INSERT INTO accounts(id,name,currency) VALUES('a','Checking','USD')",
    )
    .run();
  const first = await scoped.saveTransaction(draft, imported);
  const save = await savePayee(scoped, {
    ...create(),
    value: { ...payee, category_id: null },
    items: [first],
  });
  expect((await scoped.transaction(first.id)).display_payee).toBe("Robinhood");
  await undoHistory(scoped, save.undoId!);
  const rule = await scoped.saveRule({
    name: "Alias",
    pattern: "Original",
    set_payee: "Retirement",
  });
  const apply = await scoped.applyRule(rule.id, [
    { id: first.id, revision: 3 },
  ]);
  expect((await scoped.transaction(first.id)).display_payee).toBe("Retirement");
  await undoHistory(scoped, apply.undoId!);
  expect((await scoped.transactions({ q: "Original" })).total).toBe(1);
  expect((await ledger.transactions()).total).toBe(0);
});
