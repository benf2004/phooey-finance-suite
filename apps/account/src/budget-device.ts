import { base64url } from "jose";
import { z } from "zod";
import { checkOrigin, rateLimit } from "../../finance/src/server/auth";
import {
  assert,
  hash,
  now,
  randomToken,
  readJSON,
} from "../../finance/src/server/util";
import { challenge, consume, cookie, portal, type HostedEnv } from "./control";
import { freshSession } from "./identities";
import { budgetLoginFor, dedicatedBudgetEnabled } from "./suite-identities";

const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const id = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const deviceKey = z.string().regex(/^[A-Za-z0-9_-]{87}$/);

async function publicKey(key: string) {
  const result = await crypto.subtle
    .importKey("raw", new Uint8Array(base64url.decode(key)), algorithm, false, [
      "verify",
    ])
    .catch(() => null);
  assert(result, 400, "Invalid Budget device key.");
  return result;
}

// A prefixed identifier cannot match a SHA-256 session cookie digest.
// A new random ID per login also prevents reusing a proof across accounts.
async function deviceDigest(device: string, key: string) {
  return "budget-ios:" + (await hash(device + ":" + key));
}

const accessAge = 86400;
async function accessCookie(
  env: HostedEnv,
  origin: string,
  digest: string,
  register?: D1PreparedStatement,
) {
  const raw = randomToken();
  const expires = now() + accessAge;
  const issue = env.CONTROL.prepare(
    `INSERT INTO budget_mobile_access(device,digest,expires)
     SELECT digest,?,? FROM sessions WHERE digest=? AND audience=? AND expires>?
     ON CONFLICT(device) DO UPDATE SET digest=excluded.digest,expires=excluded.expires
     RETURNING device`,
  ).bind(await hash(raw), expires, digest, origin, now());
  const issued = register
    ? (await env.CONTROL.batch([register, issue]))[1].results[0]
    : await issue.first();
  assert(issued, register ? 403 : 401, "Sign in to Budget again.");
  return { value: cookie("session", raw, accessAge), expires };
}

export async function registerBudgetDevice(
  env: HostedEnv,
  origin: string,
  grant: { customer: string; session: string },
  source: string,
  key: string,
) {
  await publicKey(key);
  assert(
    await freshSession(env, grant.session),
    403,
    "Sign in to Budget again.",
  );
  const device = randomToken();
  const digest = await deviceDigest(device, key);
  // Only the key registration survives until revocation. Never extend the
  // portal cookie or make this identifier usable for web or API requests.
  const register = env.CONTROL.prepare(
    `INSERT INTO sessions(digest,customer,audience,expires)
     SELECT ?,customer,?,253402300799 FROM sessions
     WHERE digest=? AND customer=? AND audience=? AND expires>?`,
  ).bind(digest, origin, grant.session, grant.customer, source, now());
  return { device, ...(await accessCookie(env, origin, digest, register)) };
}

export async function budgetDevice(req: Request, env: HostedEnv, url: URL) {
  checkOrigin(req);
  await rateLimit(
    env.CONTROL,
    "budget-device:" + (req.headers.get("CF-Connecting-IP") || "local"),
    120,
    900,
  );
  const input = await readJSON(req, 1024);
  const { device, key } = z.object({ device: id, key: deviceKey }).parse(input);
  const digest = await deviceDigest(device, key);
  const origin = url.origin;
  const purpose = "budget-refresh:" + origin + ":" + digest;
  const headers = { "Cache-Control": "private, no-store" };
  if (url.pathname === "/auth/mobile/challenge") {
    const nonce = await challenge(env, purpose, {}, 90);
    return Response.json({ nonce }, { headers });
  }

  const revoke = url.pathname === "/auth/mobile/revoke";
  const { signature } = z
    .object({ signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) })
    .parse(input);
  const action = revoke ? "revoke" : z.object({ nonce: id }).parse(input).nonce;
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    await publicKey(key),
    new Uint8Array(base64url.decode(signature)),
    new TextEncoder().encode(`budget-ios:${origin}:${device}:${action}`),
  );
  assert(valid, 401, "Invalid device proof.");
  if (revoke) {
    await env.CONTROL.prepare(
      "DELETE FROM sessions WHERE digest=? AND audience=?",
    )
      .bind(digest, origin)
      .run();
    return new Response(null, { status: 204, headers });
  }

  await consume(env, purpose, action);
  const session = await env.CONTROL.prepare(
    "SELECT customer FROM sessions WHERE digest=? AND audience=? AND expires>?",
  )
    .bind(digest, origin, now())
    .first<{ customer: string }>();
  assert(session, 401, "This device was signed out.");
  const personal = await budgetLoginFor(env, session.customer, "personal");
  if (personal)
    assert(
      dedicatedBudgetEnabled(env) &&
        personal.state === "active" &&
        personal.budget_audience === origin &&
        personal.portal_audience === portal(env) + "#budget_portal",
      403,
      "Separate Budget sign-in is unavailable.",
    );
  const { value, expires } = await accessCookie(env, origin, digest);
  return Response.json(
    { expires, userId: session.customer },
    { headers: { ...headers, "Set-Cookie": value } },
  );
}
