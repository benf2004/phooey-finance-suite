import {
  accountList,
  appChoices,
  directoryPage,
  pager,
  searchForm,
} from "./admin-ui";
import { enabled } from "../../../packages/merchant-icons/catalog";
import { merchantAdmin } from "./admin-merchants";
import { headroom, isSharded } from "./shards";
import { z } from "zod";
import { AppError, assert, hash, now } from "../../finance/src/server/util";
import {
  challenge,
  consume,
  portal,
  readCookie,
  redirect,
  type Customer,
  type HostedEnv,
} from "./control";
import { freshSession } from "./identities";
import { processClosure } from "./closure";
import { escape, page } from "./html";
import { isPlan, trialDays, type Plan } from "./pricing";
import {
  confirmPlan,
  editablePlan,
  planEditor,
  planSummary,
  reviewPlan,
} from "./admin-plans";
import {
  grantTrial,
  grantFreeAccount,
  maxTrialDays,
  trialProducts,
  trialSummary,
} from "./admin-trials";

type DirectoryEntry = Pick<
  Customer,
  | "id"
  | "email"
  | "is_admin"
  | "paid_until"
  | "trial_ends_at"
  | "cancel_at"
  | "free_plan"
  | "plan"
  | "gift_from"
  | "gift_until"
  | "subscription"
  | "budget_trial_until"
  | "finance_trial_until"
> & {
  trial_plan: Plan | null;
  trial_until: number;
  apple_plan: Plan | null;
  apple_until: number;
  pending_free: number;
  workspace: string | null;
  blocker: DeletionBlocker | null;
};
type DeletionBlocker =
  | "closing"
  | "administrator"
  | "apple"
  | "shared"
  | "workspace"
  | "budget"
  | "separate"
  | "billing"
  | "granted";
const deletionReasons: Record<DeletionBlocker, string> = {
  closing: "Account deletion pending",
  administrator: "Administrator protected",
  apple: "Apple billing",
  shared: "Shared household",
  workspace: "Workspace unavailable",
  budget: "Budget access or household",
  separate: "Separate Budget sign-in",
  billing: "Billing or gift history",
  granted: "Granted other accounts",
};
const deletionHelp: Record<DeletionBlocker, string> = {
  apple:
    "This account has an Apple purchase association. Have the owner manage the subscription with Apple before owner-led closure. Deletion does not cancel Apple billing.",
  closing: "Deletion is already in progress.",
  administrator: "Administrator accounts cannot be deleted here.",
  shared:
    "Other people have access or an invitation to this Budget household. Arrange a handoff with the owner and resolve memberships, grants and invitations before deletion. Shared records have been left intact.",
  workspace:
    "This workspace is being migrated or is unavailable. Check its routing before deletion.",
  budget:
    "Budget ownership does not match the assigned workspace or the household is unavailable. Verify the storage assignment before deletion.",
  separate:
    "Resolve the separate Budget sign-in or invitation with the account owner before deleting.",
  billing:
    "Review existing Stripe billing or gift obligations before arranging owner-led account closure.",
  granted:
    "This account granted other accounts access. Review those grants before deleting.",
};
const deleteConfirmation = "DELETE ACCOUNT";
const deleteAudience = "admin-delete-account";

async function deletionTarget(env: HostedEnv, target: string) {
  return env.CONTROL.prepare(
    `SELECT c.id,c.email,c.security_version,c.billing_revision,e.blocker,e.workspace,e.household,e.memberships,e.access_terms
       FROM customers c JOIN admin_deletion_eligibility e ON e.id=c.id
       WHERE c.id=?`,
  )
    .bind(target)
    .first<{
      id: string;
      email: string;
      security_version: number;
      billing_revision: number;
      workspace: string | null;
      household: string | null;
      memberships: string;
      access_terms: string;
      blocker: DeletionBlocker | null;
    }>();
}

