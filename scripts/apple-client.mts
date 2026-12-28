import { decodeJwt, decodeProtectedHeader } from "jose";

// Offline release check only. Apple verifies the signature and key registration.
export function appleClientSecret(client: string, value: string) {
  const secret = value.trim();
  const now = Math.floor(Date.now() / 1000);
  try {
    const { alg, kid } = decodeProtectedHeader(secret);
    const { aud, sub, iss, iat, exp } = decodeJwt(secret);
    if (
      alg === "ES256" &&
      typeof kid === "string" &&
      /^[A-Z0-9]{10}$/.test(kid) &&
      typeof iss === "string" &&
      /^[A-Z0-9]{10}$/.test(iss) &&
      aud === "https://appleid.apple.com" &&
      sub === client &&
      typeof iat === "number" &&
      iat <= now &&
      typeof exp === "number" &&
      exp > now &&
      exp - now <= 15_777_000 &&
      /^[\w-]{86}$/.test(secret.split(".")[2] ?? "")
    )
      return secret;
  } catch {
    // Never print the supplied JWT or a parser exception.
  }
  throw Error(
    "Invalid, expired or mismatched Apple web credential. Regenerate it for the registered Services ID with scripts/setup-social.mjs apple.",
  );
}
