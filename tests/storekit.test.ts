import { afterEach, expect, it, vi } from "vitest";
import { generateKeyPair, exportPKCS8 } from "jose";
import { fixture, app } from "./fixtures/hosted";
import { issueSession, type Customer } from "../apps/account/src/control";
import account from "../apps/account/src/worker";
import { preparePurchase, syncApple } from "../apps/account/src/storekit";
import { startTrial } from "../apps/account/src/trials";
import { hash, now } from "../apps/finance/src/server/util";

afterEach(() => vi.restoreAllMocks());
const budget = "https://budget.example.test";
async function setup() {
  const f = fixture();
  const { db, env, request } = f;
  env.BUDGET_ORIGIN = budget;
  env.BUDGET = {
    fetch: async () => new Response(null, { status: 204 }),
  } as unknown as Fetcher;
  db.raw.exec(
    "UPDATE customers SET paid_until=0; INSERT INTO budget_households(id,binding,state) VALUES('one','BUDGET_DB_one','ready')",
  );
  const current = () =>
    db.raw
      .prepare("SELECT * FROM hosted_accounts WHERE id='owner'")
      .get() as unknown as Customer;
  const cookie = (await issueSession(env, "owner", app)).split(";")[0];
  const web = (path: string) =>
    request(app + path, {
      method: "POST",
      headers: { Cookie: cookie, Origin: app },
    });
  const raw = "m".repeat(43);
  db.raw
    .prepare(
      "INSERT INTO sessions(digest,customer,audience,expires) VALUES('budget-ios:example','owner',?,?)",
    )
    .run(budget, now() + 3600);
  db.raw
    .prepare(
      "INSERT INTO budget_mobile_access VALUES('budget-ios:example',?,?)",
    )
    .run(await hash(raw), now() + 3600);
  const mobile = (action: string, fields: Record<string, string> = {}) =>
    request(budget + "/api/native-subscription", {
      method: "POST",
      headers: {
        Cookie: "__Host-phooey_session=" + raw,
        Origin: budget,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action, ...fields }),
    });
  return { ...f, current, web, cookie, mobile };
}
it.each(["finance", "budget"] as const)(
  "starts one bundle from %s and shares the same deadline across web and native",
  async (plan) => {
    const { current, web, mobile, db, env } = await setup();
    env.STOREKIT_ENVIRONMENT = "Production";
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(Error("unexpected provider call"));
    expect((await mobile("status")).status).toBe(200);
    expect(current().trial_until).toBe(0);
    const start = now();
    const result =
      plan === "finance"
        ? await web("/cloud/trial?plan=finance")
        : await mobile("start");
    expect(result.status).toBe(plan === "finance" ? 303 : 200);
    const end = current().trial_until!;
    expect(end).toBeGreaterThanOrEqual(start + 30 * 86400);
    expect(current()).toMatchObject({
      budget_until: end,
      finance_until: end,
      trial_plan: "bundle",
    });
    expect(await (await mobile("status")).json()).toMatchObject({
      trialPlan: "bundle",
      trialUntil: end,
      eligible: false,
      canExpand: false,
    });
    expect((await mobile("start")).status).toBe(200);
    expect((await web("/cloud/trial?plan=bundle")).status).toBe(303);
    expect((await mobile("expand")).status).toBe(200);
    expect(current()).toMatchObject({
      budget_until: end,
      finance_until: end,
      trial_until: end,
      trial_plan: "bundle",
    });
    expect(fetch).not.toHaveBeenCalled();
    db.raw
      .prepare("UPDATE customers SET plan=?,paid_until=?,subscription='sub'")
      .run(plan, end + 3000);
    expect(current().budget_until).toBe(plan === "budget" ? end + 3000 : end);
    expect(current().finance_until).toBe(plan === "finance" ? end + 3000 : end);
    db.raw.exec(
      "UPDATE product_trials SET started=1,deadline=2; UPDATE customers SET paid_until=0,subscription=NULL",
    );
    expect((await mobile("start")).status).toBe(409);
  },
);
it("keeps the remaining days when an older app expands a Budget trial", async () => {
  const { db, mobile, current } = await setup();
  const deadline = now() + 6 * 86400;
  db.raw.prepare(
    "INSERT INTO product_trials(customer,plan,started,deadline) VALUES('owner','budget',?,?)",
  ).run(deadline - 30 * 86400, deadline);
  expect(await (await mobile("status")).json()).toMatchObject({
    trialPlan: "budget", trialUntil: deadline, canExpand: true,
  });
  expect(current().finance_until).toBe(0);
  expect(await (await mobile("expand")).json()).toMatchObject({
    trialPlan: "bundle", trialUntil: deadline, canExpand: false,
  });
  expect(current()).toMatchObject({ budget_until: deadline, finance_until: deadline });
});

