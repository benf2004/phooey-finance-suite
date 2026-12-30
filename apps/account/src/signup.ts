import { z } from "zod";
import { checkOrigin } from "../../finance/src/server/auth";
import { assert, hash, now, readJSON, readText } from "../../finance/src/server/util";
import {
  completeSignIn,
  consume,
  customer,
  redirect,
  pkceChallenge,
  portal,
  readCookie,
  signupProfile,
  signInDestination,
  type HostedEnv,
} from "./control";
import { providerOf, socialAccounts } from "./identities";
import { requireNativeStart } from "./budget-native";
import { trialSummary, trialProducts } from "./admin-trials";
import { trialDays } from "./pricing";
import { escape, page } from "./html";
import {
  budgetInvitesEnabled,
  recipientEmail,
} from "./budget-invites";
import { signupContinuation } from "./signup-destination";
import { openApp } from "./signup-activation";
import { type Customer } from "./control";

// Check code requests, verification and account creation before forwarding to Melody.
// Only the callback consumes the state. Keep credentials and profile data out
// of the login challenge and the setup preference out of Melody.
export async function signupBody(req: Request, env: HostedEnv) {
  checkOrigin(req);
  const state = readCookie(req, "login");
  if (!state || !env.MELODY_CLIENT) return null;
  const data = await readJSON(req, 8192);
  const body = z
    .looseObject({
      state: z.literal(state),
      clientId: z.literal(env.MELODY_CLIENT),
      redirectUri: z.literal(portal(env) + "/cloud/callback"),
      codeChallengeMethod: z.enum(["S256", "s256"]),
      codeChallenge: z.string(),
      email: z.unknown().optional(),
    })
    .safeParse(data).data;
  if (!body) return null;
  const digest = await hash(state);
  const pending = await env.CONTROL.prepare(
    `SELECT json_extract(payload,'$.verifier') AS verifier,
            json_extract(payload,'$.destination') AS destination,
            json_extract(payload,'$.showSignupProfile') AS offerSeparate FROM challenges
     WHERE digest=? AND audience='melody' AND expires>?
       AND json_extract(payload,'$.linkCustomer') IS NULL`,
  )
    .bind(digest, now())
    .first<{ verifier: string; destination: string; offerSeparate: number }>();
  if (
    !pending?.verifier ||
    body.codeChallenge !== (await pkceChallenge(pending.verifier))
  )
    return null;
  const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
  assert(email.safeParse(body.email).success, 400, "isEmail");
  const { setupMfa, budgetSeparate, budgetEmail, ...payload } = body;
  // The service uses this flag only after it verifies the code or ticket.
  // A social-only customer must add a password from authenticated settings.
  delete payload.financeExisting;
  if (payload.action === "continue") {
    // Only a live native Budget handoff can select the password step before
    // proof of email ownership. Never forward either cookie to Melody.
    const nonce = readCookie(req, "budget_nonce");
    if (!env.BUDGET_ORIGIN || !nonce || pending.destination !== "/cloud/budget")
      return null;
    await requireNativeStart(env, await hash(nonce));
    payload.email = email.parse(body.email);
  } else if (payload.action !== "send") {
    const address = email.parse(body.email);
    const existing = await env.CONTROL.prepare(
      `SELECT 1 FROM customers WHERE pending_free=0 AND email=? COLLATE NOCASE
       UNION ALL SELECT 1 FROM login_identity_emails WHERE email=? COLLATE NOCASE LIMIT 1`,
    )
      .bind(address, address)
      .first();
    if (existing) payload.financeExisting = true;
  }
  const creating = payload.action === undefined && typeof payload.ticket === "string" && !payload.financeExisting;
  // A newer email form collects this preference on the password step.
  // Older clients and social signups still get a verified profile form.
  const offered = creating && pending.offerSeparate && typeof budgetSeparate === "boolean" && budgetInvitesEnabled(env);
  const separateEmail = offered && budgetSeparate && typeof budgetEmail === "string" ? recipientEmail(budgetEmail) : null;
  if (offered && budgetSeparate)
    assert(separateEmail && separateEmail !== email.parse(body.email), 400, "Enter a different email for Budget.");
  return {
    body: JSON.stringify(payload),
    digest,
    setupMfa: creating && setupMfa === true,
    offered,
    separateEmail,
  };
}

