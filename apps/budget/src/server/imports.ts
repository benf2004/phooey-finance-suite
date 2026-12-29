import { z } from "zod";
import type { Data } from "../model";
import { applyImport, prepareImport, type Staged } from "./import-plan";
import { deferTransfers, deferredTransfers } from "./deferred-transfers";
import { importChanges } from "./import-undo";
export { previewCSV } from "./import-plan";
import {
  type JobContext,
  type Job,
  guard,
  permitted,
  transferScanReady,
  transferGuard,
  stage,
  stageRows,
  check,
  JobError,
} from "./jobs-common";
export async function queueCSV(ctx: JobContext, data: Data, input: unknown) {
  let result;
  try {
    result = await prepareImport(data, input);
  } catch (error) {
    if (error instanceof JobError || error instanceof z.ZodError) throw error;
    throw new JobError("Check the file layout and 5,000 row limit.");
  }
  const { staged: rows, accountId, fingerprint, atomic, generation } = result;
  const db = ctx.db;
  const existing = () =>
    db
      .prepare(
        "SELECT id,status,lease_until<unixepoch() AS expired FROM budget_jobs WHERE fingerprint=?",
      )
      .bind(fingerprint)
      .first<{ id: string; status: string; expired: number }>();
  const replay = await existing();
  if (replay?.status === "cancelled") {
    // Older handoffs left a cancelled import holding its unique fingerprint.
    // Release only that job so concurrent retries still share a single upload.
    await db.batch([
      db
        .prepare("INSERT OR IGNORE INTO budget_cleanup(path) VALUES(?)")
        .bind(stage(ctx, replay.id)),
      db
        .prepare(
          `UPDATE budget_jobs SET fingerprint=NULL,generation=?,payload='{}'
           WHERE id=? AND status='cancelled' AND fingerprint=?`,
        )
        .bind(generation, replay.id, fingerprint),
    ]);
  } else if (replay) {
    // A client may be retrying after the initial queue send failed. The D1
    // lease makes a second delivery safe even if the first did get through.
    if (
      replay.status === "queued" ||
      (replay.status === "running" && replay.expired)
    )
      await ctx.enqueue(replay.id);
    return { jobId: replay.id };
  }
  const id = crypto.randomUUID();
  const path = stage(ctx, id);
  const saved = await stageRows(ctx, path, rows, async () => {
    const role = await ctx.authorize(ctx.actorId);
    check(
      role === "owner" || role === "editor",
      "Your import access changed.",
      403,
    );
    const insert = await db
      .prepare(
        `INSERT INTO budget_jobs(id,kind,actor,fingerprint,generation,payload,total)
        SELECT ?,'import',?,?,?,?,? WHERE EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1) AND coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)=?
        ON CONFLICT(fingerprint) DO NOTHING`,
      )
      .bind(
        id,
        ctx.actorId,
        fingerprint,
        generation,
        JSON.stringify({
          accountId,
          atomic,
          revision: atomic ? data.revision : undefined,
        }),
        rows.length,
        ctx.householdId,
        data.revision,
      )
      .run();
    return !!insert.meta.changes;
  });
  if (!saved) {
    const prior = await existing();
    check(prior, "Import changed. Try again.", 409);
    return { jobId: prior.id };
  }
  await ctx.enqueue(id);
  return { jobId: id };
}

export async function importBatch(ctx: JobContext, job: Job) {
  const path = stage(ctx, job.id);
  const obj = await ctx.files.get(path);
  if (!obj) {
    // Reuploading the same file can finish this job. Its row IDs also protect
    // purchases already written before R2 expired the object.
    await ctx.db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',fingerprint=NULL,payload='{}',
      error='File expired. Upload the same CSV again to finish importing.',updated=unixepoch(),
      lease=NULL,lease_until=0 WHERE id=? AND lease=?`,
      )
      .bind(job.id, job.lease)
      .run();
    return;
  }
  const rows = await obj.json<Staged[]>();
  check(rows.length === job.total, "The import file changed.", 409);
  const data = await ctx.load();
  const { atomic, revision } = JSON.parse(job.payload);
  check(
    !atomic || revision === data.revision,
    "The budget changed. Preview the import again.",
    409,
  );
  const end = atomic ? rows.length : Math.min(job.processed + 50, rows.length);
  const before = structuredClone(data.transactions);
  const done = end === rows.length;
  // Earlier uploads may have been cancelled after committing pages. Include
  // their rows even when the preview skipped all of them as duplicates. Old
  // jobs have no source generation, but their generated IDs embed the digest.
  const previousJobs = new Set<string>();
  if (done && job.generation) {
    const previous = await ctx.db
      .prepare(
        `SELECT j.id FROM budget_jobs j
       WHERE j.kind='import' AND j.status='cancelled' AND j.processed>0
       AND (j.generation=?1 OR j.generation IS NULL)
       AND EXISTS (SELECT 1 FROM budget_import_batches b WHERE b.job=j.id
         AND (j.generation=?1 OR b.id GLOB ?1||'-[0-9]*'))`,
      )
      .bind(job.generation)
      .all<{ id: string }>();
    for (const prior of previous.results) previousJobs.add(prior.id);
  }
  const ready = done && (await transferScanReady(ctx.db, job.id));
  applyImport(
    data,
    rows.slice(job.processed, end),
    job.id,
    ready,
    previousJobs,
  );
  if (!(await permitted(ctx, job))) return;
  // Capture this job's undo history before matching other completed imports.
  const changes = importChanges(
    ctx,
    job.id,
    before,
    data.transactions,
    previousJobs,
  );
  if (ready)
    changes.push(
      ...transferGuard(ctx.db, job.id),
      ...(await deferredTransfers(ctx, data)),
    );
  else if (done)
    changes.push(
      deferTransfers(ctx, job.id, { imports: [job.id, ...previousJobs] }),
    );
  await ctx.save(data, [
    ...guard(ctx, job),
    ...changes,
    ctx.db
      .prepare(
        `UPDATE budget_jobs SET processed=?,status=?,lease=NULL,
    lease_until=0,updated=unixepoch(),attempts=0,error=NULL WHERE id=?`,
      )
      .bind(end, done ? "complete" : "queued", job.id),
  ]);
  if (done)
    await ctx.files.delete(path).catch(() => {
      /* R2 lifecycle cleanup */
    });
  else await ctx.enqueue(job.id);
  return done ? data : undefined;
}
