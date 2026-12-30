import { sandboxCustomer } from "./subscription-rollout";
import {
  AppError,
  assert,
  id,
  now,
  readText,
} from "../../finance/src/server/util";
import {
  budgetSlotReady,
  hasBudget,
  portal,
  reserve,
  type Customer,
  type HostedEnv,
} from "./control";
import {
  annualPrices,
  isAnnualPrice,
  isPlan,
  type Plan,
} from "./pricing";
import { canPlace, isSharded, resolvePlacement, capacityError } from "./shards";
import { reconcileGift } from "./gifts";

import { stripe } from "./stripe-call";
export { eligibleForTrial } from "./trials";
export async function refreshCheckout(env: HostedEnv, c: Customer) {
  if (!c.checkout_id || !c.stripe_customer) return;
  const session = await stripe(
    env,
    "checkout/sessions/" + encodeURIComponent(c.checkout_id),
  );
  if (session.customer !== c.stripe_customer) return;
  if (session.status === "complete" && session.subscription) {
    await reconcile(env, session.subscription, c.id);
    // Only clear the exact checkout after its subscription was recorded.
    // Otherwise a stale link can block switching after the paid term ends.
    await env.CONTROL.prepare(
      "UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL,checkout_plan=NULL WHERE id=? AND checkout_id=? AND stripe_customer=? AND subscription=? AND paid_until<=unixepoch()",
    ).bind(c.id,c.checkout_id,c.stripe_customer,session.subscription).run();
  }
  if (session.status === "expired")
    await releaseExpiredCheckout(env, c.checkout_id, c.stripe_customer);
}

// Recover missed provider events without treating the local clock as proof
// that a published checkout is safe to release.
export async function refreshHeldCheckouts(env: HostedEnv) {
  const held = await env.CONTROL.prepare(
    `SELECT c.* FROM customers c
    JOIN checkout_holds h ON h.customer=c.id
    WHERE c.checkout_id IS NOT NULL AND h.started<unixepoch()-1800
    ORDER BY h.started LIMIT 10`,
  ).all<Customer>();
  for (const c of held.results) {
    try {
      await refreshCheckout(env, c);
    } catch {
      console.warn("checkout.refresh.failed");
    }
    await env.CONTROL.prepare(
      `UPDATE checkout_holds SET started=unixepoch()
      WHERE customer=? AND EXISTS(SELECT 1 FROM customers WHERE id=customer AND checkout_id=?)`,
    )
      .bind(c.id, c.checkout_id)
      .run();
  }
}

function prices(env: HostedEnv) {
  return {
    finance: env.STRIPE_FINANCE_PRICE,
    budget: env.STRIPE_BUDGET_PRICE,
    bundle: env.STRIPE_PRICE,
  };
}

// Price IDs are server configuration. Historical IDs only ever bought the suite.
export function planForPrice(env: HostedEnv, id: unknown): Plan | undefined {
  if (typeof id !== "string" || !id) return;
  const current = prices(env);
  const matches = (Object.keys(current) as Plan[]).filter(
    (plan) => current[plan] === id,
  );
  if (
    env.STRIPE_PREVIOUS_PRICES?.split(",").includes(id) &&
    !matches.includes("bundle")
  )
    matches.push("bundle");
  return matches.length === 1 ? matches[0] : undefined;
}

// The signed-in web offer uses the same price that checkout validates with Stripe.
export async function webBudgetPriceUSD(env: HostedEnv, c: Customer) {
  if (
    env.STOREKIT_ENVIRONMENT !== "Production" ||
    sandboxCustomer(env, c.id) ||
    !env.BUDGET_ORIGIN ||
    !env.STRIPE_SECRET ||
    !env.STRIPE_PRICE ||
    planForPrice(env, env.STRIPE_BUDGET_PRICE) !== "budget" ||
    c.checkout_id ||
    c.checkout_attempt
  ) return;
  if (!hasBudget(c) && !(await canPlace(env, c.id, "budget"))) return;
  return annualPrices.budget;
}

