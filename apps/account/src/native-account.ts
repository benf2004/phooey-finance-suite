import { subscriptionPilot } from "./subscription-rollout";
import { z } from "zod";
import { assert, hash, now, readJSON } from "../../finance/src/server/util";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import { customer, hasAccess, readCookie, type HostedEnv, type Customer } from "./control";
import { freshSession, socialLogins } from "./identities";
import { budgetLoginFor } from "./suite-identities";
import { replacementDevice, verifyLoginCommand } from "./budget-device";
import { accountUpdate } from "./account";
import { securityRoute } from "./security";
import { accountJson, passwordLogin, changeCredential } from "./account-credentials";
import { reconcile, refreshCheckout, webBudgetPriceUSD } from "./billing";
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
        `SELECT h.*,
   EXISTS(SELECT 1 FROM apple_customers WHERE customer=h.id AND pending_until>unixepoch())
   OR EXISTS(SELECT 1 FROM signup_trials WHERE customer=h.id)
   OR EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=h.id) AS web_pending
 FROM budget_mobile_access a JOIN sessions s ON s.digest=a.device
 JOIN hosted_accounts h ON h.id=s.customer WHERE a.digest=? AND a.expires>? AND s.expires>? AND s.audience=?`,
      )
      .bind(digest, now(), now(), env.BUDGET_ORIGIN!)
      .first<Customer & { web_pending: number }>();
  const c = await load();
  assert(c, 401, "Sign in again to manage your plan.");
  // A device can read its own membership even outside the billing pilot.
  const storeKitEnabled = subscriptionPilot(env, c.id);
  await rateLimit(db, "storekit:" + c.id, 90, 300);
  const personal = await budgetLoginFor(env, c.id, "personal");
  if (personal) {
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
      canClose: personal.state === "active",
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
  const canBuy =
    storeKitEnabled &&
    configured(env) &&
    !paid &&
    !included &&
    !current.checkout_id &&
    !current.checkout_attempt;
  // Admin grants have no checkout on the account page. The ordinary
  // self-service trial does allow paying before its deadline.
  const webOffer =
    canBuy &&
    current.web_pending === 0 &&
    current.paid_until <= now() &&
    (trial || !hasAccess(current));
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
    canBuy,
    webBudgetPriceUSD: webOffer ? await webBudgetPriceUSD(env, current) : undefined,
    legacyTrial: current.trial_ends_at > now(),
  });
}

// AccountSecurity sends one freshly authenticated portal cookie. Never fall
// back to the sponsor's session if a separate Budget sign-in is no longer valid.
export async function nativeAccount(req: Request, env: HostedEnv) {
  const personal = !!readCookie(req, "budget_portal");
  const cookie = personal ? "budget_portal" : "session";
  const account = await customer(env, req, cookie);
  assert(account, 401, "Confirm your identity again.");
  if (personal) {
    const login = await budgetLoginFor(env, account.id, "personal");
    assert(
      login?.state === "active" &&
        login.portal_audience === new URL(req.url).origin + "#budget_portal",
      401,
      "Confirm your Budget identity again.",
    );
  }
  return { account, personal, cookie };
}

export async function nativeProfile(req: Request, env: HostedEnv) {
  checkOrigin(req);
  const { account: c, personal, cookie } = await nativeAccount(req, env);
  const session = await hash(readCookie(req, cookie));
  assert(await freshSession(env, session), 401, "Confirm your identity again.");
  await rateLimit(env.CONTROL, "native-profile:" + c.id, 60, 300);
  const { action } = z
    .object({ action: z.enum(["profile", "cancel-stripe"]) })
    .parse(await readJSON(req, 1024));
  const pilot = subscriptionPilot(env, c.id);
  if (action === "cancel-stripe") {
    assert(
      pilot && !personal,
      403,
      "This action isn’t available for this account.",
    );
    assert(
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
  // A Budget-only identity can always review its own deletion. Keep account
  // editing, security settings and billing outside this narrow response.
  if (personal && !pilot) {
    return accountJson({
      id: c.id,
      personal: true,
      canClose: true,
      closureOnly: true,
    });
  }
  return securityProfile(env, c, session, personal);
}

async function securityProfile(env: HostedEnv, c: Customer, session: string, personal: boolean) {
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
    personal,
    canClose: !c.is_admin,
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

// Only the commands below can use the device principal. No general Account
// session is minted, and browser settings keep requiring a fresh portal login.
export async function nativeLoginMethods(req: Request, env: HostedEnv) {
  const { account, session, command, key } = await verifyLoginCommand(req, env);
  async function afterChange(response: Response) {
    if (!response.ok) return response;
    const result = await response.clone().json<{ saved?: boolean | string }>();
    if (!result.saved) return response;
    return accountJson({
      saved: result.saved,
      device: await replacementDevice(env, account, key),
    });
  }
  const { path, body, ceremony } = command;
  await rateLimit(env.CONTROL, "login-methods:" + account.id, 60, 300);
  if (path === "native/profile") {
    const keys = await env.CONTROL.prepare(
      "SELECT id,label,role FROM login_keys WHERE customer=?",
    )
      .bind(account.id)
      .all();
    const login = env.MELODY ? await passwordLogin(env, account) : null;
    return accountJson({
      id: account.id,
      email: login?.email ?? account.email,
      hasPassword: !!login?.authId,
      keys: keys.results,
      providers: (await socialLogins(env, account.id)).map(
        ({ provider, key, email }) => ({ provider, id: key, email }),
      ),
    });
  }
  if (path === "native/settings") {
    return securityProfile(env, account, session, false);
  }
  if (path === "sessions/revoke") {
    const { id } = z.object({ id: z.string().min(1).max(128) }).strict().parse(body);
    const other = await env.CONTROL.prepare(
      "SELECT digest FROM sessions WHERE customer=? AND digest<>? AND expires>?",
    ).bind(account.id, session, now()).all<{ digest: string }>();
    for (const row of other.results) {
      if (await hash("revoke:" + row.digest) !== id) continue;
      await env.CONTROL.prepare(
        "DELETE FROM sessions WHERE customer=? AND digest=? AND digest<>?",
      ).bind(account.id, row.digest, session).run();
      return accountJson({ revoked: true });
    }
    assert(false, 404, "That session is no longer available.");
  }
  if (path === "account/credentials") {
    assert(
      ["email", "password", "verify", "resend", "save"].includes(String(body.action)),
      403,
      "Use login settings.",
    );
    const result = await changeCredential(req, env, account, body, session);
    return body.action === "save" ? afterChange(result) : result;
  }
  const contact = ["account/name", "account/backup-email", "account/backup-phone"].includes(path);
  assert(
    contact || /^security\/(budget-link\/(apple|google)\/(options|finish)|register\/(options|finish)|remove-key|setup-code|confirm-code|remove-code|unlink\?provider=(google|apple)&identity=[a-zA-Z0-9_-]+)$/.test(
      path,
    ),
    403,
    "This action requires a fresh Account sign-in.",
  );
  const origin = new URL(req.url).origin;
  const request = new Request(origin + "/cloud/" + path, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...(ceremony ? { Cookie: "__Host-phooey_ceremony=" + ceremony } : {}),
    },
    body: JSON.stringify(body),
  });
  if (contact) {
    // These settings do not invalidate sessions. Reserve "saved" for key rotation.
    await accountUpdate(request, env, account);
    return accountJson({ updated: true });
  }
  const result = await securityRoute(request, env, { account, session });
  return path.endsWith("/options") || path === "security/setup-code" ? result : afterChange(result);
}
