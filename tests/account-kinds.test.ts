import { afterEach, beforeEach, expect, it } from "vitest";
import { sqlite } from "./fixtures/hosted";
import { Ledger } from "../apps/finance/src/server/ledger";
import { backup, restore } from "../apps/finance/src/server/files";
import { currentAccount } from "../apps/finance/src/server/account-values";
import {
  accountKinds,
  defaultVehicle,
  isValued,
} from "../packages/shared/account-kinds";

let db: ReturnType<typeof sqlite>;
let ledger: Ledger;
beforeEach(() => {
  db = sqlite("apps/finance/migrations");
  ledger = new Ledger(db as unknown as D1Database);
});
afterEach(() => db.raw.close());

const value_date = "2020-01-01";
it("round trips all account types and credit limits through Finance backup", async () => {
  for (const kind of accountKinds)
    await ledger.saveAccount({
      kind,
      name: kind,
      balance: 10000,
      value_date: isValued(kind) ? value_date : undefined,
      credit_limit: kind === "overdraft" ? 50000 : undefined,
      vehicle: kind === "vehicle" ? defaultVehicle : undefined,
    });
  const original = await ledger.accounts();
  expect(original.find((a) => a.kind === "overdraft")?.credit_limit).toBe(
    50000,
  );
  expect(original.find((a) => a.kind === "vehicle")!.balance).toBeLessThan(
    10000,
  );
  await restore(ledger, await backup(ledger));
  expect(await ledger.accounts()).toEqual(original);
});

it.each(["vehicle", "real_asset"])(
  "keeps %s quotes separate from transactions and protects editing paths",
  async (kind) => {
    const input = {
      kind,
      name: "Work",
      vehicle: kind === "vehicle" ? defaultVehicle : undefined,
      balance: 10000,
      value_date,
    };
    const { id } = await ledger.saveAccount(input);
    await ledger.saveAccount(
      { ...input, balance: 7000, value_date: "2022-01-01" },
      id,
    );
    await ledger.saveAccount(
      { ...input, balance: 8000, value_date: "2021-01-01" },
      id,
    );
    const row = db.raw.prepare("SELECT * FROM accounts WHERE id=?").get(id)!;
    expect(row.balance).toBe(7000);
    expect(
      currentAccount(row as Parameters<typeof currentAccount>[0], "2023-01-01")
        .balance,
    ).toBe(kind === "vehicle" ? 5600 : 7000);
    await expect(
      ledger.saveTransaction({
        account_id: id,
        type: "income",
        posted: value_date,
        description: "Work",
        amount: 200,
      }),
    ).rejects.toThrow();
    await expect(
      ledger.editCatalogCell("accounts", id, "kind", kind, "cash"),
    ).rejects.toThrow();
    await expect(
      ledger.editCatalogCell("accounts", id, "balance", 7000, 500),
    ).rejects.toThrow();
    await expect(
      ledger.saveAccount({ name: "Current", kind: "checking" }, id),
    ).rejects.toThrow();
    expect(
      db.raw.prepare("SELECT count(*) n FROM balance_snapshots").get()?.n,
    ).toBe(3);
    expect(db.raw.prepare("SELECT count(*) n FROM transactions").get()?.n).toBe(
      0,
    );
  },
);
