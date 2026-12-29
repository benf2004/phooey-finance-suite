import { z } from "zod";
import type { Data } from "../model";
import {
  applyImport,
  importComparison,
  prepareImport,
  type Staged,
} from "./import-plan";
import { deferTransfers, deferredTransfers } from "./deferred-transfers";
import { importChanges } from "./import-undo";
export { previewCSV } from "./import-plan";
import {
  type JobContext,
  type Job,
  digest,
  guard,
  permitted,
  transferScanReady,
  transferGuard,
  stage,
  stageRows,
  check,
  JobError,
} from "./jobs-common";

type ImportPlan = Awaited<ReturnType<typeof prepareImport>>;

// Legacy Phooey exports kept the original IDs without a file digest.
// Compare the entire committed prefix with the saved checkpoints so edits
// made since the interruption don't prevent recovery.
async function legacyExport(
  db: D1Database,
  { sourceRows, generation }: ImportPlan,
) {
  // The first row may have been purged. Locate a surviving original ID,
  // then verify it belongs to the committed prefix along with every checkpoint.
  const index = sourceRows.findIndex(
    ({ entry, match }) => entry?.id && entry.id === match?.id && match.importId,
  );
  const id = sourceRows[index]?.match?.importId;
  if (!id) return;
  const job = await db
    .prepare(
      `SELECT processed,fingerprint FROM budget_jobs WHERE id=? AND kind='import'
       AND status='cancelled' AND generation IS NULL AND total=?
       AND processed>0 AND processed<total`,
    )
    .bind(id, sourceRows.length)
    .first<{ processed: number; fingerprint: string | null }>();
  if (!job || index >= job.processed) return;
  if (job.fingerprint) {
    // The original selection covered the whole file, including the rows
    // now excluded as duplicates.
    const original = await digest(
      JSON.stringify([generation.slice(4), sourceRows.map((r) => r.row)]),
    );
    if (original !== job.fingerprint) return;
  }
  const saved = await db
    .prepare(
      `SELECT id,imported FROM budget_import_batches
       WHERE job=? AND json_extract(imported,'$.importId')=? ORDER BY rowid`,
    )
    .bind(id, id)
    .all<{ id: string; imported: string }>();
  if (
    saved.results.length === job.processed &&
    saved.results.every((row, i) => {
      const entry = sourceRows[i].entry;
      return (
        entry?.id === row.id &&
        importComparison(entry) === importComparison(JSON.parse(row.imported))
      );
    })
  )
    return id;
}

// An edited export row previews as a duplicate with a generated ID. Check
// its original ID as well, including any earlier reimports of this file.
async function missingRows(
  db: D1Database,
  data: Data,
  completed: string,
  { accepted, staged, generation }: ImportPlan,
) {
  const live = new Set(data.transactions.map((t) => t.id));
  const owners = new Set([completed]);
  if (accepted.some((r) => r.entry?.id && r.match?.importId)) {
    const prior = await db
      .prepare(
        "SELECT id FROM budget_jobs WHERE kind='import' AND generation=? AND status='complete'",
      )
      .bind(generation)
      .all<{ id: string }>();
    for (const job of prior.results) owners.add(job.id);
  }
  return staged.filter((item, i) => {
    const { entry, match, row } = accepted[i];
    if (live.has(item.id) || live.has(generation + "-" + row)) return false;
    return !(
      entry?.id &&
      entry.id === match?.id &&
      match.importId &&
      owners.has(match.importId)
    );
  });
}