async function deleteReview(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  target: string,
) {
  const row = await deletionTarget(env, target);
  assert(row, 404, "Account not found.");
  const directory = escape(accountList(new URL(req.url).searchParams));
  const back = `<p><a href="${directory}">Back to hosted accounts</a></p>`;
  if (row.id === admin.id || row.blocker)
    return page(
      "Account protected",
      `<p><strong>${escape(row.email)}</strong></p><p>${escape(
        row.id === admin.id
          ? "You cannot delete the account you are signed in with."
          : deletionHelp[row.blocker!],
      )}</p>${back}`,
      409,
    );
  const session = await hash(readCookie(req, "session"));
  if (!(await freshSession(env, session)))
    return page(
      "Confirm your identity",
      "<p>Sign in again before deleting an account. Then reopen the account from the directory.</p>" +
        (env.MELODY
          ? '<p><a class="button" href="/cloud/security/reauth?next=/admin">Sign in again</a></p>'
          : '<form method="post" action="/cloud/logout"><button>Sign out to sign in again</button></form>') +
        back,
    );
  const ticket = await challenge(
    env,
    deleteAudience,
    {
      customer: admin.id,
      session,
      target: row.id,
      email: row.email,
      version: row.security_version,
      billing: row.billing_revision,
      workspace: row.workspace,
      household: row.household,
      memberships: row.memberships,
      terms: row.access_terms,
    },
    600,
  );
  const memberships = JSON.parse(row.memberships).length;
  const phrase = row.workspace ? "DELETE WORKSPACE" : deleteConfirmation;
  return page(
    "Delete account",
    `<p>Delete the hosted profile for <strong>${escape(row.email)}</strong>?</p>
    <p>Access ends immediately. Sign-in methods, sessions, trials and complimentary access will be removed permanently.</p>
    ${
      row.workspace
        ? `<p><strong>Erase workspace ${escape(row.workspace)}</strong> and retire its storage. This deletes any Finance accounts, transactions, files, bank connections and Invoicer records, including invoices and API keys.</p>
    ${row.household ? `<p>Budget household <strong>${escape(row.household)}</strong> and all its financial history will also be erased.</p>` : ""}
    <p>Confirm the owner has saved any records they need. No billing changes will be made.</p>`
        : !memberships
          ? "<p>No financial workspace, Budget records or billing data will be changed.</p>"
          : ""
    }
    ${memberships ? `<p>Remove this person’s membership in ${memberships} other Budget household${memberships === 1 ? "" : "s"}. Other owners keep their data.</p>` : ""}
    <p>Any assistant grants for this account will be revoked. <strong>This cannot be undone.</strong></p>
    <form class="admin-delete-review" method="post" action="${directory}">
      <input type="hidden" name="action" value="delete">
      <input type="hidden" name="target" value="${escape(row.id)}">
      <input type="hidden" name="ticket" value="${escape(ticket)}">
      <label>Type ${phrase} to confirm<input name="confirmation" autocomplete="off" required maxlength="20"></label>
      <button class="admin-delete-button" type="submit">Delete account permanently</button>
      <a href="${directory}">Cancel</a>
    </form>`,
  );
}

async function deleteAccount(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  fields: URLSearchParams,
  ctx: ExecutionContext,
) {
  const session = await hash(readCookie(req, "session"));
  assert(
    await freshSession(env, session),
    403,
    "Sign in again before deleting an account.",
  );
  const ticket = await consume(env, deleteAudience, fields.get("ticket") || "");
  const target = fields.get("target");
  assert(
    typeof target === "string" &&
      target !== admin.id &&
      ticket.customer === admin.id &&
      ticket.session === session &&
      ticket.target === target &&
      typeof ticket.terms === "string",
    403,
    "Review this account again.",
  );
  assert(
    fields.get("confirmation") ===
      (ticket.workspace ? "DELETE WORKSPACE" : deleteConfirmation),
    400,
    "Type the confirmation exactly and review the account again.",
  );
  // The same statement checks the live admin session, review snapshot and
  // current ownership/billing state. The DB trigger also rejects unsafe
  // assignments and the closure trigger immediately revokes target access.
  const job = await env.CONTROL.prepare(
    `INSERT INTO suite_closures(customer,stage,admin_actor,workspace,household)
     SELECT c.id,CASE WHEN e.workspace IS NULL THEN 'identity' ELSE 'workspace' END,?,e.workspace,e.household FROM customers c
     JOIN admin_deletion_eligibility e ON e.id=c.id
     WHERE c.id=? AND e.blocker IS NULL AND c.email=? AND c.security_version=? AND c.billing_revision=?
       AND e.workspace IS ? AND e.household IS ? AND e.memberships=? AND e.access_terms=?
       AND EXISTS(SELECT 1 FROM sessions s JOIN account_admins a ON a.customer=s.customer
         WHERE s.digest=? AND s.customer=? AND s.audience=? AND s.expires>?)
     RETURNING customer`,
  )
    .bind(
      admin.id,
      target,
      ticket.email,
      ticket.version,
      ticket.billing,
      ticket.workspace,
      ticket.household,
      ticket.memberships,
      ticket.terms,
      session,
      admin.id,
      portal(env),
      now() + 86400 - 600,
    )
    .first();
  assert(
    job,
    409,
    "Account details or your session changed. Review the account again.",
  );
  ctx.waitUntil(processClosure(env, target));
  return redirect(accountList(new URL(req.url).searchParams, "deleted=1"));
}