it("can retry a native trial after Budget is available again", async () => {
  const { current, env, mobile } = await setup();
  const service = env.BUDGET;
  env.BUDGET = undefined;
  expect((await mobile("start")).status).toBe(503);
  expect(current().trial_until).toBe(0);
  env.BUDGET = service;
  expect(await (await mobile("start")).json()).toMatchObject({
    trialPlan: "bundle", eligible: false,
  });
});

it("keeps a trial unused when capacity checks fail", async () => {
  const { current, env } = await setup();
  env.BUDGET = undefined;
  await expect(startTrial(env, current(), "budget")).rejects.toThrow(
    "temporarily unavailable",
  );
  expect(current().trial_until).toBe(0);
});
it("requires fresh portal sign-in for security settings", async () => {
  const { request, cookie } = await setup();
  const profile = (Cookie: string) =>
    request(app + "/cloud/native/profile", {
      method: "POST",
      headers: { Origin: app, Cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "profile" }),
    });
  expect(
    (await profile("__Host-phooey_session=" + "m".repeat(43))).status,
  ).toBe(401);
  const r = await profile(cookie);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    id: "owner",
    email: "owner@example.test",
  });
});
it("logs a production miss without letting the client select sandbox or leaking identifiers", async () => {
  const { env, current, mobile } = await setup();
  const key = await generateKeyPair("ES256", { extractable: true });
  Object.assign(env, {
    STOREKIT_ENVIRONMENT: "Production",
    STOREKIT_PUBLIC_SALES: "true",
    STOREKIT_SANDBOX_CUSTOMERS: "reviewer",
    STOREKIT_KEY_ID: "test",
    STOREKIT_ISSUER: "fixture",
    STOREKIT_PRIVATE_KEY: await exportPKCS8(key.privateKey),
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const original = "123456789012345";
  const lookup = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    errorCode: 4040010,
    errorMessage: "Transaction not found: " + original + " owner@example.test Bearer secret",
  }, { status: 404 }));
  const response = await mobile("sync", { original, environment: "Sandbox" });
  expect(response.status).toBe(502);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup.mock.calls[0][0]).toBe(
    "https://api.storekit.apple.com/inApps/v1/subscriptions/" + original,
  );
  expect(warn).toHaveBeenCalledWith("StoreKit subscription lookup failed", {
    environment: "Production", failure: "http", status: 404, errorCode: 4040010,
    errorMessage: "Transaction not found: [redacted] [redacted] [redacted]",
  });
  expect(current().apple_until).toBe(0);
});

