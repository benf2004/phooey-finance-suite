import { z } from "zod";
import { type Actor, type Env, accessList } from "./access";
import { body, check } from "./helpers";
import {
  pushEnabled,
  sendPush,
  type Destination,
  type PushTopic,
} from "./apns";
import { dateInZone } from "../engine-calendar";
import { reminders } from "../reminders";
import type { JobContext } from "./jobs-common";
import type { Data } from "../model";

const environment = z.enum(["development", "production"]);
const registration = z.strictObject({
  token: z.string().regex(/^(?:[a-f0-9]{2}){16,200}$/),
  environment,
  zone: z
    .string()
    .max(100)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
});
const minute = z.int().min(0).max(1439);
const preferences = z.strictObject({
  topics: z
    .array(
      z.enum([
        "transactions",
        "budget",
        "bills",
        "tags",
        "prices",
        "invitations",
        "household",
      ]),
    )
    .max(7),
  quiet: z
    .strictObject({ start: minute, end: minute })
    .refine((v) => v.start !== v.end)
    .optional(),
  registration: registration.optional(),
});
type Subscription = {
  device: string;
  person: string;
  route: string;
  topics: string;
  quiet_start: number | null;
  quiet_end: number | null;
  version: string;
};
function native(env: Env, actor: Actor) {
  check(env.CONTROL && actor.device, 403, "Sign in on an iPhone or iPad.");
  return actor.device;
}
async function saveToken(
  env: Env,
  device: string,
  value: z.infer<typeof registration>,
  refresh: boolean,
) {
  check(
    pushEnabled(env, value.environment),
    503,
    "Push notifications are unavailable.",
  );
  const db = env.CONTROL!;
  // A token belongs to only one login. A rotation callback must never
  // resurrect a revoked registration or implicitly subscribe a household.
  const active = refresh
    ? " AND EXISTS(SELECT 1 FROM budget_push_tokens WHERE device=?1)"
    : "";
  // The first UUID identifies the consent lifetime. Refreshing a token
  // rotates the suffix for in-flight APNs responses. Deleting the registration
  // ends that lifetime across all shards, even before their next maintenance.
  const [, saved] = await db.batch<{ grant_id: string }>([
    db
      .prepare(
        "DELETE FROM budget_push_tokens WHERE device<>?1 AND token=?2 AND environment=?3" +
          active,
      )
      .bind(device, value.token, value.environment),
    db
      .prepare(
        `INSERT INTO budget_push_tokens(device,token,environment,zone,version)
      SELECT digest,?2,?3,?4,?5 FROM sessions WHERE digest=?1 AND audience=?6 AND expires>unixepoch()${active}
      ON CONFLICT(device) DO UPDATE SET token=excluded.token,environment=excluded.environment,zone=excluded.zone,
      version=substr(budget_push_tokens.version,1,36)||':'||excluded.version
      RETURNING substr(version,1,36) AS grant_id`,
      )
      .bind(
        device,
        value.token,
        value.environment,
        value.zone,
        crypto.randomUUID(),
        env.BUDGET_ORIGIN!,
      ),
  ]);
  return saved.results[0]?.grant_id;
}
export async function refreshPush(req: Request, env: Env, actor: Actor) {
  const device = native(env, actor);
  if (req.method === "DELETE")
    await env
      .CONTROL!.prepare("DELETE FROM budget_push_tokens WHERE device=?")
      .bind(device)
      .run();
  else {
    check(req.method === "POST", 405, "Unsupported request.");
    await saveToken(
      env,
      device,
      registration.parse(await body(req, 1024)),
      true,
    );
  }
  return Response.json({ ok: true });
}

