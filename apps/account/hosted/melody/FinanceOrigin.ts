// The Melody private service supports exactly two first-party hosts during
// the account migration. Retain the established Finance issuer for old
// requests; account-origin requests use their own issuer, origin checks,
// callback and reset/email links. A caller cannot select an arbitrary host.
const legacy = "https://finance.phooey.foo";
const account = "https://account.phooey.foo";
export function financeIdentityEnvironment<T extends {
  AUTH_SERVER_URL: string;
  ACCOUNT_AUTH_ORIGIN?: string;
  COMPANY_LOGO_URL?: string;
  ENABLE_USER_ATTRIBUTE: boolean;
}>(env: T, url: string): T {
  const origin = new URL(url).origin;
  const useAccount = env.AUTH_SERVER_URL === legacy && env.ACCOUNT_AUTH_ORIGIN === account && origin === account;
  if (!useAccount && origin !== env.AUTH_SERVER_URL) return env;

  // Signup writes the profile attributes seeded by client.sql and userinfo
  // reads them back. Older Worker configs can retain Melody's default of false.
  const bindings = env.ENABLE_USER_ATTRIBUTE ? env : { ...env, ENABLE_USER_ATTRIBUTE: true };
  if (!useAccount) return bindings;
  return { ...bindings, AUTH_SERVER_URL: account, COMPANY_LOGO_URL: account + "/business/assets/phooey.svg" };
}
