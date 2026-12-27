import { existsSync } from "node:fs";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import { appleClientSecret } from "./apple-client.mts";

const providers = ".private/launch/providers.json";
const appleFile = ".private/launch/apple-web.json";
const [provider, keyPath, team, kid, service] = process.argv.slice(2);
async function setup() {
  // The shared installation keeps the archived provider file read-only.
  const separate =
    (provider === "apple" || provider === "check-apple") &&
    (existsSync(appleFile) || !existsSync(providers));
  const file = separate ? appleFile : providers;
  const config =
    separate && provider === "apple" && !existsSync(file)
      ? {}
      : JSON.parse(await readFile(file, "utf8"));
  if (provider === "check-apple" && keyPath) {
    if (config.appleLoginClient?.trim() !== keyPath)
      throw Error(
        "The configured Apple Services ID differs from the expected web client.",
      );
    const secret = appleClientSecret(keyPath, config.APPLE_LOGIN_SECRET || "");
    const expiry = new Date(decodeJwt(secret).exp * 1000).toISOString();
    console.log(
      "Apple web credential claims match. Expires " +
        expiry +
        ". Signature and registration require Apple verification.",
    );
    return;
  }
  if (provider === "google" && keyPath) {
    const { web } = JSON.parse(await readFile(keyPath, "utf8"));
    if (
      !web?.client_id ||
      !web.javascript_origins?.includes("https://finance.phooey.foo")
    )
      throw Error(
        "Download the Web application client JSON after adding https://finance.phooey.foo as an authorized JavaScript origin.",
      );
    config.googleLoginClient = web.client_id;
  } else if (
    provider === "apple" &&
    keyPath &&
    /^[A-Z0-9]{10}$/.test(team ?? "") &&
    /^[A-Z0-9]{10}$/.test(kid ?? "") &&
    service &&
    /^[A-Za-z0-9.-]+$/.test(service)
  ) {
    const fileId = /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(basename(keyPath))?.[1];
    if (fileId && fileId !== kid)
      throw Error("Apple key ID does not match the signing key filename.");
    if (config.appleLoginClient && config.appleLoginClient !== service)
      throw Error(
        "The Services ID differs from the configured Apple web client.",
      );
    const key = await importPKCS8(await readFile(keyPath, "utf8"), "ES256");
    const expiry = Math.floor(Date.now() / 1000) + 180 * 86400;
    config.appleLoginClient = service;
    config.APPLE_LOGIN_SECRET = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid })
      .setIssuer(team)
      .setSubject(service)
      .setAudience("https://appleid.apple.com")
      .setIssuedAt()
      .setExpirationTime(expiry)
      .sign(key);
    console.log(
      "Apple credential expires on " +
        new Date(expiry * 1000).toISOString().slice(0, 10) +
        ". Regenerate and deploy before this date.",
    );
  } else {
    throw Error(
      "Usage: node scripts/setup-social.mjs google CLIENT.json | apple KEY.p8 TEAM_ID KEY_ID SERVICES_ID | check-apple SERVICES_ID",
    );
  }
  const temporary = file + "." + randomUUID();
  await writeFile(temporary, JSON.stringify(config, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  await rename(temporary, file);
  console.log("Saved " + provider + " settings in " + file);
}
setup().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