// Check the same price rules before an admin mutation and during reconciliation.
export function subscriptionPlan(
  env: HostedEnv,
  price: (Parameters<typeof isAnnualPrice>[0] & { id: string }) | undefined,
) {
  const plan = planForPrice(env, price?.id);
  if (!plan || !price) return;
  // An archived Stripe price can still renew. Only the historical suite
  // allowlist may differ from today's annual amounts.
  if (price.id === prices(env)[plan] && !isAnnualPrice(price, plan, true))
    return;
  return plan;
}

export async function validatedPrice(env: HostedEnv, plan: Plan) {
  assert(
    plan === "finance" || env.BUDGET_ORIGIN,
    503,
    "Budget is unavailable.",
  );
  const priceId = prices(env)[plan];
  assert(
    priceId && planForPrice(env, priceId) === plan,
    503,
    "This plan is awaiting payment configuration.",
  );
  const price = await stripe(env, "prices/" + encodeURIComponent(priceId));
  assert(
    price.id === priceId && isAnnualPrice(price, plan),
    503,
    `The $${annualPrices[plan]} annual price is unavailable.`,
  );
  return priceId;
}

async function preparePlan(
  env: HostedEnv,
  c: Customer,
  plan: Plan,
  checkout = false,
) {
  const priceId = await validatedPrice(env, plan);
  const skip: string[] = [];
  const needsBudget = plan !== "finance";
  while (true) {
    const slot = await reserve(env, c.id, { needsBudget, checkout, skip, plan });
    if (!needsBudget || (await budgetSlotReady(env, slot.id, c.id)))
      return { priceId, workspace: slot.id };

    // Never move an owner or a checkout that has reached Stripe. An empty,
    // unbound slot that failed its probe need not block the next healthy one.
    if (!checkout || slot.owner || env.SHARDED === "true") break;
    const released = await env.CONTROL.prepare(
      `DELETE FROM checkout_holds WHERE customer=?1 AND workspace=?2
        AND EXISTS(SELECT 1 FROM customers WHERE id=?1 AND checkout_id IS NULL AND checkout_attempt IS NULL)`,
    )
      .bind(c.id, slot.id)
      .run();
    if (!released.meta.changes) break;
    skip.push(slot.id);
    if (skip.length >= 3) break;
  }
  throw new AppError(
    503,
    "Budget capacity is temporarily unavailable. No charge was made.",
  );
}

export const canSwitchTrial = (env: HostedEnv, c: Customer) =>
  Boolean(
    env.BUDGET_ORIGIN &&
    env.STRIPE_BUDGET_PRICE &&
    c.subscription &&
    c.stripe_customer &&
    !c.cancel_at &&
    c.plan === "finance" &&
    c.trial_ends_at > now() &&
    c.budget_trial_until <= now() && c.finance_trial_until <= now() &&
    c.paid_until === c.trial_ends_at &&
    !c.gift_until &&
    !c.is_admin &&
    !c.free_plan && !c.complimentary,
  );

// Correct the product on the existing trial only after explicit confirmation.
// Neither a plan query parameter nor Stripe metadata grants access.
export async function switchTrial(env: HostedEnv, c: Customer) {
  const changed =
    "Your trial has changed. Review your account before continuing.";
  assert(canSwitchTrial(env, c), 409, changed);
  const path = "subscriptions/" + encodeURIComponent(c.subscription!);
  const { priceId: price } = await preparePlan(env, c, "budget");
  const sub = await stripe(env, path);
  const item = sub.items?.data?.[0];
  assert(
    sub.id === c.subscription &&
      sub.customer === c.stripe_customer &&
      sub.status === "trialing" &&
      sub.trial_end === c.trial_ends_at &&
      sub.trial_end > now() &&
      !sub.cancel_at &&
      !sub.cancel_at_period_end &&
      !sub.schedule &&
      !sub.pending_update &&
      !sub.pause_collection &&
      item?.id &&
      item.quantity === 1 &&
      sub.items.data.length === 1 &&
      !sub.items.has_more &&
      planForPrice(env, item.price?.id) === "finance" &&
      isAnnualPrice(item.price, "finance", true),
    409,
    changed,
  );
  await stripe(
    env,
    path,
    {
      "items[0][id]": item.id,
      "items[0][price]": price,
      "items[0][quantity]": "1",
      proration_behavior: "none",
    },
    "switch-budget-" + sub.id + "-" + sub.trial_end,
  );
  await reconcile(env, sub.id);
  const confirmed = await env.CONTROL.prepare(
    `SELECT 1 FROM hosted_accounts WHERE id=? AND subscription=? AND plan='budget'
     AND trial_ends_at=? AND budget_until>unixepoch()`,
  )
    .bind(c.id, c.subscription, c.trial_ends_at)
    .first();
  assert(
    confirmed,
    409,
    "Your switch is being verified. Refresh your account.",
  );
}