it("keeps Apple failures private and retries the same purchase for an App Review account", async () => {
  const { env, current, mobile, web, db } = await setup();
  const key = await generateKeyPair("ES256", { extractable: true });
  Object.assign(env, {
    STOREKIT_ENVIRONMENT: "Production",
    STOREKIT_PUBLIC_SALES: "false",
    STOREKIT_SANDBOX_CUSTOMERS: "other, owner",
    STOREKIT_KEY_ID: "test",
    STOREKIT_ISSUER: "fixture",
    STOREKIT_PRIVATE_KEY: await exportPKCS8(key.privateKey),
  });
  const productId = "foo.phooey.budget.annual";
  const bundleId = "foo.phooey.budget";
  const original = "123456789012345";
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const lookup = vi.spyOn(globalThis, "fetch");
  const trial = await mobile("start");
  expect(await trial.json()).toMatchObject({ canBuy: true, trialPlan: "bundle" });
  const deadline = current().trial_until;
  const prepared = await mobile("prepare", { product: productId });
  const { token } = await prepared.json() as { token: string };
  expect(token).toBeTruthy();
  const sync = () => mobile("sync", { original });
  const message = "Original transaction id not found.";
  lookup.mockResolvedValueOnce(Response.json({
    errorCode: 4040005, errorMessage: message, privateField: token,
  }, { status: 404 }));
  const failed = await sync();
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain(message);
  expect(warn).toHaveBeenCalledWith("StoreKit subscription lookup failed", {
    environment: "Sandbox", failure: "http", status: 404,
    errorCode: 4040005, errorMessage: message,
  });
  lookup.mockResolvedValueOnce(new Response("upstream error", { status: 503 }));
  expect((await sync()).status).toBe(502);
  expect(warn).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    status: 503, errorCode: null, errorMessage: null,
  }));
  lookup.mockRejectedValueOnce(new Error("network " + original));
  expect((await sync()).status).toBe(502);
  expect(warn).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    failure: "network", status: null,
  }));
  expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  expect(JSON.stringify(warn.mock.calls)).not.toContain(original);
  expect(current().apple_until).toBe(0);
  const signedDate = Date.now();
  const common = { bundleId, environment: "Sandbox" };
  const compact = (o: object) =>
    "e30." + Buffer.from(JSON.stringify(o)).toString("base64url") + ".mock";
  lookup.mockImplementation(async () => Response.json({
    ...common,
    data: [{ lastTransactions: [{
      originalTransactionId: original, status: 1,
      signedTransactionInfo: compact({
        ...common, productId, originalTransactionId: original,
        appAccountToken: token, signedDate, expiresDate: signedDate + 3600000,
        inAppOwnershipType: "PURCHASED",
      }),
      signedRenewalInfo: compact({
        originalTransactionId: original, signedDate, autoRenewStatus: 1,
      }),
    }] }],
  }));
  // No server notification is needed for initial sync or restore.
  for (let i = 0; i < 2; i++) {
    expect(await (await sync()).json()).toMatchObject({
      provider: "Apple", plan: "budget", canBuy: false, trialUntil: deadline,
    });
  }
  expect(lookup.mock.calls.map(([url]) => url)).toEqual(Array(5).fill(
    "https://api.storekit-sandbox.apple.com/inApps/v1/subscriptions/" + original,
  ));
  expect(db.raw.prepare("SELECT environment FROM apple_terms").all()).toEqual([{ environment: "Sandbox" }]);
  expect((await web("/cloud/checkout?plan=budget")).status).toBe(409);
});