export async function queueCSV(ctx: JobContext, data: Data, input: unknown) {
  let result;
  try {
    result = await prepareImport(data, input);
  } catch (error) {
    if (error instanceof JobError || error instanceof z.ZodError) throw error;
    throw new JobError("Check the file layout and 5,000 row limit.");
  }
  const { accountId, fingerprint, atomic, generation } = result;
  let rows = result.staged;
  const db = ctx.db;
  const existing = () =>
    db
      .prepare(
        `SELECT id,status,processed,lease_until<unixepoch() AS expired,
         json_extract(payload,'$.revision') AS revision FROM budget_jobs WHERE fingerprint=?`,
      )
      .bind(fingerprint)
      .first<{
        id: string;
        status: string;
        processed: number;
        expired: number;
        revision: number | null;
      }>();
  const replay = await existing();
  const stale =
    replay?.status === "failed" &&
    atomic &&
    !replay.processed &&
    replay.revision !== data.revision;
  if (
    replay &&
    replay.status !== "complete" &&
    replay.status !== "cancelled" &&
    !stale
  ) {
    // A client may be retrying after the initial queue send failed. The D1
    // lease makes a second delivery safe even if the first did get through.
    if (
      replay.status === "queued" ||
      (replay.status === "running" && replay.expired)
    )
      await ctx.enqueue(replay.id);
    return { jobId: replay.id };
  }
  // A partial reimport can expire or be undone, releasing the unique
  // fingerprint. The earlier completed selection still owns its live rows.
  const completed =
    replay?.status === "complete"
      ? replay
      : await db
          .prepare(
            `SELECT id FROM budget_jobs WHERE kind='import' AND generation=?
       AND status='complete' AND json_extract(payload,'$.completedFingerprint')=?
       ORDER BY rowid DESC LIMIT 1`,
          )
          .bind(generation, fingerprint)
          .first<{ id: string }>();
  if (completed) {
    rows = await missingRows(db, data, completed.id, result);
    if (!rows.length) return { jobId: completed.id };
  }
  const legacy = await legacyExport(db, result);
  const id = crypto.randomUUID();
  const path = stage(ctx, id);
  const saved = await stageRows(ctx, path, rows, async () => {
    const role = await ctx.authorize(ctx.actorId);
    check(
      role === "owner" || role === "editor",
      "Your import access changed.",
      403,
    );
    // Release only the observed job, in the same revision-guarded batch as
    // its replacement. A completed job still owns its original undo history.
    const current = `EXISTS(SELECT 1 FROM budget_identity WHERE household=? AND version=1)
      AND coalesce((SELECT revision FROM budget_settings WHERE singleton=1),0)=?`;
    const batch: D1PreparedStatement[] = [];
    if (replay) {
      const release =
        replay.status === "complete"
          ? "payload=json_set(payload,'$.completedFingerprint',fingerprint),fingerprint=NULL"
          : "fingerprint=NULL,status='cancelled',payload='{}',generation=?";
      batch.push(
        db
          .prepare(
            `UPDATE budget_jobs SET ${release}
           WHERE id=? AND status=? AND fingerprint=? AND ${current}`,
          )
          .bind(
            ...(replay.status === "complete" ? [] : [generation]),
            replay.id,
            replay.status,
            fingerprint,
            ctx.householdId,
            data.revision,
          ),
      );
      if (replay.status !== "complete")
        batch.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO budget_cleanup(path)
             SELECT ? FROM budget_jobs WHERE id=? AND status='cancelled' AND fingerprint IS NULL`,
            )
            .bind(stage(ctx, replay.id), replay.id),
        );
    }
    const insert = db
      .prepare(
        `INSERT INTO budget_jobs(id,kind,actor,fingerprint,generation,payload,total)
        SELECT ?,'import',?,?,?,?,? WHERE ${current}
        ON CONFLICT(fingerprint) DO NOTHING RETURNING id`,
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
      );
    const index = batch.push(insert) - 1;
    if (legacy)
      batch.push(
        db
          .prepare(
            `UPDATE budget_jobs SET generation=? WHERE id=? AND generation IS NULL
           AND status='cancelled' AND EXISTS(SELECT 1 FROM budget_jobs WHERE id=?)`,
          )
          .bind(generation, legacy, id),
      );
    const saved = await db.batch(batch);
    return !!saved[index].results.length;
  });
  if (!saved) {
    const prior = await existing();
    check(prior && prior.id !== replay?.id, "Import changed. Try again.", 409);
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
