import { expect, it } from "vitest";
import { challenge, customer, startIdentity } from "../apps/account/src/control";
import { hash } from "../apps/finance/src/server/util";
import { app, fixture, market } from "./fixtures/hosted";

const email = "new@example.test";
const names = { displayName: "Renée", businessName: "Studio & Co." };
const profileUrl = app + "/cloud/signup/profile";

function cookie(res: Response, name = "login") {
  return (
    res.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-phooey_" + name + "="))
      ?.split(";")[0] ?? ""
  );
}

async function signupProxy(path = "/cloud/signup", link = false, bundle = false) {
  const { env, db, request } = fixture();
  const sent: Request[] = [];
  const invitations: string[] = [];
  if (bundle) {
    db.raw.exec(`INSERT INTO workspaces VALUES('trial','@trial',NULL);
      INSERT INTO budget_households(id,state,binding) VALUES('trial','ready','BUDGET_DB_trial');`);
    Object.assign(env, {
      BUDGET_ORIGIN: "https://budget.example.test",
      BUDGET: { fetch: async () => new Response(null, { status: 204 }) },
      BUDGET_INVITES: "true", SEPARATE_SIGNINS: "true",
      BUDGET_INVITE_MAIL: { fetch: async (req: Request) => {
        invitations.push((await req.json<{to: string}>()).to);
        return new Response("OK");
      } },
    });
  }
  let status = 200;
  env.MELODY_CLIENT = "phooey-finance";
  env.MELODY = {
    async fetch(req: Request) {
      if (req.url.endsWith("/token"))
        return Response.json({ access_token: "verified" });
      if (req.url.endsWith("/userinfo"))
        return Response.json({
          authId: "new-user",
          email,
          emailVerified: true,
          socialAccountType: null,
          socialAccountId: null,
          attributes: names,
        });
      sent.push(req);
      return Response.json({ code: "test" }, { status });
    },
  } as Fetcher;
  const login = link
    ? await startIdentity(env, new Request(app + path), "owner", "google")
    : await request(app + path);
  const query = new URL(login.headers.get("location")!).searchParams;
  const headers = {
    Cookie: cookie(login),
    Origin: app,
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: "secret",
  };
  const post = (fields: object, extraHeaders = {}) =>
    request(app + "/identity/v1/authorize-account", {
      method: "POST",
      headers: { ...headers, ...extraHeaders },
      body: JSON.stringify({
        clientId: query.get("client_id"),
        redirectUri: query.get("redirect_uri"),
        state: query.get("state"),
        codeChallenge: query.get("code_challenge"),
        codeChallengeMethod: query.get("code_challenge_method"),
        responseType: query.get("response_type"),
        scope: query.get("scope"),
        email,
        ...fields,
      }),
    });
  const callback = () =>
    request(app + "/cloud/callback?code=test&state=" + query.get("state"), {
      headers: { Cookie: cookie(login) },
    });
  return {
    sent,
    invitations,
    retryCookie: cookie(login, "signup_plan"),
    env,
    loginCookie: headers.Cookie,
    request,
    post,
    callback,
    sql: db.raw,
    respondWith: (code: number) => {
      status = code;
    },
  };
}

const send = { action: "send" };

it("only routes email before verification during a live native Budget login", async () => {
  const fields = { action: "continue", email: "  New@EXAMPLE.test ", financeExisting: true };
  for (const next of ["/invoicer/", "/cloud/account", "/cloud/budget"]) {
    const f = await signupProxy("/cloud/start?next=" + next);
    f.env.BUDGET_ORIGIN = "https://budget.phooey.foo";
    const audience = "budget-native-start:" + f.env.BUDGET_ORIGIN;
    const nonce = await challenge(f.env, audience, {});
    const headers = { Cookie: f.loginCookie + "; __Host-phooey_budget_nonce=" + nonce };
    expect((await f.post(fields)).status).toBe(410);
    if (next !== "/cloud/budget") {
      expect((await f.post(fields, headers)).status).toBe(410);
      expect(f.sent).toHaveLength(0);
      continue;
    }
    expect((await f.post(fields, headers)).status).toBe(200);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].headers.has("cookie")).toBe(false);
    const forwarded = await f.sent[0].json();
    expect(forwarded).toMatchObject({ action: "continue", email });
    expect(forwarded).not.toHaveProperty("financeExisting");
    f.sql.prepare("UPDATE challenges SET expires=0 WHERE audience=?").run(audience);
    expect((await f.post(fields, headers)).status).toBe(400);
    expect(f.sent).toHaveLength(1);
  }
});