function directoryAccess(user: DirectoryEntry) {
  const time = now();
  const active =
    user.is_admin ||
    user.free_plan ||
    Math.max(
      user.paid_until,
      user.trial_until,
      user.apple_until,
      user.budget_trial_until,
      user.finance_trial_until,
    ) > time;
  return `<span class="access-badge${active ? " access-active" : ""}">${user.pending_free ? "Awaiting signup" : active ? "Active" : "Inactive"}</span><small>${planSummary(user)}</small>`;
}

async function trialConfirmation(
  env: HostedEnv,
  admin: Customer,
  grant: string | null,
) {
  if (!grant) return "";
  const saved = await env.CONTROL.prepare(
    `SELECT g.days,g.plan,c.email,c.pending_free,c.budget_trial_until,c.finance_trial_until
     FROM admin_trial_grants g JOIN customers c ON c.id=g.customer
     WHERE g.id=? AND g.granted_by=? AND g.granted_at>unixepoch()-600
       AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=c.id)`,
  )
    .bind(grant, admin.id)
    .first<
      Pick<
        DirectoryEntry,
        "email" | "pending_free" | "budget_trial_until" | "finance_trial_until"
      > & { plan: Plan; days: number }
    >();
  if (!saved) return "";
  const signup = saved.pending_free
    ? ` Share the <a href="${escape(portal(env))}/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3D${saved.plan}">signup link</a> with them.`
    : "";
  return `<p class="form-success" role="status">Granted a ${saved.days}-day trial of ${trialProducts[saved.plan]} to <strong>${escape(saved.email)}</strong>.${signup}
    ${trialSummary(saved)
      .map((term) => `<small>${term}</small>`)
      .join("")}</p>`;
}

