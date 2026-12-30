import { z } from "zod";
import { planForPrice } from "./billing";
import type { HostedEnv } from "./control";
import { annualPrices, type Plan } from "./pricing";

export type StripePayment = {
  reference: string;
  paid_at: number;
  method: string;
  description: string;
  amount: number;
  tax: number;
  name: string;
  email: string;
  address: string;
  refunded: number;
};

const cents = z.int().nonnegative();
const timestamp = z.int().positive().max(253402300799);
const text = z.string().trim().nullish();
const addressPart = text.transform((part) => part?.replace(/\s+/gu, " ") || "");
const address = z
  .object({
    line1: addressPart,
    line2: addressPart,
    city: addressPart,
    state: addressPart,
    postal_code: addressPart,
    country: addressPart,
  })
  .nullish();
const contact = z.object({ name: text, email: text, address }).nullish();

// Checkout can collect just a postal code and country. Compare complete
// snapshots so a cardholder's street never gets paired with another city.
type Address = z.infer<typeof address>;
function billingAddress(customer: Address, card: Address) {
  // Don't displace a coherent international address just because it
  // doesn't have a state or a postal code.
  const coverage = (a: Address) =>
    a ? [a.line1, a.city, a.postal_code, a.country].filter(Boolean).length : 0;
  const coherent = customer?.line1 && customer.city && customer.country;
  // Prefer a complete copy of the same address, even when the invoice has
  // enough fields to look coherent but omits an apartment, state or ZIP.
  const fields = ["line1", "line2", "city", "state", "postal_code", "country"] as const;
  const fullerCopy = customer && card &&
    fields.every((field) => !customer[field] || customer[field] === card[field]) &&
    fields.some((field) => !customer[field] && card[field]);
  const selected = fullerCopy || (!coherent && coverage(card) > coverage(customer)) ? card : customer;
  if (!selected) return "";
  const { line1, line2, city, state, postal_code, country } = selected;
  const locality = [city, state].filter(Boolean).join(", ");
  return [line1, line2, [locality, postal_code].filter(Boolean).join(" "), country]
    .filter(Boolean)
    .join("\n");
}

const methodType = z.string().regex(/^[a-z][a-z_0-9]{0,31}$/);
const charge = z.object({
  id: z.string().regex(/^ch_[a-zA-Z0-9_]+$/),
  customer: z.string().nullish(),
  invoice: z.string().nullish(),
  payment_intent: z.string().nullish(),
  status: z.literal("succeeded"),
  paid: z.literal(true),
  captured: z.literal(true),
  currency: z.literal("usd"),
  amount: cents.positive(),
  amount_captured: cents.positive(),
  amount_refunded: cents,
  created: timestamp,
  billing_details: contact,
  payment_method_details: z.object({
    type: methodType,
    card: z
      .object({
        brand: methodType,
        last4: z.string().regex(/^\d{4}$/),
        wallet: z.object({ type: methodType }).nullish(),
      })
      .nullish(),
  }),
});

const label = (s: string) => s.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());

function payment(
  c: z.infer<typeof charge>,
  amount: number,
  tax: number,
  description: string,
  paid_at: number,
  customer: z.infer<typeof contact>,
): StripePayment | null {
  if (
    c.amount !== amount ||
    c.amount_captured !== amount ||
    c.amount_refunded > amount ||
    !Number.isSafeInteger(tax) ||
    tax < 0 ||
    tax >= amount
  )
    return null;

  const { type, card } = c.payment_method_details;
  let method = label(type);
  if (type === "card") {
    if (!card) return null;
    method =
      (card.wallet ? label(card.wallet.type) + " · " : "") + label(card.brand) + " •••• " + card.last4;
  }
  return {
    reference: c.id,
    paid_at,
    method,
    description,
    amount,
    tax,
    name: customer?.name || c.billing_details?.name || "",
    email: customer?.email || c.billing_details?.email || "",
    address: billingAddress(customer?.address, c.billing_details?.address),
    refunded: c.amount_refunded,
  };
}

