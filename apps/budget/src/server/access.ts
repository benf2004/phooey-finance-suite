import type { BudgetSender } from "../../../../packages/shared/budget-sender";
import type { MerchantBindings } from "../../../../packages/merchant-icons/catalog";
import { revokeBrowserSession } from "../../../../packages/shared/web-sessions";
import {openCell,type ShardBindings} from "../../../../packages/shards/storage";
import { z } from "zod";
import type { Member, Role, Session } from "../model";
import { body, check, hash, now, token } from "./helpers";
import { verify } from "./storage";
export type Maintenance = {
  kind: "maintenance";
  householdId: string;
  token: string;
};
export type Message =
  | Maintenance
  | { kind: "push"; householdId: string }
  | { kind: "merchants"; householdId: string }
  | { householdId: string; jobId: string };
export interface Env extends ShardBindings, MerchantBindings, BudgetSender {
  MERCHANT_COLLECTOR?: "budget";
  LOGO_DEV_PUBLISHABLE_KEY?: string;
  DB?: D1Database;
  CONTROL?: D1Database;
  FILES: R2Bucket;
  JOBS: Queue<Message>;
  ASSETS: Fetcher;
  BUDGET_SECRET: string;
  ADMIN_KEY?: string;
  BUDGET_APNS_TEAM_ID?: string;
  BUDGET_APNS_KEY_ID?: string;
  BUDGET_APNS_PRIVATE_KEY?: string;
  BUDGET_APNS_SANDBOX_KEY_ID?: string;
  BUDGET_APNS_SANDBOX_PRIVATE_KEY?: string;
  BUDGET_MAIL_ADDRESS?: string;
  BUDGET_ORIGIN?: string;
  BUDGET_PROMO_ORIGIN?: string;
  BUDGET_PAUSE_AUTOFUNDING?: string;
  PORTAL?: string;
  FINANCE_ORIGIN?: string;
  [binding: `BUDGET_DB_${string}`]: D1Database | undefined;
}
export type Actor = { device?: string; id: string; name: string; email?: string };
export type Access = {
  id: string;
  binding: string;
  owner: string;
  label: string;
  role: Role;
};
export const registry = (env: Env) => env.CONTROL ?? env.DB!;
export const hosted = (env: Env) => !!env.CONTROL;
export async function getDatabase(env: Env, access: Pick<Access, "id" | "binding">, probe=false) {
  if (hosted(env) && env.SHARDED==="true") {
    check(access.binding==="BUDGET_DB_"+access.id.replaceAll("-","_"),503,"Unexpected household binding.");
    return (await openCell(env, env.CONTROL!, "budget", access.id,probe)).db;
  }
  const db = hosted(env)
    ? env[`BUDGET_DB_${access.id.replaceAll("-", "_")}`]
    : env.DB;
  check(
    db &&
      access.binding ===
        (hosted(env) ? "BUDGET_DB_" + access.id.replaceAll("-", "_") : "DB"),
    503,
    "Household storage is not configured.",
  );
  return db;
}
export async function initLocal(env: Env) {
  const db = env.DB!;
  check(
    db &&
      env.ADMIN_KEY &&
      env.ADMIN_KEY.length >= 32 &&
      env.BUDGET_SECRET?.length >= 32 &&
      env.ADMIN_KEY !== env.BUDGET_SECRET,
    503,
    "Configure independent ADMIN_KEY and BUDGET_SECRET values of at least 32 characters.",
  );
  const existing = await db
    .prepare("SELECT household FROM budget_identity WHERE singleton=1")
    .first<{ household: string }>();
  if (!existing)
    await db.batch([
      db.prepare(
        "INSERT OR IGNORE INTO budget_identity(singleton,household) VALUES(1,'local')",
      ),
      db.prepare(
        "INSERT OR IGNORE INTO budget_households(id,owner,binding,state) VALUES('local','owner','DB','active')",
      ),
    ]);
  await verify(db, "local");
}
const readCookie = (req: Request, name: string) =>
  req.headers
    .get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + "="))
    ?.slice(name.length + 1);
