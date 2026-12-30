import { describe, expect, it } from "vitest";
import type { HostedEnv } from "../apps/account/src/control";
import { giftPayment, subscriptionPayment } from "../apps/account/src/stripe-payment";

const env = {
  STRIPE_PRICE: "suite",
  STRIPE_FINANCE_PRICE: "work",
  STRIPE_BUDGET_PRICE: "home",
  STRIPE_PREVIOUS_PRICES: "legacy",
} as HostedEnv;

const charge = {
  id: "ch_card",
  currency: "usd",
  status: "succeeded",
  amount: 2052,
  amount_captured: 2052,
  amount_refunded: 0,
  created: 1700000000,
  captured: true,
  paid: true,
  customer: "cus_buyer",
  invoice: "in_example",
  payment_intent: "pi_one",
  billing_details: { email: "card@example.test", name: "Cardholder" },
  payment_method_details: {
    type: "card",
    card: { brand: "visa", last4: "4242", wallet: { type: "apple_pay" }, fingerprint: "private" },
  },
};
const line = { price: { id: "suite" }, subscription: "sub_one", amount: 1900 };
const invoice = {
  id: "in_example",
  customer: "cus_buyer",
  customer_name: " Buyer ",
  customer_email: "buyer@example.test",
  currency: "usd",
  status: "paid",
  paid: true,
  subscription: "sub_one",
  amount_paid: 2052,
  tax: 152,
  status_transitions: { paid_at: 1700000003 },
  lines: { data: [line] },
  payment_intent: "pi_one",
  charge,
};
const normalize = (patch: object) => subscriptionPayment(env, { ...invoice, ...patch }, "cus_buyer");
const billingAddress = {
  line1: "  10 Rue du Marché  ",
  line2: "  Apt.\r\n 12  ",
  city: "  Montréal ",
  state: "QC",
  postal_code: "H2X 1X1",
  country: "CA",
};
const formatted = "10 Rue du Marché\nApt. 12\nMontréal, QC H2X 1X1\nCA";
const cardAddress = {
  line1: "42 Main St",
  city: "Seattle",
  state: "WA",
  postal_code: "98101",
  country: "US",
};
const withCardAddress = {
  ...charge,
  billing_details: { ...charge.billing_details, address: cardAddress },
};

