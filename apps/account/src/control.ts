import { revokeBrowserSession } from "../../../packages/shared/web-sessions";
import { claimShards, isSharded } from "./shards";
import { isPlan, type Plan } from "./pricing";
import { existingSignup, isExistingSignup, signupContinuation, signupProduct, type SignupProduct } from "./signup-destination";
import { operationalAlert } from "./operations";
import { z } from "zod";
import { workspacePages } from "../../finance/src/shared/workspace-return";
import {
  AccountLinkRequired,
  providerOf,
  recordLoginEmail,
  socialAccounts,
  type Provider,
} from "./identities";
import { acceptBudgetInvite, budgetInvitesEnabled } from "./budget-invites";
import { budgetEmailPath, finishBudgetEmailProof, type BudgetEmailProof } from "./budget-email-change";
import { budgetLoginFor, canSplitNewSuite, dedicatedBudgetEnabled } from "./suite-identities";
import { rateLimit, type AppEnv } from "../../finance/src/server/auth";
import { AppError, assert, hash, id, now, randomToken } from "../../finance/src/server/util";

export type HostedEnv = AppEnv & {
  CONTROL: D1Database;
  APP_ORIGIN?: string;
  ACCOUNT_ORIGIN?: string;
  MELODY?: Fetcher;
  MELODY_CLIENT?: string;
  BUDGET?: Fetcher;
  WORKSPACE_CAPACITY?: Fetcher;
  BUDGET_ORIGIN?: string;
  FINANCE_GOOGLE_SERVER_CLIENT?: string;
  FINANCE_GOOGLE_IOS_CLIENT?: string;
  BUDGET_GOOGLE_SERVER_CLIENT?: string;
  BUDGET_GOOGLE_IOS_CLIENT?: string;
  BUDGET_PROMO_ORIGIN?: string;
  BUDGET_SOURCE_URL?: string;
  INVOICER?: Fetcher;
  INVOICER_ASSETS?: Fetcher;
  INVOICER_ORIGIN?: string;
  INVOICER_MARKETING_ORIGIN?: string;
  INVOICER_KEY?: string;
  BILLING_INVOICER_KEY?: string;
  GOOGLE_LOGIN_CLIENT?: string;
  GOOGLE_LOGIN_SECRET?: string;
  APPLE_LOGIN_CLIENT?: string;
  APPLE_LOGIN_SECRET?: string;
  PORTAL_ORIGIN: string;
  WORKSPACE_ID?: string;
  PHOOEY_MAINTENANCE?: string;
  SHARDED?: string;
  PRODUCT_ROUTES?: boolean;
  [binding: `FINANCE_GROUP_${string}`]: Fetcher | undefined;
  DEDICATED_FENCE?: boolean;
  CANONICAL_APP?: string;
  [binding: `WORKSPACE_SERVICE_${string}`]: Fetcher | undefined;
  IDENTITY_ORIGIN: string;
  IDENTITY_CLIENT: string;
  IDENTITY_SECRET: string;
  STOREKIT_PUBLIC_SALES?: string;
  STOREKIT_KEY_ID?:string;
  STOREKIT_ISSUER?:string;
  STOREKIT_PRIVATE_KEY?:string;
  STOREKIT_SANDBOX_CUSTOMERS?:string;
  STOREKIT_ENVIRONMENT?:"Production"|"Sandbox";
  STRIPE_SECRET: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE: string;
  STRIPE_BUDGET_PRICE?: string;
  STRIPE_FINANCE_PRICE?: string;
  STRIPE_UPGRADE_PORTAL?: string;
  STRIPE_PREVIOUS_PRICES?: string;
  SUPPORT_EMAIL: string;
  OPS_ALERT_URL?: string;
  STRIPE_AUTOMATIC_TAX?: string;
  SUITE_GIFT_CHECKOUT?: string;
  // Opt-in invitation flow; disabled until the dedicated account host and mail service are configured.
  SEPARATE_SIGNINS?: string;
  BUDGET_INVITES?: string;
  BUDGET_INVITE_MAIL?: Fetcher;
};
export type Customer = {
  id: string;
  subject: string;
  email: string;
  display_name: string | null;
  business_name: string | null;
  backup_email: string | null;
  backup_phone: string | null;
  security_version: number;
  complimentary: number;
  free_plan: Plan | null;
  is_admin: number;
  apple_until?:number;
  apple_plan?:"budget"|"bundle"|null;
  apple_renew?:number;
  trial_until?:number;
  trial_plan?:Plan|null;
  stripe_customer: string | null;
  subscription: string | null;
  plan: Plan;
  checkout_plan: Plan | null;
  finance_until: number;
  budget_until: number;
  gift_until: number;
  gift_from: number;
  paid_until: number;
  trial_ends_at: number;
  cancel_at: number;
  budget_trial_until: number;
  finance_trial_until: number;
  billing_revision: number;
  checkout_attempt: string | null;
  checkout_id: string | null;
};
export type BusinessAccess = Pick<Customer, "finance_until" | "complimentary" | "is_admin">;
export const hasFinance = (account: BusinessAccess) =>
  Boolean(account.is_admin || account.complimentary) || account.finance_until > now();
export const hasBudget = (account: Customer) =>
  Boolean(account.is_admin || account.complimentary) || account.budget_until > now();