const localCookie = (req: Request) =>
  new URL(req.url).protocol === "https:" ? "__Host-budget" : "local_budget";
function cookie(req: Request, value: string) {
  return (
    localCookie(req) +
    "=" +
    value +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
    (value ? 86400 : 0) +
    (new URL(req.url).protocol === "https:" ? "; Secure" : "")
  );
}
async function issue(req: Request, env: Env, id: string) {
  const raw = token();
  await env
    .DB!.prepare("INSERT INTO budget_sessions VALUES(?,?,?,?)")
    .bind(await hash(raw), id, now() + 86400, await hash(env.ADMIN_KEY!))
    .run();
  return { "Set-Cookie": cookie(req, raw) };
}
export async function login(req: Request, env: Env) {
  check(!hosted(env), 404, "Use suite sign-in.");
  await initLocal(env);
  const db = env.DB!;
  const bucket = await hash(
    (req.headers.get("CF-Connecting-IP") || "local") +
      ":" +
      Math.floor(now() / 300),
  );
  const attempts = await db
    .prepare(
      "INSERT INTO budget_attempts VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts",
    )
    .bind(bucket, now() + 300)
    .first<number>("attempts");
  check(
    attempts && attempts <= 20,
    429,
    "Wait a few minutes before trying again.",
  );
  const input = await body(req, 1024);
  const digest = await hash(z.string().min(1).max(512).parse(input.key));
  const owner = await hash(env.ADMIN_KEY!);
  const member = await db
    .prepare(
      "SELECT person AS id,name FROM budget_members WHERE credential=? AND household='local'",
    )
    .bind(digest)
    .first<Actor>();
  const actor = digest === owner ? { id: "owner", name: "Owner" } : member;
  check(actor, 401, "Sign-in failed. Check your key and try again.");
  return Response.json(await session(env, actor), {
    headers: await issue(req, env, actor.id),
  });
}
export async function identity(req: Request, env: Env): Promise<Actor | null> {
  if (hosted(env)) {
    const raw = readCookie(req, "__Host-phooey_session");
    if (!raw) return null;
    return env
      .CONTROL!.prepare(
        `SELECT c.id,coalesce(c.display_name,c.email) name,c.email,
           CASE WHEN s.digest LIKE 'budget-ios:%' THEN s.digest END device
         FROM sessions s JOIN hosted_accounts c ON c.id=s.customer
         WHERE s.digest IN (?1, (SELECT device FROM budget_mobile_access WHERE digest=?1 AND expires>?3))
           AND s.audience=?2 AND s.expires>?3`,
      )
      .bind(await hash(raw), env.BUDGET_ORIGIN!, now())
      .first<Actor>();
  }
  const raw = readCookie(req, localCookie(req));
  if (!raw) return null;
  await initLocal(env);
  return env
    .DB!.prepare(
      `SELECT s.person id,CASE WHEN s.person='owner' THEN 'Owner' ELSE m.name END name FROM budget_sessions s LEFT JOIN budget_members m ON m.person=s.person AND m.household='local' WHERE digest=? AND expires>? AND fingerprint=? AND (s.person='owner' OR m.person IS NOT NULL)`,
    )
    .bind(await hash(raw), now(), await hash(env.ADMIN_KEY!))
    .first<Actor>();
}
export async function logout(req: Request, env: Env) {
  if (hosted(env)) {
    const digest = await hash(readCookie(req, "__Host-phooey_session") || "");
    await env.CONTROL!.batch([
      revokeBrowserSession(env.CONTROL!, digest, env.BUDGET_ORIGIN!),
      env.CONTROL!.prepare(
        `DELETE FROM sessions WHERE audience=?2 AND
         digest=(SELECT device FROM budget_mobile_access WHERE digest=?1)`,
      ).bind(digest, env.BUDGET_ORIGIN!),
    ]);
    return Response.json(
      { ok: true },
      {
        headers: {
          "Set-Cookie":
            "__Host-phooey_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
        },
      },
    );
  }
  await env
    .DB!.prepare("DELETE FROM budget_sessions WHERE digest=?")
    .bind(await hash(readCookie(req, localCookie(req)) || ""))
    .run();
  return Response.json(
    { ok: true },
    { headers: { "Set-Cookie": cookie(req, "") } },
  );
}
export async function accessList(env: Env, person: string, id?: string) {
  // Keep a direct primary-key lookup for every queue delivery. A nullable
  // OR here makes SQLite scan all active households for each single job.
  const household = id === undefined ? "" : "AND h.id=?";
  const allowed = hosted(env)
    ? "AND EXISTS(SELECT 1 FROM budget_entitlements e WHERE e.household=h.id AND e.principal=h.owner AND (e.paid_until>unixepoch() OR e.complimentary OR e.is_admin))"
    : "";
  return (
    await registry(env)
      .prepare(
        `SELECT h.id,h.owner,h.binding,h.label,CASE WHEN h.owner=? THEN 'owner' ELSE m.role END AS role
 FROM budget_households h LEFT JOIN budget_members m ON h.id=m.household AND m.person=?
 WHERE h.state='active' AND (h.owner=? OR m.person IS NOT NULL) ${household} ${allowed}`,
      )
      .bind(person, person, person, ...(id === undefined ? [] : [id]))
      .all<Access>()
  ).results;
}
export async function session(env: Env, actor: Actor): Promise<Session> {
  let ownUnavailable = false;
  const finance = hosted(env) && await registry(env)
    .prepare("SELECT 1 FROM hosted_accounts WHERE id=? AND (finance_until>unixepoch() OR complimentary OR is_admin)")
    .bind(actor.id).first();
  const budgetOnly = hosted(env) && !!(await registry(env)
    .prepare("SELECT 1 FROM suite_budget_logins WHERE personal=?")
    .bind(actor.id).first());
  if (hosted(env)) {
    // Slots are assigned by the portal. Guests never reserve a business workspace.
    const slot = await registry(env)
      .prepare(
        `SELECT e.household id,h.binding,h.state,h.owner FROM budget_entitlements e LEFT JOIN budget_households h ON h.id=e.household
 WHERE e.principal=? AND (e.paid_until>unixepoch() OR e.complimentary OR e.is_admin)`,
      )
      .bind(actor.id)
      .first<Access & { state: string | null }>();
    if (
      slot &&
      (!slot.state || (slot.state === "active" && actor.id !== slot.owner))
    )
      ownUnavailable = true;
    if (slot?.state === "ready" && !slot.owner) {
      try {
        await verify(await getDatabase(env, slot), slot.id);
        await registry(env)
          .prepare(
            "UPDATE budget_households SET state='active',owner=? WHERE id=? AND owner IS NULL AND state='ready' AND EXISTS(SELECT 1 FROM budget_entitlements e WHERE e.principal=? AND e.household=? AND (e.paid_until>unixepoch() OR e.complimentary OR e.is_admin))",
          )
          .bind(actor.id, slot.id, actor.id, slot.id)
          .run();
      } catch {
        ownUnavailable = true;
        console.error("budget.activation.failed");
      }
    }
  }
  return {
    ownUnavailable,
    userId: actor.id,
    name: actor.name.trim() ? actor.name : (actor.email ?? actor.name),
    hosted: hosted(env),
    portal: env.PORTAL,
    budgetOnly,
    accountUrl: env.PORTAL ? env.PORTAL + (budgetOnly ? "/cloud/signup/budget-email" : "/cloud/account?plan=budget") : undefined,
    financeUrl: finance && !budgetOnly ? env.FINANCE_ORIGIN || env.PORTAL : undefined,
    households: (await accessList(env, actor.id)).map((h) => ({
      id: h.id,
      name: h.label,
      role: h.role,
    })),
  };
}
const role = z.enum(["editor", "viewer"]);