const verify = {
  action: "verify",
  challenge: "challenge",
  mfaCode: "012345",
};
const confirm = {
  ...names,
  ticket: "verified",
  password: "Password1!",
};

const setupUrl = (destination: string) =>
  app + "/cloud/security/setup?next=" + encodeURIComponent(destination);

it("keeps the Invoicer destination on email signup and skips a duplicate profile form", async () => {
  const f = await signupProxy("/cloud/signup?next=/invoicer/", false, true);
  const restart = await f.request(app + "/cloud/signup", { headers: { Cookie: f.retryCookie } });
  expect(restart.headers.get("Location")).toBe("/cloud/signup?next=/invoicer/");
  expect((await f.post({ ...confirm, budgetSeparate: false })).status).toBe(200);
  expect(await f.sent[0].json()).not.toHaveProperty("budgetSeparate");
  const created = await f.callback();
  expect(created.headers.get("Location")).toBe(app + "/cloud/signup/continue");
  const headers = { Cookie: cookie(created, "session"), Accept: "text/html" };
  const handoff = await f.request(created.headers.get("Location")!, { headers });
  expect(handoff.headers.get("Refresh")).toBe("0;url=/invoicer/");
  expect(f.sql.prepare("SELECT plan FROM product_trials").all()).toEqual([{plan: "bundle"}]);
  expect(f.invitations).toEqual([]);
});

it("opens Finance when switching to signup from the Finance dashboard link", async () => {
  const { env, request } = fixture();
  env.ACCOUNT_ORIGIN = "https://account.example.test";
  env.BUDGET_ORIGIN = "https://budget.example.test";
  const dashboard = await request(env.ACCOUNT_ORIGIN + "/dashboard");
  const f = await signupProxy(dashboard.headers.get("Location")!, false, true);
  await f.post({ ...confirm, budgetSeparate: false });
  const created = await f.callback();
  const headers = { Cookie: cookie(created, "session") };
  const opened = await f.request(created.headers.get("Location")!, { headers });
  expect(opened.headers.get("Location")).toBe("/cloud/open");
});

it.each([
  ["?open=finance", "?open=finance"],
  ["?open=invoicer", "?open=invoicer"],
  ["?open=budget&other=discard", ""],
  ["?open=https://other.test/", ""],
])("keeps only a known app on a signed-out continuation with %s", async (query, safe) => {
  const { request } = fixture();
  const next = "/cloud/signup/continue";
  const login = await request(app + next + query);
  expect(login.headers.get("Location")).toBe("/cloud/start?next=" + encodeURIComponent(next + safe));
});

it.each([
  ["/cloud/start?next=/cloud/finance", "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dfinance"],
  ["/cloud/start?next=/cloud/invoicer", "/cloud/signup?next=/invoicer/"],
  ["/cloud/start?next=/invoicer/", "/cloud/signup?next=/invoicer/"],
])("keeps the product when an expired signup began at %s", async (path, target) => {
  const f = await signupProxy(path, false, true);
  const restart = await f.request(app + "/cloud/signup", { headers: { Cookie: f.retryCookie } });
  expect(restart.headers.get("Location")).toBe(target);
  const normal = await f.request(app + "/cloud/start", { headers: { Cookie: f.retryCookie } });
  expect(new URL(normal.headers.get("Location")!, app).pathname).toBe("/oauth2/v1/authorize");
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
});

it("asks the user to reconnect Finance when the native request expires before signup restarts", async () => {
  const f = await signupProxy("/cloud/signup", false, true);
  const browser = await f.request(app + "/cloud/mobile/start?method=signup&challenge=" + "p".repeat(43) + "&state=" + "s".repeat(43));
  const mobile = cookie(browser, "mobile");
  const login = await f.request(app + browser.headers.get("Location"), { headers: { Cookie: mobile } });
  const retry = cookie(login, "signup_plan");
  const restart = (Cookie: string) => f.request(app + "/cloud/signup", { headers: { Cookie } });
  const live = await restart(retry + "; " + mobile);
  expect(live.headers.get("Location")).toBe("/cloud/signup?next=/cloud/account");
  const expired = await restart(retry);
  expect(expired.status).toBe(410);
  expect(await expired.text()).toContain("sign in again from Finance");
  expect(cookie(expired, "signup_plan")).toBe("__Host-phooey_signup_plan=");
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
});

