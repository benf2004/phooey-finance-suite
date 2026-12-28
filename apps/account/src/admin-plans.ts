import { accountList, appChoices } from "./admin-ui";
import { claimShards, isSharded } from "./shards";
import { AppError, assert, hash, id, now } from "../../finance/src/server/util";
import {
  budgetSlotReady,
  challenge,
  consume,
  portal,
  readCookie,
  redirect,
  type Customer,
  type HostedEnv,
} from "./control";
import { freshSession } from "./identities";
import { escape, page } from "./html";
import { annualPrices, isPlan, type Plan } from "./pricing";
import {
  maxTrialDays,
  termDate,
  trialProducts,
  trialSummary,
} from "./admin-trials";
import { reconcile, subscriptionPlan, validatedPrice } from "./billing";
import { stripe } from "./stripe-call";

type Cancellation = "immediate" | "period_end";
type Kind = "subscription" | "trial" | "free";
type Selection = Plan | "none";
type Account = Customer & { workspace: string };
type Terms = Pick<Customer, "budget_trial_until" | "finance_trial_until">;
type Summary = Terms & {
  trial_plan?: Plan | null;
  trial_until?: number;
  apple_plan?: Plan | null;
  apple_until?: number;
} & Pick<
    Customer,
    | "plan"
    | "free_plan"
    | "paid_until"
    | "gift_until"
    | "gift_from"
    | "trial_ends_at"
    | "cancel_at"
    | "subscription"
    | "is_admin"
  >;
const changed = "The plan or account changed. Review it again before saving.";
const audience = "admin-plan-change";
const titles = {
  subscription: "Stripe subscription",
  trial: "Manual trial",
  free: "Complimentary access",
};

function manualPlan(c: Terms): Plan | null {
  const time = now();
  return c.budget_trial_until > time
    ? c.finance_trial_until > time
      ? "bundle"
      : "budget"
    : c.finance_trial_until > time
      ? "finance"
      : null;
}

function currentPlans(c: Summary) {
  const time = now();
  return {
    subscription:
      c.subscription &&
      c.paid_until > time &&
      c.gift_until <= time &&
      !c.free_plan
        ? c.plan
        : null,
    free: c.free_plan,
    trial: manualPlan(c),
  };
}

export function editablePlan(c: Summary) {
  return !c.is_admin && Object.values(currentPlans(c)).some(Boolean);
}

export function planSummary(c: Summary) {
  if (c.is_admin) return "Administrator · All apps";
  const lines: string[] = [];
  const time = now();
  if (c.free_plan) lines.push(trialProducts[c.free_plan] + " · Complimentary");
  if (c.paid_until > time && !(c.gift_from <= time && c.gift_until > time)) {
    const trial = c.trial_ends_at > time;
    const end = c.gift_until > time ? c.gift_from : c.paid_until;
    lines.push(
      trialProducts[c.plan] +
        " · " +
        (c.cancel_at > time
          ? "Cancels "
          : trial
            ? "Stripe trial ends "
            : "Paid through ") +
        termDate(trial ? c.trial_ends_at : end),
    );
  }
  if (c.gift_until > time)
    lines.push(
      "All apps · Gift " +
        (c.gift_from > time ? "starts " + termDate(c.gift_from) + ", " : "") +
        "ends " +
        termDate(c.gift_until),
    );
  if (c.apple_plan && c.apple_until && c.apple_until > time)
    lines.push(
      trialProducts[c.apple_plan] +
        " · Apple access through " +
        termDate(c.apple_until),
    );
  if (c.trial_plan && c.trial_until && c.trial_until > time)
    lines.push(
      trialProducts[c.trial_plan] +
        " · Signup trial ends " +
        termDate(c.trial_until),
    );
  lines.push(...trialSummary(c));
  if (!lines.length) {
    if (c.paid_until)
      lines.push(
        trialProducts[c.plan] + " · Expired " + termDate(c.paid_until),
      );
    if (c.budget_trial_until)
      lines.push("Budget trial ended " + termDate(c.budget_trial_until));
    if (c.finance_trial_until)
      lines.push(
        "Finance and Invoicer trial ended " + termDate(c.finance_trial_until),
      );
  }
  return lines.map(escape).join("<br>") || "No active plan";
}

