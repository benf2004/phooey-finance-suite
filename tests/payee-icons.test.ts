import { expect, it } from "vitest";
import { applyActions } from "../apps/budget/src/actions";
import { backupEnvelope, planRestore } from "../apps/budget/src/backup";
import { initial } from "../apps/budget/src/initial";
import type { AppEnv } from "../apps/finance/src/server/auth";
import worker from "../apps/finance/src/server/index";
import { Ledger } from "../apps/finance/src/server/ledger";
import { readPayees, savePayee } from "../apps/finance/src/server/payees";
import { initialize } from "../packages/merchant-icons/catalog";
import { sqlite } from "./fixtures/hosted";

// Synthetic 64px square PNG, like the thumbnail produced by the editors.
const icon =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAAAA1BMVEWDwDs++KZpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAG0lEQVRYhe3BgQAAAADDoPlT3+AEVQEAAAB0DRBAAAGx1LfoAAAAAElFTkSuQmCC";
const invalid = [
  "https://files.example.org/icon.png",
  "data:image/svg+xml,<svg/>",
  icon + "A".repeat(24576),
];
const payee = {
  name: "Sample Supply",
  aliases: [],
  domain: "sample-supply.org",
};

it("Budget preserves a custom icon through backup and older edits until explicitly removed", () => {
  const data = initial();
  const value = { ...payee, id: "sample" };
  const save = (fields: { customIcon?: string; location?: string }) =>
    applyActions(data, {
      kind: "payee",
      ids: [],
      value: { ...value, ...fields },
    });
  save({ customIcon: icon });
  save({ location: "Main Street" });
  const restored = planRestore(
    initial(),
    backupEnvelope(data),
    "replace",
  ).next!;
  expect(restored.payees?.[0]).toMatchObject({
    customIcon: icon,
    location: "Main Street",
  });
  for (const customIcon of invalid)
    expect(() => save({ customIcon })).toThrow();
  expect(data.payees?.[0].customIcon).toBe(icon);
  save({ customIcon: "" });
  expect(data.payees?.[0]).toMatchObject({
    customIcon: "",
    domain: payee.domain,
  });
});

it("Finance preserves an uploaded icon on older edits and rejects unsafe replacements without changing the revision", async () => {
  const db = sqlite("apps/finance/migrations");
  try {
    const ledger = new Ledger(db as unknown as D1Database);
    const id = crypto.randomUUID();
    const save = (
      revision: number,
      fields: { customIcon?: string; tags?: string[] },
    ) =>
      savePayee(ledger, {
        id,
        revision,
        items: [],
        value: { ...payee, tags: [], category_id: null, ...fields },
      });
    await save(0, { customIcon: icon });
    await save(1, { tags: ["Business"] });
    for (const customIcon of invalid)
      await expect(save(2, { customIcon })).rejects.toThrow();
    expect((await readPayees(ledger.db)).rows[0]).toMatchObject({
      customIcon: icon,
      tags: ["Business"],
      revision: 2,
    });
    await save(2, { customIcon: "" });
    expect((await readPayees(ledger.db)).rows[0]).toMatchObject({
      customIcon: "",
      domain: payee.domain,
    });
  } finally {
    db.raw.close();
  }
});

it("Finance only reveals and retries icons for websites saved in the requesting workspace", async () => {
  const db = sqlite("apps/finance/migrations");
  const catalog = sqlite("packages/merchant-icons");
  try {
    const env = {
      DB: db,
      hostedCustomer: "workspace",
      MERCHANT_DB: catalog,
      MERCHANT_ICONS: {},
      IMAGES: {},
    } as unknown as AppEnv;
    await initialize(env.MERCHANT_DB!);
    catalog.raw
      .prepare(
        "INSERT INTO merchant_images(domain,asset,reason) VALUES(?,?,'No result')",
      )
      .run(payee.domain, "old-icon");
    async function retry() {
      const res = await worker.fetch(
        new Request("https://workspace.test/api/merchant-icons/status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://workspace.test",
          },
          body: JSON.stringify({ domain: payee.domain, retry: true }),
        }) as Parameters<typeof worker.fetch>[0],
        env,
        {} as ExecutionContext,
      );
      expect(res.status).toBe(200);
      return res.json();
    }
    expect(await retry()).toEqual({ state: "unavailable" });
    expect(
      catalog.raw
        .prepare("SELECT reason FROM merchant_images WHERE domain=?")
        .get(payee.domain)?.reason,
    ).toBe("No result");
    await savePayee(new Ledger(env.DB), {
      id: crypto.randomUUID(),
      revision: 0,
      items: [],
      value: { ...payee, tags: [], category_id: null },
    });
    expect(await retry()).toEqual({ state: "pending", asset: "old-icon" });
  } finally {
    db.raw.close();
    catalog.raw.close();
  }
});