it.each([
  ["/cloud/start", "https://budget.example.test/auth/login"],
  ["/cloud/start?next=/cloud/account?plan=finance", "/cloud/open"],
  ["/cloud/start?next=/invoicer/", "/invoicer/"],
])("starts a bundle when someone switches from sign-in to signup at %s", async (path, target) => {
  const f = await signupProxy(path, false, true);
  expect((await f.post({ ...confirm, budgetSeparate: false })).status).toBe(200);
  const created = await f.callback();
  expect(created.headers.get("Location")).toBe(app + "/cloud/signup/continue");
  const headers = { Cookie: cookie(created, "session") };
  const opened = await f.request(app + "/cloud/signup/continue", { headers });
  expect(opened.headers.get("Location")).toBe(target);
  expect(f.sql.prepare("SELECT plan,deadline-started AS seconds FROM product_trials").all())
    .toEqual([{ plan: "bundle", seconds: 30 * 86400 }]);
});

it.each(["start", "signup"])("keeps existing access and clears signup hints when returning via %s", async entry => {
  const f = await signupProxy("/cloud/" + entry + "?next=/invoicer/", false, true);
  f.sql.prepare("INSERT INTO login_identities VALUES(?,?)").run("melody:" + app + "|new-user", "owner");
  const signedIn = await f.callback();
  if (entry === "start") {
    expect(signedIn.headers.get("Location")).toBe(app + "/invoicer/");
  } else {
    expect(signedIn.headers.get("Location")).toBe(app + "/cloud/signup/continue?open=invoicer");
    const headers = { Cookie: cookie(signedIn, "session") + "; " + f.retryCookie };
    const response = await f.request(signedIn.headers.get("Location")!, { headers });
    expect(response.headers.get("Location")).toBe("/invoicer/");
    expect(cookie(response, "signup_plan")).toBe("__Host-phooey_signup_plan=");
  }
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
});

it("protects a pending separate login during security setup and erases it on closure", async () => {
  const f = await signupProxy("/cloud/signup", false, true);
  await f.post({ ...confirm, setupMfa: true, budgetSeparate: true, budgetEmail: "personal@example.test" });
  const created = await f.callback();
  const trial = await f.request(app + "/cloud/trial?plan=bundle", {
    method: "POST", headers: { Cookie: cookie(created, "session"), Origin: app },
  });
  expect(trial.status).toBe(409);
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
  expect(f.sql.prepare("SELECT budget_email FROM signup_trials").get()?.budget_email).toBe("personal@example.test");
  f.sql.exec("INSERT INTO suite_closures(customer) SELECT customer FROM signup_trials");
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
});

it("waits for security setup before sending a separate Budget login and keeps setup data local", async () => {
  const f = await signupProxy("/cloud/signup?next=/cloud/account?plan=finance", false, true);
  const create = { ...confirm, setupMfa: true, budgetSeparate: true };
  for (const budgetEmail of [null, {}, email, "bad"])
    expect((await f.post({ ...create, budgetEmail })).status).toBe(400);
  expect(f.sent).toHaveLength(0);
  expect((await f.post({ ...create, budgetEmail: "personal@example.test" })).status).toBe(200);
  const payload = await f.sent[0].json();
  for (const key of ["budgetEmail", "budgetSeparate", "setupMfa"])
    expect(payload).not.toHaveProperty(key);
  const created = await f.callback();
  expect(created.headers.get("Location")).toBe(setupUrl("/cloud/signup/continue"));
  const headers = { Cookie: cookie(created, "session") };
  const security = await f.request(setupUrl("/cloud/signup/continue"), { headers });
  expect(await security.text()).toContain('id="setup-next" href="/cloud/signup/continue"');
  expect(f.invitations).toEqual([]);
  const next = await f.request(app + "/cloud/signup/continue", { headers });
  expect(next.headers.get("Location")).toContain("budget-invite/manage?sent=1");
  await f.request(app + "/cloud/signup/continue", { headers });
  expect(f.invitations).toEqual(["personal@example.test"]);
  expect(f.sql.prepare("SELECT budget_email FROM signup_trials").get()?.budget_email).toBeNull();
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toHaveLength(0);
});

it("leaves a household or native Budget login on its bound handoff without a personal trial", async () => {
  const f = await signupProxy("/cloud/start?next=/cloud/budget", false, true);
  const restart = (Cookie: string) => f.request(app + "/cloud/signup", { headers: { Cookie } });
  const active = await restart(f.retryCookie + "; __Host-phooey_budget_nonce=" + "n".repeat(43));
  expect(active.headers.get("Location")).toBe("/cloud/signup?next=/cloud/budget");
  expect((await restart(f.retryCookie)).status).toBe(410);
  const result = await f.callback();
  expect(result.headers.get("Location")).toBe(app + "/cloud/budget");
  expect(cookie(result, "signup_plan")).toBe("__Host-phooey_signup_plan=");
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
});

