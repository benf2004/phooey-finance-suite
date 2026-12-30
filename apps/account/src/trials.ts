import { assert, now } from "../../finance/src/server/util";
import {
  budgetSlotReady,
  hasBudget,
  reserve,
  type Customer,
  type HostedEnv,
} from "./control";
import { stripe } from "./stripe-call";
import { isPlan, trialDays, type Plan } from "./pricing";

export const eligibleForTrial = (c: Customer) =>
  (!c.checkout_attempt || !!c.checkout_id) &&
  !c.subscription &&
  !c.paid_until &&
  !c.trial_ends_at &&
  !c.budget_trial_until &&
  !c.finance_trial_until &&
  !c.trial_until &&
  !c.apple_plan &&
  !c.is_admin &&
  !c.free_plan &&
  !c.complimentary &&
  !c.gift_until;

export async function prepareAccess(
  env: HostedEnv,
  customer: string,
  plan: Plan,
  checkout = false,
) {
  const needsBudget = plan !== "finance";
  assert(!needsBudget || env.BUDGET_ORIGIN, 503, "Budget is unavailable.");
  // Probe a temporary hold before assigning an empty household permanently.
  const slot = await reserve(env, customer, {
    plan,
    needsBudget,
    checkout: checkout || needsBudget,
  });
  assert(
    !needsBudget || (await budgetSlotReady(env, slot.id, customer)),
    503,
    "Budget is temporarily unavailable. Try again later.",
  );
  if (needsBudget && !checkout) {
    const claimed = await reserve(env, customer, { plan, needsBudget });
    assert(
      claimed.id === slot.id,
      409,
      "Your household changed. Please try again.",
    );
    return claimed;
  }
  return slot;
}

export async function startTrial(env: HostedEnv, c: Customer, plan: unknown) {
  assert(isPlan(plan), 400, "Choose a plan.");
  const expand = (c.trial_until ?? 0) > now() && plan === "bundle";
  if (
    (c.trial_until ?? 0) > now() &&
    (c.trial_plan === plan || c.trial_plan === "bundle")
  )
    return;
  // A web signup can still have a published, unconsumed Checkout URL.
  // Invalidate that exact session before starting a card-free trial.
  if (eligibleForTrial(c) && c.checkout_id && c.stripe_customer) {
    const path = "checkout/sessions/" + encodeURIComponent(c.checkout_id);
    const existing = await stripe(env, path);
    assert(
      existing.customer === c.stripe_customer,
      409,
      "Check your billing account.",
    );
    const closed =
      existing.status === "open"
        ? await stripe(env, path + "/expire", {}, "expire-" + c.checkout_id)
        : existing;
    assert(
      closed.status === "expired",
      409,
      "Refresh your subscription before starting a trial.",
    );
    const updated = await env.CONTROL.prepare(
      "UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL,checkout_plan=NULL WHERE id=? AND checkout_id=? AND stripe_customer=? AND subscription IS NULL AND paid_until=0 RETURNING id",
    )
      .bind(c.id, c.checkout_id, c.stripe_customer)
      .first();
    assert(updated, 409, "Refresh your account.");
    c = { ...c, checkout_id: null, checkout_attempt: null };
  }
  assert(
    (eligibleForTrial(c) || expand) &&
      !c.checkout_id &&
      !c.checkout_attempt &&
      c.paid_until <= now() &&
      (c.apple_until ?? 0) <= now(),
    409,
    "Review your current plan before starting a trial.",
  );
  const slot = await prepareAccess(env, c.id, plan);
  const start = now();
  const result = await env.CONTROL.prepare(
    `INSERT INTO product_trials(customer,plan,started,deadline)
 SELECT id,?2,?3,?4 FROM hosted_accounts h WHERE id=?1 AND security_version=?5
 AND subscription IS NULL AND paid_until=0 AND trial_ends_at=0 AND budget_trial_until=0 AND finance_trial_until=0
 AND apple_plan IS NULL AND gift_until=0 AND NOT is_admin AND free_plan IS NULL
 AND checkout_id IS NULL AND checkout_attempt IS NULL
 AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=?1)
 AND EXISTS(SELECT 1 FROM workspaces WHERE owner=?1 AND id=?6)
 ON CONFLICT(customer) DO UPDATE SET plan='bundle'
 WHERE excluded.plan='bundle' AND product_trials.deadline>?3 RETURNING deadline`,
  )
    .bind(
      c.id,
      plan,
      start,
      start + 86400 * trialDays,
      c.security_version,
      slot.id,
    )
    .first();
  if (!result) {
    const existing = await env.CONTROL.prepare(
      "SELECT 1 FROM product_trials WHERE customer=? AND deadline>? AND plan IN (?,'bundle')",
    )
      .bind(c.id, start, plan)
      .first();
    assert(existing, 409, "Your trial changed. Refresh your account.");
  }
}

// The only automatic starts are for a verified owner with a pending signup.
// A retry must never close a checkout or expand a different existing offer.
export function canStartSignupTrial(owner: Customer) {
  return eligibleForTrial(owner) && !owner.checkout_id && !owner.checkout_attempt;
}

export async function activateSignup(env: HostedEnv, owner: Customer) {
  if (owner.trial_plan === "bundle" && (owner.trial_until ?? 0) > now()) return true;
  if (!canStartSignupTrial(owner)) return false;
  await startTrial(env, owner, "bundle");
  return true;
}

// A separate login can finish the owner's pending signup, but never gets
// the owner's session. The original work browser resumes its own destination.
export async function activatePairedSignup(env: HostedEnv, personal: string) {
  const owner = await env.CONTROL.prepare(
    `SELECT c.* FROM suite_budget_logins l JOIN hosted_accounts c ON c.id=l.sponsor
     JOIN signup_trials t ON t.customer=l.sponsor
     WHERE l.personal=? AND l.state='active' AND t.budget_email IS NULL`,
  ).bind(personal).first<Customer>();
  if (!owner) return true; // Pre-rollout pairing, or already finished in the work tab.
  return hasBudget(owner) || activateSignup(env, owner);
}
