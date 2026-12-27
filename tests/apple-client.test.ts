import { exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

it("renews Apple independently of the archived provider inputs", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "phooey-apple-"));
  try {
    const dir = join(cwd, ".private/launch");
    mkdirSync(dir, { recursive: true });
    const setup = (...args: string[]) =>
      execFileSync(
        process.execPath,
        [resolve("scripts/setup-social.mjs"), ...args],
        {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    const pair = await generateKeyPair("ES256", { extractable: true });
    const key = join(cwd, "AuthKey_ABC1234567.p8");
    writeFileSync(key, await exportPKCS8(pair.privateKey), { mode: 0o600 });
    expect(() =>
      setup("apple", key, "TEAM123456", "BAD1234567", client),
    ).toThrow(/key ID/);
    setup("apple", key, "TEAM123456", "ABC1234567", client);
    const file = join(dir, "apple-web.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved).toEqual({
      appleLoginClient: client,
      APPLE_LOGIN_SECRET: expect.any(String),
    });
    await jwtVerify(saved.APPLE_LOGIN_SECRET, pair.publicKey, {
      algorithms: ["ES256"],
      issuer: "TEAM123456",
      subject: client,
      audience: "https://appleid.apple.com",
    });
    const legacy = join(dir, "providers.json");
    writeFileSync(
      legacy,
      JSON.stringify({ appleLoginClient: client, APPLE_LOGIN_SECRET: "stale" }),
    );
    const output = setup("check-apple", client);
    expect(output).toContain("claims match");
    expect(output).not.toContain(saved.APPLE_LOGIN_SECRET);
    expect(JSON.parse(readFileSync(legacy, "utf8")).APPLE_LOGIN_SECRET).toBe(
      "stale",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