export async function pushPreferences(
  req: Request,
  env: Env,
  actor: Actor,
  { db }: JobContext,
) {
  const device = native(env, actor);
  if (req.method === "POST") {
    const change = preferences.parse(await body(req, 2048));
    const topics = JSON.stringify([...new Set(change.topics)]);
    if (!change.topics.length) {
      await db
        .prepare("DELETE FROM budget_push WHERE device=?")
        .bind(device)
        .run();
    } else {
      check(change.registration, 400, "Register this device first.");
      const grant = await saveToken(env, device, change.registration, false);
      check(grant, 401, "Sign in on this device again.");
      const version = grant + ":" + crypto.randomUUID();
      await db.batch([
        // A fresh registration must also discard any pending deliveries and
        // old routes left on this shard by a revoked registration.
        db
          .prepare(
            "DELETE FROM budget_push WHERE device=? AND substr(version,1,36)<>?",
          )
          .bind(device, grant),
        db
          .prepare(
            `INSERT OR IGNORE INTO budget_push(device,person,route,topics,version)
          VALUES(?,?,?,'[]',?)`,
          )
          .bind(device, actor.id, crypto.randomUUID(), version),
        db
          .prepare(
            "DELETE FROM budget_push_events WHERE device=? AND topic NOT IN (SELECT value FROM json_each(?))",
          )
          .bind(device, topics),
        // Only suppress historical events for a newly enabled topic. Editing
        // quiet hours must not swallow an activity event pending dispatch.
        db
          .prepare(
            `INSERT OR IGNORE INTO budget_push_events(device,event,topic,sent)
          SELECT ?,id,topic,unixepoch() FROM budget_events WHERE topic IN (SELECT value FROM json_each(?))
          AND topic NOT IN (SELECT value FROM budget_push,json_each(topics) WHERE device=?)`,
          )
          .bind(device, topics, device),
        db
          .prepare(
            `UPDATE budget_push SET topics=?,quiet_start=?,quiet_end=?,version=? WHERE device=? AND person=?`,
          )
          .bind(
            topics,
            change.quiet?.start ?? null,
            change.quiet?.end ?? null,
            version,
            device,
            actor.id,
          ),
      ]);
    }
  } else check(req.method === "GET", 405, "Unsupported request.");
  const stored = await db
    .prepare("SELECT * FROM budget_push WHERE device=? AND person=?")
    .bind(device, actor.id)
    .first<Subscription>();
  const target = await env
    .CONTROL!.prepare(
      "SELECT token IS NOT NULL AS active,substr(version,1,36) AS grant_id FROM budget_push_tokens WHERE device=?",
    )
    .bind(device)
    .first<{ active: number; grant_id: string }>();
  const row =
    target && stored?.version.startsWith(target.grant_id + ":") ? stored : null;
  return Response.json({
    production: pushEnabled(env, "production"),
    development: pushEnabled(env, "development"),
    registered: !!target?.active,
    topics: row ? JSON.parse(row.topics) : [],
    route: row?.route,
    quiet:
      row && row.quiet_start !== null
        ? { start: row.quiet_start, end: row.quiet_end }
        : undefined,
  });
}