async function targetAccount(env: HostedEnv, target: string) {
  const row = await env.CONTROL.prepare(
    `SELECT a.*, w.id AS workspace FROM hosted_accounts a
    JOIN workspaces w ON w.owner=a.id JOIN routable_workspaces r ON r.workspace=w.id
    WHERE a.id=? AND NOT a.is_admin
    AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=a.id)
    AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=a.id)
    AND NOT EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=a.id)`,
  )
    .bind(target)
    .first<Account>();
  assert(
    row && editablePlan(row),
    409,
    "This account has no editable plan or its workspace is unavailable.",
  );
  return row;
}

function snapshot(c: Account) {
  return hash(
    JSON.stringify([
      c.id,
      c.email,
      c.security_version,
      c.workspace,
      c.billing_revision,
      c.stripe_customer,
      c.subscription,
      c.plan,
      c.paid_until,
      c.trial_ends_at,
      c.cancel_at,
      c.gift_until,
      c.free_plan,
      c.budget_trial_until,
      c.finance_trial_until,
      currentPlans(c),
    ]),
  );
}

export async function planEditor(
  env: HostedEnv,
  target: string,
  params = new URLSearchParams(),
) {
  const directory = escape(accountList(params));
  const c = await targetAccount(env, target);
  const version = await snapshot(c);
  const options: Plan[] = env.BUDGET_ORIGIN
    ? ["budget", "finance", "bundle"]
    : ["finance"];
  const plans = currentPlans(c);
  const cancellation = plans.subscription
    ? `<section><h2>Cancel subscription</h2>
    <form method="post" action="${directory}" aria-label="Cancel subscription">
      <input type="hidden" name="action" value="review-plan">
      <input type="hidden" name="target" value="${escape(c.id)}">
      <input type="hidden" name="version" value="${version}">
      <input type="hidden" name="kind" value="subscription">
      ${c.cancel_at ? `<p>Cancellation is scheduled for ${termDate(c.cancel_at)}. You can still end access now.</p>` : ""}
      <fieldset class="app-choices"><legend>End subscription access</legend>
        ${c.cancel_at ? "" : `<label><input type="radio" name="cancel" value="period_end" checked>End of ${c.trial_ends_at > now() ? "trial" : "billing period"} · ${termDate(c.paid_until)}</label>`}
        <label><input type="radio" name="cancel" value="immediate"${c.cancel_at ? " checked" : ""}>Immediately</label>
      </fieldset>
      <p>This stops renewal in Stripe. You’ll review the timing before confirming.</p>
      <button class="button-secondary">Review cancellation</button>
    </form></section>`
    : "";
  const forms = (Object.keys(plans) as Kind[])
    .map((kind) => {
      const current = plans[kind];
      if (!current || (kind === "subscription" && c.cancel_at)) return "";
      return `<section><h2>${titles[kind]}</h2>
      <form method="post" action="${directory}" aria-label="${titles[kind]}">
        <input type="hidden" name="action" value="review-plan">
        <input type="hidden" name="target" value="${escape(c.id)}">
        <input type="hidden" name="version" value="${version}">
        <input type="hidden" name="kind" value="${kind}">
        ${appChoices(options, current, kind)}
        ${kind === "free" ? "<p>Access has no expiry date. Removing it keeps stored data and separate trial terms. Stripe billing stays unchanged.</p>" : ""}
        ${
          kind === "trial"
            ? `<label>Days from today (optional)<input type="number" name="days" min="1" max="${maxTrialDays}" step="1" placeholder="Keep expiry"></label>
          <p>Leave blank to keep existing expiry dates. Added apps use the remaining trial time. Enter days to reset the selected apps’ trial length.</p>`
            : ""
        }
        ${kind === "subscription" ? "<p>The new apps take effect immediately. The new annual price applies at the next billing date. You’ll review this before Stripe changes.</p>" : ""}
        <button>Review change</button>
      </form></section>`;
    })
    .join("");
  return page(
    "Manage plan",
    `<div class="admin-plan"><a href="${directory}">← Hosted accounts</a><p><strong>${escape(c.email)}</strong></p><p>${planSummary(c)}</p>
    ${c.gift_until > now() ? "<p>Gift terms are fixed. Billing changes are unavailable while a gift is active or scheduled.</p>" : ""}
    ${forms}${cancellation}</div>`,
    200,
    "plan",
  );
}