// Keep plan changes out of the general billing portal. An upgrade requires
// explicit confirmation on Stripe and a reconciled payment before access.
export const canAddBudget = (env: HostedEnv, c: Customer) =>
  !!(
    env.STRIPE_UPGRADE_PORTAL &&
    env.BUDGET_ORIGIN &&
    c.stripe_customer &&
    c.subscription &&
    !c.cancel_at &&
    c.plan === "finance" &&
    c.paid_until > now() &&
    c.gift_until <= now() &&
    c.trial_ends_at <= now() &&
    !c.free_plan && !c.complimentary &&
    !c.is_admin
  );

export async function addBudget(env: HostedEnv, c: Customer) {
  assert(
    canAddBudget(env, c),
    409,
    "This subscription cannot be upgraded here.",
  );
  const sub = await stripe(
    env,
    "subscriptions/" + encodeURIComponent(c.subscription!),
  );
  const item = sub.items?.data?.[0];
  assert(
    sub.id === c.subscription &&
      sub.customer === c.stripe_customer &&
      sub.status === "active" &&
      !sub.cancel_at_period_end &&
      !sub.cancel_at &&
      item?.id &&
      item.quantity === 1 &&
      sub.items.data.length === 1 &&
      !sub.items.has_more &&
      planForPrice(env, item.price?.id) === "finance",
    409,
    "Review your current subscription in Manage billing.",
  );
  const { priceId: price } = await preparePlan(env, c, "bundle");
  const back = portal(env) + "/cloud/account";
  const session = await stripe(env, "billing_portal/sessions", {
    configuration: env.STRIPE_UPGRADE_PORTAL!,
    customer: c.stripe_customer!,
    return_url: back,
    "flow_data[type]": "subscription_update_confirm",
    "flow_data[subscription_update_confirm][subscription]": sub.id,
    "flow_data[subscription_update_confirm][items][0][id]": item.id,
    "flow_data[subscription_update_confirm][items][0][price]": price,
    "flow_data[subscription_update_confirm][items][0][quantity]": "1",
    "flow_data[after_completion][type]": "redirect",
    "flow_data[after_completion][redirect][return_url]": back,
  });
  return session.url as string;
}

