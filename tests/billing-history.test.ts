import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../apps/account/src/worker";
import { issueSession, signInDestination } from "../apps/account/src/control";
import {
  billingCron,
  runBillingPayments,
} from "../apps/account/src/billing-payments";
import { billingPath } from "../apps/account/src/billing-history";
import { hash, now } from "../apps/finance/src/server/util";
import invoicer from "../apps/invoicer/src/worker/index";
import { app, gatewayFixture, sqlite } from "./fixtures/hosted";

const portal = "https://account.example.test";
const paid = Date.parse("2026-12-31T23:59:59Z") / 1000;
const key = "phinv_one_" + "e".repeat(64);
const price = {
  id: "price_annual",
  currency: "usd",
  active: true,
  unit_amount: 1900,
  recurring: { interval: "year", interval_count: 1 },
};
const charge = {
  id: "ch_123",
  customer: "cus_buyer",
  invoice: "in_dec",
  created: paid,
  currency: "usd",
  amount: 2014,
  amount_captured: 2014,
  amount_refunded: 0,
  status: "succeeded",
  captured: true,
  paid: true,
  payment_method_details: {
    type: "card",
    card: { brand: "visa", last4: "4242", fingerprint: "never copy" },
  },
};
const invoice = {
  id: "in_dec",
  status: "paid",
  amount_paid: 2014,
  tax: 114,
  currency: "usd",
  customer: "cus_buyer",
  customer_name: "Taylor Sample",
  customer_address: {
    line1: "123 Example Street",
    line2: "Suite 4",
    city: "Portland",
    state: "ME",
    postal_code: "04101",
    country: "US",
  },
  customer_email: "billing@example.test",
  subscription: "sub_annual",
  charge,
  status_transitions: { paid_at: paid },
  lines: { data: [{ price, amount: 1900 }] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function fixture() {
  const { env, db, service } = gatewayFixture();
  Object.assign(env, {
    ACCOUNT_ORIGIN: portal,
    ASSETS: {
      fetch: async (req: Request) => {
        expect(new URL(req.url).pathname).toBe(
          "/business/assets/phooey-billing.png",
        );
        return new Response(
          readFileSync(
            "apps/finance/public/business/assets/phooey-billing.png",
          ),
          { headers: { "Content-Type": "image/png" } },
        );
      },
    },
    STRIPE_PRICE: price.id,
    STRIPE_WEBHOOK_SECRET: "local-test",
    STRIPE_SECRET: "stripe-test",
    INVOICER_ORIGIN: "https://invoice.example.test",
    BILLING_INVOICER_KEY: key,
  });
  db.raw.exec(`INSERT INTO customers(id,email,subject,stripe_customer)
    VALUES ('buyer','buyer@example.test','second','cus_buyer')`);
  const merchant = sqlite("apps/invoicer/migrations");
  merchant.raw.exec(
    `UPDATE settings SET document='{"business":{"name":"Phooey Test Business"}}'`,
  );
  merchant.raw
    .prepare(
      "INSERT INTO api_keys(id,business_id,name,prefix,token_hash,scope) VALUES('billing','default','Billing','test',?,'write')",
    )
    .run(await hash(key));
  const send = async (req: Request) =>
    invoicer.fetch(req, {
      DB: merchant as unknown as D1Database,
      ADMIN_KEY: env.INVOICER_KEY,
      KEY_NAMESPACE: "one",
      ASSETS: {
        fetch: async (req: Request) =>
          new Response(
            readFileSync("apps/invoicer/public" + new URL(req.url).pathname),
          ),
      } as unknown as Fetcher,
    });
  service.mockImplementation(send);
  const stripe = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.origin !== "https://api.stripe.com")
      throw Error("Unexpected external destination");
    if (url.pathname === "/v1/subscriptions/sub_annual")
      return Response.json({
        id: invoice.subscription,
        customer: invoice.customer,
        items: { data: [{ price, quantity: 1 }] },
        status: "active",
        current_period_end: now() + 86400,
        latest_invoice: invoice,
      });
    if (
      url.pathname === "/v1/invoices/in_dec" &&
      url.searchParams.get("expand[]") === "charge"
    )
      return Response.json(invoice);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", stripe);
  const tasks: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      tasks.push(p);
    },
  } as unknown as ExecutionContext;
  const settle = () => Promise.all(tasks.splice(0));
  const buyer = (await issueSession(env, "buyer", portal)).split(";")[0];
  const owner = (await issueSession(env, "owner", portal)).split(";")[0];
  const get = (path = billingPath, Cookie = buyer) =>
    worker.fetch(new Request(portal + path, { headers: { Cookie } }), env, ctx);
  const webhook = async (
    type = "invoice.paid",
    object: object = invoice,
    secret = env.STRIPE_WEBHOOK_SECRET,
  ) => {
    const body = JSON.stringify({ type, data: { object } });
    const time = now();
    const mac = createHmac("sha256", secret)
      .update(time + "." + body)
      .digest("hex");
    const res = await worker.fetch(
      new Request(app + "/cloud/webhook", {
        method: "POST",
        body,
        headers: { "Stripe-Signature": "t=" + time + ",v1=" + mac },
      }),
      env,
      ctx,
    );
    await settle();
    return res;
  };
  const payment = () => db.raw.prepare("SELECT * FROM billing_payments").get();
  const retry = async () => {
    db.raw.exec("UPDATE billing_payments SET retry_after=0");
    await worker.scheduled({ cron: billingCron } as ScheduledController, env);
  };
  return {
    env,
    db,
    service,
    merchant,
    owner,
    get,
    webhook,
    stripe,
    payment,
    retry,
    send,
  };
}

