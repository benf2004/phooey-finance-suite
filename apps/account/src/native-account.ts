import { subscriptionPilot } from "./subscription-rollout";
import { z } from "zod";
import { assert, hash, now, readJSON } from "../../finance/src/server/util";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import { customer, readCookie, type HostedEnv, type Customer } from "./control";
import { freshSession, socialLogins } from "./identities";
import { budgetLoginFor } from "./suite-identities";
import { accountJson, passwordLogin } from "./account-credentials";
import { reconcile, refreshCheckout } from "./billing";
import { stripe } from "./stripe-call";
import { configured, preparePurchase, syncApple } from "./storekit";
import { eligibleForTrial, startTrial } from "./trials";

export async function mobilePlans(req: Request, env: HostedEnv) {
  checkOrigin(req);
  assert(req.method === "POST", 405, "Use POST.");
  const db = env.CONTROL;
  const digest = await hash(readCookie(req, "session"));
  const load = () =>
    db
      .prepare(
        `SELECT h.* FROM budget_mobile_access a JOIN sessions s ON s.digest=a.device
 JOIN hosted_accounts h ON h.id=s.customer WHERE a.digest=? AND a.expires>? AND s.expires>? AND s.audience=?`,
      )
      .bind(digest, now(), now(), env.BUDGET_ORIGIN!)
      .first<Customer>();
  const c = await load();
  assert(c, 401, "Sign in again to manage your plan.");
  // A device can read its own membership even outside the billing pilot.
  const storeKitEnabled = subscriptionPilot(env, c.id);
  await rateLimit(db, "storekit:" + c.id, 90, 300);
  if (await budgetLoginFor(env, c.id, "personal")) {
    const request = z
      .object({ action: z.literal("status") })
      .safeParse(await readJSON(req, 1024));
    assert(
      request.success,
      403,
      "Sign in with the original subscription account.",
    );
    return accountJson({
      sponsored: true,
      billingEnabled: false,
      canManageProfile: storeKitEnabled,
    });
  }
  const input = z
    .object({
      action: z.enum([
        "status",
        "start",
        "expand",
        "prepare",
        "sync",
        "cancel",
      ]),
      product: z.string().optional(),
      original: z.string().optional(),
    })
    .parse(await readJSON(req, 1024));
  assert(
    input.action === "status" || input.action === "start" || input.action === "expand" || storeKitEnabled,
    403,
    "Use the Phooey account set up for App Store testing.",
  );
  if (
    input.action === "status" &&
    c.checkout_id &&
    c.paid_until <= now()
  )
    await refreshCheckout(env, c);
  if (input.action === "prepare")
    return accountJson(await preparePurchase(env, c, input.product));
  // Existing app versions send "start" after signup. "expand" still upgrades
  // an older trial without changing its original deadline.
  if (input.action === "start" || input.action === "expand")
    await startTrial(env, c, "bundle");
  if (input.action === "sync") await syncApple(env, input.original, c.id);
  if (input.action === "cancel")
    await db
      .prepare("UPDATE apple_customers SET pending_until=0 WHERE customer=?")
      .bind(c.id)
      .run();
  const current = await load();
  assert(current, 401, "Sign in again.");
  const apple = (current.apple_until ?? 0) > now();
  const stripePaid = !!current.subscription && current.paid_until > now();
  const trial = (current.trial_until ?? 0) > now();
  const paid = apple || stripePaid;
  const included = !!(
    current.free_plan ||
    current.is_admin ||
    current.gift_until > now() ||
    current.complimentary
  );
  const eligible = eligibleForTrial(current);
  return accountJson({
    // Older builds use billingEnabled to render the entire offer, including
    // the free trial. Only storeKitEnabled authorizes StoreKit operations.
    billingEnabled: storeKitEnabled || eligible,
    storeKitEnabled,
    provider: apple
      ? "Apple"
      : stripePaid
        ? "Stripe"
        : included
          ? "Included"
          : "",
    plan: apple
      ? current.apple_plan
      : stripePaid
        ? current.plan
        : current.free_plan || "",
    end: apple ? current.apple_until : current.paid_until,
    renew: apple ? !!current.apple_renew : stripePaid && !current.cancel_at,
    trialUntil: trial ? current.trial_until : 0,
    trialPlan: trial ? current.trial_plan : null,
    eligible,
    canExpand: trial && !paid && current.trial_plan !== "bundle",
    canBuy:
      storeKitEnabled &&
      configured(env) &&
      !paid &&
      !included &&
      !current.checkout_id &&
      !current.checkout_attempt,
    legacyTrial: current.trial_ends_at > now(),
  });
}