export const hasAccess = (account: Customer) => hasFinance(account) || hasBudget(account);
export type Slot = { id: string; origin: string; owner: string | null };
// Managed slots without a legacy hostname use a unique non-URL registry key.
export const canonicalOnly = (slot: Slot) => slot.origin === "@" + slot.id;
export const marketing = (env: HostedEnv) => new URL(env.PORTAL_ORIGIN).origin;
// The optional account host owns identity; Finance remains the ledger/MCP resource.
export const financeOrigin = (env: HostedEnv) =>
  new URL(env.APP_ORIGIN || env.PORTAL_ORIGIN).origin;
export const portal = (env: HostedEnv) =>
  new URL(env.ACCOUNT_ORIGIN || financeOrigin(env)).origin;
export const identityNamespace = (env: HostedEnv) => financeOrigin(env);
export const accountUrl = (env: HostedEnv) => portal(env) + "/cloud/account";
export const reviewPath = "/cloud/security/review";
export type LinkCandidate = {
  subject: string;
  email: string;
  destination?: string;
  customer?: string;
  session?: string;
};

export async function reviewCookie(env: HostedEnv, candidate: LinkCandidate) {
  const ticket = await challenge(env, "link-review", candidate, 600);
  return cookie("review", ticket, 600);
}

export const setupReturnDestination = (value?: string) =>
  (value?.startsWith("/oauth/authorize?") &&
    value.length <= 10000 &&
    !/[\r\n\\]/.test(value)) ||
  value === "/admin" ||
  value === "/dashboard" ||
  value === reviewPath ||
  (value && workspacePages.has(value)) ||
  value === "/cloud/signup/separate" ||
  value === signupContinuation ||
  (value && isExistingSignup(value)) ||
  value === "/cloud/signup/separate/manage" ||
  value === "/cloud/signup/budget-invite/manage" ||
  value === budgetEmailPath ||
  value === "/cloud/account" ||
  value === "/cloud/account/billing" ||
  value === "/cloud/account?plan=finance" ||
  value === "/cloud/account?plan=budget" ||
  value === "/cloud/account?plan=bundle" ||
  value === "/cloud/account?checkout=complete" ||
  value === "/cloud/budget" ||
  value === "/cloud/finance" ||
  value === "/cloud/invoicer" ||
  value === "/invoicer/" ||
  value === "/cloud/security"
    ? value
    : "/cloud/open";
const setupPath = "/cloud/security/setup";
export const setupDestination = (value?: string) =>
  setupPath + "?next=" + encodeURIComponent(setupReturnDestination(value));
