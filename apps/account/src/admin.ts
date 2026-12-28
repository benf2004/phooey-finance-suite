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
  stage: string | null;
  attempts: number;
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
const deleteConfirmation = "DELETE ACCOUNT";
const deleteAudience = "admin-delete-account-v2";

type DeletionReview = {
  ready: number;
  id: string;
  email: string;
  security_version: number;
  billing_revision: number;
  blocker: DeletionBlocker | null;
  workspace: string | null;
  household: string | null;
  members: number;
  last_groups: number;
  guests: number;
  invites: number;
  gifts: number;
  unissued: number;
  granted: number;
  stripe_customer: string | null;
  subscription: string | null;
  checkout_id: string | null;
  trial_ends_at: number;
  paid_until: number;
  gift_until: number;
  pending_until: number | null;
  renewing: number;
  personal: string | null;
  sponsor: string | null;
  memberships: string;
  terms: string;
};
function acknowledgement(name: string, text: string) {
  return `<label class="delete-ack"><input required type="checkbox" value="yes" name="${name}"><span>${text}</span></label>`;
}

async function deleteReview(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  target: string,
) {
  const row = await env.CONTROL.prepare(
    "SELECT * FROM admin_deletion_review WHERE id=?",
  )
    .bind(target)
    .first<DeletionReview>();
  assert(row, 404, "Account not found.");
  const directory = escape(accountList(new URL(req.url).searchParams));
  const back = `<p><a href="${directory}">Back to hosted accounts</a></p>`;
  if (
    row.id === admin.id ||
    row.blocker === "administrator" ||
    row.blocker === "closing"
  ) {
    const reason =
      row.blocker === "closing"
        ? "Deletion is already in progress."
        : "Administrator accounts cannot be deleted.";
    return page(
      "Account protected",
      `<p>${escape(row.email)}</p><p>${reason}</p>${back}`,
      409,
    );
  }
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
  if (!row.ready)
    return page(
      "Verify storage before deleting",
      `<p>This workspace is moving or its storage assignment could not be verified. Retry after routing or ownership is restored. No data was changed.</p>${back}`,
      409,
    );
  const apple = row.pending_until !== null;
  const stripe = !!(row.subscription || row.checkout_id);
  const shared = row.members > 0;
  const checks: Record<string, string> = {};
  if (stripe)
    checks.stripe =
      "Cancel any linked Stripe subscription or trial immediately and expire open checkout links.";
  if (apple)
    checks.apple =
      "I confirmed with the owner that Apple purchases are settled and any App Store renewal is off.";
  if (row.unissued)
    checks.gifts =
      "I have arranged follow-up for any paid gift without a code using its payment receipt.";
  if (row.last_groups)
    checks.retire = `This is the last member of ${row.last_groups} member-managed Budget household(s). Erase those ledgers permanently.`;
  if (shared)
    checks.shared =
      "Keep the shared Budget ledger for its existing members with their current roles.";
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
      terms: row.terms,
      checks: Object.keys(checks),
    },
    600,
  );
  const phrase = row.workspace ? "DELETE WORKSPACE" : deleteConfirmation;
  const billing = [
    stripe
      ? `<p><strong>Stripe${row.trial_ends_at > now() ? " trial" : ""}</strong> · We’ll request immediate cancellation, even if it was scheduled for later. Charges can continue until Stripe confirms. Check pending billing retries in the directory. No automatic refund.</p>`
      : "",
    apple
      ? `<p><strong>Apple billing is separate.</strong> ${row.pending_until! > now() ? "A purchase may still be pending. " : row.renewing ? "The last Apple update shows renewal enabled. " : ""}Deleting this account cannot stop Apple charges. Have the owner check <a href="https://apps.apple.com/account/subscriptions">App Store subscriptions</a> and cancel any renewal first. If a purchase is pending, wait for it to settle. Restoring purchases will not reopen this account.</p>`
      : "",
    row.gifts || row.gift_until
      ? `<p>Gift access on this account ends. Other recipients keep their access and issued codes stay valid. ${row.unissued ? "Open gift checkouts will expire. Paid gifts without a code require manual follow-up using the payment receipt." : ""}</p>`
      : "",
    row.stripe_customer || apple || row.gifts
      ? "<p>Payment history and the administrative audit record are retained.</p>"
      : "",
  ].join("");
  return page(
    "Delete account",
    `<p>Delete the hosted profile for <strong>${escape(row.email)}</strong>?</p>
    <p>Access ends immediately. Sign-in methods, sessions, assistant grants, trials and complimentary access will be removed permanently.</p>
    ${
      row.workspace
        ? `<p><strong>Erase workspace ${escape(row.workspace)}</strong> and retire its storage. This deletes any Finance accounts, transactions, files, bank connections and Invoicer records, including invoices and API keys. Confirm the owner has saved their records.</p>`
        : !row.household && !row.guests && !billing
          ? "<p>No financial workspace, Budget records or billing data will be changed.</p>"
          : ""
    }
    ${row.household ? `<p>Budget household <strong>${escape(row.household)}</strong> · ${shared ? `The ledger stays in shared custody. ${row.members} other member(s) keep access through the existing term. Bank sync stops. Roles stay unchanged. Nobody inherits the owner’s credentials or business workspace. New invitations are disabled.` : "All its financial history will be erased."} ${row.invites ? "Pending invitations will be revoked." : ""}</p>` : ""}
    ${row.guests ? `<p>Remove this person’s membership in ${row.guests} other Budget household${row.guests === 1 ? "" : "s"}. Other owners keep their data. A member-managed household retires when its last member leaves.</p>` : ""}
    ${row.sponsor === row.id ? "<p>The separate Budget login keeps its own records and existing coverage. It will not receive business access.</p>" : row.personal === row.id ? "<p>Only the personal Budget sign-in is closing. The sponsor keeps the business workspace and its billing. The sponsor cannot inherit this ledger.</p>" : ""}
    ${row.granted ? "<p>Access previously granted to other accounts will continue.</p>" : ""}
    ${billing}
    <p><strong>This cannot be undone.</strong></p>
    <form class="admin-delete-review" method="post" action="${directory}">
      <input type="hidden" name="action" value="delete">
      <input type="hidden" name="target" value="${escape(row.id)}">
      <input type="hidden" name="ticket" value="${escape(ticket)}">
      ${Object.entries(checks)
        .map(([name, text]) => acknowledgement(name, text))
        .join("")}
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
  assert(
    Array.isArray(ticket.checks) &&
      ticket.checks.every((key: string) => fields.get(key) === "yes"),
    400,
    "Confirm every billing and household consequence before deleting.",
  );
  // One statement binds the live session, dependencies and ownership to
  // the single-use review. The trigger stores receipts before revocation.
  const job = await env.CONTROL.prepare(
    `INSERT INTO suite_closures(customer,stage,admin_actor,workspace,household,personal_only,admin_review)
     SELECT r.id,'billing',?,r.workspace,CASE WHEN r.members=0 THEN r.household END,r.personal IS r.id,1
     FROM admin_deletion_review r
     WHERE r.id=? AND r.ready=1 AND coalesce(r.blocker,'') NOT IN ('administrator','closing')
       AND r.email=? AND r.security_version=? AND r.billing_revision=?
       AND r.workspace IS ? AND r.household IS ? AND r.memberships=? AND r.terms=?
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
      for (const key of ["stripe", "apple", "gifts", "shared", "retire"])
        if (fields.getAll(key).length === 1 && fields.get(key) === "yes")
          deletion.set(key, "yes");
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
    `SELECT a.id,a.email,a.is_admin,a.paid_until,a.trial_ends_at,a.cancel_at,a.budget_trial_until,a.finance_trial_until,a.free_plan,a.plan,a.subscription,a.gift_from,a.gift_until,a.pending_free,e.workspace,e.blocker,e.trial_plan,e.trial_until,e.apple_plan,e.apple_until,sc.stage,sc.attempts
    FROM hosted_accounts a JOIN admin_deletion_eligibility e ON e.id=a.id LEFT JOIN suite_closures sc ON sc.customer=a.id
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
        user.is_admin || user.id === admin.id
          ? `<a class="admin-deletion-protected" href="${remove}">Administrator protected</a>`
          : user.blocker === "closing"
            ? `<span class="admin-deletion-protected">Waiting for ${escape(user.stage ?? "cleanup")}${user.attempts > 0 ? ` · ${user.attempts} attempts` : ""}</span>`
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
    ${url.searchParams.get("deleted") === "1" ? '<p class="form-success" role="status">Account deletion started. Access is revoked immediately. Check pending rows for cleanup or billing retries.</p>' : ""}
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
