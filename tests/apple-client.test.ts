import { generateKeyPair, SignJWT } from "jose";
import { expect, it } from "vitest";
import { appleClientSecret } from "../scripts/apple-client.mts";

const client = "test.phooey.web";
const now = Math.floor(Date.now() / 1000);
async function credential(sub = client, exp = now + 180 * 86400) {
  const { privateKey } = await generateKeyPair("ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: "ABC1234567" })
    .setIssuer("TEAM123456")
    .setSubject(sub)
    .setAudience("https://appleid.apple.com")
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(privateKey);
}

it("normalizes surrounding whitespace without changing the Apple web JWT", async () => {
  const jwt = await credential();
  expect(appleClientSecret(client, " " + jwt + "\n")).toBe(jwt);
});

it("blocks stale, malformed and wrong-client credentials without printing them", async () => {
  for (const secret of [
    "sensitive",
    await credential("test.phooey.ios"),
    await credential(client, now - 1),
    await credential(client, now + 365 * 86400),
    (await credential()).slice(0, -1),
  ]) {
    expect(() => appleClientSecret(client, secret)).toThrow(
      /^Invalid, expired or mismatched Apple web credential\./,
    );
  }
});