export async function adminRoute(
  env: HostedEnv,
  request: Request,
  admin: Customer,
  ctx: ExecutionContext,
) {
  const url = new URL(request.url);
  if (url.searchParams.has("merchants")) return merchantAdmin(env, request);
  if (request.method === "GET" && url.searchParams.has("delete"))
    return deleteReview(
      env,
      request,
      admin,
      url.searchParams.get("delete") || "",
    );
  if (request.method === "GET" && url.searchParams.has("plan"))
    return planEditor(
      env,
      url.searchParams.get("plan") || "",
      url.searchParams,
    );
  let enteredEmail = "";
  let trialEmail = "";
  let plan = env.BUDGET_ORIGIN ? "" : "finance";
  let freePlan = env.BUDGET_ORIGIN ? "bundle" : "finance";
  let days = String(trialDays);
  let trialError = "";
  let formError = "";
  let responseStatus = 200;
  if (request.method === "POST") {
    const fields = await request.formData();
    const action = fields.get("action");
    assert(fields.getAll("action").length <= 1, 400, "Choose one action.");
    if (action === "review-plan")
      return reviewPlan(env, request, admin, fields);
    if (action === "confirm-plan")
      return confirmPlan(env, request, admin, fields);
    if (action === "delete") {
      const deletion = new URLSearchParams();
      for (const key of ["target", "ticket", "confirmation"]) {
        const value = fields.get(key);
        assert(
          typeof value === "string" && fields.getAll(key).length === 1,
          400,
          "Review this account again.",
        );
        deletion.set(key, value);
      }
      return deleteAccount(env, request, admin, deletion, ctx);
    }
    const trial = action === "trial";
    assert(
      trial ||
        action === "free" ||
        (action === null && [...fields.keys()].every((key) => key === "email")),
      400,
      "Unknown access request.",
    );
    const address = String(fields.get("email") ?? "")
      .trim()
      .toLowerCase();
    if (trial) {
      trialEmail = address;
      plan = String(fields.get("plan") ?? "");
      days = String(fields.get("days") ?? "");
    } else {
      enteredEmail = address;
      if (action === "free") freePlan = String(fields.get("plan") ?? "");
    }
    try {
      const email = z.email().max(254).safeParse(address);
      assert(
        email.success && fields.getAll("email").length === 1,
        400,
        "Enter a valid email address.",
      );
      if (trial) {
        assert(
          fields.getAll("plan").length === 1 && isPlan(plan),
          400,
          "Choose the apps for this trial.",
        );
        assert(
          fields.getAll("days").length === 1 &&
            /^[1-9]\d*$/.test(days) &&
            Number(days) <= maxTrialDays,
          400,
          `Enter a whole number of days from 1 to ${maxTrialDays}.`,
        );
        const grant = await grantTrial(
          env,
          admin,
          email.data,
          plan,
          Number(days),
        );
        return redirect(accountList(url.searchParams, "trial=" + grant));
      }
      assert(
        isPlan(freePlan) &&
          (action === null || fields.getAll("plan").length === 1),
        400,
        "Choose the apps for complimentary access.",
      );
      await grantFreeAccount(env, admin, email.data, freePlan);
      return redirect(accountList(url.searchParams, "saved=1"));
    } catch (error) {
      if (!(error instanceof AppError) || ![400, 409].includes(error.status))
        throw error;
      if (trial) trialError = error.message;
      else formError = error.message;
      responseStatus = error.status;
    }
  }
  assert(
    request.method === "GET" ||
      request.method === "HEAD" ||
      request.method === "POST",
    405,
    "Use GET or POST.",
  );
  const pageNumber = z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .safeParse(url.searchParams.get("page") ?? 1);
  const current = pageNumber.success ? pageNumber.data : 1;
  const counts = await env.CONTROL.prepare(
    `SELECT
    (SELECT count(*) FROM customers c WHERE NOT EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=c.id AND sc.stage='complete')) AS accounts,
    (SELECT count(*) FROM free_accounts) AS free,
    (SELECT count(*) FROM available_workspaces) AS available`,
  ).first<{ accounts: number; free: number; available: number }>();
  const room = isSharded(env) ? await headroom(env.CONTROL) : null;
  const query = (url.searchParams.get("q") || "").trim().slice(0, 254);
  const link = (n: number) =>
    "/admin?page=" + n + (query ? "&q=" + encodeURIComponent(query) : "");
  const size = 50;
  const { results } = await env.CONTROL.prepare(
    `SELECT a.id,a.email,a.is_admin,a.paid_until,a.trial_ends_at,a.cancel_at,a.budget_trial_until,a.finance_trial_until,a.free_plan,a.plan,a.subscription,a.gift_from,a.gift_until,a.pending_free,e.workspace,e.blocker,e.trial_plan,e.trial_until,e.apple_plan,e.apple_until
    FROM hosted_accounts a JOIN admin_deletion_eligibility e ON e.id=a.id
    WHERE NOT EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=a.id AND sc.stage='complete')
    AND (?='' OR instr(lower(a.email),lower(?)) OR instr(lower(e.workspace),lower(?)))
    ORDER BY a.email COLLATE NOCASE,a.id LIMIT ? OFFSET ?`,
  )
    .bind(query, query, query, size + 1, (current - 1) * size)
    .all<DirectoryEntry>();
  const rows = results
    .slice(0, size)
    .map((user) => {
      const target = encodeURIComponent(user.id);
      const manage = escape(accountList(url.searchParams, "plan=" + target));
      const remove = escape(accountList(url.searchParams, "delete=" + target));
      const email = escape(user.email || "Closing account");
      const active =
        editablePlan(user) &&
        user.workspace &&
        user.blocker !== "closing" &&
        user.blocker !== "workspace";
      const canGrant =
        !user.is_admin &&
        !user.free_plan &&
        user.blocker !== "closing" &&
        user.blocker !== "apple" &&
        user.blocker !== "separate";
      return `<tr data-key="${target}"><th scope="row"><div class="person"><span aria-hidden="true">${escape(user.email.slice(0, 1).toUpperCase())}</span><div>${email}${user.is_admin ? "<small>Administrator</small>" : ""}</div></div></th>
      <td>${user.blocker === "closing" ? "Deletion pending" : directoryAccess(user)}</td>
      <td class="slot">${escape(user.workspace ?? "Unassigned")}</td>
      <td><div class="row-actions">
      ${active ? `<a class="admin-plan-link" href="${manage}" aria-label="Manage plan for ${email}">Manage plan</a>` : canGrant ? `<a class="admin-plan-link" href="${escape(accountList(url.searchParams, "grant=" + target))}#grant" aria-label="Grant access to ${email}">Grant access</a>` : ""}
      ${
        user.blocker
          ? `<a class="admin-deletion-protected" href="${remove}" title="${escape(deletionHelp[user.blocker])}">${escape(deletionReasons[user.blocker])}</a>`
          : `<a class="admin-delete-link" href="${remove}" aria-label="Delete account ${email}">Delete</a>`
      }
      </div></td></tr>`;
    })
    .join("");
  const changed =
    request.method === "GET" &&
    url.searchParams.has("changed") &&
    (await env.CONTROL.prepare(
      "SELECT c.email,p.cancellation FROM admin_plan_changes p JOIN customers c ON c.id=p.customer WHERE p.id=? AND p.actor=? AND p.status='applied' AND p.created>unixepoch()-600",
    )
      .bind(url.searchParams.get("changed"), admin.id)
      .first<{ email: string; cancellation: string | null }>());
  const confirmation =
    request.method === "GET"
      ? await trialConfirmation(env, admin, url.searchParams.get("trial"))
      : "";
  const options: Plan[] = env.BUDGET_ORIGIN
    ? ["budget", "finance", "bundle"]
    : ["finance"];
  const grant =
    request.method === "GET" &&
    results
      .slice(0, size)
      .find(
        (user) =>
          user.id === url.searchParams.get("grant") &&
          !user.is_admin &&
          user.blocker !== "closing",
      );
  if (grant) trialEmail = enteredEmail = grant.email;
  const directory = escape(accountList(url.searchParams));
  return directoryPage(
    "Hosted accounts",
    `<div class="admin-directory">
    <dl class="admin-stats"><div><dt>Total accounts</dt><dd>${counts?.accounts ?? 0}</dd></div><div><dt>Free accounts</dt><dd>${counts?.free ?? 0}</dd></div>${room ? `<div><dt>Budget slots</dt><dd>${room.budget}</dd></div><div><dt>Finance slots</dt><dd>${room.finance}</dd></div><div><dt>Bundle slots</dt><dd>${room.bundle}</dd></div>` : `<div><dt>Open slots</dt><dd>${counts?.available ?? 0}</dd></div>`}</dl>
    <details id="grant" class="admin-grant" ${trialError || formError || grant ? "open" : ""}><summary>Grant access</summary>
    <div class="grant-forms">
    <form method="post" action="${directory}" aria-label="Grant a free trial">
      <h2>Grant a free trial</h2>
      <p>Start or extend a trial. Existing dates can only move later. Stripe billing stays unchanged.</p>
      <input type="hidden" name="action" value="trial">
      <label>Email address<input type="email" name="email" required maxlength="254" autocomplete="off" placeholder="name@example.com" value="${escape(trialEmail)}"></label>
      ${appChoices(options, plan, "grant")}
      <label>Trial days<input type="number" name="days" required min="1" max="${maxTrialDays}" step="1" value="${escape(days)}"></label>
      ${trialError ? `<p class="form-error" role="alert">${escape(trialError)}</p>` : ""}
      <button>Grant trial</button>
    </form>
    <form method="post" action="${directory}" aria-label="Complimentary access">
      <h2>Complimentary access</h2>
      <p>Give ongoing access without a card or expiry date. For an existing subscription, use Manage plan.</p>
      <input type="hidden" name="action" value="free">
      <label for="grant-email">Email address<input id="grant-email" type="email" name="email" required maxlength="254" autocomplete="off" placeholder="name@example.com" value="${escape(enteredEmail)}" ${formError ? 'aria-invalid="true" aria-describedby="grant-error"' : ""}></label>
      ${appChoices(options, freePlan, "grant")}
      ${formError ? `<p class="form-error" id="grant-error" role="alert">${escape(formError)}</p>` : ""}
      <button>Grant complimentary access</button>
    </form></div></details>
    ${confirmation}
    ${url.searchParams.get("saved") === "1" ? `<p class="form-success" role="status">Complimentary access is ready. Share the <a href="${escape(portal(env))}/cloud/signup">signup link</a> with the account owner.</p>` : ""}
    <div id="directory">
    ${changed ? `<p class="form-success" role="status">${changed.cancellation === "immediate" ? "Subscription canceled" : changed.cancellation === "period_end" ? "Cancellation scheduled" : "Plan updated"} for ${escape(changed.email)}.</p>` : ""}
    ${url.searchParams.get("deleted") === "1" ? '<p class="form-success" role="status">Account deletion started. Access is revoked immediately. Cleanup will retry until all affected data is removed.</p>' : ""}
    <section class="list-sheet">
    <div class="list-tools"><h2>User directory</h2>${searchForm(query, "accounts")}</div>
    <table aria-label="Hosted user directory"><thead><tr><th scope="col">Email address</th><th scope="col">Plan and access</th><th scope="col">Workspace</th><th scope="col">Actions</th></tr></thead><tbody data-directory="accounts">${rows}</tbody></table>
    ${!rows ? "<p class='empty'>No matching accounts on this page.</p>" : ""}
    ${pager(current, results.length > size, link, "Directory")}
    </section></div></div>`,
    enabled(env) ? "admin" : "accounts",
    responseStatus,
  );
}
