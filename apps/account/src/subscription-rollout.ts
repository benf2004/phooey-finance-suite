import type { HostedEnv } from "./control";

// Use authenticated customer IDs only. Never accept a storefront, email,
// environment or eligibility flag from a device or notification.
export const sandboxCustomer = (env: HostedEnv, id: string) =>
  !!id &&
  !!env.STOREKIT_SANDBOX_CUSTOMERS?.split(",").some((s) => s.trim() === id);

export const subscriptionPilot = (env: HostedEnv, id: string) =>
  env.STOREKIT_ENVIRONMENT === "Sandbox" ||
  env.STOREKIT_PUBLIC_SALES === "true" ||
  sandboxCustomer(env, id);