it("checks Apple's status, preserves the trial and never transfers a restore", async () => {
  const { env, current, web, db, request } = await setup();
  await startTrial(env, current(), "bundle");
  const key = await generateKeyPair("ES256", { extractable: true });
  Object.assign(env, {
    STOREKIT_KEY_ID: "test",
    STOREKIT_ISSUER: "fixture",
    STOREKIT_ENVIRONMENT: "Sandbox",
    STOREKIT_PRIVATE_KEY: await exportPKCS8(key.privateKey),
  });
  const productId = "foo.phooey.budget.annual";
  await expect(preparePurchase(env, current(), "foo.phooey.bundle.annual"))
    .rejects.toThrow("Only Budget");
  expect(db.raw.prepare("SELECT count(*) n FROM apple_customers").get()?.n).toBe(0);
  const { token } = await preparePurchase(env, current(), productId);
  await expect(preparePurchase(env, current(), productId)).rejects.toThrow(
    "account changed",
  );
  const until = now() + 365 * 86400;
  const common = { environment: "Sandbox", bundleId: "foo.phooey.budget" };
  const tx = {
    ...common,
    originalTransactionId: "123",
    appAccountToken: token,
    productId,
    expiresDate: until * 1000,
    signedDate: Date.now(),
    inAppOwnershipType: "PURCHASED",
  };
  let status = 1;
  const compact = (o: object) =>
    "e30." + Buffer.from(JSON.stringify(o)).toString("base64url") + ".mock";
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      expect(url).toBe(
        "https://api.storekit-sandbox.apple.com/inApps/v1/subscriptions/123",
      );
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("Authorization")).toMatch(
        /^Bearer /,
      );
      return Response.json({
        ...common,
        data: [
          {
            lastTransactions: [
              {
                status,
                originalTransactionId: "123",
                signedTransactionInfo: compact(tx),
                signedRenewalInfo: compact({
                  originalTransactionId: "123",
                  autoRenewStatus: 1,
                  gracePeriodExpiresDate: (until + 3600) * 1000,
                  signedDate: tx.signedDate,
                }),
              },
            ],
          },
        ],
      });
    });
  fetch.mockResolvedValueOnce(Response.redirect("https://example.invalid/"));
  await expect(syncApple(env, "123", "owner")).rejects.toThrow(
    "verify your purchase",
  );
  fetch.mockRejectedValueOnce(new TypeError("Network unavailable"));
  await expect(syncApple(env, "123", "owner")).rejects.toThrow(
    "verify your purchase",
  );
  expect(current().apple_until).toBe(0);
  fetch.mockClear();
  await expect(syncApple(env, "123", "another")).rejects.toThrow(
    "original account",
  );
  expect(current().apple_until).toBe(0);
  env.STOREKIT_ENVIRONMENT = "Production";
  env.STOREKIT_SANDBOX_CUSTOMERS = "owner";
  const notify = (signedPayload: string) =>
    request(app + "/cloud/storekit/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signedPayload }),
    });
  expect((await notify("invalid")).status).toBe(400);
  expect(
    (
      await notify(
        compact({
          data: { signedTransactionInfo: compact({ ...tx, expiresDate: 0 }) },
        }),
      )
    ).status,
  ).toBe(204);
  expect(current().apple_until).toBe(until);
  await syncApple(env, "123", "owner");
  expect(current()).toMatchObject({
    apple_until: until,
    budget_until: until,
    finance_until: current().trial_until,
  });
  expect(db.raw.prepare("SELECT count(*) n FROM apple_terms").get()?.n).toBe(1);
  expect((await web("/cloud/checkout?plan=bundle")).status).toBe(409);
  tx.productId = "foo.phooey.bundle.annual";
  tx.signedDate++;
  await syncApple(env, "123");
  expect(current().finance_until).toBe(until);
  status = 4;
  tx.signedDate++;
  await syncApple(env, "123");
  expect(current().apple_until).toBe(until + 3600);
  status = 3;
  tx.signedDate++;
  await syncApple(env, "123");
  expect(current().apple_until).toBe(0);
  expect(current().finance_until).toBe(current().trial_until);
  status = 1;
  tx.signedDate++;
  await syncApple(env, "123");
  expect(current().apple_until).toBe(until);
  env.STOREKIT_SANDBOX_CUSTOMERS = "";
  await expect(syncApple(env, "123")).rejects.toThrow("environment changed");
  env.STOREKIT_SANDBOX_CUSTOMERS = "owner";
  status = 5;
  tx.signedDate++;
  await syncApple(env, "123");
  expect(current().budget_until).toBe(current().trial_until);
  expect(current().finance_until).toBe(current().trial_until);
  expect(fetch).toHaveBeenCalledTimes(8);
});

