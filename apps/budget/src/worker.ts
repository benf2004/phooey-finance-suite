import { refreshIcons, savedIconStatus } from "../../../packages/merchant-icons/refresh";
import { dispatchHistory } from "../../../packages/merchant-icons/history";
import { background } from "../../../packages/merchant-icons/scan";
import {
  enabled,
  serve,
  work,
} from "../../../packages/merchant-icons/catalog";
import { budgetIcons, hasBudgetDomain, scanBudget } from "./server/merchant-icons";
import {
  probeShard,
  maintenance,
  workspaceFiles,
} from "../../../packages/shards/storage";
import { dispatchDue, runDue } from "./server/scheduler";
import { autoSync } from "./server/bank";
import { detachBankAccounts } from "./server/detach-bank";
import { transferScanReady } from "./server/jobs-common";
import { logoKey } from "../../../packages/shared/logo-key";
import { walkthrough } from "../../../packages/shared/walkthrough-server";
import { unsubscribe } from "./server/unsubscribe";
import { dispatchPush, ledgerPush, pushPreferences, refreshPush } from "./server/push";
import { preferences, dispatch } from "./server/notify";
import { invitationActivity, note } from "./server/notification-events";
import { updateRates } from "./server/rates";
import { mcp } from "./server/mcp";
import { oauth, connections } from "./server/grants";
import {
  reset,
  cancelStagedJobs,
  cleanup,
  purposes,
  financialTables,
} from "./server/maintenance";
import { runScheduled } from "./planned-postings";
import { fundScheduled, guardContribution } from "./server/funding";
import { z } from "zod";
import { applyActions } from "./actions";
import type { Action } from "./model";
import { calculate, dateInZone } from "./engine";
import {
  accessList,
  accept,
  changeRole,
  getDatabase,
  hosted,
  identity,
  invite,
  invitations,
  cancelInvite,
  login,
  logout,
  members,
  registry,
  reviewLeave,
  session,
  type Access,
  type Env,
  type Message,
} from "./server/access";
import { body, check, hash, HttpError, now } from "./server/helpers";
import { storage, verify } from "./server/storage";
import {
  handleJobs,
  processJob,
  scheduleSync,
  type JobContext,
} from "./server/jobs";