export async function checkout(
  env: HostedEnv,
  c: Customer,
  plan: unknown,
): Promise<string> {
  assert(
    !c.is_admin,
    409,
    "Administrator accounts already include dashboard access.",
  );
  assert(
    !c.free_plan && !c.complimentary,
    409,
    "Your account already has complimentary access.",
  );
  assert(!sandboxCustomer(env, c.id), 409, "Use the App Store sandbox for this test account.");
  assert((c.apple_until??0)<=now() && c.paid_until <= now(), 409, "Your subscription is already active.");
  assert(isPlan(plan), 400, "Choose Budget, Finance or Finance with Budget.");
  if (c.subscription) {
    const previous = await stripe(
      env,
      "subscriptions/" + encodeURIComponent(c.subscription),
    );
    if (!["canceled", "incomplete_expired"].includes(previous.status))
      return billingPortal(env, c);
  }
  const prepared = await preparePlan(env, c, plan, true);
  const { priceId } = prepared;
  let workspace = prepared.workspace;
  if (!c.stripe_customer) {
    const account = await stripe(
      env,
      "customers",
      { email: c.email, "metadata[phooey_customer]": c.id },
      "customer-" + c.id,
    );
    await env.CONTROL.prepare(
      "UPDATE customers SET stripe_customer=? WHERE id=? AND stripe_customer IS NULL",
    )
      .bind(account.id, c.id)
      .run();
  }
  c = (await env.CONTROL.prepare("SELECT * FROM customers WHERE id=?")
    .bind(c.id)
    .first<Customer>())!;
  if (c.checkout_id) {
    const prior = await stripe(
      env,
      "checkout/sessions/" + encodeURIComponent(c.checkout_id),
    );
    assert(
      prior.customer === c.stripe_customer,
      409,
      "Check the billing assignment.",
    );
    if (prior.status === "open") {
      if (
        prior.metadata?.price === priceId &&
        !prior.metadata.offer
      )
        return prior.url as string;
      // Replace links issued under a different price or trial offer.
      await stripe(
        env,
        "checkout/sessions/" + encodeURIComponent(c.checkout_id) + "/expire",
        {},
        "expire-" + c.checkout_id,
      );
    }
    if (prior.status === "complete" && prior.subscription) {
      await reconcile(env, prior.subscription);
      const after = await env.CONTROL.prepare(
        "SELECT paid_until FROM customers WHERE id=?",
      )
        .bind(c.id)
        .first<{ paid_until: number }>();
      if (after!.paid_until > now())
        return portal(env) + "/cloud/account?plan=" + plan;
      assert(
        prior.subscription === c.subscription,
        409,
        "Your previous checkout is still being verified.",
      );
    }
    await env.CONTROL.prepare(
      "UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL,checkout_plan=NULL WHERE id=? AND checkout_id=?",
    )
      .bind(c.id, c.checkout_id)
      .run();
    // The expiry webhook may have won the race and released the old hold.
    // Acquire and check a fresh slot before offering a replacement link.
    if (
      !(await env.CONTROL.prepare(
        `SELECT 1 FROM checkout_holds WHERE customer=?1 AND workspace=?2
       UNION ALL SELECT 1 FROM workspaces WHERE owner=?1 AND id=?2`,
      )
        .bind(c.id, workspace)
        .first())
    ) {
      workspace = (await preparePlan(env, c, plan, true)).workspace;
    }
  }
  const attempt = await env.CONTROL.prepare(
    `UPDATE customers SET checkout_attempt=COALESCE(checkout_attempt,?),checkout_plan=?
     WHERE id=? AND paid_until<=? AND checkout_id IS NULL
       AND NOT EXISTS(SELECT 1 FROM apple_terms WHERE customer=customers.id AND expires>unixepoch())
       AND NOT EXISTS(SELECT 1 FROM apple_customers WHERE customer=customers.id AND pending_until>unixepoch())
       AND (checkout_attempt IS NULL OR checkout_plan IS NULL OR checkout_plan=?)
       AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id)
       AND NOT EXISTS(SELECT 1 FROM free_accounts WHERE customer=customers.id)
       AND NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=customers.id)
     RETURNING *`,
  )
    .bind(id(), plan, c.id, now(), plan)
    .first<Customer>();
  assert(attempt, 409, "The subscription has changed. Refresh your account.");
  const session = await stripe(
    env,
    "checkout/sessions",
    {
      mode: "subscription",
      "payment_method_types[0]": "card",
      "automatic_tax[enabled]":
        env.STRIPE_AUTOMATIC_TAX === "true" ? "true" : "false",
      billing_address_collection: "required",
      "customer_update[address]": "auto",
      customer: c.stripe_customer!,
      "metadata[price]": priceId,
      "metadata[plan]": plan,
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: portal(env) + "/cloud/account?checkout=complete",
      cancel_url: portal(env) + "/cloud/account?plan=" + plan,
    },
    "paid-checkout-" +
      attempt.checkout_attempt +
      "-" +
      priceId,
  );
  const published = await env.CONTROL.prepare(
    `UPDATE customers SET checkout_id=? WHERE id=? AND checkout_attempt=?
     AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id)
     AND (EXISTS(SELECT 1 FROM workspaces WHERE owner=customers.id AND id=?4)
       OR EXISTS(SELECT 1 FROM checkout_holds WHERE customer=customers.id AND workspace=?4))`,
  )
    .bind(session.id, c.id, attempt.checkout_attempt, workspace)
    .run();
  assert(
    published.meta.changes === 1,
    409,
    "Your checkout changed. Please try again.",
  );
  return session.url as string;
}
export async function billingPortal(env: HostedEnv, c: Customer) {
  assert(c.stripe_customer, 400, "There is no billing account yet.");
  return (
    await stripe(env, "billing_portal/sessions", {
      customer: c.stripe_customer,
      return_url: portal(env) + "/cloud/account",
    })
  ).url as string;
}
export async function reconcile(env: HostedEnv, subscriptionId: string, expectedCustomer?: string) {
  // Read the current provider state after taking the revision snapshot. Concurrent deliveries retry.
  const probe = await stripe(
    env,
    "subscriptions/" + encodeURIComponent(subscriptionId),
  );
  const customer = await env.CONTROL.prepare(
    "SELECT * FROM customers WHERE stripe_customer=?",
  )
    .bind(probe.customer)
    .first<Customer>();
  if (
    !customer ||
    (expectedCustomer !== undefined && customer.id !== expectedCustomer) ||
    (await env.CONTROL.prepare("SELECT 1 FROM suite_closures WHERE customer=?")
      .bind(customer.id)
      .first())
  )
    return;
  const sub = await stripe(
    env,
    "subscriptions/" +
      encodeURIComponent(subscriptionId) +
      "?expand[]=latest_invoice",
  );
  const items = sub.items?.data;
  if (
    sub.customer !== customer.stripe_customer ||
    sub.id !== subscriptionId ||
    !Array.isArray(items) ||
    items.length !== 1 ||
    sub.items.has_more ||
    items[0]?.quantity !== 1
  )
    return;
  const price = items[0].price;
  const plan = subscriptionPlan(env, price);
  if (!plan) return;
  if (
    customer.subscription &&
    customer.subscription !== sub.id &&
    customer.paid_until > now()
  )
    // A late paid notice can still belong to a prior Phooey subscription.
    // Keep the current entitlement and return only the verified payer.
    return customer.stripe_customer;
  const invoice = sub.latest_invoice;
  const active =
    sub.status === "active" &&
    invoice?.status === "paid" &&
    (!sub.trial_end || invoice.billing_reason !== "subscription_create");
  // Failed renewals must not grant a fresh unpaid year. Keep only an already earned term.
  const trialEnd = sub.status === "trialing" ? sub.trial_end : 0;
  if (sub.status === "trialing")
    assert(
      Number.isSafeInteger(trialEnd) && trialEnd > 0,
      502,
      "Invalid trial end from Stripe.",
    );
  // canceled_at can be the date cancellation was requested, weeks before
  // access ends. Only the actual end of service can shorten an earned term.
  const ended = sub.ended_at ?? (sub.status === "canceled" ? now() : customer.paid_until);
  const until =
    trialEnd ||
    (active
      ? sub.current_period_end
      : Math.min(customer.paid_until, ended));
  const cancelAt = (active || trialEnd) && sub.cancel_at_period_end ? until : 0;
  const update = env.CONTROL.prepare(
    "UPDATE customers SET subscription=?,plan=?,paid_until=MAX(?,gift_until),trial_ends_at=?,cancel_at=?,billing_revision=billing_revision+1 WHERE id=? AND billing_revision=? AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id) RETURNING id",
  )
    .bind(
      sub.id,
      active || trialEnd ? plan : customer.plan,
      until,
      trialEnd,
      cancelAt,
      customer.id,
      customer.billing_revision,
    );
  // A retry or a subscription change from the provider can arrive after a
  // checkout hold has gone away. Commit access and storage together.
  if (isSharded(env) && (active || trialEnd)) {
    try {
      const [, result] = await env.CONTROL.batch([
        resolvePlacement(env.CONTROL, customer.id, plan, true, customer.billing_revision),
        update,
      ]);
      assert(result.results.length === 1, 503, "Concurrent billing update. Retry.");
    } catch (error) {
      capacityError(error);
    }
  } else {
    assert(await update.first(), 503, "Concurrent billing update. Retry.");
  }
  if (active) {
    await queuePaidInvoice(env, invoice, customer.stripe_customer);
    await env.CONTROL.prepare(
      "INSERT OR IGNORE INTO milestones(customer,event,day) VALUES(?,'paid',date('now'))",
    )
      .bind(customer.id)
      .run();
  }
  return customer.stripe_customer;
}

