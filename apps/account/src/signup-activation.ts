import { assert } from "../../finance/src/server/util";
import {
  budgetInvitesEnabled,
  invitePath,
  pendingBudgetInvite,
  sendBudgetInvite,
} from "./budget-invites";
import {
  cookie,
  customer,
  hasBudget,
  hasFinance,
  redirect,
  type Customer,
  type HostedEnv,
} from "./control";
import { escape, page } from "./html";
import { mobileSignupConfirmation } from "./mobile";
import { signupContinuation, type SignupProduct } from "./signup-destination";
import { budgetLoginFor } from "./suite-identities";
import { activatePairedSignup, activateSignup } from "./trials";

const personalRetry = signupContinuation + "/budget";
const inviteManager = invitePath + "/manage";

// Chromium applies the profile form's same-origin policy to the entire
// redirect chain. Finish that navigation here, then open the product in
// a fresh navigation. The link also works with auto-refresh disabled.
export function openApp(req: Request, app: string, url: string) {
  if (!req.headers.get("Accept")?.includes("text/html")) return redirect(url);
  const response = page(
    `Opening ${app}…`,
    `<a class="button" href="${escape(url)}">Open ${app}</a>`,
  );
  response.headers.set("Refresh", "0;url=" + url);
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

function retry(path: string) {
  return page(
    "We couldn’t finish setting up your apps",
    `<p>Your account is saved. You can try again without creating another account or changing your trial dates.</p>
     <a class="button" href="${path}">Try again</a>`,
    503,
  );
}

export async function retryPersonalSignup(env: HostedEnv, req: Request) {
  const account = await customer(env, req, "budget_portal");
  assert(account && budgetInvitesEnabled(env), 401, "Sign in to Budget again.");
  const link = await budgetLoginFor(env, account.id, "personal");
  assert(link?.state === "active", 403, "Sign in to Budget again.");
  if (!(await activatePairedSignup(env, account.id).catch(() => false)))
    return retry(personalRetry);
  return redirect(env.BUDGET_ORIGIN + "/auth/login");
}

export async function continueSignup(
  env: HostedEnv,
  req: Request,
  owner: Customer,
) {
  const response = await resumeSignup(env, req, owner);
  // Retry hints are for an interrupted authorization only. After sign-in
  // the verified owner has their own durable destination, if still needed.
  response.headers.append("Set-Cookie", cookie("signup_plan", "", 0));
  return response;
}

async function resumeSignup(env: HostedEnv, req: Request, owner: Customer) {
  const pending = await env.CONTROL.prepare(
    "SELECT product,budget_email FROM signup_trials WHERE customer=?",
  )
    .bind(owner.id)
    .first<{ product: SignupProduct; budget_email: string | null }>();
  // A native retry may only resume Finance's own shared-account setup.
  // Separate Budget invitations and web signup continuations stay in Account.
  if (pending && req.headers.get("Accept") === "application/json" &&
      new URL(req.url).searchParams.get("open") === "mobile" &&
      (pending.product !== "mobile" || pending.budget_email))
    return redirect("/cloud/account");
  if (!pending) {
    // A returning customer may have used a signup button. An app hint
    // can open existing access only, never create or extend a trial.
    const app = new URL(req.url).searchParams.get("open");
    if (app === "budget" && env.BUDGET_ORIGIN && hasBudget(owner))
      return openApp(req, "Budget", env.BUDGET_ORIGIN + "/auth/login");
    if (hasFinance(owner)) {
      if (app === "mobile") return mobileSignupConfirmation(env, req, owner);
      if (app === "finance") return openApp(req, "Finance", "/cloud/open");
      if (app === "invoicer") return openApp(req, "Invoicer", "/invoicer/");
    }
    return redirect("/cloud/account");
  }
  if (await pendingBudgetInvite(env, owner.id)) return redirect(inviteManager);
  // Send only after optional security setup. Enrolling a factor invalidates
  // invitations sent under the previous security version.
  if (pending.budget_email) {
    try {
      const sent = await sendBudgetInvite(env, owner, pending.budget_email);
      return redirect(inviteManager + (sent ? "?sent=1" : "?failed=1"));
    } catch {
      if (await pendingBudgetInvite(env, owner.id))
        return redirect(inviteManager);
      return retry(signupContinuation);
    }
  }

  try {
    if (!(await activateSignup(env, owner))) return redirect("/cloud/account");
  } catch {
    return retry(signupContinuation);
  }
  const current = await customer(env, req);
  assert(current?.id === owner.id, 401, "Sign in again to open your apps.");
  let response: Response;
  switch (pending.product) {
    case "mobile":
      response = await mobileSignupConfirmation(env, req, current);
      break;
    case "budget":
      // Start a new Budget handoff. The original nonce may have expired
      // during signup, and belongs to a different browser for a split login.
      response = (await budgetLoginFor(env, owner.id, "sponsor"))
        ? page(
            "Budget is ready",
            `<p>Use the separate login you just verified.</p>
            <a class="button" href="${escape(env.BUDGET_ORIGIN + "/auth/login")}">Open Budget</a>`,
          )
        : openApp(req, "Budget", env.BUDGET_ORIGIN + "/auth/login");
      break;
    case "invoicer":
      response = openApp(req, "Invoicer", "/invoicer/");
      break;
    case "finance":
      response = openApp(req, "Finance", "/cloud/open");
      break;
  }
  await env.CONTROL.prepare("DELETE FROM signup_trials WHERE customer=?")
    .bind(owner.id)
    .run();
  return response;
}
