import type { Env } from "./access";
import { now } from "./helpers";
import type { Topic } from "../reminders";

export type PushTopic = Topic | "transactions" | "budget";
export type AppleEnvironment = "development" | "production";
export type Destination = {
  token: string;
  environment: AppleEnvironment;
  zone: string;
  version: string;
};

const copy: Record<PushTopic, string> = {
  transactions: "New transactions are ready to review.",
  budget: "Your budget has changed.",
  bills: "You have an upcoming payment.",
  tags: "A tag is ready to review.",
  prices: "A price target was reached.",
  invitations: "Your household has invitation activity.",
  household: "Your household membership has changed.",
};

function credentials(env: Env, environment: AppleEnvironment) {
  const production = environment === "production";
  const team = env.BUDGET_APNS_TEAM_ID;
  const id = production
    ? env.BUDGET_APNS_KEY_ID
    : env.BUDGET_APNS_SANDBOX_KEY_ID;
  const key = production
    ? env.BUDGET_APNS_PRIVATE_KEY
    : env.BUDGET_APNS_SANDBOX_PRIVATE_KEY;
  if (
    env.CONTROL &&
    team &&
    id &&
    key &&
    /^[A-Z0-9]{10}$/.test(team) &&
    /^[A-Z0-9]{10}$/.test(id)
  )
    return { team, id, key };
}
export function pushEnabled(env: Env, environment?: AppleEnvironment) {
  return environment
    ? !!credentials(env, environment)
    : !!(credentials(env, "production") || credentials(env, "development"));
}

const cache = new Map<
  AppleEnvironment,
  {
    id: string;
    team: string;
    key: string;
    issued: number;
    value: Promise<string>;
  }
>();
function encode(bytes: string) {
  return btoa(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
async function sign(team: string, id: string, pem: string, issued: number) {
  const bytes = Uint8Array.from(
    atob(pem.replace(/-----[A-Z ]+-----|\s/g, "")),
    (c) => c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    bytes,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const jwt =
    encode(JSON.stringify({ alg: "ES256", kid: id })) +
    "." +
    encode(JSON.stringify({ iss: team, iat: issued }));
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(jwt),
  );
  return jwt + "." + encode(String.fromCharCode(...new Uint8Array(signature)));
}
function bearer(env: Env, environment: AppleEnvironment) {
  const config = credentials(env, environment);
  if (!config) throw Error("APNs unavailable");
  const { id, team, key } = config;
  const previous = cache.get(environment);
  const issued = now();
  if (
    previous &&
    previous.id === id &&
    previous.team === team &&
    previous.key === key &&
    issued - previous.issued < 3000 &&
    issued >= previous.issued
  )
    return previous.value;
  const value = sign(team, id, key, issued);
  cache.set(environment, { ...config, issued, value });
  return value;
}

export async function sendPush(
  env: Env,
  target: Destination,
  route: string,
  topic: PushTopic,
) {
  const host =
    target.environment === "production"
      ? "api.push.apple.com"
      : "api.sandbox.push.apple.com";
  const authorization = "bearer " + (await bearer(env, target.environment));
  const response = await fetch(
    "https://" + host + "/3/device/" + target.token,
    {
      method: "POST",
      // Our Workers compatibility date rejects "error". A redirect is a
      // failed delivery and must never forward the bearer or device token.
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization,
        "content-type": "application/json",
        "apns-topic": "foo.phooey.budget",
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(now() + 3600),
        "apns-collapse-id": route + "." + topic,
      },
      // The opaque route is resolved on-device. No account, household, record,
      // merchant, balance or amount is included in the notification.
      body: JSON.stringify({
        aps: {
          alert: { title: "phooey! budget", body: copy[topic] },
          sound: "default",
          badge: 1,
          "thread-id": route,
        },
        route,
        topic,
      }),
    },
  );
  if (response.status === 200) return "accepted";
  const error = await response.json<{ reason?: string }>().catch(() => null);
  if (
    response.status === 410 ||
    error?.reason === "BadDeviceToken" ||
    error?.reason === "DeviceTokenNotForTopic"
  )
    return "invalid";
  if (error?.reason === "ExpiredProviderToken")
    cache.delete(target.environment);
  console.error("budget.push.rejected", response.status);
  return "retry";
}
