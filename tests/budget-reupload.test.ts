import { expect, it, vi } from "vitest";
import { applyActions } from "../apps/budget/src/actions";
import { excludedRows } from "../apps/budget/src/client/jobs";
import { undoImport } from "../apps/budget/src/server/import-undo";
import { previewCSV, queueCSV } from "../apps/budget/src/server/imports";
import {
  processJob,
  scheduleSync,
  type JobContext,
} from "../apps/budget/src/server/jobs";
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

const exported = {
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
};

it.each([
  "handoff",
  "expired file",
  "legacy handoff",
  "legacy export",
  "legacy export with fingerprint",
  "legacy export with the first row purged",
])(
  "recovers earlier pages for transfer matching and undo after %s",
  async (reason) => {
    const { ctx, raw, files, deposit } = await fixture();
    // Phooey exports retain their original transaction IDs. Regular
    // statements receive deterministic IDs derived from the file.
    const source =
      reason === "handoff" || reason.startsWith("legacy export")
        ? exported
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
    if (reason === "legacy export with the first row purged") {
      applyActions(partial, { kind: "trashRows", ids: ["row-1"] });
      applyActions(partial, { kind: "purgeRows", id: partial.trash![0].id });
    }
    await ctx.save(partial);
    if (reason === "expired file") {
      files.clear();
      await processJob(jobId, ctx);
    } else {
      raw.exec("UPDATE budget_jobs SET status='cancelled',payload='{}'");
      if (reason !== "legacy export with fingerprint")
        raw.exec("UPDATE budget_jobs SET fingerprint=NULL");
      if (reason.startsWith("legacy"))
        raw.exec("UPDATE budget_jobs SET generation=NULL");
      ctx.actorId = "editor";
      ctx.role = "editor";
    }
    const current = await ctx.load();
    const skipRows = Array.from(excludedRows(previewCSV(current, source)));
    expect(skipRows).toHaveLength(
      reason === "legacy export with the first row purged" ? 49 : 50,
    );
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

it.each([false, true])(
  "does not adopt an unrelated legacy export (fingerprint retained: %s)",
  async (retained) => {
    const { ctx, raw } = await fixture();
    const old = await queueCSV(ctx, await ctx.load(), exported);
    await processJob(old.jobId, ctx);
    raw.exec(
      "UPDATE budget_jobs SET status='cancelled',generation=NULL,payload='{}'",
    );
    if (!retained) raw.exec("UPDATE budget_jobs SET fingerprint=NULL");
    const data = await ctx.load();
    const different = {
      ...exported,
      // When available the old fingerprint must also cover the unprocessed tail.
      text: exported.text.replace(
        retained ? "Store 51," : "Store 50,",
        "Different,",
      ),
    };
    const retry = await queueCSV(ctx, data, {
      ...different,
      skipRows: Array.from(excludedRows(previewCSV(data, different))),
    });
    await processJob(retry.jobId, ctx);
    expect(await undo(ctx, retry.jobId)).toMatchObject({
      removed: 1,
      restored: 0,
    });
    expect((await ctx.load()).transactions).toEqual(data.transactions);
  },
);

it("replaces a stale failed atomic import after a fresh preview", async () => {
  const { ctx, raw, deposit } = await fixture();
  const original = await ctx.load();
  const source = {
    accountId: "savings",
    text: "Date,Payee,Amount,Notes\n2026-01-03,Deposit,1,From file",
    decisions: { 2: "replace" },
  };
  const first = await queueCSV(ctx, original, {
    ...source,
    revision: original.revision,
  });
  original.transactions[0].note = "Later edit";
  await ctx.save(original);
  await processJob(first.jobId, ctx);
  const status = raw.prepare("SELECT status FROM budget_jobs WHERE id=?");
  expect(status.get(first.jobId)?.status).toBe("failed");
  const current = await ctx.load();
  const fresh = { ...source, revision: previewCSV(current, source).revision };
  const [retry, duplicate] = await Promise.all([
    queueCSV(ctx, current, fresh),
    queueCSV(ctx, current, fresh),
  ]);
  expect(retry.jobId).not.toBe(first.jobId);
  expect(duplicate).toEqual(retry);
  expect(status.get(first.jobId)?.status).toBe("cancelled");
  await processJob(retry.jobId, ctx);
  expect(status.get(retry.jobId)?.status).toBe("complete");
  expect((await ctx.load()).transactions[0].note).toBe("From file");
  await undo(ctx, retry.jobId);
  expect((await ctx.load()).transactions).toEqual([
    { ...deposit, note: "Later edit" },
  ]);
});

it("keeps edited export IDs on replay and when reimporting a different purged row", async () => {
  const { ctx } = await fixture();
  const source = {
    ...exported,
    text: exported.text
      .split("\n")
      .slice(0, 3)
      .join("\n")
      .replace("-1.00", "-9.00"),
  };
  const first = await queueCSV(ctx, await ctx.load(), source);
  await processJob(first.jobId, ctx);
  const data = await ctx.load();
  const edited = data.transactions.find((t) => t.id === "row-1")!;
  edited.note = "Corrected note";
  // Both IDs are still selected in the preview because both were edited.
  data.transactions.find((t) => t.id === "row-2")!.note = "Another edit";
  await ctx.save(data);
  expect(await queueCSV(ctx, await ctx.load(), source)).toEqual(first);
  const current = await ctx.load();
  applyActions(current, { kind: "trashRows", ids: ["row-2"] });
  applyActions(current, { kind: "purgeRows", id: current.trash![0].id });
  await ctx.save(current);
  const retry = await queueCSV(ctx, await ctx.load(), source);
  await processJob(retry.jobId, ctx);
  const result = await ctx.load();
  expect(result.transactions).toHaveLength(3);
  expect(result.transactions.find((t) => t.id === "row-1")).toEqual(edited);
  const restored = result.transactions.find((t) => t.id === "row-2")!;
  expect(restored.importId).toBe(retry.jobId);
  restored.note = "New note";
  await ctx.save(result);
  expect(await queueCSV(ctx, await ctx.load(), source)).toEqual(retry);
});

it.each(["undo", "expiration"])(
  "preserves edited export rows when a partial reimport is retried after %s",
  async (interruption) => {
    const { ctx, files } = await fixture();
    const source = {
      ...exported,
      text: exported.text
        .split("\n")
        .slice(0, 3)
        .join("\n")
        .replace("-1.00", "-9.00"),
    };
    const first = await queueCSV(ctx, await ctx.load(), source);
    await processJob(first.jobId, ctx);
    const data = await ctx.load();
    const edited = data.transactions.find((t) => t.id === "row-1")!;
    edited.note = "Keep my change";
    applyActions(data, { kind: "trashRows", ids: ["row-2"] });
    applyActions(data, { kind: "purgeRows", id: data.trash![0].id });
    await ctx.save(data);

    const partial = await queueCSV(ctx, await ctx.load(), source);
    if (interruption === "expiration") files.clear();
    await processJob(partial.jobId, ctx);
    if (interruption === "undo") await undo(ctx, partial.jobId);

    const retry = await queueCSV(ctx, await ctx.load(), source);
    await processJob(retry.jobId, ctx);
    const result = await ctx.load();
    expect(result.transactions).toHaveLength(3);
    expect(result.transactions.find((t) => t.id === edited.id)).toEqual(edited);
    expect(result.transactions.find((t) => t.id === "row-2")?.importId).toBe(
      retry.jobId,
    );
    expect(await undo(ctx, retry.jobId)).toMatchObject({
      removed: 1,
      restored: 0,
    });
    expect((await ctx.load()).transactions).toEqual(data.transactions);
  },
);

it("reimports a purged row without duplicating or undoing the other rows", async () => {
  const { ctx } = await fixture();
  const source = {
    accountId: "checking",
    text: "Date,Payee,Amount\n2026-01-03,Tea,-2\n2026-01-04,Bread,-5",
  };
  const first = await queueCSV(ctx, await ctx.load(), source);
  await processJob(first.jobId, ctx);
  const data = await ctx.load();
  expect(await queueCSV(ctx, data, source)).toEqual(first);
  const tea = data.transactions.find((t) => t.payee === "Tea")!;
  applyActions(data, { kind: "trashRows", ids: [tea.id] });
  applyActions(data, { kind: "purgeRows", id: data.trash![0].id });
  await ctx.save(data);
  const current = await ctx.load();
  expect(previewCSV(current, source).rows[0].duplicate).toBe(false);
  const fresh = { ...source, revision: current.revision };
  const [retry, duplicate] = await Promise.all([
    queueCSV(ctx, current, fresh),
    queueCSV(ctx, current, fresh),
  ]);
  expect(retry.jobId).not.toBe(first.jobId);
  expect(retry).toEqual(duplicate);
  await processJob(retry.jobId, ctx);
  const restored = await ctx.load();
  expect(restored.transactions).toHaveLength(3);
  expect(restored.transactions.find((t) => t.id === tea.id)?.importId).toBe(
    retry.jobId,
  );
  expect(await undo(ctx, retry.jobId)).toMatchObject({
    removed: 1,
    restored: 0,
  });
  expect((await ctx.load()).transactions).toEqual(current.transactions);
  expect(await undo(ctx, first.jobId)).toMatchObject({ removed: 1 });
});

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

async function undo(ctx: JobContext, job: string) {
  const { revision } = await ctx.load();
  return undoImport(
    ctx,
    new Request("https://test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job, revision }),
    }),
    "/imports/undo",
  );
}

it("keeps edits between pages of the same import when the last page links a transfer", async () => {
  const { ctx, deposit } = await fixture();
  const { jobId } = await queueCSV(ctx, await ctx.load(), csv);
  await processJob(jobId, ctx);
  const partial = await ctx.load();
  const debit = partial.transactions.find((t) => t.amount === -100)!;
  applyActions(
    partial,
    {
      kind: "transaction",
      value: { ...debit, note: "Keep this note" },
    },
    false,
  );
  await ctx.save(partial);
  const edited = partial.transactions.find((t) => t.id === debit.id)!;
  await processJob(jobId, ctx);
  expect(
    (await ctx.load()).transactions.filter((t) => t.transferId),
  ).toHaveLength(2);
  expect(await undo(ctx, jobId)).toMatchObject({ removed: 50, restored: 2 });
  expect((await ctx.load()).transactions).toEqual([deposit, edited]);
});

it.each([false, true])(
  "checks deferred imports only after all jobs finish (ambiguous: %s)",
  async (ambiguous) => {
    const { ctx, deposit } = await fixture();
    const data = await ctx.load();
    const first = await queueCSV(ctx, data, {
      accountId: "checking",
      text: "Date,Payee,Amount\n2026-01-03,Debit,-1.00",
    });
    const second = await queueCSV(ctx, data, {
      accountId: "checking",
      text:
        "Date,Payee,Amount\n2026-01-03,Cafe," + (ambiguous ? "-1.00" : "-3.00"),
    });
    await processJob(first.jobId, ctx);
    expect((await ctx.load()).transactions.some((t) => t.transferId)).toBe(
      false,
    );
    await processJob(second.jobId, ctx);
    const completed = await ctx.load();
    expect(completed.transactions.filter((t) => t.transferId)).toHaveLength(
      ambiguous ? 0 : 2,
    );
    // The last job must not take ownership of the first job's matched rows.
    expect(await undo(ctx, second.jobId)).toMatchObject({
      removed: 1,
      restored: 0,
    });
    expect(await undo(ctx, first.jobId)).toMatchObject({
      removed: 1,
      restored: ambiguous ? 0 : 1,
    });
    expect((await ctx.load()).transactions).toEqual([deposit]);
  },
);

it("retries a transfer scan if another statement is queued before the final commit", async () => {
  const { ctx } = await fixture();
  const { jobId } = await queueCSV(ctx, await ctx.load(), {
    accountId: "checking",
    text: "Date,Payee,Amount\n2026-01-03,Debit,-1.00",
  });
  const save = ctx.save;
  let other: string | undefined;
  ctx.save = async (...args) => {
    ctx.save = save;
    const job = await queueCSV(ctx, await ctx.load(), {
      accountId: "checking",
      text: "Date,Payee,Amount\n2026-01-03,Also plausible,-1.00",
    });
    other = job.jobId;
    return save(...args);
  };
  await processJob(jobId, ctx);
  expect((await ctx.load()).transactions).toHaveLength(1);
  await processJob(jobId, ctx);
  await processJob(other!, ctx);
  const completed = await ctx.load();
  expect(completed.transactions).toHaveLength(3);
  expect(completed.transactions.some((t) => t.transferId)).toBe(false);
});

it("recovers a deferred transfer when the other file expires before its first page", async () => {
  const { ctx, files, deposit } = await fixture();
  const first = await queueCSV(ctx, await ctx.load(), {
    accountId: "checking",
    text: "Date,Payee,Amount\n2026-01-03,Debit,-1.00",
  });
  const second = await queueCSV(ctx, await ctx.load(), csv);
  await processJob(first.jobId, ctx);
  files.clear();
  await processJob(second.jobId, ctx);
  await scheduleSync(ctx, { bankSync: false });
  const data = await ctx.load();
  expect(data.transactions.filter((t) => t.transferId)).toHaveLength(2);
  await scheduleSync(ctx, { bankSync: false });
  expect((await ctx.load()).revision).toBe(data.revision);
  await undo(ctx, first.jobId);
  expect((await ctx.load()).transactions).toEqual([deposit]);
});
