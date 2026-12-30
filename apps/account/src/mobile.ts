import { z } from "zod";
import { AppError, assert, hash, now } from "../../finance/src/server/util";
import {
  hasFinance,
  canonicalOnly,
  financeOrigin,
  challenge,
  consume,
  cookie,
  readCookie,
  redirect,
  workspace,
  type Customer,
  type HostedEnv,
} from "./control";
import { rateLimit } from "../../finance/src/server/auth";
import { escape, form, page } from "./html";
import { canStartSignupTrial } from "./trials";

const proof = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
async function digest(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
export async function beginMobile(env: HostedEnv, req: Request) {
  const query = new URL(req.url).searchParams;
  await rateLimit(
    env.CONTROL,
    "ios:" + (req.headers.get("CF-Connecting-IP") || "local"),
    40,
    900,
  );
  const method = query.get("method");
  const pending = await challenge(
    env,
    "mobile-browser",
    {
      proof: proof.parse(query.get("challenge")),
      state: proof.parse(query.get("state")),
      signup: method === "signup",
    },
    600,
  );

  const target = method === "signup" ? "/cloud/signup?next=/cloud/account"
    : method && ["apple", "google", "passkey", "email"].includes(method)
      ? "/cloud/start?next=/cloud/account&mobileMethod=" + method
      : "/cloud/account";
  return redirect(target, cookie("mobile", pending, 600));
}

export function reconnectFinance() {
  return page(
    "Return to Finance",
    "<p>The connection to the app expired. Close this window and sign in again from Finance with the same account.</p>",
    410,
  );
}

export async function mobileSignupConfirmation(
  env: HostedEnv,
  req: Request,
  c: Customer,
) {
  assert(hasFinance(c), 403, "An active workspace is required.");
  // Setup may take longer than the native handoff. A page load must neither
  // consume the pending request nor issue a new one without the device.
  const token = readCookie(req, "mobile");
  const pending =
    token &&
    (await env.CONTROL.prepare(
      "SELECT 1 FROM challenges WHERE digest=? AND audience='mobile-browser' AND expires>?",
    )
      .bind(await hash(token), now())
      .first());
  if (!pending) return reconnectFinance();
  if (req.headers.get("Accept") === "application/json")
    return Response.json({ ready: true }, { headers: { "Cache-Control": "no-store" } });
  return page(
    "Your workspace is ready",
    `<p class="page-lead">Continue in Finance as <strong>${escape(c.email)}</strong>.</p>` +
      form("/cloud/mobile/authorize", "Open Finance"),
  );
}

export async function authorizeMobile(
  env: HostedEnv,
  req: Request,
  c: Customer,
) {
  // An app restart can lose the in-memory session after account creation
  // and before activation. Only the verified owner's pending mobile signup
  // may resume, and approval still requires active access on a later request.
  // Sending an invitation clears budget_email, but setup still needs the
  // browser until the invitation is accepted or cancelled.
  if (
    !hasFinance(c) &&
    req.headers.get("Accept") === "application/json" &&
    canStartSignupTrial(c) &&
    (await env.CONTROL.prepare(
      `SELECT 1 FROM signup_trials WHERE customer=?1 AND product='mobile' AND budget_email IS NULL
       AND NOT EXISTS (SELECT 1 FROM suite_budget_invites WHERE sponsor=?1)`,
    ).bind(c.id).first())
  )
    return Response.json({ code: "setup_pending" }, {
      status: 409, headers: { "Cache-Control": "no-store" },
    });
  const slot = await workspace(env, c.id);
  assert(slot && hasFinance(c), 403, "An active workspace is required.");
  let pending: { proof: string; state: string };
  try {
    pending = await consume(env, "mobile-browser", readCookie(req, "mobile"));
  } catch (error) {
    if (
      error instanceof AppError &&
      error.status === 400 &&
      req.headers.get("Accept")?.includes("text/html")
    )
      return reconnectFinance();
    throw error;
  }
  const code = await challenge(
    env,
    "mobile-token:" + pending.proof,
    {
      customer: c.id,
      origin: canonicalOnly(slot) ? financeOrigin(env) : slot.origin,
      workspace: slot.id,
      session: await hash(readCookie(req, "session")),
    },
    90,
  );
  return redirect(
    "phooeyfinance://signin?" +
      new URLSearchParams({ code, state: pending.state }),
    cookie("mobile", "", 0),
  );
}
export async function exchangeMobile(env: HostedEnv, req: Request) {
  const { code, verifier } = z
    .object({ code: proof, verifier: proof })
    .parse(await req.json());
  const data = await consume(
    env,
    "mobile-token:" + (await digest(verifier)),
    code,
  );
  const ticket = await challenge(
    env,
    "mobile-workspace:" + data.origin,
    { customer: data.customer, session: data.session, workspace: data.workspace },
    60,
  );
  return Response.json(
    {
      origin: data.origin,
      ticket,
      // Stable view identity only. This is never accepted as a session or grant.
      viewScope: await hash(JSON.stringify(["finance-ios", data.customer, data.workspace])),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
