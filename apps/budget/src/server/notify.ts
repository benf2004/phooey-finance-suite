import {
  budgetMailGeneration,
  budgetRecipient,
  formatBudgetMail,
  mailAddress,
} from "../../../../packages/shared/budget-mail";
import { z } from "zod";
import { type Env, accessList, registry } from "./access";
import type { JobContext } from "./jobs-common";
import {
  configuredSender,
  sendBudgetMail,
} from "../../../../packages/shared/budget-sender";
import { body, check } from "./helpers";
import {
  activityReminder,
  events,
  type ActivityRow,
} from "./notification-events";
import { weeklyDigest } from "./weekly-digest";
import {
  byReminderDate,
  reminders,
  tagReminderId,
  type Topic,
  type Reminder,
} from "../reminders";
import { addDays, dateInZone } from "../engine-calendar";
import type { Data } from "../model";

export function enabled(env: Env) {
  return !!(
    env.CONTROL &&
    mailAddress(env.BUDGET_ORIGIN, env.BUDGET_MAIL_ADDRESS) &&
    configuredSender(env)
  );
}
type Digest = ReturnType<typeof weeklyDigest>;
type Message = { subject: string } & (
  | { kind: "household"; role: "editor" | "viewer"; url: string }
  | {
      kind: "reminders";
      items: { title: string; detail: string }[];
      url: string;
    }
  | { kind: "digest"; digest: Digest }
);

export async function deliver(
  env: Env,
  to: string,
  message: Message,
  consent?: string,
) {
  if (!enabled(env)) return false;
  const recipient = await budgetRecipient(env.CONTROL!, to);
  if (
    recipient.blocked &&
    (message.kind === "household" || consent !== recipient.generation)
  )
    return false;
  const mail = formatBudgetMail({
    ...message,
    origin: env.BUDGET_ORIGIN!,
    address: mailAddress(env.BUDGET_ORIGIN, env.BUDGET_MAIL_ADDRESS)!,
    token: recipient.token,
  });
  return sendBudgetMail(env, to, message.subject, mail);
}

// Keep the stored list compatible with existing households. The API always
// separates the financial digest from the five reminder topics.
const weekly = "weeklyDigest";
const changes = z
  .strictObject({
    topics: z
      .array(z.enum(["bills", "tags", "prices", "invitations", "household"]))
      .max(5)
      .optional(),
    weeklyDigest: z.boolean().optional(),
    emailRevision: z.uuid().optional(),
  })
  .refine((v) => v.topics !== undefined || v.weeklyDigest !== undefined);

// A marker in the private household preference list records a new, explicit
// opt-in after a global unsubscribe. No household, member or topic information
// goes into the control plane. Older topic-only rows never override an opt-out.
const marker = "consent:";
function consentOf(topics: string[]) {
  return topics.find((t) => t.startsWith(marker))?.slice(marker.length);
}
async function selected(
  db: D1Database,
  person: string,
  revision: string | null,
) {
  const raw = await db
    .prepare("SELECT topics FROM budget_notifications WHERE person=?")
    .bind(person)
    .first<string>("topics");
  const stored: string[] = JSON.parse(raw ?? "[]");
  if (revision && consentOf(stored) !== revision) return [];
  return stored.filter((t) => !t.startsWith(marker)) as (
    Topic | typeof weekly
  )[];
}

