import { Buffer } from "node:buffer";
import { z } from "zod";
import { assert } from "../../finance/src/server/util";
import { billingInvoicer } from "./billing-history";
import type { HostedEnv } from "./control";
import { operationalAlert } from "./operations";
import { stripe } from "./stripe-call";
import {
  giftPayment,
  subscriptionPayment,
  type StripePayment,
} from "./stripe-payment";

export const billingCron = "4-59/5 * * * *";

type Pending = {
  id: string;
  source: string;
  customer: string;
  attempts: number;
  paid_at: number | null;
};

const dollars = (cents: number) => (cents / 100).toFixed(2);

// The PNG is a 600px export of the Account wordmark (phooey.svg).
// Snapshot it with the payment so future branding edits cannot change a retry.
async function invoiceBody(
  env: HostedEnv,
  payment: StripePayment,
  fallbackEmail: string,
) {
  const logo = await env.ASSETS.fetch(
    new Request(
      new URL("/business/assets/phooey-billing.png", env.PORTAL_ORIGIN),
    ),
  );
  assert(
    logo.ok && logo.headers.get("content-type")?.startsWith("image/png"),
    503,
    "Billing logo unavailable.",
  );
  const logoData =
    "data:image/png;base64," +
    Buffer.from(await logo.arrayBuffer()).toString("base64");
  const email =
    z.email().safeParse(payment.email).data ??
    z.email().safeParse(fallbackEmail).data ??
    "";
  // The PDF renderer supports Latin text. Don't issue an unrenderable
  // document when the billing name uses characters outside its fonts.
  const name = payment.name.normalize("NFC");
  const printableName = /^[ -~\u00a1-\u00ff]{1,200}$/.test(name);
  const billTo = {
    name: printableName ? name : email.slice(0, 200) || "Phooey customer",
    email: printableName || email.length > 200 ? email : "",
    address: payment.address.normalize("NFC"),
  };
  return JSON.stringify({
    status: "issued",
    numbering: "monthly",
    date: new Date(payment.paid_at * 1000).toISOString().slice(0, 10),
    currency: "USD",
    billTo,
    branding: { logoData, logoAssetId: null, labels: { title: "Invoice" } },
    items: [
      {
        description: payment.description,
        quantity: "1",
        rate: dollars(payment.amount - payment.tax),
      },
    ],
    tax: { type: "fixed", value: dollars(payment.tax) },
    amountPaid: dollars(payment.amount),
    customFields: [
      { label: "Payment method", value: payment.method },
      { label: "Stripe transaction", value: payment.reference },
    ],
  });
}

// Notifications identify what to look up. Only server-fetched Stripe data
// tied to this account can supply the amount, method and billing contact.
async function verifyPayment(env: HostedEnv, job: Pending) {
  const account = await env.CONTROL.prepare(
    "SELECT stripe_customer,email FROM customers WHERE id=?",
  )
    .bind(job.customer)
    .first<{ stripe_customer: string | null; email: string }>();
  if (!account) return null;
  let payment: StripePayment | null = null;
  const source = encodeURIComponent(job.source);
  if (job.source.startsWith("in_") && account.stripe_customer) {
    const invoice = await stripe(
      env,
      "invoices/" + source + "?expand[]=charge",
    );
    if (invoice.id === job.source)
      payment = subscriptionPayment(env, invoice, account.stripe_customer);
  } else if (job.source.startsWith("cs_")) {
    const gift = await env.CONTROL.prepare(
      "SELECT id,payment FROM suite_gifts WHERE buyer=? AND checkout=? AND state IN ('paid','claimed')",
    )
      .bind(job.customer, job.source)
      .first<{ id: string; payment: string }>();
    if (gift) {
      const session = await stripe(
        env,
        "checkout/sessions/" +
          source +
          "?expand[]=payment_intent.latest_charge",
      );
      if (session.id === job.source && session.metadata?.suite_gift === gift.id)
        payment = giftPayment(session, gift.payment);
    }
  }
  // The charge expansion may not be ready yet. Keep the source for a
  // later attempt, without showing unverified data in payment history.
  assert(payment, 502, "Unable to verify payment.");

  // Freeze the exact request before contacting the merchant. A profile edit
  // or a lost creation response cannot change the idempotent retry.
  const request = payment.refunded
    ? null
    : await invoiceBody(env, payment, account.email);
  await env.CONTROL.prepare(
    `UPDATE billing_payments SET reference=?,paid_at=?,amount=?,refunded=?,method=?,description=?,request=?
     WHERE id=? AND attempts=? AND paid_at IS NULL`,
  )
    .bind(
      payment.reference,
      payment.paid_at,
      payment.amount,
      payment.refunded,
      payment.method,
      payment.description,
      request,
      job.id,
      job.attempts,
    )
    .run();
}

