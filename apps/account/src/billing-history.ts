import { rateLimit } from "../../finance/src/server/auth";
import { assert } from "../../finance/src/server/util";
import { billingPage, billingPath } from "./billing-page";
import type { Customer, HostedEnv } from "./control";
import { invoiceDomain } from "./invoicer-domain";

export type BillingPayment = {
  id: string;
  paid_at: number;
  amount: number;
  refunded?: number;
  description: string;
  method: string | null;
  number: string | null;
  documents: "ready" | "pending" | "unavailable";
};

export { billingPath };
const pageSize = 20;
const unavailable =
  "Your billing document is temporarily unavailable. Please try again later.";

// Use the same namespace routing, business scope and revocation checks as
// an external Invoicer client. Never forward the browser's headers or URL.
export async function billingInvoicer(
  env: HostedEnv,
  operation:
    | { body: string; reference: string }
    | { invoice: string; kind: "pdf" | "receipt" },
) {
  const key = env.BILLING_INVOICER_KEY;
  assert(key && env.INVOICER_ORIGIN, 503, unavailable);
  const headers = new Headers({ Authorization: "Bearer " + key });
  const url = new URL("/api/v1/invoices", env.INVOICER_ORIGIN);
  let body: string | undefined;
  if ("body" in operation) {
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", "phooey-stripe-" + operation.reference);
    body = operation.body;
  } else {
    url.pathname +=
      "/" + encodeURIComponent(operation.invoice) + "/" + operation.kind;
  }
  const response = await invoiceDomain(
    new Request(url, {
      method: body ? "POST" : "GET",
      headers,
      body,
      redirect: "manual",
    }),
    env,
  ).catch(() => null);
  assert(response?.ok, 503, unavailable);
  return response;
}

export async function billingHistory(
  req: Request,
  env: HostedEnv,
  c: Customer,
) {
  assert(req.method === "GET" || req.method === "HEAD", 405, "Use GET.");
  const url = new URL(req.url);
  if (url.pathname === billingPath) {
    const page = url.searchParams.get("page") ?? "1";
    assert(/^[1-9]\d{0,5}$/.test(page), 400, "Choose a valid page.");
    const [history, pending] = await Promise.all([
      env.CONTROL.prepare(
        `SELECT id,paid_at,description,amount,refunded,method,number,attempts FROM billing_payments
         WHERE customer=? AND paid_at IS NOT NULL ORDER BY paid_at DESC,id DESC LIMIT ? OFFSET ?`,
      )
        .bind(c.id, pageSize + 1, (Number(page) - 1) * pageSize)
        .all<Omit<BillingPayment, "documents"> & { attempts: number }>(),
      env.CONTROL.prepare(
        "SELECT 1 FROM billing_payments WHERE customer=? AND paid_at IS NULL LIMIT 1",
      )
        .bind(c.id)
        .first(),
    ]);
    const payments = history.results
      .slice(0, pageSize)
      .map(({ attempts, ...row }): BillingPayment => ({
        ...row,
        documents:
          !env.BILLING_INVOICER_KEY || !env.INVOICER_ORIGIN
            ? "unavailable"
            : row.number
              ? "ready"
              : attempts >= 3
                ? "unavailable"
                : "pending",
      }));
    return billingPage(
      c,
      payments,
      Number(page),
      history.results.length > pageSize,
      !!c.apple_plan,
      !!pending,
    );
  }

  const match =
    /^\/cloud\/account\/billing\/([0-9a-f]{32})\/(invoice|receipt)\.pdf$/.exec(
      url.pathname,
    );
  assert(match, 404, "Billing document not found.");
  const payment = await env.CONTROL.prepare(
    `SELECT invoice_id,number FROM billing_payments
     WHERE customer=? AND id=? AND invoice_id IS NOT NULL AND refunded=0`,
  )
    .bind(c.id, match[1])
    .first<{ invoice_id: string; number: string }>();
  assert(payment, 404, "Billing document not found.");
  await rateLimit(env.CONTROL, "billing-pdf:" + c.id, 60, 300);
  const receipt = match[2] === "receipt";
  const pdf = await billingInvoicer(env, {
    invoice: payment.invoice_id,
    kind: receipt ? "receipt" : "pdf",
  });
  assert(
    pdf.headers.get("Content-Type")?.split(";")[0] === "application/pdf",
    503,
    unavailable,
  );
  const name =
    (receipt ? "Receipt" : "Invoice") + " #" + payment.number + ".pdf";
  return new Response(req.method === "HEAD" ? null : pdf.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="' + name + '"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
