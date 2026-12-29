import { expect, it, vi } from "vitest";
import { excludedRows } from "../apps/budget/src/client/jobs";
import { undoImport } from "../apps/budget/src/server/import-undo";
import { previewCSV, queueCSV } from "../apps/budget/src/server/imports";
import { processJob, type JobContext } from "../apps/budget/src/server/jobs";
import { storage } from "../apps/budget/src/server/storage";
import { sqlite } from "./fixtures/hosted";

async function fixture() {
  const home = sqlite("apps/budget/migrations");
  home.raw.exec("INSERT INTO budget_identity VALUES(1,'home',1)");
  const db = home as unknown as D1Database;
  const files = new Map<string, string>();
  const enqueue = vi.fn();
  const ctx: JobContext = {
    db,
    householdId: "home",
    actorId: "owner",
    role: "owner",
    secret: "test",
    enqueue,
    authorize: async (id) => (id === "owner" ? "owner" : "editor"),
    files: {
      put: async (key: string, value: string) => files.set(key, value),
      get: async (key: string) =>
        files.has(key)
          ? { json: async () => JSON.parse(files.get(key)!) }
          : null,
      delete: async (key: string) => files.delete(key),
    } as unknown as R2Bucket,
    ...storage(db, "home", "owner"),
  };
  const data = await ctx.load();
  for (const id of ["checking", "savings"])
    data.accounts.push({
      id,
      kind: "cash",
      currency: "USD",
      name: id,
      date: "2026-01-01",
      balance: 0,
    });
  const deposit = {
    id: "other",
    accountId: "savings",
    payee: "Deposit",
    date: "2026-01-03",
    amount: 100,
    type: "income" as const,
  };
  data.transactions.push(deposit);
  await ctx.save(data);
  return { ctx, raw: home.raw, files, enqueue, deposit };
}
const csv = {
  accountId: "checking",
  text:
    "Date,Payee,Amount\n" +
    Array.from(
      { length: 51 },
      (_, i) => "2026-01-03,Store " + (i + 1) + ",-" + (i + 1) + ".00",
    ).join("\n"),
};

it.each(["handoff", "expired file", "legacy handoff"])(
  "recovers earlier pages for transfer matching and undo after %s",
  async (reason) => {
    const { ctx, raw, files, deposit } = await fixture();
    // Phooey exports retain their original transaction IDs. Regular
    // statements receive deterministic IDs derived from the file.
    const source =
      reason === "handoff"
        ? {
            ...csv,
            text: csv.text
              .split("\n")
              .map(
                (line, i) =>
                  line +
                  (i
                    ? ",row-" + i + ",checking,"
                    : ",Transaction ID,Account ID,Category ID"),
              )
              .join("\n"),
          }
        : csv;
    const { jobId } = await queueCSV(ctx, await ctx.load(), source);
    await processJob(jobId, ctx);
    const partial = await ctx.load();
    expect(partial.transactions).toHaveLength(51);
    expect(partial.transactions[0].transferId).toBeUndefined();
    // One edit to a checkpointed row must survive undo of the recovered import.
    const editTransfer = reason === "legacy handoff";
    const edited = partial.transactions.find(
      (t) => t.amount === (editTransfer ? -100 : -200),
    )!;
    edited.note = "Keep this edit";
    await ctx.save(partial);
    if (reason === "expired file") {
      files.clear();
      await processJob(jobId, ctx);
    } else {
      raw.exec(
        "UPDATE budget_jobs SET status='cancelled',fingerprint=NULL,payload='{}'",
      );
      if (reason === "legacy handoff")
        raw.exec("UPDATE budget_jobs SET generation=NULL");
      ctx.actorId = "editor";
      ctx.role = "editor";
    }
    const current = await ctx.load();
    const skipRows = Array.from(excludedRows(previewCSV(current, source)));
    expect(skipRows).toHaveLength(50);
    const retry = await queueCSV(
      ctx,
      current,
      reason === "expired file" ? source : { ...source, skipRows },
    );
    if (reason === "expired file") await processJob(retry.jobId, ctx);
    await processJob(retry.jobId, ctx);
    const result = await ctx.load();
    expect(result.transactions).toHaveLength(52);
    expect(result.transactions.filter((t) => t.transferId)).toHaveLength(2);
    const history = await undoImport(
      ctx,
      new Request("https://test/"),
      "/imports/history",
    );
    expect(history).toMatchObject([{ id: retry.jobId, count: 52 }]);
    const undo = await undoImport(
      ctx,
      new Request("https://test/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ job: retry.jobId, revision: result.revision }),
      }),
      "/imports/undo",
    );
    expect(undo).toMatchObject({
      removed: 50,
      restored: editTransfer ? 2 : 1,
      edited: editTransfer ? [] : [edited.payee],
    });
    expect((await ctx.load()).transactions).toEqual([deposit, edited]);
  },
);

it("keeps an unrelated import separate when the same purchases appear in two statements", async () => {
  const { ctx, files } = await fixture();
  const old = await queueCSV(ctx, await ctx.load(), csv);
  await processJob(old.jobId, ctx);
  files.clear();
  await processJob(old.jobId, ctx);
  const statement = {
    ...csv,
    text: csv.text.replace("Store 51", "Different store"),
  };
  const current = await ctx.load();
  const skipRows = Array.from(excludedRows(previewCSV(current, statement)));
  const fresh = await queueCSV(ctx, current, { ...statement, skipRows });
  await processJob(fresh.jobId, ctx);
  const history = await undoImport(
    ctx,
    new Request("https://test/"),
    "/imports/history",
  );
  expect(history).toMatchObject([{ id: fresh.jobId, count: 1 }]);
  expect((await ctx.load()).transactions.some((t) => t.transferId)).toBe(false);
});

it("only retries a running import after its lease expires", async () => {
  const { ctx, raw, enqueue } = await fixture();
  const data = await ctx.load();
  const first = await queueCSV(ctx, data, csv);
  raw.exec(
    "UPDATE budget_jobs SET status='running',lease_until=unixepoch()+180",
  );
  enqueue.mockClear();
  expect(await queueCSV(ctx, data, csv)).toEqual(first);
  expect(enqueue).not.toHaveBeenCalled();
  raw.exec("UPDATE budget_jobs SET lease_until=unixepoch()-1");
  expect(await queueCSV(ctx, data, csv)).toEqual(first);
  expect(enqueue).toHaveBeenCalledWith(first.jobId);
});
