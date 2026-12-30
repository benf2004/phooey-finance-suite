import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { headroom } from "./shards";
import { rateLimit } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON } from "../../finance/src/server/util";
import {
  afterPrimary,
  challenge,
  completeSignIn,
  signupProfile,
  consume,
  cookie,
  readCookie,
  type HostedEnv,
} from "./control";
import { socialAccounts, type Provider } from "./identities";

export const budgetBundle = "foo.phooey.budget";
const financeBundle = "foo.phooey.finance";
export function passkeyAssociation(env: HostedEnv) {
  const bundles = env.BUDGET_ORIGIN
    ? [budgetBundle, financeBundle]
    : [financeBundle];
  return {
    webcredentials: { apps: bundles.map((bundle) => "BCU8ZR2922." + bundle) },
  };
}

const keys = {
  apple: createRemoteJWKSet(new URL("https://appleid.apple.com/auth/keys")),
  google: createRemoteJWKSet(
    new URL("https://www.googleapis.com/oauth2/v3/certs"),
  ),
};

export async function verifyProvider(
  provider: Provider,
  identityToken: string,
  secret: string,
  audience: string,
  iosClient?: string,
) {
  const { issuer, name } = socialAccounts[provider];
  const google = provider === "google";
  const verified = await jwtVerify(identityToken, keys[provider], {
    issuer: google ? [issuer, "accounts.google.com"] : issuer,
    audience,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "iat", "sub", "nonce"],
    maxTokenAge: "5m",
  }).catch(() => null);
  const claims = verified?.payload;
  assert(
    typeof claims?.sub === "string" &&
      claims.sub &&
      claims.sub.length <= 255 &&
      claims.aud === audience &&
      claims.nonce === (await hash(secret)) &&
      (!google || (iosClient && claims.azp === iosClient)),
    401,
    "Couldn’t verify " + name + " sign-in. Try again.",
  );

  return {
    sub: claims.sub,
    email: claims.email,
    email_verified: claims.email_verified,
  };
}

export function linkedAccount(env: HostedEnv, subject: string) {
  return env.CONTROL.prepare(
    `SELECT c.id,c.security_version FROM login_identities i JOIN customers c ON c.id=i.customer
     WHERE i.subject=? AND c.pending_free=0
     AND NOT EXISTS(SELECT 1 FROM retired_budget_login_subjects r WHERE r.subject=i.subject)`,
  )
    .bind(subject)
    .first<{ id: string; security_version: number }>();
}

async function financeStart(env: HostedEnv, req: Request) {
  const mobile = await hash(readCookie(req, "mobile"));
  const start = await env.CONTROL.prepare(
    "SELECT json_extract(payload, '$.signup') AS signup FROM challenges WHERE digest=? AND audience='mobile-browser' AND expires>?",
  )
    .bind(mobile, now())
    .first<{ signup: number | null }>();
  assert(start, 400, "Restart Finance sign-in.");
  return { mobile, signup: start.signup === 1 };
}

async function hasSignupCapacity(env: HostedEnv) {
  return (
    env.BUDGET_ORIGIN &&
    (env.SHARDED !== "true" || (await headroom(env.CONTROL)).bundle > 0)
  );
}