it("keeps only the two-factor preference after a successful signup confirmation", async () => {
  const f = await signupProxy("/cloud/signup?next=/invoicer/");
  const state = () =>
    JSON.parse(
      String(
        f.sql
          .prepare("SELECT payload FROM challenges WHERE audience='melody'")
          .get()?.payload,
      ),
    );
  const initial = state();
  expect((await f.post({ ...send, setupMfa: true })).status).toBe(200);
  expect(state()).toEqual(initial);
  f.respondWith(403);
  expect((await f.post({ ...confirm, setupMfa: true })).status).toBe(403);
  expect(state()).toEqual(initial);
  f.respondWith(200);
  expect(
    (
      await f.post({
        ...confirm,
        setupMfa: true,
        destination: "https://other.test",
      })
    ).status,
  ).toBe(200);
  expect(state()).toEqual({ ...initial, setupMfa: true });
  expect(await f.sent.at(-1)!.json()).not.toHaveProperty("setupMfa");
  const done = await f.callback();
  expect(cookie(done, "session")).not.toBe("");
  expect(done.headers.get("location")).toBe(setupUrl("/invoicer/"));
  expect((await f.callback()).status).toBe(400);
});

it.each([undefined, false, "true"])(
  "keeps the original destination without an explicit signup opt-in (%j)",
  async (setupMfa) => {
    const f = await signupProxy("/cloud/signup?next=/invoicer/");
    expect((await f.post({ ...confirm, setupMfa })).status).toBe(200);
    expect((await f.callback()).headers.get("location")).toBe(
      app + "/invoicer/",
    );
  },
);

it("uses a safe return destination for opt-in when the original destination is external", async () => {
  const f = await signupProxy("/cloud/signup?next=https://other.test/");
  await f.post({ ...confirm, setupMfa: true });
  expect((await f.callback()).headers.get("location")).toBe(
    setupUrl("/cloud/open"),
  );
});

it.each([false, true])(
  "preserves a concurrent existing login and its second factor policy (enrolled %j)",
  async (enrolled) => {
    const f = await signupProxy("/cloud/signup?next=/invoicer/");
    await f.post({ ...confirm, setupMfa: true });
    f.sql
      .prepare(
        "INSERT INTO login_identities(subject,customer) VALUES(?,'owner')",
      )
      .run("melody:" + app + "|new-user");
    if (enrolled)
      f.sql.exec("INSERT INTO login_totp VALUES('owner','encrypted',-1)");
    const result = await f.callback();
    expect(result.headers.get("location")).toBe(
      enrolled ? "/cloud/security/verify" : app + "/invoicer/",
    );
    if (enrolled) {
      expect(cookie(result, "pending")).not.toBe("");
      expect(
        f.sql
          .prepare(
            "SELECT json_extract(payload,'$.destination') AS destination FROM challenges WHERE audience='second'",
          )
          .get()?.destination,
      ).toBe("/invoicer/");
    }
  },
);

it.each(["/cloud/signup", "/cloud/start"])(
  "forwards all signup requests from %s without consuming the browser login",
  async (path) => {
    const f = await signupProxy(path);
    for (const fields of [send, verify, confirm]) {
      expect((await f.post(fields)).status).toBe(200);
      const req = f.sent.at(-1)!;
      expect(req.headers.has("Cookie")).toBe(false);
      expect(req.headers.has("Authorization")).toBe(false);
      expect(await req.json()).toMatchObject({ email, ...fields });
    }
    expect(f.sent).toHaveLength(3);
    const pending = f.sql
      .prepare("SELECT payload FROM challenges WHERE audience='melody'")
      .all();
    expect(pending).toHaveLength(1);
    expect(JSON.stringify(pending)).not.toContain(email);
    expect(JSON.stringify(pending)).not.toContain(confirm.password);
  },
);

