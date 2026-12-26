import { base64url } from "jose";

export async function budgetDevice(origin: string) {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const key = base64url.encode(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
  const sign = async (device: string, nonce: string) => {
    const proof = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      new TextEncoder().encode(`budget-ios:${origin}:${device}:${nonce}`),
    );
    return base64url.encode(new Uint8Array(proof));
  };
  return { key, sign };
}
