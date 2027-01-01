import { dateInZone } from "../engine-calendar";
import { reminder, topics } from "../reminders";
import { type Env, getDatabase, registry } from "./access";
import { verify } from "./storage";

const activity = {
  invited: ["invitations", "Household invitation created"],
  revoked: ["invitations", "Household invitation canceled"],
  declined: ["invitations", "Household invitation declined"],
  joined: ["household", "A member joined the household"],
  left: ["household", "A member left the household"],
  removed: ["household", "A member was removed"],
  role: ["household", "A member’s role changed"],
} as const;
type Action = keyof typeof activity;

export async function note(db: D1Database, action: Action) {
  // Record only the kind of change. Keep names, addresses and tokens out
  // of the household feed, including when an invitation isn't accepted.
  await db
    .prepare("INSERT INTO budget_events(id,topic) VALUES(?,?)")
    .bind(action + ":" + crypto.randomUUID(), activity[action][0])
    .run()
    .catch(() => console.error("budget.activity.failed"));
}

// Accept and decline happen outside an open household. The authoritative
// invitation operation supplies the id. Never trust an id from the caller.
export async function invitationActivity(
  env: Env,
  household: string,
  action: "joined" | "declined",
) {
  try {
    const h = await registry(env)
      .prepare(
        "SELECT id,binding FROM budget_households WHERE id=? AND state='active'",
      )
      .bind(household)
      .first<{ id: string; binding: string }>();
    if (!h) return;
    const db = await getDatabase(env, h);
    await verify(db, household);
    await note(db, action);
  } catch {
    // A feed outage mustn't strand a new member after consuming their link.
    console.error("budget.activity.failed");
  }
}

export async function events(db: D1Database) {
  const list = await db
    .prepare(
      `SELECT id,topic,created,
        (SELECT json_extract(body,'$.timeZone') FROM budget_settings WHERE singleton=1) zone
       FROM budget_events WHERE created>unixepoch()-604800
       ORDER BY created DESC,rowid DESC LIMIT 30`,
    )
    .all<ActivityRow & { zone: string | null }>();
  return list.results.map((e) => activityReminder(e, e.zone || "UTC"));
}

export type ActivityRow = {
  id: string;
  topic: "household" | "invitations";
  created: number;
};

export function activityReminder(e: ActivityRow, zone: string) {
  const action = e.id.split(":")[0] as Action;
  // Before action prefixes, only creation wrote an invitation event.
  const legacyInvite = e.topic === "invitations" && !e.id.includes(":");
  const label = legacyInvite
    ? activity.invited[1]
    : (activity[action]?.[1] ?? topics[e.topic]);
  return reminder(
    e.id,
    e.topic,
    label,
    dateInZone(zone, new Date(e.created * 1000)),
  );
}