function trialEnds(
  c: Account,
  kind: Kind,
  next: Selection,
  days: number | null,
): Terms {
  const time = now();
  const end = (product: "budget" | "finance", previous: number) => {
    if (kind !== "trial") return previous;
    // Retain expired timestamps for introductory-offer eligibility.
    if (next !== product && next !== "bundle") return Math.min(time, previous);
    return days
      ? time + days * 86400
      : previous > time
        ? previous
        : Math.max(c.finance_trial_until, c.budget_trial_until);
  };
  return {
    budget_trial_until: end("budget", c.budget_trial_until),
    finance_trial_until: end("finance", c.finance_trial_until),
  };
}

async function quote(
  env: HostedEnv,
  c: Account,
  next: Plan,
  cancel: Cancellation | null,
) {
  assert(c.stripe_customer && c.subscription, 409, changed);
  const price = cancel ? null : await validatedPrice(env, next);
  const sub = await stripe(
    env,
    "subscriptions/" +
      encodeURIComponent(c.subscription) +
      "?expand[]=latest_invoice",
  );
  const item = sub.items?.data?.[0];
  const current = item?.price;
  const trial = c.trial_ends_at > now();
  const scheduled = sub.cancel_at_period_end === true;
  assert(
    sub.id === c.subscription &&
      sub.customer === c.stripe_customer &&
      (trial
        ? sub.status === "trialing" &&
          sub.trial_end === c.trial_ends_at &&
          c.trial_ends_at === c.paid_until
        : sub.status === "active" &&
          sub.latest_invoice?.status === "paid" &&
          sub.current_period_end === c.paid_until) &&
      (!c.cancel_at || scheduled) &&
      (!scheduled || cancel === "immediate") &&
      (!sub.cancel_at || (scheduled && sub.cancel_at === c.paid_until)) &&
      (!cancel ||
        (sub.current_period_end === c.paid_until && c.paid_until > now())) &&
      !sub.schedule &&
      !sub.pause_collection &&
      !sub.pending_update &&
      (cancel ||
        (!sub.discount &&
          !sub.discounts?.length &&
          !item?.discounts?.length)) &&
      item?.id &&
      item.quantity === 1 &&
      sub.items.data.length === 1 &&
      !sub.items.has_more &&
      subscriptionPlan(env, current) === c.plan &&
      current.currency === "usd" &&
      Number.isSafeInteger(current.unit_amount) &&
      current.unit_amount > 0 &&
      current.recurring?.interval === "year" &&
      current.recurring.interval_count === 1 &&
      current.recurring.usage_type !== "metered",
    409,
    "Stripe could not confirm a single active annual plan or trial. Review billing before making this change.",
  );
  return {
    cancel,
    scheduled,
    item: item.id as string,
    oldPrice: current.id as string,
    amount: current.unit_amount as number,
    price,
  };
}

type Review = {
  admin: string;
  session: string;
  target: string;
  version: string;
  kind: Kind;
  previous: Plan;
  next: Selection;
  ends: Terms;
  billing: Awaited<ReturnType<typeof quote>> | null;
};