// The browser has already proven ownership of this email through Melody.
// The identity and destination always come from the signup challenge.
export async function finishSignup(req: Request, env: HostedEnv) {
  const post = req.method === "POST";
  assert(post || req.method === "GET", 405, "Use GET or POST.");
  const expired = async () => {
    // Back or refresh after a successful submission can revisit this URL.
    const c = await customer(env, req);
    if (c) {
      const pending = await env.CONTROL.prepare("SELECT 1 FROM signup_trials WHERE customer=?").bind(c.id).first();
      return redirect(pending ? signupContinuation : "/cloud/account");
    }
    return page(
      "Sign-up expired",
      '<p>Sign in again with the same account to finish signing up.</p><a class="button" href="/cloud/signup">Restart sign-up</a>',
      410,
    );
  };
  const ticket = readCookie(req, "signup");
  if (!ticket) return expired();
  const digest = await hash(ticket);
  const pending = await env.CONTROL.prepare(
    "SELECT payload FROM challenges WHERE digest=? AND audience='signup' AND expires>?",
  )
    .bind(digest, now())
    .first<{ payload: string }>();
  if (!pending) return expired();

  const {
    subject,
    email,
    destination,
    product,
    setupMfa: requestedMfa,
  } = JSON.parse(pending.payload);
  const budget = product === "budget" || destination === "/cloud/budget" || destination === "/cloud/account?plan=budget";
  const pendingTrial = await env.CONTROL.prepare(
    `SELECT budget_trial_until,finance_trial_until,free_plan FROM hosted_accounts
      WHERE pending_free=1 AND email=? COLLATE NOCASE
      AND (free_plan IS NOT NULL OR budget_trial_until>unixepoch() OR finance_trial_until>unixepoch())`,
  ).bind(email).first<Pick<Customer,"budget_trial_until"|"finance_trial_until"|"free_plan">>();
  const inviteChoice = budgetInvitesEnabled(env) && !!product && !pendingTrial;
  let budgetSeparate = false,
    budgetEmail = "";
  let displayName = "";
  let businessName = "";
  let setupMfa = requestedMfa === true;
  let error = "";
  let invalidField = "";
  if (post) {
    const form = new URLSearchParams(await readText(req, 4096));
    // A second sign-in in another tab must not receive this form's names.
    if (form.get("flow") !== digest) return expired();
    displayName = form.get("displayName") ?? "";
    businessName = budget ? "" : (form.get("businessName") ?? "");
    setupMfa = form.get("setupMfa") === "on";
    budgetSeparate = inviteChoice && form.get("budgetSeparate") === "on";
    budgetEmail = budgetSeparate ? (form.get("budgetEmail") ?? "").trim() : "";
    const profile = signupProfile.safeParse({ displayName, businessName });
    if (
      budgetSeparate &&
      (!recipientEmail(budgetEmail) ||
        budgetEmail.toLowerCase() === String(email).toLowerCase())
    ) {
      invalidField = "budgetEmail";
      error = "Enter a different email for Budget.";
    } else if (profile.success) {
      const { subject, email, destination, product, fromSignIn } = await consume(
        env,
        "signup",
        ticket,
      );
      const signedIn = await completeSignIn(
        env,
        subject,
        email,
        destination,
        profile.data,
        {
          setupMfa, product, fromSignIn,
          separateEmail: budgetSeparate ? recipientEmail(budgetEmail) : undefined,
        },
      );
      // The next redirect crosses origins. End the profile POST here and
      // resume the original handoff without replacing Budget's invite cookies.
      const handoff = portal(env) + "/cloud/budget";
      if (signedIn.headers.get("Location") !== handoff) return signedIn;
      const response = openApp(req, "Budget", handoff);
      for (const value of signedIn.headers.getSetCookie())
        response.headers.append("Set-Cookie", value);
      return response;
    } else {
      invalidField = String(profile.error.issues[0].path[0]);
      error =
        invalidField === "displayName"
          ? "Enter your name on one line, up to 80 characters."
          : "Use one line for your business name, up to 160 characters, or leave it blank.";
    }
  }
  const terms = pendingTrial?.free_plan
    ? "Complimentary access to " + trialProducts[pendingTrial.free_plan] + "."
    : pendingTrial
      ? trialSummary(pendingTrial).join(". ") + ". This trial ends automatically without a charge."
      : product
        ? `Try Budget, Finance and Invoicer free for ${trialDays} days. Your trial starts automatically when you finish signup. No card required. No automatic charge.`
        : "";
  const provider = providerOf(subject);
  const next = encodeURIComponent(product === "budget" && destination === "/cloud/budget"
    ? "/cloud/account?plan=budget" : signInDestination(destination));
  const invalid = (name: string) =>
    invalidField === name
      ? ' aria-invalid="true" aria-describedby="profile-error"'
      : "";
  return page(
    "Finish creating your account",
    `<p class="security-account"><span>${provider ? socialAccounts[provider].name : "Verified email"}</span> <strong>${escape(email)}</strong></p>
    ${terms ? `<p>${terms}</p>` : ""}
    <form method="post" action="/cloud/signup/profile" class="signup-profile">
      <input type="hidden" name="flow" value="${digest}">
      ${error ? `<p class="form-error" role="alert" id="profile-error">${escape(error)}</p>` : ""}
      <label><span>Your name <span class="signup-required" aria-hidden="true">*</span></span><input name="displayName" autocomplete="name" maxlength="80" required value="${escape(displayName)}"${invalid("displayName")}></label>
      ${
        budget
          ? ""
          : `<label>Business name<input name="businessName" autocomplete="organization" maxlength="160" value="${escape(businessName)}"${invalid("businessName")}></label>`
      }
      ${inviteChoice ? `<div class="signup-budget-option"><div class="signup-budget-line"><input type="checkbox" name="budgetSeparate" id="budget-separate" aria-label="Use a different login for Budget"${budgetSeparate ? " checked" : ""}><span class="signup-budget-text"><label for="budget-separate">Use a different login for</label> <a href="${escape(new URL("/", env.BUDGET_PROMO_ORIGIN || "https://getbudget.phooey.foo").href)}" target="_blank" rel="noopener noreferrer">Budget</a></span><div class="signup-budget-help"><details><summary aria-label="About separate Budget sign-in" aria-describedby="budget-separate-help" aria-controls="budget-separate-help">?</summary></details><span id="budget-separate-help" role="tooltip">Use your personal email for Budget instead of your work email.</span></div></div><div class="signup-budget-email"><label><span>Budget email <span class="signup-required" aria-hidden="true">*</span></span><input type="text" inputmode="email" aria-required="true" name="budgetEmail" autocomplete="off" maxlength="254" value="${escape(budgetEmail)}"${invalid("budgetEmail")}></label><small>We’ll send an invite to finish setup.</small></div></div>` : ""}
      <label class="signup-mfa"><input type="checkbox" name="setupMfa"${setupMfa ? " checked" : ""}><span>Set up two-factor authentication next</span></label>
      <button type="submit">Create account</button>
    </form>
    <script defer src="/business/assets/signup.js"></script>
    <p class="page-footnote">By signing up, you confirm you’re at least 18 and agree to our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/terms/">Terms of Service</a>. Read our <a target="_blank" rel="noreferrer" href="https://legal.phooey.foo/privacy/">Privacy Policy</a>.</p>
    <a href="/cloud/signup?next=${next}">Use another account</a>`,
    error ? 400 : 200,
  );
}