it("issues one paid invoice for the buyer, with both PDFs protected by the Account session", async () => {
  const { webhook, db, merchant, get, owner, payment, service } =
    await fixture();
  expect(signInDestination(billingPath)).toBe(billingPath);
  expect((await get(billingPath, "")).headers.get("location")).toContain(
    encodeURIComponent(billingPath),
  );
  expect((await webhook("invoice.paid", invoice, "incorrect")).status).toBe(
    400,
  );
  expect(payment()).toBeUndefined();
  expect((await webhook()).status).toBe(200);
  // A newer webhook version uses parent.subscription_details. The server still
  // retrieves both provider objects with the integration's pinned API version.
  await webhook("invoice.paid", {
    ...invoice,
    subscription: undefined,
    parent: { subscription_details: { subscription: invoice.subscription } },
  });
  expect(payment()).toMatchObject({
    number: "2026-12-01",
    amount: 2014,
    reference: "ch_123",
    request: null,
    customer: "buyer",
  });
  expect(service).toHaveBeenCalledTimes(1);
  expect(
    merchant.raw.prepare("SELECT count(*) AS n FROM invoices").get()?.n,
  ).toBe(1);
  const saved = merchant.raw
    .prepare("SELECT document,amount_paid FROM invoices")
    .get()!;
  expect(saved.amount_paid).toBe(2014);
  expect(JSON.parse(String(saved.document))).toMatchObject({
    business: { name: "Phooey Test Business" },
    billTo: {
      name: "Taylor Sample",
      email: "billing@example.test",
      address: "123 Example Street\nSuite 4\nPortland, ME 04101\nUS",
    },
    branding: {
      logoData:
        "data:image/png;base64," +
        readFileSync(
          "apps/finance/public/business/assets/phooey-billing.png",
          "base64",
        ),
    },
    items: [{ quantity: "1", rate: "19.00" }],
    tax: { type: "fixed", value: "1.14" },
    customFields: [
      { label: "Payment method", value: "Visa •••• 4242" },
      { label: "Stripe transaction", value: "ch_123" },
    ],
  });
  expect(saved.document).not.toContain("never copy");
  // Payment records are accessible even after the subscription lapses.
  db.raw.exec("UPDATE customers SET paid_until=0 WHERE id='buyer'");
  const history = await get();
  expect(history.headers.get("Cache-Control")).toBe("no-store");
  const html = await history.text();
  expect(html).toContain("$20.14");
  expect(html).toContain("Visa •••• 4242");
  expect(html).toContain("#2026-12-01");
  expect(html).not.toContain(key);
  expect(html).not.toContain("123 Example Street");
  expect(html).not.toContain(String(payment()!.invoice_id));
  expect(await (await get(billingPath, owner)).text()).not.toContain(
    "#2026-12-01",
  );
  for (const kind of ["Invoice", "Receipt"]) {
    const path =
      billingPath + "/" + payment()!.id + "/" + kind.toLowerCase() + ".pdf";
    expect(html).toContain(path);
    expect((await get(path, owner)).status).toBe(404);
    expect((await get(path, "")).status).toBe(303);
    const pdf = await get(path);
    expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
    expect(pdf.headers.get("Content-Disposition")).toBe(
      'attachment; filename="' + kind + ' #2026-12-01.pdf"',
    );
    expect(pdf.headers.get("Cache-Control")).toContain("no-store");
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe("%PDF-");
  }
  expect(service).toHaveBeenCalledTimes(3);
  for (const [req] of service.mock.calls) {
    expect(req.headers.get("Authorization")).toBe("Bearer " + key);
    expect(req.headers.has("Cookie")).toBe(false);
  }
  expect(
    (await get(billingPath + "/../billing/" + payment()!.id + "/void")).status,
  ).toBe(404);
  db.raw.exec("INSERT INTO suite_closures(customer) VALUES('buyer')");
  expect(payment()).toBeUndefined();
  expect(
    merchant.raw.prepare("SELECT count(*) AS n FROM invoices").get()?.n,
  ).toBe(1);
});