function householdFiles(env: Env, id: string) {
  return env.SHARDED === "true"
    ? workspaceFiles(env.FILES, id, purposes)
    : env.FILES;
}
async function context(
  env: Env,
  h: Access,
  actor: string,
  device?: string,
): Promise<JobContext & ReturnType<typeof storage>> {
  const db = await getDatabase(env, h);
  await verify(db, h.id);
  return {
    db,
    hosted: hosted(env),
    pauseAutofunding: env.BUDGET_PAUSE_AUTOFUNDING === "1",
    actorId: actor,
    householdId: h.id,
    role: h.role,
    files: householdFiles(env, h.id),
    secret: env.BUDGET_SECRET,
    authorize: async (person) =>
      (await accessList(env, person, h.id))[0]?.role ?? null,
    enqueue: async (jobId, delaySeconds) => {
      await env.JOBS.send({ jobId, householdId: h.id }, { delaySeconds });
    },
    ...storage(db, h.id, actor, async () => {
      if (!actor.startsWith("job:"))
        check(
          (await accessList(env, actor, h.id))[0]?.role === h.role,
          403,
          "Your access changed.",
        );
    }, ledgerPush(env, h.id, device)),
  };
}
async function forgetMember(db: D1Database, person: string) {
  await db.batch(
    ["budget_push", "budget_notifications", "budget_deliveries", "budget_approvals"].map((t) =>
      db.prepare("DELETE FROM " + t + " WHERE person=?").bind(person),
    ),
  );
}
async function removeHousehold(env: Env, h: Access, retry = false) {
  const control = registry(env),
    db = await getDatabase(env, h);
  if (retry) {
    check(
      await db
        .prepare(
          "SELECT 1 FROM budget_identity WHERE household=? AND version IN(0,1)",
        )
        .bind(h.id)
        .first(),
      503,
      "Unexpected database.",
    );
  } else await verify(db, h.id);
  // A request authorized before a shared handoff cannot wipe the new roster.
  // Once marked deleting, the scheduled retry can finish after interruption.
  const claimed = await control.prepare(
    "UPDATE budget_households SET state='deleting' WHERE id=? AND owner=? AND state=? RETURNING id",
  ).bind(h.id, h.owner, retry ? "deleting" : "active").first();
  check(claimed, 409, "Household ownership changed.");
  await control.batch([
    control.prepare("DELETE FROM budget_grants WHERE household=?").bind(h.id),
    control
      .prepare("DELETE FROM budget_access_log WHERE household=?")
      .bind(h.id),
    control.prepare("DELETE FROM budget_members WHERE household=?").bind(h.id),
    control.prepare("DELETE FROM budget_invites WHERE household=?").bind(h.id),
  ]);
  const tables = [
    ...financialTables,
    "merchant_dirty",
    "merchant_scan",
    "budget_cleanup",
    "budget_limits",
    "budget_sessions",
    "budget_commits",
    "budget_settings",
    "budget_records",
    "budget_records_v4",
    "budget_push",
    "budget_notifications",
    "budget_deliveries",
    "budget_events",
  ];
  await db.batch([
    db.prepare("UPDATE budget_identity SET version=0"),
    ...tables.map((t) => db.prepare("DELETE FROM " + t)),
  ]);
  const files = householdFiles(env, h.id);
  for (const prefix of purposes) {
    for (;;) {
      const list = await files.list({
        prefix: prefix + "/" + encodeURIComponent(h.id) + "/",
        limit: 500,
      });
      if (!list.objects.length) break;
      await files.delete(list.objects.map((o) => o.key));
      if (!list.truncated) break;
    }
  }
  await control
    .prepare(
      "UPDATE budget_households SET state='retired',label='Deleted',owner=NULL WHERE id=? AND state='deleting'",
    )
    .bind(h.id)
    .run();
}
async function route(
  req: Request,
  env: Env,
  prefix: string,
  execution?: ExecutionContext,
) {
  const url = new URL(req.url),
    path = url.pathname.slice(prefix.length + 4);
  const method = req.method,
    read = method === "GET";
  if (hosted(env))
    check(
      env.BUDGET_ORIGIN === url.origin,
      403,
      "Use the configured Budget site.",
    );
  if (path === "/unsubscribe" && env.CONTROL) return unsubscribe(req, env.CONTROL);
  if (!read)
    check(
      req.headers.get("Origin") === url.origin,
      403,
      "Use the Budget app to make changes.",
    );
  const portal = env.PORTAL;
  if (read && path === "/bootstrap")
    return Response.json({
      hosted: hosted(env),
      portal,
      promoUrl:
        hosted(env) && env.BUDGET_PROMO_ORIGIN
          ? env.BUDGET_PROMO_ORIGIN + "/"
          : undefined,
      loginUrl: hosted(env) ? "/auth/login" : "",
    });
  check(
    env.BUDGET_SECRET?.length >= 32,
    503,
    "Configure BUDGET_SECRET with at least 32 characters.",
  );
  if (method === "POST" && path === "/login") return login(req, env);
  if (method === "POST" && path === "/logout") return logout(req, env);
  const actor = await identity(req, env);
  if (method === "POST" && path === "/accept") return accept(env, req, actor);
  if (method === "POST" && path === "/decline") {
    const raw = z
      .string()
      .min(32)
      .max(128)
      .parse((await body(req)).token);
    if (hosted(env))
      check(actor?.email, 401, "Sign in with the invited email.");
    const household = await registry(env)
      .prepare("DELETE FROM budget_invites WHERE digest=? AND recipient=? RETURNING household")
      .bind(await hash(raw), actor?.email?.toLowerCase() ?? "")
      .first<string>("household");
    if (household) await invitationActivity(env, household, "declined");
    return Response.json({ ok: true });
  }
  check(actor, 401, "Please sign in.");
  if (path === "/push-token") return refreshPush(req, env, actor);
  if (method === "POST" && path === "/walkthrough") {
    check((await accessList(env, actor.id)).length, 403, "Open a household first.");
    return walkthrough(registry(env), actor.id, "budget", await body(req, 1024));
  }
  if (read && path === "/session")
    return Response.json({
      ...(await session(env, actor)),
      householdWebLinks: true,
      merchantIcons: enabled(env),
      logoDevKey: enabled(env)
        ? undefined
        : logoKey(env.LOGO_DEV_PUBLISHABLE_KEY),
    });
  const parts = /^\/households\/([a-zA-Z0-9_-]{1,64})(\/.*)?$/.exec(path);
  check(parts, 404, "Not found.");
  const [, id, rest = ""] = parts;
  const [h] = await accessList(env, actor.id, id);
  check(h, 404, "Household unavailable.");
  const ctx = await context(env, h, actor.id, actor.device);
  if (rest === "/notifications/push") return pushPreferences(req, env, actor, ctx);
  if (method === "POST" && rest === "/merchant-icons") {
    const { names } = z
      .object({ names: z.array(z.string().max(200)).max(80) })
      .parse(await body(req, 65536));
    return Response.json({ icons: await budgetIcons(env, ctx.db, names) });
  }
  if (method === "POST" && rest === "/merchant-icons/status") {
    const { domain, retry } = z
      .object({ domain: z.string().max(253), retry: z.boolean().default(false) })
      .parse(await body(req, 2048));
    check(!retry || h.role !== "viewer", 403, "Viewers have read-only access.");
    return Response.json(await savedIconStatus(env, domain, retry, (site) =>
      hasBudgetDomain(ctx.db, site),
    ));
  }
  if (read && rest.startsWith("/merchant-icons/"))
    return serve(
      env,
      rest.slice("/merchant-icons/".length),
      url.searchParams.has("json"),
      (domain) => hasBudgetDomain(ctx.db, domain),
    );
  if (rest === "/notifications") return preferences(req, env, ctx, actor.email);
  if (rest === "/connections") return connections(req, env, ctx, prefix);
  const owner = h.role === "owner";
  if (read && rest === "/data") {
    if (owner && enabled(env))
      execution?.waitUntil(scanBudget(env, ctx.db, h.id));
    // Web and native clients both check the household on open and focus.
    // A queue outage must never prevent the owner from reading the ledger.
    if (owner) await autoSync(ctx, "visit").catch(() => console.error("budget.sync.check.failed"));
    // Focus and page changes recheck access. Avoid reading every financial
    // record if this browser already holds the current household revision.
    const known = url.searchParams.get("knownRevision");
    if (known !== null) {
      const current = await ctx.db
        .prepare("SELECT revision FROM budget_settings WHERE singleton=1")
        .first<number>("revision");
      if (known === String(current ?? 0))
        return Response.json({ unchanged: true });
    }
    return Response.json(await ctx.load());
  }
  if (read && rest === "/reports") {
    const data = await ctx.load();
    const filters = z
      .object({
        start: z.iso.date().optional(),
        end: z.iso.date().optional(),
        accountId: z.string().optional(),
        payee: z.string().optional(),
        categoryId: z.string().optional(),
        currency: z.string().optional(),
        type: z.enum(["expense", "income", "transfer"]).optional(),
        horizon: z.coerce.number().int().positive().max(366).optional(),
      })
      .parse(Object.fromEntries(url.searchParams));
    return Response.json({
      revision: data.revision,
      ...calculate(
        data,
        z.iso
          .date()
          .parse(
            url.searchParams.get("date") || dateInZone(data.settings.timeZone),
          ),
        filters,
      ),
    });
  }
  if (read && rest === "/leave" && !owner) return reviewLeave(env, h, actor.id);
  if (method === "POST" && rest === "/leave" && !owner) {
    const retire = req.body ? (await body(req, 1024)).retire : undefined;
    check(
      retire === undefined || retire === id,
      400,
      "Check the household to delete.",
    );
    const response = await changeRole(
      env,
      new Request(req.url, { method: "DELETE" }),
      h,
      actor.id,
      retire === id,
    );
    await forgetMember(ctx.db, actor.id);
    await note(ctx.db, "left");
    return response;
  }
  if (!read) check(h.role !== "viewer", 403, "Viewers have read-only access.");
  if (method === "POST" && rest === "/rates") {
    await updateRates(ctx, await ctx.load());
    return Response.json({ ok: true });
  }
  if (method === "POST" && rest === "/actions") {
    const input = await body(req);
    const revision = z.number().int().nonnegative().parse(input.revision);
    const key =
      actor.id + ":" + z.string().min(8).max(128).parse(input.requestKey);
    const actions = (
      Array.isArray(input.action) ? input.action : [input.action]
    ) as Action[];
    const fingerprint = await hash(JSON.stringify([revision, actions]));
    const data = await ctx.load();
    const prior = await ctx.db
      .prepare("SELECT fingerprint FROM budget_commits WHERE request_key=?")
      .bind(key)
      .first<{ fingerprint: string }>();
    if (prior) {
      check(
        prior.fingerprint === fingerprint,
        409,
        "Request key already used.",
      );
      return Response.json(data);
    }
    check(
      data.revision === revision,
      409,
      "The budget changed. Refresh before saving.",
    );
    const allowMatching = await transferScanReady(ctx.db);
    check(
      allowMatching || !actions.some((a) => a?.kind === "matchTransfers"),
      409,
      "Finish the current import or bank sync before matching transfers.",
    );
    const priorAllocations = data.allocations?.length ?? 0;
    try {
      check(
        owner || !actions.some((a) => a.kind === "deleteAccount"),
        403,
        "Only the Owner may delete an account.",
      );
      applyActions(data, actions, allowMatching);
    } catch (e) {
      if (e instanceof z.ZodError) throw e;
      throw new HttpError(
        400,
        e instanceof Error ? e.message : "Invalid edit.",
      );
    }
    check(
      (await ctx.authorize(actor.id)) === h.role,
      403,
      "Your access changed. Reload Budget.",
    );
    const assigning = data.allocations
      ?.slice(priorAllocations)
      .some((a) => a.amount > 0);
    await ctx.save(
      data,
      assigning ? await guardContribution(ctx.db, data) : [],
      actions.map((a) => a.kind).join(","),
      key,
      fingerprint,
    );
    if (enabled(env)) {
      const edited = new Set(actions.flatMap((a) =>
        a.kind === "payee" && a.value.domain ? [a.value.id] : [],
      ));
      const domains = (data.payees ?? []).flatMap((p) =>
        edited.has(p.id) && p.domain ? [p.domain] : [],
      );
      if (domains.length)
        execution?.waitUntil(background(() => refreshIcons(env, domains)));
      execution?.waitUntil(scanBudget(env, ctx.db, h.id));
    }
    if (h.label !== data.settings.name)
      await registry(env)
        .prepare(
          "UPDATE budget_households SET label=? WHERE id=? AND state='active'",
        )
        .bind(data.settings.name, id)
        .run();
    return Response.json(data);
  }
  const jobs = await handleJobs(req, rest, ctx);
  if (jobs) return jobs;
  check(owner, 403, "Only the Owner can perform this action.");
  if (method === "POST" && rest === "/clear") return reset(req, ctx);
  if (read && rest === "/export") return Response.json(await ctx.load());
  if (read && rest === "/members") return members(env, h);
  if (read && rest === "/invitations") return invitations(env, h);
  if (method === "DELETE" && /^\/invitations\/[a-f0-9]{64}$/.test(rest)) {
    const result = await cancelInvite(env, h, rest.slice("/invitations/".length));
    await note(ctx.db, "revoked");
    return result;
  }
  if (method === "POST" && rest === "/invitations") {
    const result = await invite(env, req, h, url.origin + prefix + "/");
    await note(ctx.db, "invited");
    return result;
  }
  if (
    (method === "PATCH" || method === "DELETE") &&
    rest.startsWith("/members/")
  ) {
    const person = decodeURIComponent(rest.slice(9));
    const response = await changeRole(env, req, h, person);
    if (method === "DELETE") await forgetMember(ctx.db, person);
    await note(ctx.db, method === "DELETE" ? "removed" : "role");
    return response;
  }
  if (method === "DELETE" && !rest) {
    await removeHousehold(env, h);
    if (!hosted(env)) return logout(req, env);
    return Response.json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
export async function handle(
  req: Request,
  env: Env,
  prefix = "",
  execution?: ExecutionContext,
) {
  if (env.PHOOEY_MAINTENANCE === "true") return maintenance();
  const url = new URL(req.url);
  if (hosted(env) && url.origin === "https://budget-internal.invalid") {
    const id = url.pathname.split("/")[2];
    if (!/^\/ready\/[a-z][a-z0-9-]{0,23}$/.test(url.pathname))
      return new Response(null, { status: 404 });
    try {
      check(
        env.BUDGET_SECRET?.length >= 32 && env.FILES && env.JOBS,
        503,
        "The Budget service is missing configuration.",
      );
      const db = await getDatabase(env, {
        id,
        binding: "BUDGET_DB_" + id.replaceAll("-", "_"),
      }, true);
      if(env.SHARDED!=="true") await verify(db, id);
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  const endpoint = url.pathname.slice(prefix.length),
    protocol =
      endpoint === "/mcp" ||
      endpoint.startsWith("/.well-known/") ||
      endpoint.startsWith("/oauth/");
  if (!protocol && !url.pathname.startsWith(prefix + "/api/")) {
    if (!["GET", "HEAD"].includes(req.method))
      return new Response(null, { status: 405 });
    if (prefix && !/\.[a-z0-9]+$/i.test(url.pathname))
      url.pathname = prefix + "/";
    return env.ASSETS.fetch(new Request(url, req));
  }
  let response: Response;
  try {
    if (protocol) {
      check(
        !hosted(env) || env.BUDGET_ORIGIN === url.origin,
        403,
        "Use the configured Budget domain.",
      );
      check(env.BUDGET_SECRET?.length >= 32, 503, "Budget not configured.");
      response =
        endpoint === "/mcp"
          ? await mcp(req, env, prefix)
          : await oauth(req, env, prefix);
    } else response = await route(req, env, prefix, execution);
  } catch (e) {
    response =
      e instanceof HttpError
        ? Response.json({ error: e.message }, { status: e.status })
        : e instanceof z.ZodError
          ? Response.json(
              { error: "Check the required fields, amounts, and dates." },
              { status: 400 },
            )
          : Response.json(
              { error: "Budget is temporarily unavailable." },
              { status: 503 },
            );
  }
  if (
    !endpoint.includes("/merchant-icons/") ||
    response.headers.get("Content-Type") !== "image/webp"
  )
    response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
async function ownerAccess(env: Env, id: string) {
  const owner = await registry(env)
    .prepare(
      "SELECT owner FROM budget_households WHERE id=? AND state='active'",
    )
    .bind(id)
    .first<string>("owner");
  if (!owner) return null;
  return (await accessList(env, owner, id))[0] ?? null;
}
async function maintainHousehold(env: Env, id: string) {
  const h = await ownerAccess(env, id);
  if (h) {
    const ctx = await context(env, h, h.owner);
    await cleanup(ctx);
    await ctx.db
      .prepare("DELETE FROM budget_approvals WHERE expires<=unixepoch()")
      .run();
    const current = await ctx.load();
    if (runScheduled(current, dateInZone(current.settings.timeZone)))
      await ctx.save(current, [], "schedule");
    await dispatch(env, ctx, current).catch(() =>
      console.error("budget.notifications.failed"),
    );
    await dispatchPush(env, ctx, current).catch(() =>
      console.error("budget.push.maintenance.failed"),
    );
    await scheduleSync(ctx, { bankSync: !h.owner.startsWith("custody:") });
    await fundScheduled(ctx, current);
    await updateRates(ctx, current, true).catch(() =>
      console.error("budget.rates.unavailable"),
    );
    const overdue = await ctx.db
      .prepare(
        `SELECT 1 FROM budget_connection WHERE status='attention' OR last_success<unixepoch()-86400
UNION ALL SELECT 1 FROM budget_jobs WHERE status IN ('queued','running')
AND max(updated,lease_until) < unixepoch()-3600 LIMIT 1`,
      )
      .first();
    if (overdue) console.error("budget.sync.overdue");
    await scanBudget(env, ctx.db, id);
  }
}
// Shared ledgers retain member data, never the departed owner's bank feed.
// Cleanup must also work when the household's paid term has ended.
async function detachSharedOwners(env: Env) {
  const control = registry(env);
  // Rotate the batch before opening any household so even a timeout cannot
  // leave the same unavailable shard at the front of every run.
  const jobs = await control
    .prepare(
      `UPDATE budget_custody SET cleanup_attempted=max(unixepoch(),cleanup_attempted+1)
       WHERE household IN (
         SELECT k.household FROM budget_custody k
         JOIN budget_households h ON h.id=k.household AND h.owner=k.principal
         WHERE k.shared=1 AND k.cleanup=1 AND h.state='active'
         ORDER BY k.cleanup_attempted,k.household LIMIT 5
       ) RETURNING household AS id,source,
         (SELECT h.binding FROM budget_households h WHERE h.id=budget_custody.household) AS binding`,
    )
    .all<{ id: string; binding: string; source: string }>();
  for (const job of jobs.results) {
    try {
      const db = await getDatabase(env, job);
      await verify(db, job.id);
      await db.batch([
        db
          .prepare("DELETE FROM budget_connection WHERE actor=?")
          .bind(job.source),
        ...cancelStagedJobs(db, job.id, { actor: job.source }),
      ]);
      await forgetMember(db, job.source);
      await cleanup({
        db,
        householdId: job.id,
        files: householdFiles(env, job.id),
      });
      await detachBankAccounts(db, job.id);
      await control
        .prepare(
          "UPDATE budget_custody SET cleanup=0 WHERE household=? AND source=? AND shared=1",
        )
        .bind(job.id, job.source)
        .run();
    } catch {
      console.error("budget.handoff.failed");
    }
  }
}
export async function scheduled(env: Env, scheduledTime?: number) {
  if(env.PHOOEY_MAINTENANCE==="true")return;
  const reg = registry(env);
  const time = now();
  if (hosted(env)) {
    if (env.SHARDED === "true") {
      await probeShard({ ...env, CONTROL: reg }, "budget").catch(() =>
        console.error("budget.shard.probe.failed"),
      );
    }
    await dispatchDue(env, time);
    // Keep registry cleanup on its existing ten-minute cadence.
    if (scheduledTime !== undefined && Math.floor(scheduledTime / 60000) % 10) return;
  }
  await reg.batch(
    ["budget_grants", "budget_consent", "budget_codes"]
      .map((t) =>
        reg.prepare("DELETE FROM " + t + " WHERE expires<=unixepoch()"),
      )
      .concat([
        reg.prepare(
          "DELETE FROM budget_access_log WHERE occurred<unixepoch()-7776000",
        ),
        reg.prepare(
          "DELETE FROM budget_clients WHERE created<unixepoch()-7776000 AND id NOT IN (SELECT client FROM budget_grants)",
        ),
      ]),
  );
  await reg
    .prepare("DELETE FROM budget_invites WHERE expires<=?")
    .bind(time)
    .run();
  if (!hosted(env))
    await reg.batch([
      reg.prepare("DELETE FROM budget_sessions WHERE expires<=?").bind(time),
      reg.prepare("DELETE FROM budget_attempts WHERE expires<=?").bind(time),
    ]);
  // Deleting households no longer participate in active sync. Use their
  // indexed next_sync to rotate this batch before any shard can time out.
  const pending = await reg
    .prepare(
      `UPDATE budget_households SET next_sync=(
         SELECT max(next_sync)+1 FROM budget_households WHERE state='deleting'
       ) WHERE id IN (
         SELECT id FROM budget_households WHERE state='deleting'
         ORDER BY next_sync,id LIMIT 2
       ) RETURNING id,binding,owner`,
    )
    .all<Access>();
  for (const h of pending.results) {
    try {
      await removeHousehold(env, h, true);
    } catch {
      console.error("budget.cleanup.failed");
    }
  }
  if (hosted(env)) return detachSharedOwners(env);
  // A standalone installation has just the local household.
  const due = await reg
    .prepare(
      "SELECT id FROM budget_households WHERE state='active' AND next_sync<=? ORDER BY next_sync LIMIT 25",
    )
    .bind(time)
    .all<{ id: string }>();
  for (const { id } of due.results) {
    let delay = 1800;
    try {
      await maintainHousehold(env, id);
    } catch {
      delay = 600;
      console.error("budget.schedule.failed");
    }
    await reg
      .prepare("UPDATE budget_households SET next_sync=? WHERE id=?")
      .bind(time + delay, id)
      .run();
  }
}
export async function queue(batch: MessageBatch<Message>, env: Env) {
  if(env.PHOOEY_MAINTENANCE==="true")return batch.retryAll({delaySeconds:60});
  for (const message of batch.messages) {
    try {
      if ("kind" in message.body) {
        if (message.body.kind === "push") {
          const h = await ownerAccess(env, message.body.householdId);
          if (h) await dispatchPush(env, await context(env, h, h.owner));
          message.ack();
          continue;
        }
        if (message.body.kind === "merchants") {
          const h = await ownerAccess(env, message.body.householdId);
          if (h) await scanBudget(env, await getDatabase(env, h), h.id);
          message.ack();
          continue;
        }
        if (message.body.kind !== "maintenance") throw Error("Unknown Budget message");
        await runDue(env, message.body, maintainHousehold);
        message.ack();
        continue;
      }
      const { householdId, jobId } = message.body;
      const h = await ownerAccess(env, householdId);
      if (h) {
        const ctx = await context(env, h, "job:" + jobId);
        await processJob(jobId, ctx);
        await scanBudget(env, ctx.db, h.id);
      }
      message.ack();
    } catch {
      message.retry({ delaySeconds: 60 });
    }
  }
}
export default {
  fetch: (req, env, ctx) => handle(req, env, "", ctx),
  async scheduled(event, env, execution) {
    if (env.PHOOEY_MAINTENANCE === "true") return;
    if (event.cron === "*/5 * * * *") return background(() => work(env));
    if (env.CONTROL && enabled(env)) {
      if (env.MERCHANT_COLLECTOR === "budget")
        execution.waitUntil(background(() => work(env, "hosted")));
      if (env.SHARDED === "true")
        execution.waitUntil(background(() =>
          dispatchHistory(env.MERCHANT_DB!, env.CONTROL!, "budget", env.JOBS)
        ));
    }
    await scheduled(env, event.scheduledTime);
  },
  queue,
} satisfies ExportedHandler<Env, Message>;