it("checks the account and keeps Stripe access after turning off renewal", async () => {
  const { db, env, current, cookie, request } = await setup();
  const until = now() + 12345;
  db.raw
    .prepare(
      "UPDATE customers SET subscription='sub',stripe_customer='cus',paid_until=?,plan='budget'",
    )
    .run(until);
  Object.assign(env, {
    STRIPE_SECRET: "test",
    STRIPE_PRICE: "bundle",
    STRIPE_BUDGET_PRICE: "home",
  });
  let cancelled = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(new URL(String(input)).pathname).toBe("/v1/subscriptions/sub");
    if (init?.method === "POST") {
      expect(String(init.body)).toBe("cancel_at_period_end=true");
      cancelled = true;
    }
    return Response.json({
      id: "sub",
      customer: "cus",
      status: "active",
      current_period_end: until,
      cancel_at_period_end: cancelled,
      latest_invoice: { status: "paid" },
      items: {
        data: [
          {
            quantity: 1,
            price: {
              id: "home",
              active: true,
              currency: "usd",
              unit_amount: 1000,
              recurring: { interval: "year", interval_count: 1 },
            },
          },
        ],
      },
    });
  });
  const res = await request(app + "/cloud/native/profile", {
    method: "POST",
    headers: {
      Origin: app,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "cancel-stripe" }),
  });
  expect(res.status).toBe(200);
  expect(current()).toMatchObject({ cancel_at: until, budget_until: until });
});
it("does not consume a new trial over an existing Stripe trial or an open checkout", async () => {
  const { db, current, mobile } = await setup();
  db.raw.exec(
    "UPDATE customers SET checkout_id='cs',checkout_attempt='attempt'",
  );
  expect((await mobile("start")).status).toBe(409);
  db.raw.exec(
    "UPDATE customers SET checkout_id=NULL,checkout_attempt=NULL,subscription='sub',trial_ends_at=unixepoch()+3600,paid_until=unixepoch()+3600",
  );
  expect((await mobile("start")).status).toBe(409);
  expect(current().trial_until).toBe(0);
});
it("completes native account deletion without a StoreKit rollout or a paid plan", async () => {
  const { db, env, request } = fixture();
  delete env.STOREKIT_ENVIRONMENT;
  db.raw.exec(
    "INSERT INTO customers(id,email,subject) VALUES('new','new@example.test','new')",
  );
  const Cookie = (await issueSession(env, "new", app)).split(";")[0];
  const headers = { Origin: app, Cookie };
  const path = app + "/cloud/native/closure";
  expect((await request(path)).status).toBe(401);
  const review = await request(path, { headers });
  expect(review.status).toBe(200);
  const { ticket } = (await review.json()) as { ticket: string };
  const body = new URLSearchParams({
    ticket,
    confirmation: "CLOSE MY ACCOUNT",
  });
  expect(
    (
      await request(path, {
        method: "POST",
        headers: { ...headers, Origin: budget },
        body,
      })
    ).status,
  ).toBe(403);
  const pending: Promise<unknown>[] = [];
  const response = await account.fetch(
    new Request(path, { method: "POST", headers, body }),
    env,
    {
      waitUntil: (job: Promise<unknown>) => pending.push(job),
    } as unknown as ExecutionContext,
  );
  expect(await response.json()).toEqual({ closing: true });
  await Promise.all(pending);
  expect(
    db.raw
      .prepare("SELECT stage FROM suite_closures WHERE customer='new'")
      .get(),
  ).toEqual({ stage: "complete" });
  expect(
    db.raw.prepare("SELECT email FROM customers WHERE id='new'").get(),
  ).toEqual({ email: "" });
  expect((await request(path, { headers })).status).toBe(401);
});