// Capture the exact invoice from invoice.paid, including a late renewal
// that is no longer the subscription's latest invoice. Current subscription
// reconciliation also queues its latest charge to recover missed notices.
async function queuePaidInvoice(
  env: HostedEnv,
  invoice: {
    id?: string;
    customer?: string;
    status?: string;
    amount_paid?: number;
    paid_out_of_band?: boolean;
  },
  customer: string | null | undefined,
) {
  if (
    !customer ||
    !invoice?.id ||
    !/^in_[a-zA-Z0-9_]+$/.test(invoice.id) ||
    invoice.status !== "paid" ||
    !invoice.amount_paid ||
    invoice.amount_paid <= 0 ||
    invoice.paid_out_of_band ||
    invoice.customer !== customer
  )
    return;
  await env.CONTROL.prepare(
    `INSERT INTO billing_payments(customer,source)
     SELECT id,? FROM customers WHERE stripe_customer=?
       AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id)
     ON CONFLICT(source) DO NOTHING`,
  )
    .bind(invoice.id, customer)
    .run();
  return invoice.id;
}

async function releaseExpiredCheckout(
  env: HostedEnv,
  session: string,
  customer: string,
) {
  // A late expiry for a replaced checkout cannot release the replacement.
  await env.CONTROL.batch([
    env.CONTROL.prepare(
      `DELETE FROM checkout_holds WHERE customer IN
      (SELECT id FROM customers WHERE checkout_id=? AND stripe_customer=?)`,
    ).bind(session, customer),
    env.CONTROL.prepare(
      `UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL
      WHERE checkout_id=? AND stripe_customer=? AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=customers.id)`,
    ).bind(session, customer),
  ]);
}