it("persists payment history while unconfigured and replays a lost Invoicer response without renumbering", async () => {
  const { env, db, merchant, get, webhook, payment, service, retry, send } =
    await fixture();
  delete env.BILLING_INVOICER_KEY;
  expect((await webhook()).status).toBe(200);
  expect(service).not.toHaveBeenCalled();
  expect(await (await get()).text()).toContain(
    "Documents temporarily unavailable",
  );
  expect(payment()!.request).toContain("ch_123");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  service.mockImplementationOnce(async (req) => {
    await send(req);
    throw Error("response lost");
  });
  env.BILLING_INVOICER_KEY = key;
  await retry();
  expect(payment()!.number).toBeNull();
  expect(log.mock.calls.flat().join()).toContain("billing_documents_failed");
  expect(log.mock.calls.flat().join()).not.toContain(key);
  expect(
    db.raw.prepare("SELECT paid_until FROM customers WHERE id='buyer'").get()!
      .paid_until,
  ).toBeGreaterThan(now());
  db.raw.exec(
    "UPDATE customers SET email='changed@example.test' WHERE id='buyer'",
  );
  await Promise.all([retry(), runBillingPayments(env)]);
  expect(payment()).toMatchObject({ number: "2026-12-01", request: null });
  expect(
    merchant.raw.prepare("SELECT count(*) AS n FROM invoices").get()?.n,
  ).toBe(1);
  merchant.raw.exec("UPDATE api_keys SET revoked_at='today'");
  const unavailable = await get(
    billingPath + "/" + payment()!.id + "/receipt.pdf",
  );
  expect(unavailable.status).toBe(503);
  expect(await unavailable.text()).not.toContain(key);
});

it("handles cumulative refund events without exposing a paid receipt after a refund", async () => {
  const { get, webhook, payment } = await fixture();
  await webhook();
  await webhook("charge.refunded", { id: charge.id, amount_refunded: 2014 });
  await webhook("charge.refunded", { id: charge.id, amount_refunded: 1000 });
  expect(await (await get()).text()).toContain("Refunded");
  expect(
    (await get(billingPath + "/" + payment()!.id + "/receipt.pdf")).status,
  ).toBe(404);
});

it("only bills the gift buyer, including when the recipient has already redeemed it", async () => {
  const { db, webhook, stripe, get, owner, payment } = await fixture();
  db.raw.exec(
    "INSERT INTO suite_gifts(id,buyer,checkout) VALUES('gift','buyer','cs_gift')",
  );
  const session = {
    id: "cs_gift",
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    currency: "usd",
    amount_subtotal: 1900,
    amount_total: 2014,
    total_details: { amount_tax: 114 },
    metadata: { suite_gift: "gift" },
    payment_intent: "pi_gift",
  };
  stripe.mockImplementation(async (input) => {
    const expand = new URL(input).searchParams.get("expand[]");
    if (!expand) return Response.json(session);
    db.raw.exec(
      "UPDATE suite_gifts SET recipient='owner',state='claimed' WHERE id='gift' AND state='paid'",
    );
    return Response.json({
      ...session,
      payment_intent: {
        id: "pi_gift",
        status: "succeeded",
        currency: "usd",
        amount_received: 2014,
        latest_charge: {
          ...charge,
          invoice: null,
          customer: null,
          payment_intent: "pi_gift",
        },
      },
    });
  });
  await webhook("checkout.session.completed", session);
  expect(payment()).toMatchObject({ customer: "buyer", number: "2026-12-01" });
  expect(await (await get()).text()).toContain("One-year gift");
  expect(await (await get(billingPath, owner)).text()).not.toContain(
    "One-year gift",
  );
});