export function signInDestination(value?: string) {
  if (value === setupPath) return value;
  // Preserve one optional setup step across reauthentication. Only a normal
  // app destination can follow it, even when the URL came from the browser.
  if (value?.startsWith(setupPath + "?next=")) {
    const params = new URLSearchParams(value.slice(setupPath.length));
    return setupDestination(params.get("next") ?? undefined);
  }
  return setupReturnDestination(value);
}
export const cookie = (name: string, value: string, seconds: number) =>
  `__Host-phooey_${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
export function readCookie(request: Request, name: string) {
  return (
    request.headers
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .find((v) => v.startsWith("__Host-phooey_" + name + "="))
      ?.split("=")[1] || ""
  );
}
export async function challenge(
  env: HostedEnv,
  audience: string,
  data: object,
  seconds = 600,
  prefix = "",
) {
  return storeChallenge(env, audience, data, seconds, prefix + randomToken());
}
async function storeChallenge(
  env: HostedEnv,
  audience: string,
  data: object,
  seconds: number,
  secret: string,
) {
  await env.CONTROL.prepare("INSERT INTO challenges VALUES(?,?,?,?)")
    .bind(await hash(secret), audience, JSON.stringify(data), now() + seconds)
    .run();
  return secret;
}
export async function consume(
  env: HostedEnv,
  audience: string,
  secret: string,
) {
  const row = await env.CONTROL.prepare(
    "DELETE FROM challenges WHERE digest=? AND audience=? AND expires>? RETURNING payload",
  )
    .bind(await hash(secret), audience, now())
    .first<{ payload: string }>();
  assert(row, 400, "This link expired or was already used. Start again.");
  return JSON.parse(row.payload);
}
export async function customer(
  env: HostedEnv,
  request: Request,
  product = "session",
) {
  const raw = readCookie(request, product);
  if (!raw) return null;
  return env.CONTROL.prepare(
    "SELECT c.* FROM sessions s JOIN hosted_accounts c ON c.id=s.customer WHERE s.digest=? AND s.audience=? AND s.expires>?",
  )
    .bind(
      await hash(raw),
      new URL(request.url).origin +
        (product === "session" ? "" : "#" + product),
      now(),
    )
    .first<Customer>();
}
export async function issueSession(
  env: HostedEnv,
  customerId: string,
  origin: string,
  product = "session",
) {
  const token = randomToken(),
    age = 86400;
  await env.CONTROL.prepare("INSERT INTO sessions VALUES(?,?,?,?)")
    .bind(
      await hash(token),
      customerId,
      origin + (product === "session" ? "" : "#" + product),
      now() + age,
    )
    .run();
  return cookie(product, token, age);
}
// A browser or native handoff must not mint a session after its source
// account session was signed out. Preserve the source expiry, and perform
// the session check and insertion atomically on the shared control database.
export async function issueHandoffSession(
  env: HostedEnv, grant: { customer: string; session: string },
  origin: string, product = "session",
) {
  assert(typeof grant.session === "string" && /^[a-f0-9]{64}$/.test(grant.session), 403, "Sign-in expired. Start again.");
  const token = randomToken();
  const digest = await hash(token);
  const insert = env.CONTROL.prepare(
    `INSERT INTO sessions(digest,customer,audience,expires)
      SELECT ?,customer,?,expires FROM sessions WHERE digest=? AND customer=? AND audience=? AND expires>? RETURNING expires`,
  ).bind(digest, origin + (product === "session" ? "" : "#" + product), grant.session, grant.customer, portal(env), now());
  // Only web handoffs share the browser lifetime. Native dashboard grants
  // and legacy workspace cookies keep their independent revocation scope.
  const issued = product === "session"
    ? (await env.CONTROL.batch<{ expires: number }>([
        insert,
        env.CONTROL.prepare(
          "INSERT INTO suite_web_session_origins(digest,portal_digest) SELECT digest,? FROM sessions WHERE digest=?",
        ).bind(grant.session, digest),
      ]))[0].results[0]
    : await insert.first<{ expires: number }>();
  assert(issued, 403, "Sign-in expired. Start again.");
  return cookie(product, token, issued.expires - now());
}
// The gateway has checked the request origin before entering this handler.
export async function productLogout(env: HostedEnv, req: Request) {
  assert(req.method === "POST", 405, "Use POST.");
  const token = readCookie(req, "session");
  if (token) await revokeBrowserSession(env.CONTROL, await hash(token), new URL(req.url).origin).run();
  return Response.json({ ok: true }, {
    headers: { "Cache-Control": "no-store", "Set-Cookie": cookie("session", "", 0) },
  });
}
export async function workspace(env: HostedEnv, customerId: string) {
  const existing = await env.CONTROL.prepare(
    "SELECT * FROM workspaces WHERE owner=?",
  )
    .bind(customerId)
    .first<Slot>();
  if (existing) return existing;
  if(isSharded(env)){
    if(!await env.CONTROL.prepare("SELECT 1 FROM account_admins WHERE customer=?").bind(customerId).first())return null;
    return claimShards(env,customerId,"bundle",false);
  }
  // An administrator receives their own workspace, never access to another
  // customer's ledger. Re-check the grant in the atomic allocation statement.
  await env.CONTROL.prepare(
    `UPDATE workspaces SET owner=?
     WHERE id=COALESCE((SELECT workspace FROM checkout_holds WHERE customer=?),
       (SELECT id FROM available_workspaces ORDER BY id LIMIT 1)) AND owner IS NULL
     AND id IN (SELECT workspace FROM routable_workspaces)
     AND EXISTS(SELECT 1 FROM account_admins WHERE customer=?)
     AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=?)`,
  )
    .bind(customerId, customerId, customerId, customerId)
    .run();
  return env.CONTROL.prepare("SELECT * FROM workspaces WHERE owner=?")
    .bind(customerId)
    .first<Slot>();
}
export async function reserve(
  env: HostedEnv,
  customerId: string,
  {needsBudget = true, checkout = false, skip = [], plan = needsBudget ? "bundle" : "finance"}: {
    plan?: Plan;
    needsBudget?: boolean;
    checkout?: boolean;
    skip?: string[];
  } = {},
) {
  // A separate login may still be waiting for its owner to finish MFA.
  // Allocating a workspace now would make it impossible to link the login.
  const waiting = await env.CONTROL.prepare(
    `SELECT 1 FROM signup_trials WHERE customer=?1 AND budget_email IS NOT NULL
     UNION ALL SELECT 1 FROM suite_budget_invites WHERE sponsor=?1 LIMIT 1`,
  ).bind(customerId).first();
  assert(!waiting, 409, "Finish or cancel your Budget invitation before activating the plan.");
  const existing = await workspace(env, customerId);
  if (existing && !isSharded(env)) return existing;
  const ready = needsBudget && env.BUDGET_ORIGIN
    ? `AND EXISTS(SELECT 1 FROM budget_households h WHERE h.id=w.id AND h.state='ready'
       AND h.owner IS NULL AND h.binding='BUDGET_DB_'||replace(w.id,'-','_'))`
    : "";
  const db = env.CONTROL;
  await reapCheckouts(db);
  if(isSharded(env))return claimShards(env,customerId,plan,checkout);
  const claim = async () => {
    await db.prepare(`INSERT INTO checkout_holds(customer,workspace)
      SELECT ?1,w.id FROM available_workspaces w
      WHERE NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=?1)
      AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=?1)
      AND NOT EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=?1)
      AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=?1)
      AND w.id NOT IN (SELECT value FROM json_each(?2))
      ${ready} ORDER BY w.id LIMIT 1 ON CONFLICT(customer) DO NOTHING`)
      .bind(customerId, JSON.stringify(skip)).run();
    if (!checkout)
      await db.prepare(`UPDATE workspaces SET owner=?1 WHERE owner IS NULL
        AND id=(SELECT workspace FROM checkout_holds WHERE customer=?1)
        AND id IN (SELECT workspace FROM routable_workspaces)`).bind(customerId).run();
    return db.prepare(`SELECT * FROM workspaces WHERE owner=?1
      OR (?2 AND owner IS NULL AND id IN (SELECT workspace FROM routable_workspaces)
        AND id=(SELECT workspace FROM checkout_holds WHERE customer=?1))`)
      .bind(customerId, checkout ? 1 : 0).first<Slot>();
  };
  const slot = await withReserveRefill(env, claim);
  if (!slot && skip.length)
    throw new AppError(503, "Budget capacity is temporarily unavailable. No charge was made.");
  if (!slot) await operationalAlert(env, needsBudget ? "budget_capacity" : "workspace_capacity");
  assert(slot, 503, "All hosted workspaces are currently occupied. Please try again later. You haven't been charged.");
  return slot;
}

export async function withReserveRefill<T>(env: HostedEnv, claim: () => Promise<T | null>) {
  const slot = await claim();
  if (!slot && env.WORKSPACE_CAPACITY) {
    // Only the private capacity Worker knows which staged resources have
    // passed deployment checks. Its refill is atomic with concurrent cron runs.
    await env.WORKSPACE_CAPACITY.fetch("https://capacity-internal.invalid/refill", {
      method: "POST",
    }).catch(() => null);
    return claim();
  }
  return slot;
}
export async function budgetSlotReady(env: HostedEnv, slot: string, sponsor: string) {
  const ready = await env.CONTROL.prepare(
    `SELECT 1 FROM budget_households WHERE id=? AND binding=?
     AND ((state='ready' AND owner IS NULL) OR (state='active' AND owner=(
       SELECT storage_owner FROM budget_entitlements e WHERE e.household=budget_households.id AND e.sponsor=?)))`,
  )
    .bind(slot, "BUDGET_DB_" + slot.replaceAll("-", "_"), sponsor)
    .first();
  if (!ready || !env.BUDGET) return false;
  const probe = await env.BUDGET.fetch(
    new Request("https://budget-internal.invalid/ready/" + encodeURIComponent(slot)),
  ).catch(() => null);
  return probe?.status === 204;
}
export function redirect(url: string, cookieValue?: string) {
  const headers = new Headers({
    Location: url,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  if (cookieValue) headers.append("Set-Cookie", cookieValue);
  return new Response(null, { status: 303, headers });
}
export async function pkceChallenge(verifier: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
// The OIDC provider handles verified email, passwords, passkeys, and recovery.
// The one-use state is also tied to the initiating browser cookie.
export async function startIdentity(
  env: HostedEnv,
  request: Request,
  linkCustomer?: string,
  linkProvider?: Provider,
  budgetSetup?: { owner: string; version: number; session: string; reconnect?: { personal: string; version: number } },
  budgetLoginExpected?: { personal: string; sponsor: string; session: string },
  budgetInvite?: { digest: string },
  budgetEmail?: BudgetEmailProof,
) {
  assert(
    env.MELODY ? env.MELODY_CLIENT : env.IDENTITY_CLIENT && env.IDENTITY_SECRET,
    503,
    "Hosted sign-in is awaiting provider configuration.",
  );
  await rateLimit(
    env.CONTROL,
    "login:" + (request.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  const verifier = randomToken();
  const urlIn = new URL(request.url);
  const destination = signInDestination(urlIn.searchParams.get("next") ?? undefined);
  // Bind a private browser ticket before leaving for OAuth. The public
  // state must never authorize a profile, even after its callback succeeds.
  // Starting a sign-in in another tab leaves an open profile intact.
  const signup = urlIn.pathname === "/cloud/signup";
  const ordinaryLogin = !linkCustomer && !budgetSetup && !budgetLoginExpected &&
    !budgetInvite && !budgetEmail;
  // Melody lets people switch to signup without starting another request.
  // Keep ordinary logins on their original destination, including native
  // sign-in callbacks which require an exact URL.
  const mobile = !!readCookie(request, "mobile");
  const fromSignIn = urlIn.pathname === "/cloud/start";
  const product = ordinaryLogin && (signup || fromSignIn) && env.BUDGET_ORIGIN
    ? signupProduct(destination, mobile, urlIn.searchParams.get("web") === "1") : undefined;
  const showSignupProfile = !!product && budgetInvitesEnabled(env);
  // Like the link prefix, this hints at the initial view. It grants no permissions.
  const method = urlIn.searchParams.get("mobileMethod");
  const mobilePrefix = env.MELODY && ordinaryLogin && !signup && destination === "/cloud/account" &&
    readCookie(request, "mobile") && method && ["apple", "google", "passkey", "email"].includes(method)
    ? "mobile-" + method + "." : "";
  const profileTicket = env.MELODY && ordinaryLogin && (signup || !readCookie(request, "signup"))
    ? randomToken() : undefined;
  const state = await challenge(
    env,
    env.MELODY ? "melody" : "identity",
    {
      verifier,
      destination,
      customer: budgetSetup?.owner ?? linkCustomer,
      linkCustomer,
      linkProvider,
      linkSession: linkCustomer
        ? await hash(readCookie(request, "session"))
        : undefined,
      budgetSetup,
      budgetLoginExpected,
      budgetInvite,
      budgetEmail,
      product,
      fromSignIn,
      showSignupProfile,
      profileDigest: profileTicket ? await hash(profileTicket) : undefined,
    },
    600,
    linkProvider ? "link-" + linkProvider + "." :
      env.MELODY && budgetInvite ? "budget-invite." :
      mobilePrefix || (env.MELODY && product ? (showSignupProfile ? "bundle-split." : "bundle.") : ""),
  );
  const url = env.MELODY
    ? new URL("/oauth2/v1/authorize", portal(env))
    : new URL("/authorize", env.IDENTITY_ORIGIN);
  url.search = new URLSearchParams({
    response_type: "code",
    scope: env.MELODY ? "openid profile" : "openid email",
    client_id: env.MELODY ? env.MELODY_CLIENT! : env.IDENTITY_CLIENT,
    redirect_uri: portal(env) + "/cloud/callback",
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  if (env.MELODY && (signup || (budgetSetup && !budgetSetup.reconnect) || budgetInvite || budgetEmail?.mode==="replacement"))
    url.searchParams.set("step", "sign_up");
  const response = redirect(url.href, cookie("login", state, 600));
  // Allow ten minutes for each step. Only the verified callback can
  // activate this ticket, and its server-side challenge lasts ten minutes.
  if (profileTicket)
    response.headers.append("Set-Cookie", cookie("signup", profileTicket, 1200));
  // Melody can restart without "next". Remember only a known destination,
  // never an arbitrary URL or an invitation token. An interrupted invitation
  // must not turn into a personal trial on restart.
  const plan = destination.startsWith("/cloud/account?plan=")
    ? destination.slice("/cloud/account?plan=".length)
    : destination === "/cloud/budget" && product ? "budget" : "";
  const retry = budgetInvite ? "budget-invite"
    : destination === "/cloud/budget" && !product ? "budget-handoff"
    : isPlan(plan) ? plan
    // Sign-in can switch to signup in place. Save the app even if the
    // original browser-bound Finance or Invoicer handoff has expired.
    : product && product !== "budget" ? (fromSignIn ? "signup-" : "") + product : "";
  response.headers.append("Set-Cookie", cookie("signup_plan", retry, retry ? 3600 : 0));
  // A fresh sign-in abandons outstanding checks for a previous identity.
  for (const name of ["pending", "ceremony"])
    response.headers.append("Set-Cookie", cookie(name, "", 0));
  if (destination !== reviewPath)
    response.headers.append("Set-Cookie", cookie("review", "", 0));
  return response;
}
export async function finishIdentity(env: HostedEnv, req: Request) {
  const query = new URL(req.url).searchParams,
    state = query.get("state");
  assert(
    state && readCookie(req, "login") === state,
    400,
    "Restart sign-in in this browser.",
  );
  const {
    verifier, linkCustomer, linkProvider, linkSession, destination, setupMfa, budgetSetup, budgetLoginExpected, budgetInvite, budgetEmail, showSignupProfile, profileDigest, product, separateEmail, fromSignIn,
  } = await consume(env, env.MELODY ? "melody" : "identity", state);
  assert(query.get("code"), 400, "Sign-in was cancelled.");
  const identityFetch = (legacy: string, melody: string, init: RequestInit) =>
    env.MELODY
      ? env.MELODY.fetch(
          new Request(new URL("/oauth2/v1/" + melody, portal(env)), init),
        )
      : fetch(new URL(legacy, env.IDENTITY_ORIGIN), init);
  const token = await identityFetch("/oauth/token", "token", {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      ...(env.MELODY
        ? { client_id: env.MELODY_CLIENT! }
        : {
            client_id: env.IDENTITY_CLIENT,
            client_secret: env.IDENTITY_SECRET,
          }),
      redirect_uri: portal(env) + "/cloud/callback",
      code: query.get("code")!,
      code_verifier: verifier,
    }),
  });
  assert(token.ok, 401, "Sign-in expired. Please try again.");
  const { access_token } = z
    .object({ access_token: z.string().min(1) })
    .parse(await token.json());
  const profile = await identityFetch("/userinfo", "userinfo", {
    redirect: "manual",
    headers: { Authorization: "Bearer " + access_token },
  });
  assert(profile.ok, 401, "Could not verify your account.");
  const details = await profile.json();
  if (env.MELODY) {
    const p = z
      .object({
        authId: z.string().min(1),
        socialAccountType: z.enum(["Google", "Apple"]).nullable(),
        socialAccountId: z.string().min(1).nullable(),
        email: z.email(),
        emailVerified: z.boolean(),
        attributes: z.unknown().optional(),
      })
      .parse(details);
    assert(p.emailVerified, 403, "Verify your email, then sign in again.");
    assert(
      Boolean(p.socialAccountType) === Boolean(p.socialAccountId),
      403,
      "Invalid identity.",
    );
    const provider =
      p.socialAccountType === "Google"
        ? "google"
        : p.socialAccountType === "Apple"
          ? "apple"
          : undefined;
    const subject = provider
      ? socialAccounts[provider].issuer + "|" + p.socialAccountId
      : "melody:" + identityNamespace(env) + "|" + p.authId;
    if (budgetEmail) {
      assert(!linkCustomer&&!budgetSetup&&!budgetLoginExpected&&!budgetInvite,400,"Invalid Budget change.");
      assert(!setupMfa||budgetEmail.mode==="owner",409,"Set up additional security after changing your sign-in.");
      return finishBudgetEmailProof(env,req,budgetEmail,subject,p.email);
    }
    if (budgetInvite) {
      assert(!linkCustomer && !budgetSetup && !budgetLoginExpected,400,"Invalid Budget invitation.");
      return acceptBudgetInvite(env,req,budgetInvite.digest,subject,p.email,signupProfile.safeParse(p.attributes).data?.displayName,setupMfa===true);
    }
    if (budgetLoginExpected) {
      // A dedicated Budget handoff must not overwrite the work account if
      // the person selects the wrong provider or signs in to another account.
      const work = await customer(env,req);
      const pair = work && await budgetLoginFor(env,work.id,"sponsor");
      const identity = await env.CONTROL.prepare(
        "SELECT customer FROM login_identities WHERE subject=?",
      ).bind(subject).first<{customer:string}>();
      assert(dedicatedBudgetEnabled(env) && !linkCustomer && !budgetSetup &&
        work?.id===budgetLoginExpected.sponsor && pair?.state==="active" &&
        pair.personal===budgetLoginExpected.personal &&
        await hash(readCookie(req,"session"))===budgetLoginExpected.session &&
        identity?.customer===pair.personal,
        403,"Use the verified separate Budget sign-in. Your work session was not changed.");
    }
    if (budgetSetup) {
      // This callback proves the second identity, not an entitlement. No
      // second customer, session, plan, or link is created before review.
      const owner = await customer(env, req);
      assert(
        dedicatedBudgetEnabled(env) && !linkCustomer &&
          owner !== null && owner.id === budgetSetup.owner &&
          owner.security_version === budgetSetup.version &&
          await hash(readCookie(req, "session")) === budgetSetup.session,
        403,
        "Restart the separate sign-in setup from your work account.",
      );
      if (budgetSetup.reconnect) {
        const {personal,version} = budgetSetup.reconnect;
        const linked = await budgetLoginFor(env,owner.id,"sponsor");
        assert(linked?.state==="suspended" && linked.personal===personal,409,"Budget sign-in changed. Start again.");
        const verified = await env.CONTROL.prepare(
          `SELECT c.id FROM customers c JOIN login_identities i ON i.customer=c.id
           WHERE c.id=? AND c.security_version=? AND i.subject=?
           AND NOT EXISTS(SELECT 1 FROM login_totp WHERE customer=c.id)
           AND NOT EXISTS(SELECT 1 FROM login_keys WHERE customer=c.id AND role='second')`,
        ).bind(personal,version,subject).first();
        // The supported reconnect proof is a verified provider identity with
        // no independently enrolled local second factor. Do not bypass one.
        assert(verified,403,"Use the original Budget sign-in. Additional local security-factor reconnect is not supported in this test yet.");
        const candidate = await challenge(env,"budget-separate-reconnect",{
          customer:owner.id,version:owner.security_version,session:budgetSetup.session,
          personal,personalVersion:version,subject,email:p.email,
        },600);
        const response = redirect("/cloud/signup/separate/manage/review",cookie("budget_review",candidate,600));
        response.headers.append("Set-Cookie",cookie("login","",0));
        return response;
      }
      assert(await canSplitNewSuite(env,owner.id),409,"Existing accounts must be reviewed separately.");
      assert(
        !setupMfa,
        409,
        "Finish creating your Budget login first. You can add two-factor authentication in Budget settings.",
      );
      const collision = await env.CONTROL.prepare(
        `SELECT 1 FROM customers WHERE subject=? OR email=? COLLATE NOCASE
        UNION ALL SELECT 1 FROM login_identities WHERE subject=?
        UNION ALL SELECT 1 FROM login_identity_emails WHERE email=? COLLATE NOCASE LIMIT 1`,
      ).bind(subject,p.email,subject,p.email).first();
      assert(!collision,409,"Choose another verified identity for Budget. Existing accounts cannot be combined here.");
      const candidate = await challenge(env,"budget-separate-review",{
        customer: owner.id, version: owner.security_version,
        session: budgetSetup.session, subject, email: p.email,
        name: signupProfile.safeParse(p.attributes).data?.displayName,
      },600);
      const response = redirect("/cloud/signup/separate/review",cookie("budget_review",candidate,600));
      response.headers.append("Set-Cookie",cookie("login","",0));
      return response;
    }
    if (linkCustomer) {
      const owner = await customer(env, req);
      assert(
        owner &&
          owner.id === linkCustomer &&
          linkSession === (await hash(readCookie(req, "session"))),
        403,
        "Sign in to the original account again.",
      );
      assert(
        !linkProvider || linkProvider === provider,
        403,
        "Use the provider you chose in Account settings.",
      );
      const conflict = await env.CONTROL.prepare(
        `SELECT 1 FROM login_identities WHERE subject=? OR (customer=? AND subject GLOB ?)
         UNION ALL SELECT 1 FROM customers WHERE subject=? LIMIT 1`,
      ).bind(subject, owner.id, provider ? socialAccounts[provider].issuer + "|*" : null, subject).first();
      assert(!conflict, 409, "This sign-in already belongs to a Phooey account, or this provider is already connected. Sign in to the existing account or choose another provider. No accounts were merged.");
      const response = redirect(reviewPath, await reviewCookie(env, {
        customer: owner.id, session: linkSession, subject, email: p.email,
      }));
      response.headers.append("Set-Cookie", cookie("login", "", 0));
      return response;
    }
    const profile = signupProfile.safeParse(p.attributes);
    const ticket = readCookie(req, "signup");
    const boundTicket = ticket && profileDigest && (await hash(ticket)) === profileDigest
      ? ticket : undefined;
    return completeSignIn(
      env,
      subject,
      p.email,
      destination,
      provider || showSignupProfile ? null : profile.data ?? null,
      {
        setupMfa: !provider && setupMfa === true,
        profileTicket: boundTicket,
        product, fromSignIn,
        separateEmail: provider ? undefined : separateEmail,
      },
    );
  }
  const p = z
    .object({
      sub: z.string().min(1),
      email: z.email(),
      email_verified: z.boolean(),
    })
    .parse(details);
  assert(
    p.email_verified,
    403,
    "Verify your email with the sign-in provider, then sign in again.",
  );
  return completeSignIn(
    env,
    env.IDENTITY_ORIGIN + "|" + p.sub,
    p.email,
    destination,
    undefined, { product, fromSignIn },
  );
}
export async function socialChangeResult(
  env: HostedEnv,
  owner: Customer,
  provider: Provider,
  change: "linked" | "unlinked",
  device = false,
) {
  const response = device ? Response.json({ saved: true }, { headers: { "Cache-Control": "no-store" } }) : await finishSession(
    env,
    owner.id,
    owner.security_version + 1,
    "/cloud/account",
  );
  // Notification failure must not imply that the committed change failed.
  if (env.MELODY) {
    let sent = false;
    try {
      const result = await env.MELODY.fetch(
        new Request("https://finance-internal.invalid/account", {
          method: "POST",
          redirect: "manual",
          body: JSON.stringify({ action: "notify", email: owner.email, provider, change }),
        }),
      );
      sent = result.ok;
    } catch {
      // Request construction and service calls can throw before returning a promise.
    }
    if (!sent) console.warn("Sign-in method notification failed");
  }
  if (device) return response;
  response.headers.set(
    "Location",
    "/cloud/account?" + change + "=" + provider + "#social-accounts",
  );
  return response;
}

const signupName = (limit: number) =>
  z
    .string()
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u)
    .trim()
    .min(1)
    .max(limit);
export const signupProfile = z.object({
  displayName: signupName(80),
  businessName: z.preprocess(
    (value) => (typeof value === "string" && !value.trim() ? null : value),
    signupName(160).nullish(),
  ),
});

type SignupOptions = {
  setupMfa?: boolean;
  profileTicket?: string;
  product?: SignupProduct;
  fromSignIn?: boolean;
  separateEmail?: string;
};

export function returningDestination({ destination, product, fromSignIn }: SignupOptions & { destination?: string }) {
  return product && !fromSignIn ? existingSignup(product) : signInDestination(destination);
}

export async function completeSignIn(
  env: HostedEnv,
  subject: string,
  email: string,
  destination?: string,
  // Melody passes null when a verified login still needs a profile. Legacy
  // authentication providers do not participate in the Melody signup flow.
  profile?: z.infer<typeof signupProfile> | null,
  { setupMfa, profileTicket, product, fromSignIn, separateEmail }: SignupOptions = {},
) {
  assert(!await env.CONTROL.prepare("SELECT 1 FROM retired_budget_login_subjects WHERE subject=?").bind(subject).first(),403,"This Budget sign-in was replaced. Use the new login.");
  // Resolve by subject. Only an unclaimed social login must also have an
  // unused verified address. Check inside the same transaction as creation
  // and invite redemption so simultaneous callbacks cannot bypass the check.
  const provider = providerOf(subject);
  const unusedEmail = provider
    ? `NOT EXISTS(SELECT 1 FROM customers WHERE pending_free=0 AND email=? COLLATE NOCASE)
    AND NOT EXISTS(SELECT 1 FROM login_identity_emails WHERE email=?)`
    : "1";
  const addresses = provider ? [email, email] : [];
  const canCreate = profile === null ? 0 : 1;
  const newId = id();
  const [claimed, , identity] = await env.CONTROL.batch<{
    id: string;
    security_version: number;
  }>([
    env.CONTROL.prepare(
      `UPDATE customers SET subject=?, email=?, pending_free=0,
        display_name=COALESCE(?,display_name), business_name=COALESCE(?,business_name)
      WHERE ? AND pending_free=1 AND email=? COLLATE NOCASE
      AND NOT EXISTS(SELECT 1 FROM login_identities WHERE subject=?)
      AND NOT EXISTS(SELECT 1 FROM customers WHERE subject=?) AND ${unusedEmail}
      RETURNING id,security_version`,
    ).bind(
      subject,
      email,
      profile?.displayName ?? null,
      profile?.businessName ?? null,
      canCreate,
      email,
      subject,
      subject,
      ...addresses,
    ),
    env.CONTROL.prepare(
      `INSERT INTO customers(id,subject,email,display_name,business_name)
      SELECT ?,?,?,?,? WHERE ? AND NOT EXISTS(SELECT 1 FROM login_identities WHERE subject=?)
      AND ${unusedEmail}
      ON CONFLICT(subject) DO UPDATE SET email=excluded.email`,
    ).bind(
      newId,
      subject,
      email,
      profile?.displayName ?? "",
      profile?.businessName ?? null,
      canCreate,
      subject,
      ...addresses,
    ),
    env.CONTROL.prepare(
      `SELECT c.id,c.security_version FROM customers c JOIN login_identities i ON c.id=i.customer WHERE i.subject=?
      UNION ALL SELECT id,security_version FROM customers WHERE subject=? LIMIT 1`,
    ).bind(subject, subject),
    recordLoginEmail(env, subject, email),
    // Link the intent only to the fresh random ID inserted in this batch.
    // Claimed gifts, existing identities and concurrent callbacks never match.
    ...(canCreate && product ? [env.CONTROL.prepare(
      "INSERT INTO signup_trials(customer,product,budget_email) SELECT id,?,? FROM customers WHERE id=?",
    ).bind(product, separateEmail ?? null, newId)] : []),
  ]);
  const row = identity.results[0];
  if (!row && !canCreate) {
    // Report a collision before asking for names. The write transaction
    // checks again when the completed profile arrives.
    const available =
      !provider ||
      (await env.CONTROL.prepare(`SELECT 1 WHERE ${unusedEmail}`)
        .bind(...addresses)
        .first());
    if (available) {
      // Reuse only the ticket bound to this authorization. Older clients
      // without it receive a fresh ticket on the callback redirect.
      const pending = await storeChallenge(env, "signup", {
        subject,
        email,
        destination: signInDestination(destination),
        product,
        fromSignIn,
        ...(setupMfa ? { setupMfa: true } : {}),
      }, 600, profileTicket ?? randomToken());
      const response = redirect("/cloud/signup/profile", cookie("signup", pending, 600));
      response.headers.append("Set-Cookie", cookie("login", "", 0));
      return response;
    }
  }
  const returning = returningDestination({ destination, product, fromSignIn });
  if (!row && provider)
    throw new AccountLinkRequired(provider, returning, subject, email);
  assert(row, 500, "Could not finish signing in.");
  await env.CONTROL.prepare(
    "INSERT INTO milestones(customer,event,day) SELECT ?,'signup',date('now') WHERE NOT EXISTS(SELECT 1 FROM milestones WHERE customer=? AND event='signup')",
  )
    .bind(row.id, row.id)
    .run();
  // A concurrent signup or link may have resolved to an existing customer.
  const registered = row.id === newId || claimed.results[0]?.id === row.id;
  const next = product && row.id === newId ? signupContinuation : returning;
  return afterPrimary(
    env,
    row.id,
    false,
    row.security_version,
    registered && setupMfa ? setupDestination(next) : next,
  );
}
export async function afterPrimary(
  env: HostedEnv,
  owner: string,
  primaryKey = false,
  expectedVersion?: number,
  destination?: string,
) {
  const policy = await env.CONTROL.prepare(
    `
    SELECT security_version, EXISTS(SELECT 1 FROM login_totp WHERE customer=c.id) AS otp,
      EXISTS(SELECT 1 FROM login_keys WHERE customer=c.id AND role='second') AS security_key
    FROM customers c WHERE id=?`,
  )
    .bind(owner)
    .first<{ security_version: number; otp: number; security_key: number }>();
  assert(
    policy &&
      (expectedVersion === undefined ||
        policy.security_version === expectedVersion),
    403,
    "Security settings changed. Sign in again.",
  );
  if (policy.otp || policy.security_key) {
    const separate = await budgetLoginFor(env, owner, "personal");
    const pending = await challenge(
      env,
      "second",
      {
        customer: owner,
        version: policy.security_version,
        primaryKey,
        destination: signInDestination(destination),
      },
      300,
    );
    const res = redirect(
      "/cloud/security/verify",
      cookie("pending", pending, 300),
    );
    res.headers.append("Set-Cookie", cookie("login", "", 0));
    res.headers.append("Set-Cookie", cookie("signup", "", 0));
    if (destination === "/cloud/budget" || destination === "/cloud/account" || destination === existingSignup("mobile")) {
      const methods = [policy.otp && "code", policy.security_key && !primaryKey && "key"];
      res.headers.set("X-Phooey-Factors", methods.filter(Boolean).join(","));
    }
    // A Budget identity's additional factor must not clear a different
    // signed-in work identity's portal session.
    res.headers.append("Set-Cookie", cookie(separate ? "budget_portal" : "session", "", 0));
    return res;
  }
  return finishSession(env, owner, policy.security_version, destination);
}
export async function finishSession(
  env: HostedEnv,
  owner: string,
  version: number,
  destination?: string,
) {
  const token = randomToken();
  const separate = await budgetLoginFor(env, owner, "personal");
  if (separate) {
    assert(
      dedicatedBudgetEnabled(env) && separate.state === "active" &&
        separate.budget_audience === env.BUDGET_ORIGIN &&
        separate.portal_audience === portal(env) + "#budget_portal",
      403,
      "This Budget sign-in is unavailable.",
    );
  }
  const audience = separate?.portal_audience ?? portal(env);
  const inserted = await env.CONTROL.prepare(
    `INSERT INTO sessions(digest,customer,audience,expires)
    SELECT ?,id,?,? FROM customers WHERE id=? AND security_version=? RETURNING customer`,
  )
    .bind(await hash(token), audience, now() + 86400, owner, version)
    .first();
  assert(inserted, 403, "Security settings changed. Sign in again.");
  const res = redirect(
    separate
      ? (signInDestination(destination) === budgetEmailPath
        ? portal(env)+budgetEmailPath
        : signInDestination(destination) === "/cloud/budget"
        ? portal(env) + "/cloud/budget"
        : env.BUDGET_ORIGIN + "/auth/login")
      : portal(env) + signInDestination(destination),
    cookie(separate ? "budget_portal" : "session", token, 86400),
  );
  res.headers.append("Set-Cookie", cookie("login", "", 0));
  res.headers.append("Set-Cookie", cookie("signup", "", 0));
  res.headers.append("Set-Cookie", cookie("signup_plan", "", 0));
  res.headers.append("Set-Cookie", cookie("pending", "", 0));
  return res;
}
export async function milestone(
  env: HostedEnv,
  customerId: string,
  event:
    | "signup"
    | "ledger_loaded"
    | "sheet_edit"
    | "workspace_visit"
    | "sidebar_visit",
) {
  await env.CONTROL.prepare(
    "INSERT OR IGNORE INTO milestones(customer,event,day) VALUES(?,?,date('now'))",
  )
    .bind(customerId, event)
    .run();
}

export async function reapCheckouts(db:D1Database){
  // Reap only unpublished attempts. A link handed to a customer must be
  // confirmed expired by Stripe before we can release its hold.
  await db.batch([
    db.prepare(`UPDATE customers SET checkout_attempt=NULL WHERE checkout_id IS NULL
      AND id IN (SELECT customer FROM checkout_holds WHERE started<unixepoch()-900)`),
    db.prepare(`DELETE FROM checkout_holds WHERE started<unixepoch()-900
      AND EXISTS(SELECT 1 FROM customers WHERE id=customer AND checkout_id IS NULL)`),
  ]);
}