export async function reviewPlan(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  fields: FormData,
) {
  const field = (name: string) => {
    const values = fields.getAll(name);
    assert(
      values.length === 1 && typeof values[0] === "string",
      400,
      "Invalid plan selection.",
    );
    return values[0];
  };
  const c = await targetAccount(env, field("target"));
  const params = new URL(req.url).searchParams;
  const directory = escape(accountList(params));
  const editUrl = escape(
    accountList(params, "plan=" + encodeURIComponent(c.id)),
  );
  const version = await snapshot(c);
  assert(version === field("version"), 409, changed);
  const kind = field("kind");
  const cancel = fields.has("cancel") ? field("cancel") : null;
  assert(
    cancel === null ||
      (kind === "subscription" &&
        !fields.has("plan") &&
        (cancel === "immediate" || cancel === "period_end")),
    400,
    "Choose when subscription access ends.",
  );
  assert(
    kind === "trial" || kind === "free" || kind === "subscription",
    400,
    "Choose a plan type.",
  );
  const previous = currentPlans(c)[kind];
  assert(previous, 409, changed);
  const next = cancel ? previous : field("plan");
  if (kind === "subscription" && c.cancel_at)
    assert(cancel === "immediate", 409, changed);
  assert(
    isPlan(next) || (kind !== "subscription" && next === "none"),
    400,
    "Choose a valid plan.",
  );
  assert(
    cancel || next === "finance" || next === "none" || env.BUDGET_ORIGIN,
    409,
    "Budget is unavailable.",
  );
  const value = fields.has("days") ? field("days") : "";
  assert(
    !value ||
      (kind === "trial" &&
        next !== "none" &&
        /^[1-9]\d*$/.test(value) &&
        Number(value) <= maxTrialDays),
    400,
    "Enter a valid trial length.",
  );
  assert(
    cancel || previous !== next || value,
    400,
    "Choose a different plan or trial length.",
  );
  const session = await hash(readCookie(req, "session"));
  if (kind === "subscription" && !(await freshSession(env, session)))
    return page(
      "Confirm your identity",
      `<p>Sign in again before changing a Stripe subscription. Then reopen this plan.</p>${env.MELODY ? '<a class="button" href="/cloud/security/reauth?next=/admin">Sign in again</a>' : '<form method="post" action="/cloud/logout"><button>Sign out to sign in again</button></form>'}`,
    );
  const ends = trialEnds(c, kind, next, value ? Number(value) : null);
  const billing =
    kind === "subscription" && next !== "none"
      ? await quote(env, c, next, cancel)
      : null;
  const review: Review = {
    admin: admin.id,
    session,
    target: c.id,
    version,
    kind,
    previous,
    next,
    ends,
    billing,
  };
  const ticket = await challenge(env, audience, review, 300);
  const trial = c.trial_ends_at > now();
  if (cancel) {
    const immediate = cancel === "immediate";
    return page(
      "Review cancellation",
      `<div class="admin-plan">
      <p><strong>${escape(c.email)}</strong> · Stripe subscription</p>
      <section><h2>Current access</h2><p>${planSummary(c)}</p>
      <h2>Cancel ${trialProducts[previous]}?</h2>
      <p>${
        immediate
          ? "<strong>Subscription access ends immediately.</strong> This cancellation can’t be undone."
          : `Subscription access continues until the end of the ${trial ? "trial" : "billing period"} on <strong>${termDate(c.paid_until)}</strong>.`
      }</p>
      <p>Stripe won’t renew this subscription. No automatic refund or credit will be issued. Separate grants and stored data stay in place.</p>
      <form method="post" action="${directory}"><input type="hidden" name="action" value="confirm-plan"><input type="hidden" name="ticket" value="${escape(ticket)}">
      <button>${immediate ? "Cancel subscription now" : "Confirm cancellation at " + (trial ? "trial end" : "period end")}</button><a href="${editUrl}">Go back</a></form></section></div>`,
      200,
      "plan",
    );
  }
  const proposed =
    next === "none"
      ? "End access from this " +
        (kind === "free" ? "complimentary plan" : "trial")
      : trialProducts[next];
  return page(
    "Review plan change",
    `<div class="admin-plan">
    <p><strong>${escape(c.email)}</strong> · ${titles[kind]}</p>
    <section><h2>Current access</h2><p>${planSummary(c)}</p>
    <h2>Proposed change</h2><p>${previous === next ? "" : trialProducts[previous] + " → "}<strong>${proposed}</strong></p>
    ${
      billing && next !== "none"
        ? `<p>Annual price changes from $${billing.amount / 100} to <strong>$${annualPrices[next]}</strong> before applicable tax.</p>
    <p>${trial ? "The trial still ends" : "The next billing date stays"} ${termDate(c.paid_until)}. ${trial ? "The new price applies then if the subscription continues." : "The new price applies then."} No charge or credit today.</p>`
        : `<p>${kind === "trial" && next !== "none" ? trialSummary(ends).join(". ") + ". " : ""}Stripe billing stays unchanged.</p>`
    }
    <p>Access changes immediately. Other grants and stored data stay in place.</p>
    <form method="post" action="${directory}"><input type="hidden" name="action" value="confirm-plan"><input type="hidden" name="ticket" value="${escape(ticket)}">
    <button>${billing ? "Confirm Stripe plan change" : "Confirm plan change"}</button><a href="${editUrl}">Cancel</a></form></section></div>`,
    200,
    "plan",
  );
}

