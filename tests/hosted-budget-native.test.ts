import { budgetDevice } from "./fixtures/budget-device";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issueSession, pkceChallenge } from "../apps/account/src/control";
import { socialAccounts, type Provider } from "../apps/account/src/identities";
import { now } from "../apps/finance/src/server/util";
import { authenticator } from "./finance-authenticator";
import { fixture, app } from "./fixtures/hosted";

const portal = "https://account.phooey.foo";
const budget = "https://budget.phooey.foo";
const bundle = "foo.phooey.budget";
const google = "ios.apps.googleusercontent.com";
const web = "web.apps.googleusercontent.com";
const keys = await generateKeyPair("RS256");
const jwk = await exportJWK(keys.publicKey);
beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string) => {
    expect([
      "https://appleid.apple.com/auth/keys",
      "https://www.googleapis.com/oauth2/v3/certs",
    ]).toContain(String(url));
    return Response.json({ keys: [{ ...jwk, kid: "test" }] });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function cookie(res: Response) {
  return res.headers.getSetCookie()[0].split(";")[0];
}

async function native() {
  const { env, db, request } = fixture("melody:" + portal + "|owner");
  const sql = db.raw;
  for (const { issuer } of Object.values(socialAccounts))
    sql
      .prepare("INSERT INTO login_identities VALUES(?, 'owner')")
      .run(issuer + "|linked");
  const melody = vi.fn(async (req: Request) => {
    expect(req.url).toBe("https://finance-internal.invalid/account");
    expect(req.redirect).toBe("manual");
    const info = (await req.json()) as { subject: string; action: string };
    expect(info).toEqual({
      ...(info.action === "provider-signup"
        ? { action: "provider-signup", email: "new@example.test" }
        : { action: "provider-login" }),
      provider: expect.stringMatching(/^(apple|google)$/),
      subject: info.subject,
    });
    return Response.json({ subject: info.subject });
  });
  Object.assign(env, {
    ACCOUNT_ORIGIN: portal,
    BUDGET_ORIGIN: budget,
    BUDGET: {},
    MELODY_CLIENT: "test",
    MELODY: { fetch: melody },
    BUDGET_GOOGLE_IOS_CLIENT: google,
    BUDGET_GOOGLE_SERVER_CLIENT: web,
  });
  const post = (path: string, Cookie = "", body: object = {}) =>
    request(portal + "/cloud/security/" + path, {
      method: "POST",
      headers: { Origin: portal, Cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const verifier = "v".repeat(43),
    state = "s".repeat(43);
  const params = new URLSearchParams({
    state,
    challenge: await pkceChallenge(verifier),
  });
  const start = await request(budget + "/auth/mobile/start?" + params);
  expect(start.status).toBe(303);
  const enter = await request(start.headers.get("location")!);
  expect(enter.status).toBe(303);
  const nonce = cookie(enter);
  const provider = async (
    name: Provider,
    changes = {},
    signingKey = keys.privateKey,
  ) => {
    const options = await post("budget/" + name + "/options", nonce);
    expect(options.status).toBe(200);
    const values = (await options.json()) as { nonce: string };
    if (name === "google")
      expect(values).toMatchObject({ clientID: google, serverClientID: web });
    const identityToken = await new SignJWT({
      iss: socialAccounts[name].issuer,
      sub: "linked",
      ...(name === "apple" ? { aud: bundle } : { aud: web, azp: google }),
      nonce: values.nonce,
      iat: now(),
      exp: now() + 300,
      ...changes,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(signingKey);
    return (entry = nonce, signup = false) =>
      post("budget/" + name + "/finish", entry + "; " + cookie(options), {
        identityToken,
        ...(signup ? { signup: true } : {}),
      });
  };
  const enroll = async (role: "primary" | "second") => {
    const key = authenticator(portal);
    const session = (await issueSession(env, "owner", portal)).split(";")[0];
    const start = await post("register/options", session, {
      role,
      label: "iPhone",
    });
    const { challenge } = (await start.json()) as { challenge: string };
    const finish = await post(
      "register/finish",
      session + "; " + cookie(start),
      key.register(challenge),
    );
    expect(finish.status).toBe(200);
    sql.exec("DELETE FROM sessions");
    return key;
  };
  const exchange = async (res: Response, customer = "owner") => {
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ next: portal + "/cloud/budget" });
    const handoff = await request(portal + "/cloud/budget", {
      headers: { Cookie: nonce + "; " + cookie(res) },
    });
    const accepted = await request(handoff.headers.get("location")!, {
      headers: { Cookie: cookie(start) },
    });
    const callback = new URL(accepted.headers.get("location")!);
    expect(callback.searchParams.get("state")).toBe(state);
    const code = callback.searchParams.get("code");
    const { key } = await budgetDevice(budget);
    const redeem = () =>
      request(budget + "/auth/mobile/exchange", {
        method: "POST",
        headers: { Origin: budget, "Content-Type": "application/json" },
        body: JSON.stringify({ code, verifier, key }),
      });
    const issued = await redeem();
    expect(issued.status).toBe(200);
    expect(await issued.json()).toMatchObject({ device: expect.any(String) });
    expect((await redeem()).status).toBe(400);
    expect(
      sql.prepare("SELECT customer FROM sessions WHERE audience=?").all(budget),
    ).toEqual([{ customer }]);
  };
  return { env, sql, request, nonce, provider, melody, post, enroll, exchange };
}

it("associates the signed Budget and Finance apps with the Account passkey RP only", async () => {
  const { request } = await native();
  const path = "/.well-known/apple-app-site-association";
  expect(await (await request(portal + path)).json()).toEqual({
    webcredentials: {
      apps: ["BCU8ZR2922." + bundle, "BCU8ZR2922.foo.phooey.finance"],
    },
  });
  expect((await request(app + path)).status).not.toBe(200);
});
it.each(["apple", "google"] as const)(
  "checks a linked %s identity and exchanges the Budget proof once",
  async (name) => {
    const { provider, melody, exchange } = await native();
    const finish = await provider(name);
    await exchange(await finish());
    expect((await finish()).status).toBe(400);
    expect(melody).toHaveBeenCalledTimes(1);
  },
);
const newIdentity = {
  sub: "first-time",
  email: "New@example.test",
  email_verified: true,
};
const signupPath = "budget/signup";
const profile = { displayName: "Rain" };
it.each(["apple", "google"] as const)(
  "creates a new %s identity after profile confirmation and exchanges the original Budget proof",
  async (name) => {
    const { provider, melody, post, nonce, sql, exchange } = await native();
    const start = await provider(name, {
      ...newIdentity,
      email_verified: name === "apple" ? "true" : true,
    });
    const pending = await start(nonce, true);
    expect(await pending.json()).toEqual({
      next: "/cloud/security/budget/signup",
      email: "new@example.test",
    });
    expect(melody).not.toHaveBeenCalled();
    expect(sql.prepare("SELECT id FROM customers").all()).toEqual([
      { id: "owner" },
    ]);
    expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
    const cookies = nonce + "; " + cookie(pending);
    for (const invalid of [
      { displayName: " " },
      { ...profile, email: "owner@example.test" },
    ])
      expect((await post(signupPath, cookies, invalid)).status).toBe(400);
    const result = await post(signupPath, cookies, profile);
    expect(result.status).toBe(200);
    expect(melody).toHaveBeenCalledTimes(1);
    const row = sql
      .prepare("SELECT id,display_name,email FROM customers WHERE subject=?")
      .get(socialAccounts[name].issuer + "|first-time")!;
    expect(row).toMatchObject({
      display_name: "Rain",
      email: "new@example.test",
    });
    expect((await post(signupPath, cookies, profile)).status).toBe(400);
    const returning = await (await provider(name, { sub: newIdentity.sub }))();
    expect(await returning.json()).toEqual({ next: portal + "/cloud/budget" });
    expect(
      sql
        .prepare("SELECT id FROM customers WHERE email='new@example.test'")
        .all(),
    ).toEqual([{ id: row.id }]);
    await exchange(result, String(row.id));
  },
);

it("requires explicit signup and a unique verified email for a new provider subject", async () => {
  const { provider, nonce, melody, sql } = await native();
  expect((await (await provider("google", newIdentity))()).status).toBe(403);
  for (const change of [
    { email_verified: false },
    { email_verified: "false" },
    { email: "invalid" },
    { email: undefined },
  ]) {
    const finish = await provider("apple", { ...newIdentity, ...change });
    expect((await finish(nonce, true)).status).toBe(403);
  }
  sql
    .prepare("INSERT INTO login_identity_emails VALUES (?,?)")
    .run(socialAccounts.apple.issuer + "|linked", "private@example.test");
  for (const email of ["Owner@example.test", "PRIVATE@example.test"]) {
    const finish = await provider("google", { ...newIdentity, email });
    expect((await finish(nonce, true)).status).toBe(409);
  }
  sql
    .prepare(
      "INSERT INTO retired_budget_login_subjects(subject,personal) VALUES (?, 'owner')",
    )
    .run(socialAccounts.apple.issuer + "|first-time");
  expect(
    (await (await provider("apple", newIdentity))(nonce, true)).status,
  ).toBe(403);
  expect(melody).not.toHaveBeenCalled();
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("blocks an email claimed while the native profile form was open", async () => {
  const { provider, post, nonce, sql } = await native();
  const pending = await (await provider("apple", newIdentity))(nonce, true);
  sql
    .prepare("INSERT INTO login_identity_emails VALUES (?,?)")
    .run(socialAccounts.google.issuer + "|linked", "NEW@example.test");
  const result = await post(
    signupPath,
    nonce + "; " + cookie(pending),
    profile,
  );
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({ code: "account_link_required" });
  expect(sql.prepare("SELECT id FROM customers").all()).toEqual([
    { id: "owner" },
  ]);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("rejects a different Budget start, expiry, and unavailable private profiles", async () => {
  const { provider, post, nonce, melody, sql } = await native();
  const pending = async () =>
    cookie(await (await provider("google", newIdentity))(nonce, true));
  expect((await post(signupPath, await pending(), profile)).status).toBe(403);
  const expired = await pending();
  sql.exec(
    "UPDATE challenges SET expires=0 WHERE audience='budget-ios-signup'",
  );
  expect((await post(signupPath, nonce + "; " + expired, profile)).status).toBe(
    400,
  );
  expect(melody).not.toHaveBeenCalled();
  melody.mockResolvedValueOnce(new Response(null, { status: 409 }));
  expect(
    (await post(signupPath, nonce + "; " + (await pending()), profile)).status,
  ).toBe(403);
  const stale = await pending();
  sql.exec(
    "DELETE FROM challenges WHERE audience LIKE 'budget-native-start:%'",
  );
  expect((await post(signupPath, nonce + "; " + stale, profile)).status).toBe(
    400,
  );
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
  expect(sql.prepare("SELECT id FROM customers").all()).toEqual([
    { id: "owner" },
  ]);
});

it("keeps existing linked logins on the second-factor path during signup", async () => {
  const { provider, nonce, enroll, sql } = await native();
  await enroll("second");
  const result = await (await provider("apple"))(nonce, true);
  expect(await result.json()).toEqual({ next: "/cloud/security/verify" });
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("requires an app start, a matching attempt and a verified provider token", async () => {
  const { provider, post, melody, sql } = await native();
  expect((await post("budget/apple/options")).status).toBe(400);
  expect((await (await provider("apple"))("")).status).toBe(403);
  for (const overrides of [
    { nonce: "bad" },
    { aud: "other" },
    { iss: portal },
    { exp: now() - 1 },
  ]) {
    expect((await (await provider("apple", overrides))()).status).toBe(401);
  }
  const other = await generateKeyPair("RS256");
  expect((await (await provider("apple", {}, other.privateKey))()).status).toBe(
    401,
  );
  expect((await (await provider("google", { azp: web }))()).status).toBe(401);
  expect(melody).not.toHaveBeenCalled();
  expect(
    (
      await (
        await provider("google", {
          sub: "unknown",
          email: "owner@example.test",
        })
      )()
    ).status,
  ).toBe(403);
  melody.mockResolvedValueOnce(new Response(null, { status: 409 }));
  expect((await (await provider("apple"))()).status).toBe(403);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});
it("never follows redirects or creates a session on a failed identity lookup", async () => {
  const { provider, melody, sql } = await native();
  melody.mockResolvedValueOnce(Response.redirect("https://other.example.test"));
  const redirected = await provider("google");
  expect((await redirected()).status).toBe(503);
  melody.mockRejectedValueOnce(new Error("private service unavailable"));
  const unavailable = await provider("google");
  expect((await unavailable()).status).toBe(503);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("requires valid PKCE and state when starting directly at the provider", async () => {
  const { post, sql } = await native();
  const path = "budget/google/options";
  const proof = { state: "s".repeat(43), challenge: "c".repeat(43) };
  expect((await post(path, "", { ...proof, state: "bad" })).status).toBe(400);
  expect((await post(path, "", { ...proof, challenge: "" })).status).toBe(400);
  const start = await post(path, "", proof);
  expect(start.status).toBe(200);
  expect(start.headers.getSetCookie()).toHaveLength(2);
  const finish = await post("budget/google/finish", cookie(start), {
    identityToken: "unused",
  });
  expect(finish.status).toBe(403);
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("finishes an existing passkey with the Budget destination", async () => {
  const { enroll, request, post, nonce, exchange } = await native();
  const key = await enroll("primary");
  const login = await request(portal + "/cloud/start?next=/cloud/budget", {
    headers: { Cookie: nonce },
  });
  const options = await post("login/options", cookie(login));
  const values = (await options.json()) as { challenge: string };
  expect(values).toMatchObject({
    rpId: "account.phooey.foo",
    userVerification: "required",
  });
  await exchange(
    await post(
      "login/finish",
      cookie(login) + "; " + cookie(options),
      key.authenticate(values.challenge, "owner"),
    ),
  );
});
it("requires the enrolled second key before issuing a session", async () => {
  const { provider, post, enroll, exchange, sql } = await native();
  const key = await enroll("second");
  const pending = await (await provider("apple"))();
  expect(pending.headers.get("X-Phooey-Factors")).toBe("key");
  expect(await pending.json()).toEqual({ next: "/cloud/security/verify" });
  expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
  const options = await post("second/options", cookie(pending));
  const { challenge } = (await options.json()) as { challenge: string };
  await exchange(
    await post(
      "second/finish",
      cookie(pending) + "; " + cookie(options),
      key.authenticate(challenge, "owner"),
    ),
  );
});

it.each(["apple", "google"] as const)(
  "guides a verified %s email match to linking on sign-in and signup",
  async (method) => {
    const { provider, nonce, melody, sql } = await native();
    const email = "OWNER@example.test";
    for (const signup of [false, true]) {
      const finish = await provider(method, {
        ...newIdentity,
        email,
        email_verified: "true",
      });
      const conflict = await finish(nonce, signup);
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        code: "account_link_required",
        error: expect.stringContaining("Link " + socialAccounts[method].name),
      });
      const denied = await (
        await provider(method, { ...newIdentity, email, email_verified: false })
      )(nonce, signup);
      expect(denied.status).toBe(403);
      expect(await denied.text()).not.toContain("account_link_required");
    }
    expect(sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
    expect(
      sql
        .prepare(
          "SELECT * FROM login_identities WHERE subject LIKE '%first-time'",
        )
        .all(),
    ).toEqual([]);
    expect(melody).not.toHaveBeenCalled();
  },
);

it("allows Apple linking outside the billing pilot only after fresh authentication and provider verification", async () => {
  const { env, post, melody, sql } = await native();
  env.STOREKIT_ENVIRONMENT = "Production";
  sql
    .prepare("DELETE FROM login_identities WHERE subject=?")
    .run(socialAccounts.apple.issuer + "|linked");
  const path = "budget-link/apple/";
  expect((await post(path + "options")).status).toBe(403);
  const session = (await issueSession(env, "owner", portal)).split(";")[0];
  const options = await post(path + "options", session);
  expect(options.status).toBe(200);
  const { nonce } = (await options.json()) as { nonce: string };
  const token = await new SignJWT({
    iss: socialAccounts.apple.issuer,
    sub: "new-apple",
    aud: bundle,
    nonce,
    iat: now(),
    exp: now() + 300,
    email: "owner@example.test",
    email_verified: "true",
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(keys.privateKey);
  melody
    .mockResolvedValueOnce(Response.json({ subject: "new-apple" }))
    .mockResolvedValueOnce(Response.json({ sent: true }));
  const finish = await post(path + "finish", session + "; " + cookie(options), {
    identityToken: token,
  });
  expect(finish.status).toBe(200);
  expect(
    sql
      .prepare("SELECT customer FROM login_identities WHERE subject=?")
      .get(socialAccounts.apple.issuer + "|new-apple"),
  ).toMatchObject({ customer: "owner" });
  sql.exec("UPDATE sessions SET expires=unixepoch()+1800");
  expect((await post(path + "options", cookie(finish))).status).toBe(403);
});

async function financeLogin(signup = false) {
  const f = await native();
  const financeClient = "finance-ios.apps.googleusercontent.com";
  f.env.FINANCE_GOOGLE_IOS_CLIENT = financeClient;
  f.env.FINANCE_GOOGLE_SERVER_CLIENT = web;
  const verifier = "f".repeat(43);
  const state = "s".repeat(43);
  const start = async () => {
    const res = await f.request(
      portal +
        "/cloud/mobile/start?" +
        new URLSearchParams({
          challenge: await pkceChallenge(verifier),
          state,
          ...(signup ? { method: "signup" } : {}),
        }),
    );
    expect(res.headers.get("location")).toBe(
      signup ? "/cloud/signup?next=/cloud/account" : "/cloud/account",
    );
    return cookie(res);
  };
  const mobile = await start();
  const provider = async (name: Provider, changes = {}) => {
    const path = "finance/" + name;
    const options = await f.post(path + "/options", mobile);
    expect(options.status).toBe(200);
    const values = (await options.json()) as { nonce: string };
    if (name === "google")
      expect(values).toMatchObject({
        clientID: financeClient,
        serverClientID: web,
      });
    const identityToken = await new SignJWT({
      iss: socialAccounts[name].issuer,
      sub: "linked",
      ...(name === "apple"
        ? { aud: "foo.phooey.finance" }
        : { aud: web, azp: financeClient }),
      nonce: values.nonce,
      iat: now(),
      exp: now() + 300,
      ...changes,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .sign(keys.privateKey);
    return (entry = mobile) =>
      f.post(path + "/finish", entry + "; " + cookie(options), {
        identityToken,
      });
  };
  const approve = (result: Response) =>
    f.request(portal + "/cloud/mobile/authorize", {
      method: "POST",
      headers: { Cookie: cookie(result) + "; " + mobile, Origin: portal },
    });
  const exchange = async (result: Response) => {
    expect(await result.json()).toEqual({ next: portal + "/cloud/account" });
    expect(cookie(result)).toMatch(/^__Host-phooey_session=/);
    const callback = new URL((await approve(result)).headers.get("location")!);
    expect(
      callback.origin === "null" &&
        callback.protocol === "phooeyfinance:" &&
        callback.host === "signin",
    ).toBe(true);
    expect(callback.searchParams.get("state")).toBe(state);
    const code = callback.searchParams.get("code");
    const post = (url: string, body: object) =>
      f.request(url, {
        method: "POST",
        headers: {
          Origin: new URL(url).origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const redeem = () =>
      post(app + "/cloud/mobile/exchange", { code, verifier });
    const grant = (await (await redeem()).json()) as {
      origin: string;
      ticket: string;
    };
    expect((await redeem()).status).toBe(400);
    const accepted = await post(grant.origin + "/cloud/mobile/accept", {
      ticket: grant.ticket,
    });
    expect(cookie(accepted)).toMatch(/^__Host-phooey_dashboard=/);
  };
  return { ...f, mobile, start, provider, approve, exchange };
}

it.each(["apple", "google"] as const)(
  "requires a linked Finance %s identity and a single-use workspace grant",
  async (name) => {
    const f = await financeLogin();
    const finish = await f.provider(name);
    const result = await finish();
    expect((await finish()).status).toBe(400);
    expect(f.melody).toHaveBeenCalledTimes(1);
    await f.exchange(result);
  },
);

it("rejects Budget starts, other mobile attempts, foreign clients and unlinked email matches in Finance", async () => {
  const f = await financeLogin();
  expect((await f.post("finance/apple/options", f.nonce)).status).toBe(400);
  expect((await (await f.provider("apple"))(await f.start())).status).toBe(403);
  expect((await (await f.provider("apple", { aud: bundle }))()).status).toBe(
    401,
  );
  expect((await (await f.provider("google", { azp: google }))()).status).toBe(
    401,
  );
  expect((await (await f.provider("apple", { nonce: "wrong" }))()).status).toBe(
    401,
  );
  expect(
    (
      await (
        await f.provider("apple", {
          ...newIdentity,
          email: "owner@example.test",
        })
      )()
    ).status,
  ).toBe(403);
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
  expect(f.melody).not.toHaveBeenCalled();
});

it("finishes native Finance passkeys at Account with the Finance mobile proof", async () => {
  const f = await financeLogin();
  const key = await f.enroll("primary");
  const login = await f.request(portal + "/cloud/start?next=/cloud/account", {
    headers: { Cookie: f.mobile },
  });
  const options = await f.post("login/options", cookie(login));
  const { challenge } = (await options.json()) as { challenge: string };
  await f.exchange(
    await f.post(
      "login/finish",
      cookie(login) + "; " + cookie(options),
      key.authenticate(challenge, "owner"),
    ),
  );
});

it("waits for Finance second factor and rechecks workspace access at approval", async () => {
  const f = await financeLogin();
  const key = await f.enroll("second");
  const pending = await (await f.provider("apple"))();
  expect(pending.headers.get("X-Phooey-Factors")).toBe("key");
  expect(await pending.json()).toEqual({ next: "/cloud/security/verify" });
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
  const options = await f.post("second/options", cookie(pending));
  const { challenge } = (await options.json()) as { challenge: string };
  const result = await f.post(
    "second/finish",
    cookie(pending) + "; " + cookie(options),
    key.authenticate(challenge, "owner"),
  );
  expect(await result.json()).toEqual({ next: portal + "/cloud/account" });
  f.sql.exec("UPDATE customers SET paid_until=0");
  expect((await f.approve(result)).status).toBe(403);
});

const financeSignup = "finance/signup";
const financeProfile = { displayName: "Renée", businessName: "Studio & Co." };

it("keeps a verified Finance profile usable during a temporary capacity pause", async () => {
  const f = await financeLogin(true);
  const offer = await (await f.provider("apple", newIdentity))();
  const cookies = f.mobile + "; " + cookie(offer);
  const submit = () => f.post(financeSignup, cookies, financeProfile);
  f.env.SHARDED = "true"; // No free cells in the fixture.
  const paused = await submit();
  expect(paused.status).toBe(503);
  expect(await paused.json()).toMatchObject({ code: "signup_paused" });
  expect(f.melody).not.toHaveBeenCalled();
  f.env.SHARDED = "false";
  expect((await submit()).status).toBe(200);
  expect((await submit()).status).toBe(400);
  expect(f.melody).toHaveBeenCalledTimes(1);
});

it.each(["invitation", "checkout", "expired trial"])(
  "does not offer a native setup retry blocked by an existing %s",
  async (blocker) => {
    const f = await financeLogin(true);
    const offer = await (await f.provider("apple", newIdentity))();
    const created = await f.post(
      financeSignup,
      f.mobile + "; " + cookie(offer),
      financeProfile,
    );
    const headers = {
      Origin: portal,
      Accept: "application/json",
      Cookie: cookie(created) + "; " + f.mobile,
    };
    const approve = () =>
      f.request(portal + "/cloud/mobile/authorize", {
        method: "POST",
        headers,
      });
    expect((await approve()).status).toBe(409);
    if (blocker === "invitation") {
      f.sql.exec(`UPDATE signup_trials SET budget_email='personal@example.test';
        INSERT INTO suite_budget_invites(sponsor,email,digest,expires,sponsor_version)
        SELECT customer,budget_email,'invite',unixepoch()+600,0 FROM signup_trials`);
    } else if (blocker === "checkout") {
      f.sql.exec(
        "UPDATE customers SET checkout_id='pending' WHERE id IN (SELECT customer FROM signup_trials)",
      );
    } else {
      f.sql.exec(`INSERT INTO product_trials(customer,plan,started,deadline)
        SELECT customer,'bundle',unixepoch()-2592001,unixepoch()-1 FROM signup_trials`);
    }
    expect((await approve()).status).toBe(403);
    expect(f.sql.prepare("SELECT product FROM signup_trials").all()).toEqual([
      { product: "mobile" },
    ]);
  },
);

it.each(["apple", "google"] as const)(
  "confirms a verified Finance %s profile and activates one suite trial before workspace approval",
  async (provider) => {
    const f = await financeLogin(true);
    const offer = await (await f.provider(provider, newIdentity))();
    expect(await offer.json()).toEqual({
      next: "/cloud/security/finance/signup",
      email: "new@example.test",
    });
    expect(f.melody).not.toHaveBeenCalled();
    expect(f.sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
    const cookies = f.mobile + "; " + cookie(offer);
    for (const bad of [
      { displayName: " " },
      { ...financeProfile, email: "other@example.test" },
    ]) {
      expect((await f.post(financeSignup, cookies, bad)).status).toBe(400);
    }
    const created = await f.post(financeSignup, cookies, financeProfile);
    expect(await created.json()).toEqual({
      next: portal + "/cloud/signup/continue",
    });
    expect((await f.post(financeSignup, cookies, financeProfile)).status).toBe(
      400,
    );
    expect(f.melody).toHaveBeenCalledTimes(1);
    expect(
      f.sql
        .prepare(
          "SELECT display_name,business_name FROM customers WHERE email='new@example.test'",
        )
        .get(),
    ).toEqual({
      display_name: financeProfile.displayName,
      business_name: financeProfile.businessName,
    });
    const resume = () =>
      f.request(portal + "/cloud/signup/continue?open=mobile", {
        headers: {
          Accept: "application/json",
          Cookie: cookie(created) + "; " + f.mobile,
        },
      });
    expect((await resume()).status).toBe(503);
    expect(f.sql.prepare("SELECT product FROM signup_trials").all()).toEqual([
      { product: "mobile" },
    ]);
    f.env.BUDGET = {
      fetch: async () => new Response(null, { status: 204 }),
    } as unknown as Fetcher;
    f.sql.exec(`INSERT INTO workspaces VALUES('spare','@spare',NULL);
      INSERT INTO budget_households(id,state,binding) VALUES('spare','ready','BUDGET_DB_spare')`);
    expect(await (await resume()).json()).toEqual({ ready: true });
    expect(await (await resume()).json()).toEqual({ ready: true });
    expect(f.sql.prepare("SELECT plan FROM product_trials").all()).toEqual([
      { plan: "bundle" },
    ]);
    expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
    expect((await f.approve(created)).headers.get("Location")).toMatch(
      /^phooeyfinance:\/\/signin\?/,
    );
    expect((await f.approve(created)).status).toBe(400);
  },
);

it("refuses unverified, conflicting, expired and swapped native Finance signup proofs", async () => {
  const f = await financeLogin(true);
  const offer = async (changes = {}) =>
    (await f.provider("apple", { ...newIdentity, ...changes }))();
  expect((await offer({ email_verified: false })).status).toBe(403);
  expect((await offer({ email: "Owner@example.test" })).status).toBe(409);
  const ticket = cookie(await offer());
  expect(
    (
      await f.post(
        financeSignup,
        (await f.start()) + "; " + ticket,
        financeProfile,
      )
    ).status,
  ).toBe(403);
  const stale = cookie(await offer());
  f.sql.exec(
    "UPDATE challenges SET expires=0 WHERE audience='finance-ios-signup'",
  );
  expect(
    (await f.post(financeSignup, f.mobile + "; " + stale, financeProfile))
      .status,
  ).toBe(400);
  const raced = cookie(await offer());
  f.sql
    .prepare("INSERT INTO login_identity_emails VALUES(?,?)")
    .run(socialAccounts.apple.issuer + "|linked", "new@example.test");
  expect(
    (await f.post(financeSignup, f.mobile + "; " + raced, financeProfile))
      .status,
  ).toBe(409);
  expect(f.melody).not.toHaveBeenCalled();
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});

it("preserves existing Finance verification during signup without creating a trial", async () => {
  const f = await financeLogin(true);
  await f.enroll("second");
  const result = await (await f.provider("google"))();
  expect(await result.json()).toEqual({ next: "/cloud/security/verify" });
  expect(result.headers.get("X-Phooey-Factors")).toBe("key");
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toEqual([]);
});