// Sensitive operations require a freshly authenticated Account session. A
// household cookie or registered device by itself never grants this authority.
export async function nativeProfile(req: Request, env: HostedEnv) {
  checkOrigin(req);
  const personal = await customer(env, req, "budget_portal");
  const c = personal ?? (await customer(env, req));
  const session = await hash(
    readCookie(req, personal ? "budget_portal" : "session"),
  );
  assert(
    c && (await freshSession(env, session)),
    401,
    "Confirm your identity again.",
  );
  await rateLimit(env.CONTROL, "native-profile:" + c.id, 60, 300);
  const { action } = z
    .object({ action: z.enum(["profile", "cancel-stripe"]) })
    .parse(await readJSON(req, 1024));
  const pilot = subscriptionPilot(env, c.id);
  assert(
    pilot || (!personal && action === "profile"),
    403,
    "This action isn’t available for this account.",
  );
  if (action === "cancel-stripe") {
    assert(
      !personal &&
        c.subscription &&
        c.stripe_customer &&
        c.paid_until > now() &&
        !c.cancel_at,
      409,
      "Refresh your plan.",
    );
    const path = "subscriptions/" + encodeURIComponent(c.subscription);
    const current = await stripe(env, path);
    assert(
      current.id === c.subscription &&
        current.customer === c.stripe_customer &&
        ["active", "trialing"].includes(current.status),
      409,
      "Refresh your plan.",
    );
    const updated = await stripe(
      env,
      path,
      { cancel_at_period_end: "true" },
      "ios-cancel-" + c.subscription + "-" + c.billing_revision,
    );
    assert(
      updated.cancel_at_period_end && updated.customer === c.stripe_customer,
      502,
      "Cancellation was not confirmed.",
    );
    await reconcile(env, c.subscription, c.id);
    const end = await env.CONTROL.prepare(
      "SELECT cancel_at FROM customers WHERE id=? AND subscription=? AND cancel_at>unixepoch()",
    )
      .bind(c.id, c.subscription)
      .first<number>("cancel_at");
    assert(end, 409, "Check your updated plan.");
    return accountJson({ end });
  }
  const keys = await env.CONTROL.prepare(
    "SELECT id,label,role FROM login_keys WHERE customer=?",
  )
    .bind(c.id)
    .all();
  const otp = await env.CONTROL.prepare(
    "SELECT 1 FROM login_totp WHERE customer=?",
  )
    .bind(c.id)
    .first();
  const sessions = await env.CONTROL.prepare(
    "SELECT digest,audience,expires FROM sessions WHERE customer=? AND expires>? ORDER BY expires DESC",
  )
    .bind(c.id, now())
    .all<{ digest: string; audience: string; expires: number }>();
  const login = env.MELODY
    ? await passwordLogin(env, c).catch(() => null)
    : null;
  return accountJson({
    id: c.id,
    name: c.display_name,
    email: login?.email ?? c.email,
    backupEmail: c.backup_email,
    backupPhone: c.backup_phone,
    personal: !!personal,
    canClose: pilot,
    emailChange: personal
      ? await env.CONTROL.prepare(
          "SELECT new_email,digest FROM suite_budget_email_changes WHERE personal=?",
        )
          .bind(c.id)
          .first()
      : null,
    keys: keys.results,
    otp: !!otp,
    providers: (await socialLogins(env, c.id)).map(
      ({ provider, key, email }) => ({ provider, id: key, email }),
    ),
    sessions: await Promise.all(
      sessions.results.map(async (s) => ({
        id: await hash("revoke:" + s.digest),
        audience: s.digest.startsWith("budget-ios:")
          ? "Budget · iOS"
          : s.audience,
        current: s.digest === session,
        expires: s.expires,
      })),
    ),
  });
}