export async function preferences(
  req: Request,
  env: Env,
  ctx: JobContext,
  email?: string,
) {
  const { db, actorId } = ctx;
  check(!env.CONTROL || email, 503, "Account email unavailable.");
  const revision = env.CONTROL
    ? await budgetMailGeneration(env.CONTROL, email!)
    : null;
  if (req.method === "POST") {
    const update = changes.parse(await body(req, 1024));
    check(
      (update.emailRevision ?? null) === revision,
      409,
      "Email settings changed. Reload before choosing email again.",
    );
    const list: (Topic | typeof weekly)[] = [...new Set(update.topics)];
    if (update.weeklyDigest) list.push(weekly);
    if (!enabled(env) && list.length) {
      const existing = await selected(db, actorId, revision);
      check(
        list.every((t) => existing.includes(t)),
        400,
        "The host has not configured email delivery.",
      );
    }
    const stamp = revision ? [marker + revision] : [];
    const values = JSON.stringify([...list, ...stamp]);
    await db.batch([
      // Discard old opt-ins before merging any new choices. An explicit
      // digest opt-in must never restore suppressed reminders, or vice versa.
      ...(revision
        ? [
            db
              .prepare(
                `DELETE FROM budget_notifications WHERE person=?
        AND NOT EXISTS (SELECT 1 FROM json_each(topics) WHERE value=?)`,
              )
              .bind(actorId, marker + revision),
          ]
        : []),
      // Start each newly enabled activity topic at the current event. A
      // change to another topic mustn't drop pending or retryable alerts.
      db
        .prepare(
          `INSERT OR IGNORE INTO budget_deliveries(person,event)
          SELECT ?,id FROM budget_events
          WHERE topic IN (SELECT value FROM json_each(?))
          AND topic NOT IN (SELECT value FROM budget_notifications,json_each(topics) WHERE person=?)`,
        )
        .bind(actorId, values, actorId),
      // Merge the omitted fields atomically. A topics-only update (including
      // from a previous client) cannot change the separate digest consent.
      db
        .prepare(
          `INSERT INTO budget_notifications(person,topics) VALUES(?,?)
          ON CONFLICT(person) DO UPDATE SET topics=(
            SELECT json_group_array(value) FROM (
              SELECT value FROM json_each(excluded.topics)
              UNION ALL
              SELECT value FROM json_each(budget_notifications.topics)
              WHERE value NOT LIKE 'consent:%' AND CASE WHEN value='weeklyDigest' THEN ? ELSE ? END
            )
          )`,
        )
        .bind(
          actorId,
          values,
          Number(update.weeklyDigest === undefined),
          Number(update.topics === undefined),
        ),
      db
        .prepare("DELETE FROM budget_notifications WHERE person=? AND topics=?")
        .bind(actorId, JSON.stringify(stamp)),
    ]);
  } else check(req.method === "GET", 405, "Unsupported request.");
  const list = await selected(db, actorId, revision);
  return Response.json({
    available: enabled(env),
    emailRevision: revision ?? undefined,
    topics: list.filter((t) => t !== weekly),
    weeklyDigest: list.includes(weekly),
    events: await events(db),
  });
}

type Subscription = { person: string; topics: string; enabled_at: number };

async function sendPending(
  env: Env,
  ctx: JobContext,
  user: Subscription,
  ids: string[],
  render: (claimed: ReadonlySet<string>) => Message,
) {
  if (!ids.length) return;
  const { db, householdId } = ctx;
  const { person } = user;
  // Resolve the verified recipient and recheck the live household and
  // subscription for *each* send, including after a slow reminder request.
  const addr = await registry(env)
    .prepare(
      `SELECT email FROM hosted_accounts WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM suite_budget_logins WHERE personal=? AND state!='active')`,
    )
    .bind(person, person)
    .first<string>("email");
  if (!addr || !(await accessList(env, person, householdId)).length) {
    // Also retire orphaned subscriptions after out-of-band membership changes.
    await db
      .prepare(
        "DELETE FROM budget_notifications WHERE person=? AND topics=? AND enabled_at=?",
      )
      .bind(person, user.topics, user.enabled_at)
      .run();
    return;
  }
  const active = await db
    .prepare(
      "SELECT 1 FROM budget_notifications WHERE person=? AND topics=? AND enabled_at=?",
    )
    .bind(person, user.topics, user.enabled_at)
    .first();
  if (!active) return;

  // Cloudflare has no provider idempotency key. Claim only undelivered
  // events atomically before sending. Negative timestamps are temporary
  // leases, reclaimed after ten minutes if a Worker is interrupted.
  const lease = -Date.now();
  const pending = await db
    .prepare(
      `INSERT OR IGNORE INTO budget_deliveries(person,event,sent)
       SELECT ?,value,? FROM json_each(?) RETURNING event`,
    )
    .bind(person, lease, JSON.stringify(ids))
    .all<{ event: string }>();
  if (!pending.results.length) return;
  const claimed = pending.results.map((row) => row.event);
  const where =
    " WHERE person=? AND sent=? AND event IN (SELECT value FROM json_each(?))";
  let accepted = false;
  try {
    accepted = await deliver(
      env,
      addr,
      render(new Set(claimed)),
      consentOf(JSON.parse(user.topics)),
    );
  } finally {
    await db
      .prepare(
        (accepted
          ? "UPDATE budget_deliveries SET sent=unixepoch()"
          : "DELETE FROM budget_deliveries") + where,
      )
      .bind(person, lease, JSON.stringify(claimed))
      .run();
  }
}