it.each(["Sandbox", "Production"] as const)(
  "lets a fresh personal sign-in close only its own identity in %s",
  async (environment) => {
    const { db, env, request, mobile } = await setup();
    env.STOREKIT_ENVIRONMENT = environment;
    db.raw
      .prepare(
        "INSERT INTO customers(id,email,subject) VALUES('sponsor','sponsor@example.test','first'),('personal','personal@example.test','second')",
      )
      .run();
    db.raw
      .prepare(
        "INSERT INTO suite_budget_logins(sponsor,personal,budget_audience,portal_audience) VALUES('sponsor','personal',?,?)",
      )
      .run(budget, app + "#budget_portal");
    const cookie = (
      await issueSession(env, "personal", app, "budget_portal")
    ).split(";")[0];
    const headers = { Origin: app, Cookie: cookie };
    const path = app + "/cloud/native/closure";
    if (environment === "Production") {
      db.raw.exec(
        "UPDATE sessions SET customer='personal' WHERE digest='budget-ios:example'",
      );
      expect(await (await mobile("status")).json()).toEqual({
        sponsored: true,
        billingEnabled: false,
        canManageProfile: false,
        canClose: true,
      });
      expect((await mobile("prepare")).status).toBe(403);
      const profile = (action: string) =>
        request(app + "/cloud/native/profile", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
      expect(await (await profile("profile")).json()).toEqual({
        id: "personal",
        personal: true,
        canClose: true,
        closureOnly: true,
      });
      expect((await profile("cancel-stripe")).status).toBe(403);
      const sponsor = (await issueSession(env, "sponsor", app)).split(";")[0];
      expect(
        (await request(path, { headers: { Cookie: sponsor } })).status,
      ).toBe(409);
      expect(
        (
          await request(path, {
            headers: {
              Cookie: sponsor + "; __Host-phooey_budget_portal=expired",
            },
          })
        ).status,
      ).toBe(401);
    }
    const review = await request(path, { headers });
    expect(review.status).toBe(200);
    const { ticket } = (await review.json()) as { ticket: string };
    const result = await request(path, {
      method: "POST",
      headers,
      body: new URLSearchParams({ ticket, confirmation: "CLOSE MY ACCOUNT" }),
    });
    expect(result.status).toBe(200);
    expect(
      db.raw
        .prepare("SELECT customer,workspace,personal_only FROM suite_closures")
        .all(),
    ).toEqual([{ customer: "personal", workspace: null, personal_only: 1 }]);
    expect(
      db.raw.prepare("SELECT email FROM customers WHERE id='sponsor'").get()
        ?.email,
    ).toBe("sponsor@example.test");
  },
);

it("clears a completed checkout after a canceled web subscription is confirmed", async () => {
  const { db, env, current, mobile } = await setup();
  db.raw.exec(
    "UPDATE customers SET checkout_id='cs',checkout_attempt='attempt',stripe_customer='cus',subscription='sub'",
  );
  Object.assign(env, {
    STRIPE_SECRET: "test",
    STRIPE_PRICE: "bundle",
    STRIPE_BUDGET_PRICE: "home",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).includes("/checkout/sessions/"))
      return Response.json({
        customer: "cus",
        status: "complete",
        subscription: "sub",
      });
    return Response.json({
      id: "sub",
      customer: "cus",
      status: "canceled",
      items: {
        data: [
          {
            quantity: 1,
            price: {
              id: "home",
              currency: "usd",
              unit_amount: 1000,
              active: true,
              recurring: { interval: "year", interval_count: 1 },
            },
          },
        ],
      },
    });
  });
  expect((await mobile("status")).status).toBe(200);
  expect(current()).toMatchObject({
    checkout_id: null,
    checkout_attempt: null,
    subscription: "sub",
  });
});
it("retires an abandoned Stripe checkout before starting a Phooey trial", async () => {
  const { db, env, current, mobile } = await setup();
  db.raw.exec(
    "UPDATE customers SET checkout_id='cs',checkout_attempt='attempt',stripe_customer='cus'",
  );
  Object.assign(env, { STRIPE_SECRET: "test", STRIPE_PRICE: "bundle" });
  const provider = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      const closing = init?.method === "POST";
      expect(new URL(String(url)).pathname).toBe(
        "/v1/checkout/sessions/cs" + (closing ? "/expire" : ""),
      );
      return Response.json({
        customer: "cus",
        status: closing ? "expired" : "open",
      });
    });
  expect((await mobile("start")).status).toBe(200);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(current()).toMatchObject({ checkout_id: null, trial_plan: "bundle" });
});

async function webOfferFixture() {
  const f = await setup();
  Object.assign(f.env, {
    STOREKIT_ENVIRONMENT: "Production",
    STOREKIT_PUBLIC_SALES: "true",
    STOREKIT_PRIVATE_KEY: "unused",
    STOREKIT_KEY_ID: "test",
    STOREKIT_ISSUER: "test",
    STRIPE_SECRET: "fixture",
    STRIPE_PRICE: "suite",
    STRIPE_BUDGET_PRICE: "budget",
  });
  const status = async () => {
    const response = await f.mobile("status");
    expect(response.status).toBe(200);
    return response.json();
  };
  const view = async (query = "?plan=budget", cookie = f.cookie) => {
    const response = await f.request(app + "/cloud/account" + query, {
      headers: { Cookie: cookie },
    });
    expect(response.status).toBe(200);
    return response.text();
  };
  return { ...f, status, view };
}