const issuedInvoice = z.object({
  id: z.uuid(),
  number: z.string().regex(/^\d{4}-\d{2}-\d{2,}$/),
  status: z.literal("paid"),
  totals: z.object({ total: z.int(), amountPaid: z.int() }),
  document: z.object({
    currency: z.literal("USD"),
    customFields: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
});

async function issue(env: HostedEnv, job: Pending) {
  if (!job.paid_at) await verifyPayment(env, job);
  if (!env.BILLING_INVOICER_KEY) return;
  // A refund or closure can invalidate the job while other charges in
  // this batch are being processed. Read the payload only at dispatch.
  const request = await env.CONTROL.prepare(
    `SELECT request AS body,reference FROM billing_payments
     WHERE id=? AND attempts=? AND refunded=0 AND request IS NOT NULL AND invoice_id IS NULL`,
  )
    .bind(job.id, job.attempts)
    .first<{ body: string; reference: string }>();
  if (!request) return;
  const response = await billingInvoicer(env, request);
  const invoice = issuedInvoice.parse(await response.json());
  const input = JSON.parse(request.body);
  assert(
    invoice.number.startsWith(input.date.slice(0, 7) + "-") &&
      invoice.totals.total === invoice.totals.amountPaid &&
      dollars(invoice.totals.amountPaid) === input.amountPaid &&
      invoice.document.customFields.some(
        (field) =>
          field.label === "Stripe transaction" &&
          field.value === request.reference,
      ),
    502,
    "Unexpected billing document.",
  );
  await env.CONTROL.prepare(
    `UPDATE billing_payments SET invoice_id=?,number=?,request=NULL
     WHERE id=? AND attempts=? AND refunded=0 AND invoice_id IS NULL`,
  )
    .bind(invoice.id, invoice.number, job.id, job.attempts)
    .run();
}

// Both webhook delivery and the scheduled retry use the same conditional
// lease. Skip verified rows while the seller's key is still being set up.
export async function runBillingPayments(env: HostedEnv, source?: string) {
  const { results } = await env.CONTROL.prepare(
    `UPDATE billing_payments SET attempts=attempts+1,retry_after=unixepoch()+300
     WHERE id IN (
       SELECT id FROM billing_payments WHERE invoice_id IS NULL AND refunded=0
         AND retry_after<=unixepoch() AND (?1 IS NULL OR source=?1)
         AND (paid_at IS NULL OR ?2=1)
       ORDER BY retry_after,rowid LIMIT 10
     ) RETURNING id,source,customer,attempts,paid_at`,
  )
    .bind(source ?? null, env.BILLING_INVOICER_KEY ? 1 : 0)
    .all<Pending>();
  for (const job of results) {
    try {
      await issue(env, job);
    } catch {
      // Invoicer downtime must not affect access or reveal key/customer data.
      // Back off from five minutes up to one hour for persistent failures.
      await env.CONTROL.prepare(
        "UPDATE billing_payments SET retry_after=unixepoch()+? WHERE id=? AND attempts=? AND invoice_id IS NULL",
      )
        .bind(
          Math.min(3600, 300 * 2 ** (job.attempts - 1)),
          job.id,
          job.attempts,
        )
        .run();
      await operationalAlert(env, "billing_documents_failed");
    }
  }
}
