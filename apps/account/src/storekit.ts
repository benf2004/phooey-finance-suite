import { sandboxCustomer, subscriptionPilot } from "./subscription-rollout";
import { SignJWT, importPKCS8, decodeJwt } from "jose";
import { z } from "zod";
import { assert, now, readJSON } from "../../finance/src/server/util";
import { rateLimit } from "../../finance/src/server/auth";
import type { Customer, HostedEnv } from "./control";
import { prepareAccess } from "./trials";
import { stripe } from "./stripe-call";

const bundle = "foo.phooey.budget";
export const products = {
  "foo.phooey.budget.annual": "budget",
  "foo.phooey.bundle.annual": "bundle",
} as const;
const originalId = z.string().regex(/^[0-9]{1,32}$/);
const wrongOwner =
  "This subscription belongs to another Phooey account. Sign in with the original account or use account recovery.";
export const configured = (env: HostedEnv) =>
  !!(
    env.STOREKIT_PRIVATE_KEY &&
    env.STOREKIT_ISSUER &&
    env.STOREKIT_KEY_ID &&
    ["Production", "Sandbox"].includes(env.STOREKIT_ENVIRONMENT ?? "")
  );

export async function preparePurchase(
  env: HostedEnv,
  c: Customer,
  product: unknown,
) {
  // Retain historical Bundle transactions for sync and restore only.
  assert(product === "foo.phooey.budget.annual", 400, "Only Budget is available for purchase in this app.");
  const plan = products[product];
  assert(
    configured(env) && subscriptionPilot(env, c.id),
    503,
    "App Store purchases are temporarily unavailable.",
  );
  assert(
    !c.checkout_id &&
      !c.checkout_attempt &&
      !c.free_plan &&
      !c.is_admin &&
      c.paid_until <= now() &&
      (c.apple_until ?? 0) <= now(),
    409,
    "Manage your existing subscription first.",
  );
  if (c.subscription) {
    const previous = await stripe(
      env,
      "subscriptions/" + encodeURIComponent(c.subscription),
    );
    assert(
      previous.customer === c.stripe_customer &&
        ["canceled", "incomplete_expired"].includes(previous.status),
      409,
      "Manage your existing subscription first.",
    );
  }
  await prepareAccess(env, c.id, plan, true);
  const row = await env.CONTROL.prepare(
    `INSERT INTO apple_customers(customer,token,pending_until)
 SELECT id,?,unixepoch()+900 FROM hosted_accounts WHERE id=? AND security_version=?
 AND paid_until<=unixepoch() AND apple_until<=unixepoch() AND checkout_id IS NULL AND checkout_attempt IS NULL
 AND free_plan IS NULL AND NOT is_admin AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=hosted_accounts.id)
 ON CONFLICT(customer) DO UPDATE SET pending_until=excluded.pending_until WHERE apple_customers.pending_until<=unixepoch() RETURNING token`,
  )
    .bind(crypto.randomUUID(), c.id, c.security_version)
    .first();
  assert(row, 409, "Your account changed. Refresh your plan.");
  return row;
}

// Keep Apple's diagnostics in Worker logs only. Never store raw responses,
// signed records, request URLs, Authorization headers or customer identifiers.
async function logAppleFailure(environment: string, response: Response | null) {
  const body = response ? await response.json().catch(() => null) : null;
  const fields = z.object({
    errorCode: z.number().int().catch(0),
    errorMessage: z.string().catch(""),
  }).safeParse(body).data;
  const message = fields?.errorMessage;
  console.warn("StoreKit subscription lookup failed", {
    environment,
    failure: response ? "http" : "network",
    status: response?.status ?? null,
    errorCode: fields?.errorCode || null,
    errorMessage: message
      ? message.slice(0, 512)
          .replace(/Bearer\s+\S+|\S+@\S+|[\w-]+\.[\w-]+\.[\w.-]+|[\da-f]{8}-[\da-f-]{27}|\d{6,}/gi, "[redacted]")
          .replace(/\s+/g, " ").trim().slice(0, 300)
      : null,
  });
}