it("offers the annual web price alongside StoreKit before, during and after a self-service trial", async () => {
  const { status, view, db, mobile, current, cookie } = await webOfferFixture();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("unexpected provider call"));
  expect(await status()).toMatchObject({ canBuy: true, eligible: true, webBudgetPriceUSD: 10 });
  const form = 'action="/cloud/checkout?plan=budget"';
  expect(await view("")).not.toContain(form);
  expect(await view("", "__Host-phooey_signup_plan=budget; " + cookie)).not.toContain(form);
  expect(await view("?plan=finance")).not.toContain(form);
  const plans = await view();
  expect(plans).toContain('action="/cloud/trial?plan=bundle"');
  expect(plans).toContain(form);
  expect(plans).toContain("Billing starts today");
  expect(plans).toContain("Subscribe to Budget · $10/year");
  expect(current()).toMatchObject({ trial_until: 0, checkout_attempt: null, checkout_id: null });
  expect((await mobile("start")).status).toBe(200);
  expect(await status()).toMatchObject({ trialPlan: "bundle", webBudgetPriceUSD: 10 });
  expect(await view()).toContain(form);
  db.raw.exec("UPDATE product_trials SET started=1,deadline=2");
  expect(await status()).toMatchObject({ trialUntil: 0, eligible: false, webBudgetPriceUSD: 10 });
  expect(await view()).toContain(form);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps sandbox and unconfigured web purchases out of the native and pre-trial offers", async () => {
  const { status, view, env } = await webOfferFixture();
  const hidden = async () => {
    expect(await status()).not.toHaveProperty("webBudgetPriceUSD");
    expect(await view()).not.toContain('action="/cloud/checkout?plan=budget"');
  };
  env.STOREKIT_ENVIRONMENT = "Sandbox";
  await hidden();
  env.STOREKIT_ENVIRONMENT = "Production";
  env.STOREKIT_SANDBOX_CUSTOMERS = "other, owner";
  expect(await status()).toMatchObject({ canBuy: true });
  await hidden();
  env.STOREKIT_SANDBOX_CUSTOMERS = "";
  env.STOREKIT_PUBLIC_SALES = "false";
  expect(await status()).not.toHaveProperty("webBudgetPriceUSD");
  env.STOREKIT_PUBLIC_SALES = "true";
  env.STRIPE_BUDGET_PRICE = "suite";
  await hidden();
  env.STRIPE_BUDGET_PRICE = undefined;
  await hidden();
  env.STRIPE_BUDGET_PRICE = "budget";
  env.STRIPE_SECRET = "";
  await hidden();
});

it("suppresses real billing while the signup, a payment or Budget placement is unresolved", async () => {
  const { status, view, env, db } = await webOfferFixture();
  const hidden = async () => {
    expect(await status()).not.toHaveProperty("webBudgetPriceUSD");
    expect(await view()).not.toContain('action="/cloud/checkout?plan=budget"');
  };
  env.PRODUCT_ROUTES = true;
  env.SHARDED = "true";
  await hidden();
  env.SHARDED = "false";
  db.raw.exec("INSERT INTO signup_trials(customer,product) VALUES('owner','budget')");
  await hidden();
  db.raw.exec("DELETE FROM signup_trials; INSERT INTO suite_budget_invites VALUES('owner','invite@example.test','digest',unixepoch()+60,0)");
  await hidden();
  db.raw.exec("DELETE FROM suite_budget_invites; INSERT INTO apple_customers VALUES('owner','token',unixepoch()+60)");
  await hidden();
  db.raw.exec("UPDATE apple_customers SET pending_until=unixepoch()-1");
  expect(await status()).toMatchObject({ webBudgetPriceUSD: 10 });
  db.raw.exec("UPDATE customers SET checkout_id='cs',checkout_attempt='attempt'");
  await hidden();
});

it.each([
  "UPDATE customers SET subscription='sub',paid_until=unixepoch()+3600",
  "UPDATE customers SET gift_until=unixepoch()+3600",
  "UPDATE customers SET budget_trial_until=unixepoch()+3600",
  "INSERT INTO free_accounts(customer,granted_by) VALUES('owner','owner')",
  "INSERT INTO apple_customers VALUES('owner','token',0); INSERT INTO apple_terms VALUES('1','Production','owner','budget',unixepoch()+3600,1,1,1)",
])("omits the native web price for existing access (%s)", async (sql) => {
  const { status, db } = await webOfferFixture();
  db.raw.exec(sql);
  expect(await status()).not.toHaveProperty("webBudgetPriceUSD");
});