describe("Stripe subscription payments", () => {
  it("retains only billing snapshot and masked method details, including Apple Pay", () => {
    expect(normalize({})).toEqual({
      reference: "ch_card",
      paid_at: 1700000003,
      description: "phooey! Finance, Invoicer and Budget · Annual subscription",
      method: "Apple Pay · Visa •••• 4242",
      amount: 2052,
      tax: 152,
      refunded: 0,
      name: "Buyer",
      email: "buyer@example.test",
      address: "",
    });
  });

  it("uses the invoice's billing address as a whole, preserving Unicode and omitting blank parts", () => {
    expect(normalize({ customer_address: billingAddress, charge: withCardAddress })?.address).toBe(
      formatted,
    );
    expect(
      normalize({
        customer_address: { line1: "中環", line2: " ", city: "香港", state: null, country: "HK" },
        charge: withCardAddress,
      })?.address,
    ).toBe("中環\n香港\nHK");
  });

  it("falls back to a fuller charge address without mixing snapshots or shipping details", () => {
    for (const customer_address of [null, {}, { postal_code: "H2X 1X1", country: "CA" }]) {
      expect(normalize({ customer_address, charge: withCardAddress })?.address).toBe(
        "42 Main St\nSeattle, WA 98101\nUS",
      );
    }
    expect(normalize({ customer_shipping: { address: billingAddress } })?.address).toBe("");
  });

  it("keeps a matching charge's apartment, state and ZIP without mixing conflicting addresses", () => {
    const address = { ...cardAddress, line2: "Suite 12" };
    const billed = { ...charge, billing_details: { address } };
    const partial = { line1: cardAddress.line1, city: cardAddress.city, country: "US" };
    expect(normalize({ customer_address: partial, charge: billed })?.address).toBe(
      "42 Main St\nSuite 12\nSeattle, WA 98101\nUS",
    );
    expect(normalize({ customer_address: { ...partial, line2: "Apt 6" }, charge: billed })?.address).toBe(
      "42 Main St\nApt 6\nSeattle\nUS",
    );
  });

  it("uses the positive plan and actual charge on a prorated upgrade", () => {
    expect(
      normalize({
        amount_paid: 216,
        tax: null,
        total_tax_amounts: [{ amount: 10 }, { amount: 6 }],
        lines: {
          data: [
            { ...line, amount: 950, proration: true },
            { ...line, amount: -750, price: { id: "work" }, proration: true },
          ],
        },
        charge: { ...charge, amount: 216, amount_captured: 216, amount_refunded: 40 },
      }),
    ).toMatchObject({
      amount: 216,
      tax: 16,
      refunded: 40,
      description: "phooey! Finance, Invoicer and Budget · Prorated adjustment",
    });
  });

  it("recognizes historical prices and missing customer contact fields", () => {
    expect(
      normalize({
        customer_name: null,
        customer_email: null,
        lines: { data: [{ ...line, price: { id: "legacy" } }] },
      }),
    ).toMatchObject({ name: "Cardholder", email: "card@example.test" });
  });

  it("excludes free trials, manual payments, unrelated invoices and incomplete lines", () => {
    for (const patch of [
      { amount_paid: 0 },
      { paid_out_of_band: true },
      { paid: false },
      { currency: "eur" },
      { status: "open" },
      { subscription: null },
      { customer: "cus_other" },
      { status_transitions: { paid_at: null } },
      { lines: { has_more: true, data: [line] } },
      { lines: { data: [{ ...line, subscription: "sub_other" }] } },
      { lines: { data: [line, { ...line, price: { id: "unknown" } }] } },
      { lines: { data: [{ ...line, amount: 0 }] } },
      { charge: "ch_unexpanded" },
    ])
      expect(normalize(patch)).toBeNull();
  });

  it("requires a successful matching captured charge", () => {
    for (const patch of [
      { status: "failed" },
      { paid: false },
      { captured: false },
      { amount: 2051 },
      { amount_captured: 1 },
      { amount_refunded: 2053 },
      { currency: "eur" },
      { customer: "cus_other" },
      { invoice: "in_other" },
      { payment_intent: "pi_other" },
      { id: "not_a_charge" },
      { payment_method_details: { type: "card" } },
    ])
      expect(normalize({ charge: { ...charge, ...patch } })).toBeNull();
  });
});

describe("Stripe gift payments", () => {
  const intent = {
    id: "pi_one",
    status: "succeeded",
    amount_received: 2052,
    currency: "usd",
    latest_charge: { ...charge, customer: null, invoice: null },
  };
  const session = {
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    currency: "usd",
    amount_subtotal: 1900,
    amount_total: 2052,
    total_details: { amount_tax: 152 },
    metadata: { suite_gift: "gift" },
    customer_details: { name: "Buyer" },
    payment_intent: intent,
  };
  it("uses the gift buyer's captured payment and payment date", () => {
    expect(giftPayment(session, "pi_one")).toMatchObject({
      reference: "ch_card",
      amount: 2052,
      tax: 152,
      name: "Buyer",
      paid_at: 1700000000,
      description: "phooey! suite · One-year gift",
    });
  });
  it("prefers the gift buyer's Checkout address over card or shipping addresses", () => {
    const checkout = {
      ...session,
      shipping_details: { address: billingAddress },
      payment_intent: { ...intent, latest_charge: withCardAddress },
    };
    expect(
      giftPayment({ ...checkout, customer_details: { address: billingAddress } }, "pi_one")?.address,
    ).toBe(formatted);
    expect(
      giftPayment({ ...checkout, customer_details: { address: { country: "FR" } } }, "pi_one")?.address,
    ).toBe("42 Main St\nSeattle, WA 98101\nUS");
    expect(giftPayment({ ...session, customer_details: null }, "pi_one")?.address).toBe("");
  });
  it("rejects unpaid, unrelated or inconsistent checkout payments", () => {
    expect(giftPayment(session, "pi_other")).toBeNull();
    for (const patch of [
      { payment_status: "unpaid" },
      { status: "open" },
      { metadata: {} },
      { amount_subtotal: 1000 },
      { total_details: { amount_tax: 0 } },
      { payment_intent: { ...intent, amount_received: 1 } },
      { payment_intent: { ...intent, latest_charge: { ...charge, payment_intent: "pi_other" } } },
    ])
      expect(giftPayment({ ...session, ...patch }, "pi_one")).toBeNull();
  });
});