export async function webhook(
  env: HostedEnv,
  request: Request,
  processPayment: (source: string) => void,
) {
  assert(
    env.STRIPE_WEBHOOK_SECRET,
    503,
    "Billing notifications are not configured.",
  );
  const body = await readText(request, 250_000);
  const parts = (request.headers.get("Stripe-Signature") || "").split(",");
  const time = parts.find((x) => x.startsWith("t="))?.slice(2) ?? "";
  assert(
    /^\d+$/.test(time) && Math.abs(now() - Number(time)) <= 300,
    400,
    "Invalid signature.",
  );
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.STRIPE_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  let valid = false;
  for (const part of parts.filter((x) => /^v1=[0-9a-f]{64}$/.test(x))) {
    const bytes = Uint8Array.from(part.slice(3).match(/../g)!, (v) =>
      parseInt(v, 16),
    );
    if (
      await crypto.subtle.verify(
        "HMAC",
        key,
        bytes,
        encoder.encode(time + "." + body),
      )
    )
      valid = true;
  }
  assert(valid, 400, "Invalid signature.");
  const event = JSON.parse(body);
  if (
    [
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
    ].includes(event.type) &&
    event.data.object.metadata?.suite_gift
  ) {
    await reconcileGift(env, event.data.object.id);
    if (event.type !== "checkout.session.expired")
      processPayment(event.data.object.id);
  }
  if (
    event.type === "checkout.session.expired" &&
    !event.data.object.metadata?.suite_gift
  ) {
    const { id, customer } = event.data.object;
    if (typeof id === "string" && typeof customer === "string")
      await releaseExpiredCheckout(env, id, customer);
  }
  if (event.type.startsWith("customer.subscription."))
    await reconcile(env, event.data.object.id);
  if (
    [
      "checkout.session.completed",
      "invoice.paid",
      "invoice.payment_failed",
    ].includes(event.type)
  ) {
    const object = event.data.object;
    const subscription =
      object.subscription ?? object.parent?.subscription_details?.subscription;
    if (typeof subscription === "string" && subscription) {
      const payer = await reconcile(env, subscription);
      if (payer && event.type === "invoice.paid") {
        const source = await queuePaidInvoice(env, object, payer);
        if (source) processPayment(source);
      }
    }
  }
  if (event.type === "charge.refunded") {
    const { id, amount_refunded, customer, payment_intent } = event.data.object;
    if (
      typeof id === "string" &&
      Number.isSafeInteger(amount_refunded) &&
      amount_refunded > 0
    ) {
      await env.CONTROL.batch([
        env.CONTROL.prepare(
          "UPDATE billing_payments SET refunded=MAX(refunded,?),request=NULL WHERE reference=? AND amount>=?",
        ).bind(amount_refunded, id, amount_refunded),
        // If Stripe refunded a charge while its lookup was in flight, fence
        // that lookup and fetch the current charge before issuing anything.
        env.CONTROL.prepare(
          `UPDATE billing_payments SET attempts=attempts+1,retry_after=0
           WHERE paid_at IS NULL AND attempts>0 AND (
             customer=(SELECT id FROM customers WHERE stripe_customer=?) OR
             source=(SELECT checkout FROM suite_gifts WHERE payment=?))`,
        ).bind(customer ?? null, payment_intent ?? null),
      ]);
    }
  }
  return Response.json({ received: true });
}