it("offers one Phooey trial outside the sandbox and keeps purchases restricted", async () => {
  const { env, request, cookie, mobile, current, web } = await setup();
  const view = async () =>
    (
      await request(app + "/cloud/account?plan=budget", {
        headers: { Cookie: cookie },
      })
    ).text();
  Object.assign(env, {
    STOREKIT_ENVIRONMENT: "Production",
    STOREKIT_SANDBOX_CUSTOMERS: "owner-other",
    STOREKIT_PRIVATE_KEY: "unused",
    STOREKIT_KEY_ID: "test",
    STOREKIT_ISSUER: "test",
    STRIPE_SECRET: "test",
    STRIPE_PRICE: "suite",
    STRIPE_BUDGET_PRICE: "budget",
  });
  const status = await mobile("status");
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({
    billingEnabled: true,
    storeKitEnabled: false,
    canBuy: false,
    eligible: true,
    canExpand: false,
    provider: "",
  });
  for (const action of ["sync", "prepare", "cancel"]) {
    expect((await mobile(action)).status).toBe(403);
  }
  expect(current().trial_until).toBe(0);
  await expect(
    preparePurchase(env, current(), "foo.phooey.budget.annual"),
  ).rejects.toThrow("unavailable");
  expect(await view()).toContain('action="/cloud/trial?plan=bundle"');
  env.STOREKIT_SANDBOX_CUSTOMERS = "first, owner";
  expect(await (await mobile("status")).json()).toMatchObject({
    storeKitEnabled: true,
    canBuy: true,
    eligible: true,
  });
  expect(await view()).toContain('action="/cloud/trial?plan=bundle"');
  expect((await web("/cloud/checkout?plan=budget")).status).toBe(409);
  env.STOREKIT_SANDBOX_CUSTOMERS = "";
  expect((await mobile("start")).status).toBe(200);
  const deadline = current().trial_until!;
  expect(deadline).toBeGreaterThanOrEqual(now() + 30 * 86400 - 2);
  expect(await (await mobile("status")).json()).toMatchObject({
    trialPlan: "bundle", eligible: false, canExpand: false, canBuy: false, storeKitEnabled: false,
  });
  expect((await web("/cloud/trial?plan=bundle")).status).toBe(303);
  expect((await mobile("expand")).status).toBe(200);
  expect(current()).toMatchObject({ trial_plan: "bundle", trial_until: deadline });
  expect((await mobile("prepare")).status).toBe(403);
  let form: URLSearchParams | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    switch (new URL(String(url)).pathname) {
      case "/v1/prices/budget":
        return Response.json({
          id: "budget",
          active: true,
          currency: "usd",
          unit_amount: 1000,
          recurring: { interval: "year", interval_count: 1 },
        });
      case "/v1/customers":
        return Response.json({ id: "cus" });
      case "/v1/checkout/sessions":
        form = new URLSearchParams(String(init?.body));
        return Response.json({
          id: "cs",
          url: "https://checkout.example.test",
        });
      default:
        throw Error("Unexpected request");
    }
  });
  expect((await web("/cloud/checkout?plan=budget")).status).toBe(303);
  expect(form?.get("subscription_data[trial_period_days]")).toBeNull();
  expect(form?.get("payment_method_collection")).toBeNull();
  expect(current().trial_until).toBe(deadline);
});

it("shows an existing plan outside the pilot without granting billing access", async () => {
  const { env, db, cookie, mobile, request } = await setup();
  env.STOREKIT_ENVIRONMENT = "Production";
  db.raw.exec(
    "UPDATE customers SET plan='budget',paid_until=unixepoch()+86400,subscription='sub',stripe_customer='cus'",
  );
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("no billing calls"));
  expect(await (await mobile("status")).json()).toMatchObject({
    billingEnabled: false,
    provider: "Stripe",
    plan: "budget",
    canBuy: false,
    eligible: false,
  });
  const profile = (action: string) =>
    request(app + "/cloud/native/profile", {
      method: "POST",
      headers: {
        Origin: app,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action }),
    });
  expect(await (await profile("profile")).json()).toMatchObject({
    id: "owner",
    canClose: true,
  });
  expect((await profile("cancel-stripe")).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
  db.raw.exec("UPDATE sessions SET expires=unixepoch()+1800");
  expect((await profile("profile")).status).toBe(401);
  expect((await request(app + "/cloud/native/closure", { headers: { Cookie: cookie } })).status).toBe(403);
  db.raw.exec("DELETE FROM budget_mobile_access");
  expect((await mobile("status")).status).toBe(401);
});