// Stripe API 2024-06-20, fetched with expand[]=charge. Only the amount
// actually collected is a payment, including for mid-term plan changes.
const invoiceSchema = z.object({
  id: z.string().startsWith("in_"),
  subscription: z.string().startsWith("sub_"),
  customer: z.string().min(1),
  customer_name: text,
  customer_email: text,
  customer_address: address,
  currency: z.literal("usd"),
  status: z.literal("paid"),
  paid: z.literal(true).optional(),
  paid_out_of_band: z.literal(false).optional(),
  status_transitions: z.object({ paid_at: timestamp }),
  amount_paid: cents.positive(),
  tax: cents.nullish(),
  total_tax_amounts: z.array(z.object({ amount: z.int() })).optional(),
  payment_intent: z.string().nullish(),
  charge,
  lines: z.object({
    has_more: z.literal(false).optional(),
    data: z.array(
      z.object({
        price: z.object({ id: z.string() }),
        amount: z.int(),
        subscription: z.string().nullish(),
        proration: z.boolean().optional(),
      }),
    ),
  }),
});

const plans = {
  budget: "Budget",
  finance: "Finance with Invoicer",
  bundle: "Finance, Invoicer and Budget",
};

export function subscriptionPayment(
  env: HostedEnv,
  invoice: unknown,
  stripeCustomer: string,
): StripePayment | null {
  const result = invoiceSchema.safeParse(invoice);
  if (!result.success) return null;
  const i = result.data;
  if (
    i.customer !== stripeCustomer ||
    i.charge.customer !== stripeCustomer ||
    (i.charge.invoice && i.charge.invoice !== i.id) ||
    (i.payment_intent && i.charge.payment_intent !== i.payment_intent)
  )
    return null;

  // An upgrade credits the unused old plan and bills the new one.
  let plan: Plan | undefined;
  for (const line of i.lines.data) {
    const known = planForPrice(env, line.price.id);
    if (!known || (line.subscription && line.subscription !== i.subscription)) return null;
    if (line.amount <= 0) continue;
    if (plan && plan !== known) return null;
    plan = known;
  }
  if (!plan) return null;
  const term = i.lines.data.some((line) => line.proration)
    ? "Prorated adjustment"
    : "Annual subscription";
  const tax = i.tax ?? i.total_tax_amounts?.reduce((sum, t) => sum + t.amount, 0) ?? 0;
  return payment(
    i.charge,
    i.amount_paid,
    tax,
    `phooey! ${plans[plan]} · ${term}`,
    i.status_transitions.paid_at,
    { name: i.customer_name, email: i.customer_email, address: i.customer_address },
  );
}

const giftSchema = z.object({
  mode: z.literal("payment"),
  status: z.literal("complete"),
  payment_status: z.literal("paid"),
  currency: z.literal("usd"),
  metadata: z.object({ suite_gift: z.string().min(1) }),
  amount_subtotal: z.literal(annualPrices.bundle * 100),
  amount_total: cents.positive(),
  total_details: z.object({ amount_tax: cents }),
  customer_details: contact,
  payment_intent: z.object({
    id: z.string().startsWith("pi_"),
    status: z.literal("succeeded"),
    currency: z.literal("usd"),
    amount_received: cents.positive(),
    latest_charge: charge,
  }),
});

// A one-time gift has no subscription customer. Its recorded PaymentIntent
// binds the expanded Checkout session and charge to the buyer.
export function giftPayment(session: unknown, paymentIntent: string): StripePayment | null {
  const result = giftSchema.safeParse(session);
  if (!result.success) return null;
  const s = result.data;
  const { id, amount_received, latest_charge } = s.payment_intent;
  const tax = s.total_details.amount_tax;
  if (
    id !== paymentIntent ||
    latest_charge.payment_intent !== id ||
    amount_received !== s.amount_total ||
    s.amount_subtotal + tax !== s.amount_total
  )
    return null;
  return payment(
    latest_charge,
    amount_received,
    tax,
    "phooey! suite · One-year gift",
    latest_charge.created,
    s.customer_details,
  );
}
