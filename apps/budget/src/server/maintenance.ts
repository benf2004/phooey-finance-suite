import { check, body } from "./helpers";
import { type JobContext, stage } from "./jobs-common";
import { clearFinances } from "../reset";
export const financialTables = [
  "budget_deliveries",
  "budget_push_events",
  "budget_events",
  "budget_jobs",
  "budget_job_guards",
  "budget_connection",
  "budget_recovery",
  "budget_import_batches",
  "budget_bank_skips",
  "budget_approvals",
  "budget_changes",
];
export const purposes = ["sync", "imports", "exports", "backups"];
export const expiredStaging = `updated<unixepoch()-604800
  AND status IN ('failed','paused','cancelled') AND payload<>'{}'`;

// Capture paths and clear the matching jobs in the same D1 batch. If R2 is
// unavailable, the next maintenance pass or handoff can retry the deletion.
export function cancelStagedJobs(
  db: D1Database,
  householdId: string,
  scope: { actor: string } | { expired: string[] },
) {
  const [where, value, error] =
    "actor" in scope
      ? [
          `actor=? AND (status IN ('running','queued','paused','failed')
            OR (status='cancelled' AND payload<>'{}'))`,
          scope.actor,
          null,
        ]
      : [
          `id IN (SELECT value FROM json_each(?)) AND ${expiredStaging}`,
          JSON.stringify(scope.expired),
          "Expired staging file.",
        ];
  return [
    db
      .prepare(
        `INSERT OR IGNORE INTO budget_cleanup(path)
       SELECT CASE WHEN kind='import' THEN ?||id
              ELSE ?||id||'/'||json_extract(payload,'$.stageId') END
       FROM budget_jobs WHERE ${where}
       AND (kind='import' OR json_extract(payload,'$.stageId') IS NOT NULL)`,
      )
      .bind(
        stage({ householdId }, ""),
        stage({ householdId }, "", "sync"),
        value,
      ),
    db
      .prepare(
        `UPDATE budget_jobs SET status='cancelled',lease=NULL,lease_until=0,
       error=?,fingerprint=NULL,payload='{}' WHERE ${where}`,
      )
      .bind(error, value),
  ];
}

export async function cleanup(
  ctx: Pick<JobContext, "db" | "files" | "householdId">,
) {
  for (;;) {
    const { results } = await ctx.db
      .prepare("SELECT path FROM budget_cleanup LIMIT 250")
      .all<{ path: string }>();
    if (!results.length) return;
    const paths = results.map((r) => r.path);
    check(
      paths.every((path) =>
        purposes.some((p) =>
          path.startsWith(p + "/" + encodeURIComponent(ctx.householdId) + "/"),
        ),
      ),
      500,
      "Invalid cleanup path",
    );
    await ctx.files.delete(paths);
    await ctx.db
      .prepare(
        "DELETE FROM budget_cleanup WHERE path IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(paths))
      .run();
  }
}
export async function reset(req: Request, ctx: JobContext) {
  const input = await body(req),
    data = await ctx.load();
  check(
    input.name === data.settings.name && data.revision === input.revision,
    409,
    "Check the household name and revision.",
  );
  const extra = financialTables.map((t) => ctx.db.prepare("DELETE FROM " + t));
  // Capture exact keys before the guarded change. A retry never deletes files created after reset.
  for (const p of purposes) {
    let cursor: string | undefined;
    do {
      const list: R2Objects = await ctx.files.list({
        prefix: p + "/" + encodeURIComponent(ctx.householdId) + "/",
        cursor,
        limit: 250,
      });
      if (list.objects.length)
        extra.push(
          ctx.db
            .prepare(
              "INSERT OR IGNORE INTO budget_cleanup(path) SELECT value FROM json_each(?)",
            )
            .bind(JSON.stringify(list.objects.map((o) => o.key))),
        );
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
  }
  extra.push(
    ctx.db.prepare("UPDATE budget_generation SET generation=generation+1"),
  );
  check(
    (await ctx.authorize(ctx.actorId)) === "owner",
    403,
    "Only the owner can clear data.",
  );
  clearFinances(data);
  await ctx.save(data, extra, "reset");
  try {
    await cleanup(ctx);
    return Response.json({ ok: true, cleanupPending: false });
  } catch {
    return Response.json({ ok: true, cleanupPending: true });
  }
}