it.each([send, verify, confirm])(
  "blocks signup outside the live browser flow (%#)",
  async (fields) => {
    const f = await signupProxy();
    const newer = await f.request(app + "/cloud/start");
    for (const response of [
      await f.post(fields, { Cookie: "" }),
      await f.post(fields, { Cookie: cookie(newer) }),
      await f.post({ ...fields, state: "other" }),
      await f.post({ ...fields, clientId: "other" }),
      await f.post({ ...fields, redirectUri: market + "/cloud/callback" }),
      await f.post({ ...fields, codeChallenge: "other" }),
      await f.post({ ...fields, codeChallengeMethod: "plain" }),
    ]) {
      expect(response.status).toBe(410);
      expect(response.headers.get("Content-Type")).toContain(
        "application/json",
      );
    }
    expect((await f.post(fields, { Origin: market })).status).toBe(403);
    const invalid = await f.post({ ...fields, email: "a..b@example.test" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain("isEmail");
    f.sql.exec("UPDATE challenges SET expires=0");
    expect((await f.post(fields)).status).toBe(410);
    expect(f.sent).toHaveLength(0);
  },
);

it("rejects link, unrelated and consumed challenges before contacting Melody", async () => {
  const link = await signupProxy("/cloud/start", true);
  expect((await link.post(send)).status).toBe(410);
  expect(link.sent).toHaveLength(0);
  const f = await signupProxy();
  f.sql.exec("UPDATE challenges SET audience='signup'");
  expect((await f.post(confirm)).status).toBe(410);
  f.sql.exec("DELETE FROM challenges");
  expect((await f.post(confirm)).status).toBe(410);
  expect(f.sent).toHaveLength(0);
});

it("preserves the request body for other identity routes", async () => {
  const f = await signupProxy();
  const res = await f.request(app + "/identity/v1/authorize-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  expect(await f.sent[0].json()).toEqual({ email });
});

function setup(entry = "/cloud/signup?next=/invoicer/") {
  const { db, env, request } = fixture();
  const sql = db.raw;
  const account = () =>
    sql
      .prepare("SELECT * FROM customers WHERE email=? COLLATE NOCASE")
      .get(email);
  env.MELODY_CLIENT = "phooey-finance";
  const start = async (
    attributes?: object,
    provider: "Google" | "Apple" | null = null,
    verified = true,
  ) => {
    env.MELODY = {
      async fetch(req: Request) {
        return Response.json(
          req.url.endsWith("/token")
            ? { access_token: "verified" }
            : {
                authId: "new-user",
                email,
                emailVerified: verified,
                socialAccountType: provider,
                socialAccountId: provider && "provider-id",
                attributes,
              },
        );
      },
    } as Fetcher;
    const login = await request(app + entry);
    const state = new URL(login.headers.get("location")!).searchParams.get(
      "state",
    );
    return request(app + "/cloud/callback?state=" + state + "&code=test", {
      headers: { Cookie: cookie(login) },
    });
  };
  const form = async (pending: Response) => {
    expect(pending.headers.get("location")).toBe("/cloud/signup/profile");
    expect(cookie(pending, "session")).toBe("");
    const Cookie = cookie(pending, "signup");
    const res = await request(profileUrl, { headers: { Cookie } });
    expect(res.status).toBe(200);
    const html = await res.text();
    const flow = /name="flow" value="([^"]+)"/.exec(html)![1];
    const submit = (data: Record<string, string>, Origin = app) =>
      request(profileUrl, {
        method: "POST",
        headers: { Cookie, Origin, Accept: "text/html" },
        body: new URLSearchParams({ flow, ...data }),
      });
    return { html, flow, submit };
  };
  return { env, sql, request, account, start, form };
}

it("finishes an invited guest's profile before navigating back to the original Budget handoff", async () => {
  const f = setup("/cloud/start?next=/cloud/budget");
  f.env.BUDGET_ORIGIN = "https://budget.example.test";
  const { submit } = await f.form(await f.start(undefined, "Google"));
  const done = await submit({ displayName: "Guest" });
  const handoff = app + "/cloud/budget";
  expect(done.status).toBe(200);
  expect(done.headers.get("Refresh")).toBe("0;url=" + handoff);
  expect(await done.text()).toContain(`href="${handoff}"`);
  expect(cookie(done, "signup")).toBe("__Host-phooey_signup=");
  const resumed = await f.request(handoff, {
    headers: {
      Cookie:
        cookie(done, "session") +
        "; __Host-phooey_budget_nonce=" +
        "n".repeat(43),
    },
  });
  expect(resumed.headers.get("Location")).toMatch(
    /^https:\/\/budget\.example\.test\/auth\/accept\?ticket=/,
  );
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
  expect(f.sql.prepare("SELECT * FROM product_trials").all()).toEqual([]);
});

it("seeds both names only at verified account creation and respects later edits", async () => {
  const f = setup();
  expect((await f.start(names, null, false)).status).toBe(403);
  expect(f.account()).toBeUndefined();
  const first = await f.start({
    displayName: "  Renée ",
    businessName: " Studio & Co. ",
  });
  expect(first.headers.get("location")).toBe(app + "/invoicer/");
  const session = await customer(
    f.env,
    new Request(app, {
      headers: { Cookie: cookie(first, "session") },
    }),
  );
  expect(session).toMatchObject({
    display_name: names.displayName,
    business_name: names.businessName,
  });
  f.sql
    .prepare(
      "UPDATE customers SET display_name='', business_name='Updated' WHERE email=?",
    )
    .run(email);
  for (const attrs of [names, undefined]) {
    expect((await f.start(attrs)).headers.get("location")).toBe(
      app + "/invoicer/",
    );
    expect(f.account()).toMatchObject({
      display_name: "",
      business_name: "Updated",
    });
  }
});

it.each([undefined, "", "   ", null])(
  "accepts a verified email signup without a business name (%j) and skips the profile prompt",
  async (businessName) => {
    const f = setup();
    const done = await f.start({ displayName: " Renée ", businessName });
    expect(done.headers.get("location")).toBe(app + "/invoicer/");
    expect(f.account()).toMatchObject({
      display_name: "Renée",
      business_name: null,
    });
  },
);

it.each(["Google", "Apple"] as const)(
  "lets a new %s user finish with just their name",
  async (provider) => {
    const f = setup();
    const { html, submit } = await f.form(await f.start(undefined, provider));
    expect(html).toContain("<label>Business name<input");
    expect(html).not.toContain("Business name (optional)");
    expect(html).toContain(
      'Your name <span class="signup-required" aria-hidden="true">*</span>',
    );
    expect(html).not.toMatch(/name="businessName"[^>]*required/);
    expect(html).toMatch(/name="displayName"[^>]*required/);
    expect((await submit({})).status).toBe(400);
    expect((await submit({ displayName: "   " })).status).toBe(400);
    const done = await submit(
      provider === "Apple"
        ? { displayName: " Renée ", businessName: "  " }
        : { displayName: " Renée " },
    );
    expect(done.headers.get("location")).toBe(app + "/invoicer/");
    expect(f.account()).toMatchObject({
      display_name: "Renée",
      business_name: null,
    });
  },
);

it("uses both names when a previously reserved customer claims an invitation", async () => {
  const f = setup();
  f.sql
    .prepare(
      "INSERT INTO customers(id,subject,email,pending_free) VALUES('invited','free-invite:invited',?,1)",
    )
    .run(email.toUpperCase());
  const { submit } = await f.form(await f.start(undefined, "Google"));
  expect(f.account()).toMatchObject({ pending_free: 1, business_name: null });
  const claim = await submit({ ...names, setupMfa: "on" });
  expect(claim.status).toBe(303);
  expect(claim.headers.get("location")).toBe(setupUrl("/invoicer/"));
  expect(f.account()).toMatchObject({
    id: "invited",
    pending_free: 0,
    display_name: names.displayName,
    business_name: names.businessName,
  });
});

it("retains an optional two-factor choice across social profile validation errors", async () => {
  const f = setup();
  const { html, submit } = await f.form(await f.start(undefined, "Apple"));
  expect(html).toContain(
    '<input type="checkbox" name="setupMfa"><span>Set up two-factor authentication next</span>',
  );
  const retry = await submit({ setupMfa: "on" });
  expect(retry.status).toBe(400);
  expect(await retry.text()).toContain('name="setupMfa" checked');
  const done = await submit({
    displayName: "Renée",
    setupMfa: "on",
    next: "https://other.test/",
  });
  expect(cookie(done, "session")).not.toBe("");
  expect(done.headers.get("location")).toBe(setupUrl("/invoicer/"));
});

it("creates nothing before a valid profile and binds the form to the verified social identity", async () => {
  const f = setup();
  const { html, submit } = await f.form(await f.start(undefined, "Apple"));
  expect(html).toContain(email);
  expect(html).toContain('autocomplete="name"');
  expect(html).toContain('autocomplete="organization"');
  expect(html).not.toContain("provider-id");
  expect((await f.request(profileUrl)).status).toBe(410);
  expect((await submit(names, market)).status).toBe(403);
  for (const field of ["displayName", "businessName"]) {
    for (const value of [
      "before\nafter",
      "x".repeat(field === "displayName" ? 81 : 161),
    ]) {
      const error = await submit({ ...names, [field]: value });
      expect(error.status).toBe(400);
      expect(await error.text()).toContain('role="alert"');
    }
  }
  expect(f.account()).toBeUndefined();
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toHaveLength(0);
  expect(f.sql.prepare("SELECT * FROM milestones").all()).toHaveLength(0);
  const done = await submit({
    displayName: " Renée ",
    businessName: " Studio & Co. ",
    subject: "forged",
    email: "owner@example.test",
    destination: "https://other.test/",
  });
  expect(done.headers.get("location")).toBe(app + "/invoicer/");
  expect(f.account()).toMatchObject({
    subject: "https://appleid.apple.com|provider-id",
    display_name: names.displayName,
    business_name: names.businessName,
  });
  expect((await submit(names)).status).toBe(410);
  expect((await f.start(undefined, "Apple")).headers.get("location")).toBe(
    app + "/invoicer/",
  );
});

it("rejects invalid provider attributes, stale forms and expired challenges", async () => {
  const f = setup();
  const previous = await f.form(await f.start({ ...names, displayName: " " }));
  const next = await f.form(
    await f.start({ ...names, businessName: "new\u0000name" }),
  );
  expect((await next.submit({ ...names, flow: previous.flow })).status).toBe(
    410,
  );
  f.sql.exec("UPDATE challenges SET expires=0");
  expect((await next.submit(names)).status).toBe(410);
  expect(f.account()).toBeUndefined();
});

it("rechecks whether a provider email is taken after the form was opened", async () => {
  const f = setup();
  const { submit } = await f.form(await f.start(undefined, "Google"));
  f.sql.prepare("UPDATE customers SET email=? WHERE id='owner'").run(email);
  expect((await submit(names)).status).toBe(409);
  expect(f.account()).toMatchObject({
    id: "owner",
    display_name: "",
    business_name: null,
  });
  expect(f.sql.prepare("SELECT * FROM sessions").all()).toHaveLength(0);
});

it("keeps a social-first email private until verification and rejects a forged availability flag", async () => {
  const f = await signupProxy();
  const email = "owner@example.test";
  await f.post({ ...send, email });
  expect(await f.sent[0].json()).not.toHaveProperty("financeExisting");
  for (const action of [verify, confirm]) {
    await f.post({ ...action, email, financeExisting: false });
    expect(await f.sent.at(-1)!.json()).toMatchObject({
      financeExisting: true,
    });
  }
});

it("keeps verified Google signup usable without a cookie update on the callback redirect", async () => {
  const { env, request, db } = fixture();
  const portal = "https://account.phooey.foo";
  env.ACCOUNT_ORIGIN = portal;
  env.BUDGET_ORIGIN = "https://budget.example.test";
  env.MELODY_CLIENT = "phooey-finance";
  env.MELODY = {
    async fetch(req: Request) {
      return Response.json(req.url.endsWith("/token")
        ? { access_token: "verified" }
        : { authId: "new-user", email, emailVerified: true,
            socialAccountType: "Google", socialAccountId: "google-user" });
    },
  } as Fetcher;
  const start = await request(portal + "/cloud/signup");
  const auth = new URL(start.headers.get("location")!);
  const state = auth.searchParams.get("state");
  const ticket = cookie(start, "signup");
  expect(ticket).toMatch(/^__Host-phooey_signup=.+/);
  expect(auth.href).not.toContain(ticket.split("=")[1]);
  const initial = cookie(start) + "; " + ticket;
  const profile = (Cookie: string) =>
    request(portal + "/cloud/signup/profile", { headers: { Cookie } });
  expect((await profile(initial)).status).toBe(410);

  const result = await request(portal + "/cloud/callback?code=test&state=" + state,
    { headers: { Cookie: initial } });
  expect(result.headers.get("location")).toBe("/cloud/signup/profile");
  expect(cookie(result, "signup")).toBe(ticket);
  expect((await profile("__Host-phooey_signup=" + state)).status).toBe(410);
  // The browser follows the redirect with the original cookies.
  const html = await (await profile(initial)).text();
  expect(html).toContain(email);
  expect(html).toContain("Try Budget, Finance and Invoicer free for 30 days.");
  const flow = /name="flow" value="([^"]+)"/.exec(html)![1];
  const other = await request(portal + "/cloud/start", { headers: { Cookie: initial } });
  expect(cookie(other, "signup")).toBe("");
  const done = await request(portal + "/cloud/signup/profile", {
    method: "POST",
    headers: { Cookie: cookie(other) + "; " + ticket, Origin: portal },
    body: new URLSearchParams({ flow, displayName: "Sam" }),
  });
  expect(done.status).toBe(303);
  expect(cookie(done, "signup")).toBe("__Host-phooey_signup=");
  expect((await profile(ticket)).status).toBe(410);
  const headers = { Cookie: cookie(done, "session") };
  expect((await profile(headers.Cookie)).headers.get("location")).toBe("/cloud/signup/continue");
  const resume = done.headers.get("location")!;
  const retry = await request(resume, { headers });
  expect(retry.status).toBe(503);
  expect(await retry.text()).toContain("Try again");
  expect(db.raw.prepare("SELECT * FROM product_trials").all()).toHaveLength(0);
  db.raw.exec(`INSERT INTO workspaces VALUES('new','@new',NULL);
    INSERT INTO budget_households(id,state,binding) VALUES('new','ready','BUDGET_DB_new')`);
  env.BUDGET = { fetch: async () => new Response(null, {status: 204}) } as unknown as Fetcher;
  const ready = await request(resume, { headers });
  expect(ready.headers.get("location")).toBe(env.BUDGET_ORIGIN + "/auth/login");
  expect(db.raw.prepare("SELECT plan FROM product_trials").all()).toEqual([{plan: "bundle"}]);
});