async function reserveInvitationEmail(
  db: D1Database,
  owner: string,
  recipient: string,
) {
  // Charge both hourly limits in one write. A full inbox must not consume
  // another owner's allowance, even when requests arrive concurrently.
  const time = now();
  const result = await db
    .prepare(
      `WITH limits(key) AS (VALUES (?), (?))
       INSERT INTO rate_limits(key, count, expires_at)
       SELECT key, 1, ? FROM limits
       WHERE NOT EXISTS (
         SELECT 1 FROM rate_limits
         WHERE key IN (SELECT key FROM limits) AND expires_at > ? AND count >= 5
       )
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
         expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END`,
    )
    .bind(
      "budget-household-owner:" + owner,
      "budget-household-inbox:" + (await hash(recipient)),
      time + 3600,
      time,
      time,
      time,
    )
    .run();
  check(
    result.meta.changes === 2,
    429,
    "Invitation email limit reached. Try again in an hour or turn off email to create a link.",
  );
}

export async function invite(env: Env, req: Request, h: Access, base: string) {
  const input = await body(req, 2048);
  const recipient = hosted(env)
    ? z.email().max(254).parse(input.email).toLowerCase()
    : "";
  check(
    !recipient.endsWith(".con"),
    400,
    "Check the email address. Did you mean .com instead of .con?",
  );
  const invitedRole = role.parse(input.role);
  const db = registry(env);
  const mail =
    recipient && input.send === true ? await import("./notify") : undefined;
  // Refuse a throttled send before replacing the recipient's active link.
  if (mail?.enabled(env)) await reserveInvitationEmail(db, h.owner, recipient);
  const raw = token();
  const insert = db
    .prepare(
      `INSERT INTO budget_invites
 SELECT ?,id,?,?,? FROM budget_households WHERE id=? AND owner=? AND state='active'`,
    )
    .bind(
      await hash(raw),
      recipient,
      invitedRole,
      now() + 86400,
      h.id,
      h.owner,
    );
  // Each hosted recipient gets one live link. Self-hosted links have no email,
  // so owners can generate a separate invitation for each person.
  const result = await db.batch([
    db
      .prepare(
        "DELETE FROM budget_invites WHERE household=? AND recipient=? AND recipient<>''",
      )
      .bind(h.id, recipient),
    insert,
  ]);
  check(result[1].meta.changes === 1, 409, "Household unavailable.");
  const url = base + "#invite=" + raw;
  let delivery = "link";
  if (mail) {
    const sent = await mail
      .deliver(env, recipient, {
        kind: "household",
        subject: "An invitation to phooey! budget",
        url,
        role: invitedRole,
      })
      .catch(() => false);
    delivery = sent ? "sent" : "failed";
  }
  return Response.json({ url, delivery });
}
export async function invitations(env: Env, h: Access) {
  const open = await registry(env)
    .prepare(
      "SELECT digest AS id, recipient,role,expires FROM budget_invites WHERE household=? AND expires>? ORDER BY expires",
    )
    .bind(h.id, now())
    .all();
  return Response.json(open.results);
}
export async function cancelInvite(env: Env, h: Access, id: string) {
  const revoked = await registry(env)
    .prepare("DELETE FROM budget_invites WHERE household=? AND digest=?")
    .bind(h.id, id)
    .run();
  check(revoked.meta.changes, 404, "Invitation unavailable.");
  return Response.json({ ok: true });
}
export async function accept(env: Env, req: Request, actor: Actor | null) {
  if (hosted(env))
    check(actor?.email, 401, "Sign in with the invited account.");
  else await initLocal(env);
  const input = await body(req, 2048),
    digest = await hash(z.string().length(64).parse(input.token));
  const db = registry(env);
  const id = hosted(env) ? actor!.id : crypto.randomUUID();
  const name = hosted(env)
    ? actor!.name
    : z.string().trim().min(1).max(80).parse(input.name);
  const key = hosted(env) ? undefined : token();
  const entitled = hosted(env)
    ? "AND EXISTS(SELECT 1 FROM budget_entitlements e WHERE e.household=h.id AND e.principal=h.owner AND (e.paid_until>unixepoch() OR e.complimentary OR e.is_admin))"
    : "";
  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO budget_members(household,person,name,role,credential)
 SELECT i.household,?,?,i.role,? FROM budget_invites i JOIN budget_households h ON h.id=i.household
 WHERE i.digest=? AND i.expires>? AND i.recipient=? AND h.state='active' AND h.owner!=? ${entitled} RETURNING household`,
      )
      .bind(
        id,
        name,
        key ? await hash(key) : null,
        digest,
        now(),
        hosted(env) ? actor!.email!.toLowerCase() : "",
        id,
      ),
    db
      .prepare(
        "DELETE FROM budget_invites WHERE digest=? AND recipient=? AND EXISTS(SELECT 1 FROM budget_members WHERE household=budget_invites.household AND person=?)",
      )
      .bind(digest, hosted(env) ? actor!.email!.toLowerCase() : "", id),
  ]);
  check(
    // D1 includes writes from triggers (e.g. the new member's walkthrough)
    // in meta.changes. Only a successful membership returns a household.
    insert.results.length === 1,
    403,
    "Invitation invalid, expired, or already used.",
  );
  const householdId = (insert.results[0] as { household: string }).household;
  const { invitationActivity } = await import("./notification-events");
  await invitationActivity(env, householdId, "joined");
  return Response.json(
    { key, householdId },
    { headers: hosted(env) ? {} : await issue(req, env, id) },
  );
}
export async function members(env: Env, h: Access) {
  const people = (
    await registry(env)
      .prepare(
        "SELECT person AS id,name,role FROM budget_members WHERE household=?",
      )
      .bind(h.id)
      .all<Member>()
  ).results;
  return Response.json([
    { id: h.owner, name: "Owner", role: "owner" },
    ...people,
  ]);
}
const lastMember =
  "EXISTS(SELECT 1 FROM budget_last_members WHERE household=?1 AND person=?2)";

export async function reviewLeave(env: Env, h: Access, person: string) {
  const retire =
    hosted(env) &&
    !!(await registry(env)
      .prepare("SELECT 1 WHERE " + lastMember)
      .bind(h.id, person)
      .first());
  return Response.json({ retire });
}

export async function changeRole(
  env: Env,
  req: Request,
  h: Access,
  id: string,
  retire = false,
) {
  check(id !== h.owner, 400, "The Owner must keep access.");
  const db = registry(env);
  // The original owner can lose authority between accessList and this
  // write. Never let a stale request remove a retained household's members.
  const ownership = " AND EXISTS(SELECT 1 FROM budget_households WHERE id=? AND owner=? AND state='active')";
  if (req.method === "DELETE" && hosted(env))
    await db
      .prepare(
        "DELETE FROM budget_invites WHERE household=? AND recipient=(SELECT lower(email) FROM hosted_accounts WHERE id=?)" + ownership,
      )
      .bind(h.id, id, h.id, h.owner)
      .run();
  // The roster can change after the leave prompt. Reject the DELETE itself
  // if the reviewed outcome no longer matches, before the erasure trigger runs.
  const guardRetirement = hosted(env) && h.role !== "owner";
  const result =
    req.method === "DELETE"
      ? await db
          .prepare(
            "DELETE FROM budget_members WHERE household=? AND person=?" +
              ownership +
              (guardRetirement ? " AND " + lastMember + "=?" : ""),
          )
          .bind(
            h.id, id, h.id, h.owner,
            ...(guardRetirement ? [Number(retire)] : []),
          )
          .run()
      : await db
          .prepare(
            "UPDATE budget_members SET role=? WHERE household=? AND person=?" + ownership,
          )
          .bind(role.parse((await body(req)).role), h.id, id, h.id, h.owner)
          .run();
  if (guardRetirement)
    check(
      result.meta.changes,
      409,
      "Household membership changed. Choose Leave Household again to review what will happen.",
    );
  check(result.meta.changes, 404, "Member not found.");
  if (req.method === "DELETE")
    await db
      .prepare("DELETE FROM budget_grants WHERE household=? AND person=?")
      .bind(h.id, id)
      .run();
  if (!hosted(env) && req.method === "DELETE")
    await db
      .prepare("DELETE FROM budget_sessions WHERE person=?")
      .bind(id)
      .run();
  return Response.json({ ok: true });
}