// A completed checkout may contain a subscription whose first webhook has
// not reached the portal. Expire open checkouts before cancellation.
export async function closeBilling(env: HostedEnv, c: Customer) {
  const subscriptions = new Set<string>(c.subscription ? [c.subscription] : []);
  if (c.checkout_id) {
    const path = "checkout/sessions/" + encodeURIComponent(c.checkout_id);
    const checkout = await stripe(env, path);
    assert(
      c.stripe_customer &&
        checkout.customer === c.stripe_customer &&
        checkout.id === c.checkout_id &&
        checkout.mode === "subscription",
      409,
      "Check the billing assignment.",
    );
    if (checkout.status === "open") {
      const expired = await stripe(
        env,
        path + "/expire",
        {},
        "close-" + c.checkout_id,
      );
      assert(
        expired.id === checkout.id && expired.status === "expired",
        502,
        "Checkout expiration is pending.",
      );
    } else if (checkout.status === "complete") {
      assert(
        typeof checkout.subscription === "string" && checkout.subscription,
        502,
        "Subscription confirmation is pending.",
      );
      subscriptions.add(checkout.subscription);
    } else
      assert(checkout.status === "expired", 502, "Checkout status is pending.");
  }
  for (const subId of subscriptions) {
    const path = "subscriptions/" + encodeURIComponent(subId);
    const sub = await stripe(env, path);
    assert(
      c.stripe_customer &&
        sub.customer === c.stripe_customer &&
        sub.id === subId,
      409,
      "Check the billing assignment.",
    );
    if (!["canceled", "incomplete_expired"].includes(sub.status)) {
      const closed = await stripe(env, path, undefined, undefined, "DELETE");
      assert(
        closed.status === "canceled" &&
          closed.id === subId &&
          closed.customer === c.stripe_customer,
        502,
        "Cancellation is pending.",
      );
    }
  }
}