function signupPaused() {
  return Response.json(
    { code: "signup_paused", error: "New signups are temporarily paused." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export async function financeProvider(
  env: HostedEnv,
  req: Request,
  provider: Provider,
  start: boolean,
) {
  const google = provider === "google";
  const audience = google ? env.FINANCE_GOOGLE_SERVER_CLIENT : financeBundle;
  const clientID = env.FINANCE_GOOGLE_IOS_CLIENT;
  assert(
    env.MELODY && audience && (!google || clientID),
    503,
    "Sign-in unavailable.",
  );
  await rateLimit(
    env.CONTROL,
    "finance-provider:" + (req.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  const { mobile, signup } = await financeStart(env, req);
  const purpose = "finance-ios:" + provider;
  if (start) {
    const secret = await challenge(env, purpose, { mobile }, 300);
    return Response.json(
      {
        nonce: await hash(secret),
        ...(google ? { clientID, serverClientID: audience } : {}),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": cookie("ceremony", secret, 300),
        },
      },
    );
  }
  const { identityToken } = z
    .strictObject({
      identityToken: z.string().min(1).max(8192),
    })
    .parse(await readJSON(req, 10000));
  const secret = readCookie(req, "ceremony");
  const attempt = await consume(env, purpose, secret);
  assert(attempt.mobile === mobile, 403, "Restart Finance sign-in.");
  const claims = await verifyProvider(
    provider,
    identityToken,
    secret,
    audience,
    clientID,
  );
  const account = await linkedAccount(
    env,
    socialAccounts[provider].issuer + "|" + claims.sub,
  );
  if (!account) {
    assert(signup, 403, "Use a linked sign-in method.");
    const email = z.email().max(254).safeParse(claims.email);
    assert(
      email.success &&
        (claims.email_verified === true || claims.email_verified === "true"),
      403,
      "Sign up with a verified email.",
    );
    const address = email.data.toLowerCase();
    if (!(await hasSignupCapacity(env))) return signupPaused();
    await checkSignupIdentity(env, provider, claims.sub, address);
    const ticket = await challenge(
      env,
      "finance-ios-signup",
      { mobile, provider, subject: claims.sub, email: address },
      300,
    );
    return Response.json(
      { next: "/cloud/security/finance/signup", email: address },
      {
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": cookie("ceremony", ticket, 300),
        },
      },
    );
  }
  await providerProfile(env, provider, claims.sub);
  return afterPrimary(
    env,
    account.id,
    false,
    account.security_version,
    "/cloud/account",
  );
}

// Check before offering a profile and again before contacting the identity
// service. completeSignIn also checks for collisions in the insert transaction.
async function checkSignupIdentity(
  env: HostedEnv,
  provider: Provider,
  subject: string,
  email: string,
) {
  const identity = socialAccounts[provider].issuer + "|" + subject;
  const conflict = await env.CONTROL.prepare(
    `SELECT 1 FROM customers WHERE pending_free=0 AND (email=?1 COLLATE NOCASE OR subject=?2)
     UNION ALL SELECT 1 FROM login_identity_emails WHERE email=?1 COLLATE NOCASE OR subject=?2
     UNION ALL SELECT 1 FROM login_identities WHERE subject=?2
     UNION ALL SELECT 1 FROM retired_budget_login_subjects WHERE subject=?2 LIMIT 1`,
  )
    .bind(email, identity)
    .first();
  assert(!conflict, 409, "Sign in with your existing account.");
}

export async function finishFinanceSignup(env: HostedEnv, req: Request) {
  const profile = signupProfile.strict().parse(await readJSON(req, 2048));
  const { mobile, signup } = await financeStart(env, req);
  assert(signup, 403, "Restart Finance signup.");
  // A temporary capacity pause should leave the verified ticket usable
  // until its original expiry. Consume it before any identity writes.
  if (!(await hasSignupCapacity(env))) return signupPaused();
  const attempt = await consume(
    env,
    "finance-ios-signup",
    readCookie(req, "ceremony"),
  );
  assert(attempt.mobile === mobile, 403, "Restart Finance signup.");
  const {
    provider,
    subject,
    email,
  }: { provider: Provider; subject: string; email: string } = attempt;
  await checkSignupIdentity(env, provider, subject, email);
  await providerProfile(env, provider, subject, email);
  return completeSignIn(
    env,
    socialAccounts[provider].issuer + "|" + subject,
    email,
    "/cloud/account",
    profile,
    { product: "mobile" },
  );
}

export async function providerProfile(
  env: HostedEnv,
  provider: Provider,
  subject: string,
  email?: string,
  linking = false,
) {
  assert(env.MELODY, 503, "Account verification is unavailable.");
  const response = await env.MELODY.fetch(
    new Request("https://finance-internal.invalid/account", {
      method: "POST",
      // Workers supports manual redirects. Only a successful JSON response
      // from the private binding can authorize this identity.
      redirect: "manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: linking
          ? "provider-link"
          : email
            ? "provider-signup"
            : "provider-login",
        provider,
        subject,
        email,
      }),
    }),
  ).catch(() => null);
  assert(
    response?.status !== 409,
    403,
    "This sign-in is unavailable. Try another method.",
  );
  const verifiedProfile = response?.ok
    ? await response.json<{ subject?: string }>().catch(() => null)
    : null;
  assert(
    verifiedProfile?.subject === subject,
    503,
    "Account verification is unavailable. Try again later.",
  );
}
