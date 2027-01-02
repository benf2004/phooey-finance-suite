import { accountJson } from "./account-credentials";
import {
  verifyProvider,
  linkedAccount,
  providerProfile,
  budgetBundle as bundle,
} from "./native-providers";
import { z } from "zod";
import { rateLimit } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON } from "../../finance/src/server/util";
import {
  afterPrimary,
  customer,
  socialChangeResult,
  challenge,
  completeSignIn,
  consume,
  cookie,
  readCookie,
  signupProfile,
  type HostedEnv,
  type Customer,
} from "./control";
import { beginNativeBudget } from "./budget-domain";
import {
  linkIdentity,
  freshSession,
  socialAccounts,
  type Provider,
} from "./identities";

export async function requireNativeStart(env: HostedEnv, budget: string) {
  assert(
    await env.CONTROL.prepare(
      "SELECT 1 FROM challenges WHERE digest=? AND audience=? AND expires>?",
    )
      .bind(budget, "budget-native-start:" + env.BUDGET_ORIGIN, now())
      .first(),
    400,
    "Start sign-in from Budget.",
  );
}

export async function budgetProvider(
  env: HostedEnv,
  req: Request,
  provider: Provider,
  start: boolean,
  linking = false,
  device?: { account: Customer; session: string },
) {
  const { issuer, name } = socialAccounts[provider];
  const google = provider === "google";
  const audience = google ? env.BUDGET_GOOGLE_SERVER_CLIENT : bundle;
  assert(
    env.MELODY &&
      env.BUDGET_ORIGIN &&
      audience &&
      (!google || env.BUDGET_GOOGLE_IOS_CLIENT),
    503,
    name + " sign-in is unavailable.",
  );
  await rateLimit(
    env.CONTROL,
    "budget-provider:" + (req.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  const owner = device?.account ?? (linking ? await customer(env, req) : null);
  const session = device?.session ?? await hash(readCookie(req, "session"));
  if (linking)
    assert(
      owner && (device || (await freshSession(env, session))),
      403,
      "Confirm your identity again.",
    );
  const entry = linking ? session : readCookie(req, "budget_nonce");
  const purpose = (linking ? "budget-link:" : "budget-ios:") + provider;
  if (start) {
    // Accept a prior Budget start or create one with the app's PKCE challenge
    // here, avoiding two redirects before the system prompt.
    const nonce =
      entry || (await beginNativeBudget(req, env, await readJSON(req, 1024)));
    const budget = await hash(nonce);
    if (entry && !linking) await requireNativeStart(env, budget);
    // The provider sees a digest. Its ID token alone cannot redeem this attempt.
    const secret = await challenge(env, purpose, { budget }, 300);
    const response = Response.json(
      {
        nonce: await hash(secret),
        ...(linking ? { link: true } : {}),
        ...(google
          ? { clientID: env.BUDGET_GOOGLE_IOS_CLIENT, serverClientID: audience }
          : {}),
      },
      {
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": cookie("ceremony", secret, 300),
        },
      },
    );
    if (!entry)
      response.headers.append("Set-Cookie", cookie("budget_nonce", nonce, 600));
    return response;
  }
  const { identityToken, signup } = z
    .object({
      identityToken: z.string().min(1).max(8192),
      signup: z.boolean().optional(),
    })
    .parse(await readJSON(req, 10000));
  const secret = readCookie(req, "ceremony");
  const attempt = await consume(env, purpose, secret);
  assert(
    attempt.budget === (await hash(entry)),
    403,
    "Restart Budget sign-in.",
  );
  const claims = await verifyProvider(
    provider,
    identityToken,
    secret,
    audience,
    env.BUDGET_GOOGLE_IOS_CLIENT,
  );

  // Returning users are identified only by subject, even on the signup screen.
  const subject = issuer + "|" + claims.sub;
  if (linking && owner) {
    assert(
      (claims.email_verified === true || claims.email_verified === "true") &&
        z.email().safeParse(claims.email).success,
      403,
      "Share a verified email address to link this sign-in.",
    );
    assert(
      !(await env.CONTROL.prepare(
        "SELECT 1 FROM retired_budget_login_subjects WHERE subject=?",
      )
        .bind(subject)
        .first()),
      403,
      "This sign-in is unavailable.",
    );
    await providerProfile(
      env,
      provider,
      claims.sub,
      String(claims.email),
      true,
    );
    await linkIdentity(
      env,
      owner,
      session,
      subject,
      String(claims.email),
      provider,
    );
    return socialChangeResult(env, owner, provider, "linked", !!device);
  }
  const account = await linkedAccount(env, subject);
  if (account) {
    await providerProfile(env, provider, claims.sub);
    return afterPrimary(
      env,
      account.id,
      false,
      account.security_version,
      "/cloud/budget",
    );
  }

  const email = z.email().max(254).safeParse(claims.email);
  const address =
    email.success &&
    (claims.email_verified === true || claims.email_verified === "true")
      ? email.data.toLowerCase()
      : null;
  await requireNativeStart(env, attempt.budget);
  assert(
    !(await env.CONTROL.prepare(
      "SELECT 1 FROM retired_budget_login_subjects WHERE subject=?",
    )
      .bind(subject)
      .first()),
    403,
    "This Budget sign-in was replaced. Use the new login.",
  );
  // Only a signed, verified provider claim can trigger this guidance. A
  // matching address never signs anyone in or links the new subject.
  if (
    address &&
    (await env.CONTROL.prepare(
      `SELECT 1 FROM customers WHERE pending_free=0 AND email=? COLLATE NOCASE
     UNION ALL SELECT 1 FROM login_identity_emails WHERE email=? LIMIT 1`,
    )
      .bind(address, address)
      .first())
  ) {
    return accountJson(
      {
        code: "account_link_required",
        error:
          "This email already belongs to a Phooey account. Sign in as usual, then open Profile and Security and choose Link " +
          name +
          ".",
      },
      409,
    );
  }
  assert(
    signup,
    403,
    "This " +
      name +
      " sign-in isn’t linked. Sign in as usual and choose Link " +
      name +
      " in Profile and Security, or choose Sign up for a new account.",
  );
  assert(
    address,
    403,
    name +
      " didn’t provide a verified email. Sign up with email, or sign in as usual and link " +
      name +
      " in Profile and Security.",
  );
  const ticket = await challenge(
    env,
    "budget-ios-signup",
    {
      budget: attempt.budget,
      provider,
      subject: claims.sub,
      email: address,
    },
    300,
  );
  return Response.json(
    { next: "/cloud/security/budget/signup", email: address },
    {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": cookie("ceremony", ticket, 300),
      },
    },
  );
}

// The app supplies only the name. The verified identity and original Budget
// authorization are bound together in the one-use signup challenge.
export async function finishBudgetSignup(env: HostedEnv, req: Request) {
  const profile = signupProfile
    .pick({ displayName: true })
    .strict()
    .parse(await readJSON(req, 1024));
  const {
    budget,
    provider,
    subject,
    email,
  }: {
    budget: string;
    provider: Provider;
    subject: string;
    email: string;
  } = await consume(env, "budget-ios-signup", readCookie(req, "ceremony"));
  assert(
    budget === (await hash(readCookie(req, "budget_nonce"))),
    403,
    "Restart Budget sign-up.",
  );
  await requireNativeStart(env, budget);
  await providerProfile(env, provider, subject, email);
  return completeSignIn(
    env,
    socialAccounts[provider].issuer + "|" + subject,
    email,
    "/cloud/budget",
    profile,
  );
}