export async function confirmPlan(
  env: HostedEnv,
  req: Request,
  admin: Customer,
  fields: FormData,
) {
  const tokens = fields.getAll("ticket");
  assert(
    tokens.length === 1 && typeof tokens[0] === "string",
    400,
    "Review the change first.",
  );
  const change: Review = await consume(env, audience, tokens[0]);
  const session = await hash(readCookie(req, "session"));
  assert(
    change.admin === admin.id && change.session === session,
    403,
    "Review the change in the original session.",
  );
  const c = await targetAccount(env, change.target);
  assert(change.version === (await snapshot(c)), 409, changed);
  const { kind, next, previous, billing, ends } = change;
  const cancel = billing?.cancel ?? null;
  const budget = !cancel && (next === "budget" || next === "bundle");
  if (billing) {
    assert(
      next !== "none" && (await freshSession(env, session)),
      403,
      "Sign in again before changing billing.",
    );
    const live = await quote(env, c, next, cancel);
    assert(JSON.stringify(live) === JSON.stringify(billing), 409, changed);
  }
  assert(currentPlans(c)[kind] === previous, 409, changed);
  if (kind === "trial")
    assert(manualPlan(ends) === (next === "none" ? null : next), 409, changed);

  if (isSharded(env) && !cancel && next !== "none") {
    const assigned = await claimShards(env, c.id, next, false);
    assert(assigned.id === c.workspace, 409, changed);
  }
  if (budget)
    assert(
      env.BUDGET_ORIGIN && (await budgetSlotReady(env, c.workspace, c.id)),
      409,
      "Budget is unavailable. No plan changes were made.",
    );

  // Serialize competing confirmations, recheck the live session and slot
  // after all provider reads, and record who approved the exact change.
  const changeId = id();
  const saved = await env.CONTROL.prepare(
    `
    INSERT INTO admin_plan_changes(id,customer,actor,kind,previous_plan,next_plan,budget_end,finance_end,status,cancellation,cancellation_at)
    SELECT ?,a.id,?,?,?,?,?,?,?,?,? FROM hosted_accounts a
    JOIN workspaces w ON w.owner=a.id JOIN routable_workspaces r ON r.workspace=w.id
    WHERE a.id=? AND w.id=? AND NOT a.is_admin AND a.security_version=? AND a.email=?
      AND a.billing_revision=? AND a.subscription IS ? AND a.stripe_customer IS ?
      AND a.plan=? AND a.free_plan IS ? AND a.paid_until=? AND a.trial_ends_at=? AND a.gift_until=?
      AND a.cancel_at=? AND (?=0 OR a.paid_until>unixepoch())
      AND a.budget_trial_until=? AND a.finance_trial_until=?
      AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=a.id)
      AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=a.id)
      AND NOT EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=a.id)
      AND NOT EXISTS(SELECT 1 FROM admin_plan_changes WHERE customer=a.id AND status='pending' AND created>unixepoch()-600)
      AND EXISTS(SELECT 1 FROM sessions s JOIN account_admins m ON m.customer=s.customer
        WHERE s.customer=? AND s.digest=? AND s.audience=? AND s.expires>?)
      AND (?=0 OR EXISTS(SELECT 1 FROM budget_households h JOIN budget_entitlements e ON e.household=h.id
        WHERE h.id=w.id AND h.binding='BUDGET_DB_'||replace(h.id,'-','_')
        AND ((h.state='ready' AND h.owner IS NULL) OR (h.state='active' AND h.owner=e.storage_owner))))
    RETURNING id`,
  )
    .bind(
      changeId,
      admin.id,
      kind,
      previous,
      next,
      ends.budget_trial_until,
      ends.finance_trial_until,
      billing ? "pending" : "applied",
      cancel,
      cancel === "period_end" ? c.paid_until : cancel ? now() : null,
      c.id,
      c.workspace,
      c.security_version,
      c.email,
      c.billing_revision,
      c.subscription,
      c.stripe_customer,
      c.plan,
      c.free_plan,
      c.paid_until,
      c.trial_ends_at,
      c.gift_until,
      c.cancel_at,
      Number(!!billing),
      c.budget_trial_until,
      c.finance_trial_until,
      admin.id,
      session,
      portal(env),
      now() + (billing ? 86400 - 600 : 0),
      Number(budget),
    )
    .first();
  assert(saved, 409, changed);
  if (billing) {
    let applied = false;
    try {
      const path = "subscriptions/" + encodeURIComponent(c.subscription!);
      const key = "admin-plan-" + changeId;
      let sub;
      if (cancel === "immediate") {
        sub = await stripe(env, path, undefined, undefined, "DELETE");
        assert(sub.status === "canceled", 409, changed);
      } else if (cancel === "period_end") {
        sub = await stripe(env, path, { cancel_at_period_end: "true" }, key);
        assert(
          sub.cancel_at_period_end === true &&
            sub.current_period_end === c.paid_until,
          409,
          changed,
        );
      } else {
        assert(billing.price, 409, changed);
        sub = await stripe(
          env,
          path,
          {
            "items[0][id]": billing.item,
            "items[0][price]": billing.price,
            "items[0][quantity]": "1",
            proration_behavior: "none",
            payment_behavior: "error_if_incomplete",
            billing_cycle_anchor: "unchanged",
          },
          key,
        );
      }
      assert(
        sub.id === c.subscription && sub.customer === c.stripe_customer,
        409,
        changed,
      );
      await reconcile(env, c.subscription!, c.id);
      const confirmed = await env.CONTROL.prepare(
        `SELECT paid_until, trial_ends_at, cancel_at FROM hosted_accounts
        WHERE id=? AND subscription=? AND stripe_customer=? AND plan=?`,
      )
        .bind(c.id, c.subscription, c.stripe_customer, next)
        .first<Pick<Customer, "paid_until" | "trial_ends_at" | "cancel_at">>();
      assert(
        confirmed &&
          (cancel === "immediate"
            ? confirmed.paid_until <= now() &&
              !confirmed.trial_ends_at &&
              !confirmed.cancel_at
            : confirmed.paid_until === c.paid_until &&
              confirmed.paid_until > now() &&
              confirmed.trial_ends_at === c.trial_ends_at &&
              confirmed.cancel_at === (cancel ? c.paid_until : 0)),
        409,
        changed,
      );
      applied = true;
    } catch {
      throw new AppError(
        502,
        "The Stripe change could not be verified. Check the subscription in Stripe before retrying.",
      );
    } finally {
      await env.CONTROL.prepare(
        "UPDATE admin_plan_changes SET status=? WHERE id=?",
      )
        .bind(applied ? "applied" : "unverified", changeId)
        .run();
    }
  }
  return redirect(
    accountList(new URL(req.url).searchParams, "changed=" + changeId) +
      "#directory",
  );
}