// Clients and notifications supply a lookup hint only. Never grant access from
// their payloads. Read current status directly over authenticated Apple HTTPS.
export async function syncApple(
  env: HostedEnv,
  input: unknown,
  expected?: string,
) {
  const original = originalId.parse(input);
  assert(configured(env), 503, "App Store verification is unavailable.");
  const previous = await env.CONTROL.prepare(
    "SELECT customer, environment FROM apple_terms WHERE original=?",
  )
    .bind(original)
    .first<{ customer: string; environment: string }>();
  assert(
    !expected || !previous || previous.customer === expected,
    409,
    wrongOwner,
  );
  const customer = expected ?? previous?.customer;
  assert(customer, 409, wrongOwner);
  // Only an operator can designate disposable App Review accounts. Never
  // select the Apple endpoint from a client or notification environment.
  const review = sandboxCustomer(env, customer);
  const environment = review ? "Sandbox" : env.STOREKIT_ENVIRONMENT!;
  assert(
    !previous || previous.environment === environment,
    409,
    "Subscription environment changed.",
  );
  assert(subscriptionPilot(env, customer), 403, "Purchases are unavailable.");
  const token = await new SignJWT({ bid: bundle })
    .setProtectedHeader({ alg: "ES256", kid: env.STOREKIT_KEY_ID, typ: "JWT" })
    .setIssuer(env.STOREKIT_ISSUER!)
    .setAudience("appstoreconnect-v1")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(
      await importPKCS8(
        env.STOREKIT_PRIVATE_KEY!.replaceAll("\\n", "\n"),
        "ES256",
      ),
    );
  const host =
    environment === "Sandbox"
      ? "api.storekit-sandbox.apple.com"
      : "api.storekit.apple.com";
  // Workers rejects redirect: "error". Never forward the bearer token to
  // another URL. A manual 3xx fails the same check as any other non-2xx.
  const response = await fetch(
    "https://" + host + "/inApps/v1/subscriptions/" + original,
    { headers: { Authorization: "Bearer " + token }, redirect: "manual" },
  ).catch(() => null);
  if (!response?.ok) await logAppleFailure(environment, response);
  assert(
    response?.ok,
    502,
    "Could not verify your purchase with Apple. Try Restore Purchases before subscribing again.",
  );
  const status = z
    .object({
      bundleId: z.literal(bundle),
      environment: z.literal(environment),
      data: z.array(
        z.object({
          lastTransactions: z.array(
            z.object({
              originalTransactionId: z.string(),
              status: z.number(),
              signedTransactionInfo: z.string(),
              signedRenewalInfo: z.string(),
            }),
          ),
        }),
      ),
    })
    .parse(await response.json());
  const last = status.data
    .flatMap((group) => group.lastTransactions)
    .find((v) => v.originalTransactionId === original);
  assert(last, 409, "No matching subscription was found.");
  // These compact records come exclusively from the fixed Server API above.
  const tx = z
    .object({
      bundleId: z.literal(bundle),
      environment: z.literal(environment),
      originalTransactionId: z.literal(original),
      appAccountToken: z.uuid(),
      productId: z.enum([
        "foo.phooey.budget.annual",
        "foo.phooey.bundle.annual",
      ]),
      expiresDate: z.number().int(),
      signedDate: z.number().int(),
      revocationDate: z.number().optional(),
      inAppOwnershipType: z.literal("PURCHASED"),
    })
    .parse(decodeJwt(last.signedTransactionInfo));
  const renewal = z
    .object({
      originalTransactionId: z.literal(original),
      autoRenewStatus: z.number(),
      gracePeriodExpiresDate: z.number().optional(),
      signedDate: z.number(),
    })
    .parse(decodeJwt(last.signedRenewalInfo));
  const owner = await env.CONTROL.prepare(
    "SELECT customer FROM apple_customers WHERE token=?",
  )
    .bind(tx.appAccountToken.toLowerCase())
    .first<string>("customer");
  assert(owner && customer === owner, 409, wrongOwner);
  const plan = products[tx.productId];
  const expires = tx.revocationDate
    ? 0
    : Math.floor(
        (last.status === 1
          ? tx.expiresDate
          : last.status === 4
            ? (renewal.gracePeriodExpiresDate ?? 0)
            : 0) / 1000,
      );
  if (expires > now()) await prepareAccess(env, owner, plan);
  const db = env.CONTROL;
  const [write] = await db.batch([
    db
      .prepare(
        `INSERT INTO apple_terms(original,customer,plan,expires,renew,signed_at,checked,environment)
 SELECT ?1,?2,?3,?4,?5,?6,unixepoch(),?7 FROM customers WHERE id=?2
 AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=?2)
 AND (?4<=unixepoch() OR (
   (paid_until<=unixepoch() OR (subscription IS NULL AND gift_until>=paid_until))
   AND checkout_id IS NULL AND checkout_attempt IS NULL
   AND NOT EXISTS(SELECT 1 FROM apple_terms WHERE customer=?2 AND original<>?1 AND expires>unixepoch())
 ))
 ON CONFLICT(original) DO UPDATE SET plan=excluded.plan,expires=excluded.expires,
 renew=excluded.renew,signed_at=excluded.signed_at,checked=excluded.checked
 WHERE apple_terms.customer=excluded.customer AND apple_terms.environment=excluded.environment AND apple_terms.signed_at<=excluded.signed_at RETURNING original`,
      )
      .bind(
        original,
        owner,
        plan,
        expires,
        renewal.autoRenewStatus,
        Math.max(tx.signedDate, renewal.signedDate),
        environment,
      ),
    db
      .prepare(
        "UPDATE apple_customers SET pending_until=0 WHERE customer=? AND EXISTS(SELECT 1 FROM apple_terms WHERE customer=? AND original=?)",
      )
      .bind(owner, owner, original),
  ]);
  assert(
    write.results.length,
    409,
    "Billing changed. Refresh your subscription before continuing.",
  );
}
export async function appleNotice(req: Request, env: HostedEnv) {
  await rateLimit(
    env.CONTROL,
    "apple-notice:" + (req.headers.get("CF-Connecting-IP") || "local"),
    120,
    60,
  );
  const { signedPayload } = z
    .object({ signedPayload: z.string() })
    .parse(await readJSON(req, 65536));
  const unpack = (compact: string) => {
    try {
      return decodeJwt(compact);
    } catch {
      assert(false, 400, "Invalid notification.");
    }
  };
  const notice = unpack(signedPayload);
  const info = z
    .object({ signedTransactionInfo: z.string().optional() })
    .safeParse(notice.data);
  if (info.success && info.data.signedTransactionInfo) {
    const hint = unpack(info.data.signedTransactionInfo);
    const original = originalId.parse(hint.originalTransactionId);
    // A first notification can arrive before the app reports a purchase.
    // The token only identifies a candidate. Apple must confirm it again.
    const token = z.uuid().safeParse(hint.appAccountToken);
    const customer = await env.CONTROL.prepare(
      "SELECT COALESCE((SELECT customer FROM apple_terms WHERE original=?),(SELECT customer FROM apple_customers WHERE token=?)) AS customer",
    )
      .bind(original, token.success ? token.data.toLowerCase() : null)
      .first<string>("customer");
    if (customer) await syncApple(env, original, customer);
  }
  return new Response(null, { status: 204 });
}
export async function refreshApple(env: HostedEnv) {
  if (!configured(env)) return;
  const stale = await env.CONTROL.prepare(
    "SELECT original FROM apple_terms WHERE checked<unixepoch()-3600 AND expires>unixepoch()-2592000 ORDER BY checked LIMIT 12",
  ).all<{ original: string }>();
  for (const { original } of stale.results) {
    try {
      await syncApple(env, original);
    } catch {
      await env.CONTROL.prepare(
        "UPDATE apple_terms SET checked=unixepoch() WHERE original=?",
      )
        .bind(original)
        .run();
      console.warn("Apple subscription refresh failed");
    }
  }
}