it("finishes a missing Finance profile after a new password login without replaying signup", async () => {
  // Melody saved the verified email, but Account never received the first callback.
  const f = await signupProxy("/cloud/signup", false, true);
  const start = await f.request(app + "/cloud/mobile/start?challenge=" + "p".repeat(43) + "&state=" + "s".repeat(43));
  const mobile = cookie(start, "mobile");
  const login = await f.request(app + "/cloud/start?next=/cloud/account", { headers: { Cookie: mobile } });
  const state = new URL(login.headers.get("Location")!).searchParams.get("state");
  const verified = await f.request(app + "/cloud/callback?code=verified&state=" + state, {
    headers: { Cookie: cookie(login), Accept: "application/json" },
  });
  expect(verified.headers.get("Location")).toBe("/cloud/signup/profile");
  expect(f.sql.prepare("SELECT * FROM signup_trials").all()).toEqual([]);
  const ticket = cookie(verified, "signup");
  const finish = (flow: string) => f.request(profileUrl, {
    method: "POST",
    headers: { Cookie: ticket, Origin: app, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ flow, ...names }),
  });
  expect((await finish("wrong")).status).toBe(410);
  const flow = await hash(ticket.split("=")[1]);
  const created = await finish(flow);
  expect(created.headers.get("Location")).toBe(app + "/cloud/signup/continue");
  expect((await finish(flow)).status).toBe(410);
  const ready = await f.request(app + "/cloud/signup/continue?open=mobile", {
    headers: { Cookie: cookie(created, "session") + "; " + mobile, Accept: "application/json" },
  });
  expect(await ready.json()).toEqual({ ready: true });
  expect(f.sql.prepare("SELECT plan FROM product_trials").all()).toEqual([{ plan: "bundle" }]);
  expect(f.sent).toHaveLength(0);
});