it("leaves zero-dollar trials and App Store purchases with no merchant documents", async () => {
  const { db, get, webhook, stripe, service, payment } = await fixture();
  const trial = { ...invoice, amount_paid: 0, charge: null };
  stripe.mockImplementation(async () =>
    Response.json({
      id: invoice.subscription,
      customer: invoice.customer,
      items: { data: [{ price, quantity: 1 }] },
      status: "trialing",
      trial_end: now() + 86400,
      latest_invoice: trial,
    }),
  );
  await webhook("invoice.paid", trial);
  db.raw
    .exec(`INSERT INTO apple_customers(customer,token) VALUES('buyer','storekit');
    INSERT INTO apple_terms VALUES('purchase','Production','buyer','budget',unixepoch()+5000,1,unixepoch(),unixepoch())`);
  expect(await (await get()).text()).toContain(
    "https://reportaproblem.apple.com/",
  );
  expect(service).not.toHaveBeenCalled();
  expect(payment()).toBeUndefined();
});

it("does not queue unrelated Stripe subscriptions for endless retries", async () => {
  const { get, webhook, stripe, payment, retry } = await fixture();
  const unrelated = { ...invoice, subscription: "sub_elsewhere", id: "in_elsewhere" };
  stripe.mockImplementation(async () => Response.json({
    id: unrelated.subscription,
    customer: unrelated.customer,
    items: { data: [{ price: { ...price, id: "price_other" }, quantity: 1 }] },
    status: "active",
    latest_invoice: unrelated,
  }));
  expect((await webhook("invoice.paid", unrelated)).status).toBe(200);
  await retry();
  expect(payment()).toBeUndefined();
  expect(await (await get()).text()).toContain("No payments yet");
});

it("preserves the Stripe billing name when it contains non-ASCII punctuation", async () => {
  const { stripe, webhook, merchant } = await fixture();
  const original = stripe.getMockImplementation()!;
  stripe.mockImplementation(async (input) =>
    input.includes("/invoices/")
      ? Response.json({ ...invoice, customer_name: "Renée O’Neill" })
      : original(input),
  );
  expect((await webhook()).status).toBe(200);
  const saved = merchant.raw.prepare("SELECT document FROM invoices").get()!;
  expect(JSON.parse(String(saved.document)).billTo).toMatchObject({
    name: "Renée O’Neill", email: invoice.customer_email,
  });
});

it("retains unverified events for retry without exposing mismatched customer details", async () => {
  const { get, webhook, stripe, service, payment, retry } = await fixture();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const original = stripe.getMockImplementation()!;
  stripe.mockImplementation(async (input) =>
    input.includes("/invoices/")
      ? Response.json({
          ...invoice,
          charge: { ...charge, customer: "cus_other" },
        })
      : original(input),
  );
  await webhook();
  expect(service).not.toHaveBeenCalled();
  expect(payment()).toMatchObject({
    paid_at: null,
    reference: null,
    request: null,
  });
  const html = await (await get()).text();
  expect(html).toContain("history is updating");
  expect(html).not.toContain("4242");
  stripe.mockImplementation(original);
  await retry();
  expect(payment()).toMatchObject({
    number: "2026-12-01",
    reference: "ch_123",
  });
});

it("discards a stale lookup when a refund arrives during charge verification", async () => {
  const { get, db, webhook, stripe, service, payment, retry } = await fixture();
  db.raw.exec(
    "INSERT INTO billing_payments(customer,source) VALUES('buyer','in_dec')",
  );
  const refunded = { ...charge, amount_refunded: charge.amount };
  stripe.mockImplementationOnce(async () => {
    await webhook("charge.refunded", refunded);
    return Response.json(invoice);
  });
  await retry();
  expect(payment()!.reference).toBeNull();
  stripe.mockImplementationOnce(async () =>
    Response.json({ ...invoice, charge: refunded }),
  );
  await retry();
  expect(service).not.toHaveBeenCalled();
  expect(await (await get()).text()).toContain("Refunded");
});

it("processes a late renewal separately from the current invoice and allocates by UTC payment month", async () => {
  const { db, webhook, stripe, retry } = await fixture();
  const late = {
    ...invoice,
    id: "in_nov",
    charge: { ...charge, id: "ch_nov", invoice: "in_nov" },
    status_transitions: { paid_at: Date.parse("2026-11-30T23:59:59Z") / 1000 },
  };
  const original = stripe.getMockImplementation()!;
  stripe.mockImplementation(async (input) =>
    input.includes("/invoices/in_nov") ? Response.json(late) : original(input),
  );
  await webhook("invoice.paid", late);
  await retry();
  expect(
    db.raw
      .prepare("SELECT reference,number FROM billing_payments ORDER BY paid_at")
      .all(),
  ).toEqual([
    { reference: "ch_nov", number: "2026-11-01" },
    { reference: "ch_123", number: "2026-12-01" },
  ]);
});