function digestDue(today: string, zone: string, now: Date) {
  // The queue checks roughly hourly. Allow a delayed job or retry through
  // the rest of Monday, using the household calendar even across DST.
  return (
    new Date(today + "T00:00:00Z").getUTCDay() === 1 &&
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        hour: "2-digit",
      }).format(now),
    ) >= 8
  );
}

const mailDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export async function dispatch(
  env: Env,
  ctx: JobContext,
  data: Data,
  now = new Date(),
) {
  const { db, householdId } = ctx;
  await db.batch([
    db.prepare("DELETE FROM budget_events WHERE created<=unixepoch()-604800"),
    db
      .prepare("DELETE FROM budget_deliveries WHERE sent<0 AND sent>?")
      .bind(600_000 - Date.now()),
    // A tag can stay due longer than a year. Retain its current delivery
    // marker until the date is changed or cleared.
    db
      .prepare(
        `DELETE FROM budget_deliveries WHERE sent>=0 AND sent<unixepoch()-31536000
       AND event NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(
        JSON.stringify(
          (data.tags ?? []).filter((t) => t.reminder).map(tagReminderId),
        ),
      ),
  ]);
  if (!enabled(env)) return;
  const users = await db
    .prepare("SELECT person,topics,enabled_at FROM budget_notifications")
    .all<Subscription>();
  if (!users.results.length) return;
  const zone = data.settings.timeZone;
  const today = dateInZone(zone, now);
  const monday = digestDue(today, zone, now);
  const household = "?household=" + encodeURIComponent(householdId);
  const settings = env.BUDGET_ORIGIN + "/#notifications" + household;
  let list: Reminder[] | undefined;
  let digest: Digest | undefined;
  for (const user of users.results) {
    const wanted: string[] = JSON.parse(user.topics);
    if (wanted.some((t) => t !== weekly && !t.startsWith(marker))) {
      try {
        list ??= reminders(data, today);
        const selected = list.filter((r) => wanted.includes(r.topic));
        if (wanted.includes("household") || wanted.includes("invitations")) {
          // Email includes pending events beyond the 30-row in-app feed.
          const activity = await db
            .prepare(
              `SELECT id,topic,created FROM budget_events WHERE created>=?
               AND topic IN (SELECT value FROM json_each(?))
               ORDER BY created DESC,rowid DESC`,
            )
            .bind(user.enabled_at, user.topics)
            .all<ActivityRow>();
          for (const row of activity.results)
            selected.push(activityReminder(row, zone));
        }
        await sendPending(
          env,
          ctx,
          user,
          selected.map((r) => r.id),
          (claimed) => ({
            subject: "phooey! budget reminders",
            kind: "reminders",
            items: selected
              .filter((r) => claimed.has(r.id))
              .sort((a, b) => byReminderDate(a, b, today))
              .map(({ title, date, topic }) => ({
                title: title.replace(/[\r\n]+/g, " "),
                detail:
                  (topic === "bills" ? "Payment due " : "") +
                  mailDate.format(new Date(date)),
              })),
            url: settings,
          }),
        );
      } catch {
        console.error("budget.reminders.failed");
      }
    }
    if (monday && wanted.includes(weekly)) {
      try {
        await sendPending(env, ctx, user, ["weekly:" + today], () => {
          digest ??= weeklyDigest(data, today, {
            plan: env.BUDGET_ORIGIN + "/#plan" + household,
            budget:
              env.BUDGET_ORIGIN +
              "/#reports" +
              household +
              "&week=" +
              addDays(today, -7),
            settings,
          });
          return { kind: "digest", subject: digest.subject, digest };
        });
      } catch {
        console.error("budget.digest.failed");
      }
    }
  }
}