export function quietHours(
  zone: string,
  start: number | null,
  end: number | null,
  at: Date,
) {
  if (start === null || end === null) return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const current =
    Number(parts.find((p) => p.type === "hour")!.value) * 60 +
    Number(parts.find((p) => p.type === "minute")!.value);
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

// The transaction and budget events are inserted in the ledger's guarded
// commit. Queue failure is recoverable via the next maintenance pass.
export function ledgerPush(env: Env, householdId: string, source?: string) {
  if (!pushEnabled(env)) return;
  return {
    source: source ?? "",
    enqueue: async () => {
      await env.JOBS.send({ kind: "push", householdId }, { delaySeconds: 5 });
    },
  };
}

async function destination(env: Env, user: Subscription, household: string) {
  if (!(await accessList(env, user.person, household)).length) return null;
  return env
    .CONTROL!.prepare(
      `SELECT t.token,t.environment,t.zone,t.version FROM budget_push_tokens t
    JOIN sessions s ON s.digest=t.device JOIN hosted_accounts a ON a.id=s.customer
    WHERE t.device=? AND s.customer=? AND s.audience=? AND s.expires>unixepoch()
    AND substr(t.version,1,36)=?
    AND NOT EXISTS (SELECT 1 FROM suite_budget_logins WHERE personal=s.customer AND state!='active')`,
    )
    .bind(
      user.device,
      user.person,
      env.BUDGET_ORIGIN!,
      user.version.split(":")[0],
    )
    .first<Omit<Destination, "token"> & { token: string | null }>();
}

async function deliverTopic(
  env: Env,
  ctx: JobContext,
  user: Subscription,
  topic: PushTopic,
  at: Date,
) {
  const { db, householdId } = ctx;
  const lease = crypto.randomUUID();
  const where = " WHERE device=? AND topic=? AND lease=? AND sent IS NULL";
  const claimed = await db
    .prepare(
      `UPDATE budget_push_events SET lease=?,retry=unixepoch()+600
    WHERE device=? AND topic=? AND sent IS NULL AND retry<=unixepoch()
    AND EXISTS(SELECT 1 FROM budget_push WHERE device=? AND version=?)`,
    )
    .bind(lease, user.device, topic, user.device, user.version)
    .run();
  if (!claimed.meta.changes) return;
  const target = await destination(env, user, householdId);
  if (
    !target?.token ||
    quietHours(target.zone, user.quiet_start, user.quiet_end, at)
  )
    return;
  if (
    !(await db
      .prepare(
        `SELECT 1 FROM budget_push_events${where}
    AND EXISTS(SELECT 1 FROM budget_push WHERE device=? AND version=?)`,
      )
      .bind(user.device, topic, lease, user.device, user.version)
      .first())
  )
    return;
  const status = await sendPush(
    env,
    { ...target, token: target.token },
    user.route,
    topic,
  );
  if (status === "invalid") {
    await env
      .CONTROL!.prepare(
        "UPDATE budget_push_tokens SET token=NULL WHERE device=? AND version=?",
      )
      .bind(user.device, target.version)
      .run();
  } else if (status === "accepted") {
    await db
      .prepare(
        "UPDATE budget_push_events SET sent=unixepoch(),lease=NULL" + where,
      )
      .bind(user.device, topic, lease)
      .run();
  }
}

export async function dispatchPush(
  env: Env,
  ctx: JobContext,
  data?: Data,
  at = new Date(),
) {
  if (!pushEnabled(env)) return;
  const { db } = ctx;
  if (data) {
    if (!(await db.prepare("SELECT 1 FROM budget_push LIMIT 1").first()))
      return;
    const current = reminders(data, dateInZone(data.settings.timeZone, at)).map(
      ({ id, topic }) => ({ id, topic }),
    );
    const json = JSON.stringify(current);
    // Retain a due reminder's marker until the condition clears. Never send
    // a delayed reminder for a bill that's already paid or a tag that's gone.
    await db.batch([
      db
        .prepare(
          `DELETE FROM budget_push_events WHERE CASE WHEN topic IN ('bills','tags','prices')
        THEN event NOT IN (SELECT value->>'id' FROM json_each(?)) ELSE created<=unixepoch()-604800 END`,
        )
        .bind(json),
      db
        .prepare(
          `INSERT OR IGNORE INTO budget_push_events(device,event,topic)
        SELECT p.device,r.value->>'id',r.value->>'topic' FROM budget_push p,json_each(?) r
        WHERE r.value->>'topic' IN (SELECT value FROM json_each(p.topics))`,
        )
        .bind(json),
      db.prepare(`INSERT OR IGNORE INTO budget_push_events(device,event,topic)
        SELECT p.device,e.id,e.topic FROM budget_push p JOIN budget_events e ON e.created>unixepoch()-604800
        WHERE e.topic IN (SELECT value FROM json_each(p.topics))`),
    ]);
  }
  const users = await db
    .prepare(
      `SELECT * FROM budget_push p WHERE ? OR EXISTS(
    SELECT 1 FROM budget_push_events e WHERE e.device=p.device AND e.sent IS NULL AND e.retry<=unixepoch())`,
    )
    .bind(Number(!!data))
    .all<Subscription>();
  for (const user of users.results) {
    try {
      const target = await destination(env, user, ctx.householdId);
      if (!target) {
        await db
          .prepare("DELETE FROM budget_push WHERE device=? AND version=?")
          .bind(user.device, user.version)
          .run();
        continue;
      }
      if (
        !target.token ||
        quietHours(target.zone, user.quiet_start, user.quiet_end, at)
      )
        continue;
      const pending = await db
        .prepare(
          `SELECT DISTINCT topic FROM budget_push_events
        WHERE device=? AND sent IS NULL AND retry<=unixepoch() AND (? OR topic IN ('transactions','budget'))`,
        )
        .bind(user.device, Number(!!data))
        .all<{ topic: PushTopic }>();
      for (const { topic } of pending.results) {
        try {
          await deliverTopic(env, ctx, user, topic, at);
        } catch {
          console.error("budget.push.failed");
        }
      }
    } catch {
      console.error("budget.push.device.failed");
    }
  }
}