it("completes the native Finance email profile once and resumes setup on a fresh app request", async () => {
  const f = await signupProxy("/cloud/signup", false, true);
  const start = async () => cookie(await f.request(app + "/cloud/mobile/start?method=signup&challenge=" +
    "p".repeat(43) + "&state=" + "s".repeat(43)), "mobile");
  const mobile = await start();
  const login = await f.request(app + "/cloud/signup?next=/cloud/account", { headers: { Cookie: mobile } });
  const query = new URL(login.headers.get("Location")!).searchParams;
  const state = query.get("state")!;
  expect(state).toMatch(/^bundle-split\./);
  const headers = { Cookie: cookie(login) + "; " + mobile, Origin: app, "Content-Type": "application/json" };
  for (const fields of [send, verify, { ...confirm, budgetSeparate: false }]) {
    const reply = await f.request(app + "/identity/v1/authorize-account", {
      method: "POST", headers, body: JSON.stringify({
        state, email, clientId: query.get("client_id"), codeChallenge: query.get("code_challenge"),
        codeChallengeMethod: "S256", redirectUri: app + "/cloud/callback", ...fields,
      }),
    });
    expect(reply.status).toBe(200);
  }
  expect(f.sent.every(r => !r.headers.has("Cookie"))).toBe(true);
  const created = await f.request(app + "/cloud/callback?state=" + state + "&code=verified", {
    headers: { Cookie: cookie(login) },
  });
  expect(created.headers.get("Location")).toBe(app + "/cloud/signup/continue");
  expect(f.sql.prepare("SELECT display_name,business_name FROM customers WHERE email=?").get(email))
    .toEqual({ display_name: names.displayName, business_name: names.businessName });
  const nativeHeaders = { Cookie: cookie(created, "session") + "; " + await start(), Origin: app, Accept: "application/json" };
  const approve = () => f.request(app + "/cloud/mobile/authorize", { method: "POST", headers: nativeHeaders });
  const pending = await approve();
  expect(pending.status).toBe(409);
  expect(await pending.json()).toEqual({ code: "setup_pending" });
  const resume = () => f.request(app + "/cloud/signup/continue?open=mobile", { headers: nativeHeaders });
  expect(await (await resume()).json()).toEqual({ ready: true });
  expect(await (await resume()).json()).toEqual({ ready: true });
  expect((await approve()).status).toBe(303);
  expect(f.sql.prepare("SELECT plan FROM product_trials").all()).toEqual([{ plan: "bundle" }]);
  expect(f.invitations).toEqual([]);
});
