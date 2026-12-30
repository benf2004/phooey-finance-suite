import { now } from "../../finance/src/server/util";
import type { BillingPayment } from "./billing-history";
import type { Customer } from "./control";
import { escape, form, page } from "./html";

export const billingPath = "/cloud/account/billing";

export function accountTabs(active: "profile" | "billing") {
  return `<nav class="account-tabs" aria-label="Account settings">
    <a href="/cloud/account"${active === "profile" ? ' aria-current="page"' : ""}>Profile</a>
    <a href="${billingPath}"${active === "billing" ? ' aria-current="page"' : ""}>Billing</a>
  </nav>`;
}

const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function documents(payment: BillingPayment) {
  if (payment.refunded) return "";
  if (payment.documents === "unavailable")
    return "Documents temporarily unavailable";
  if (payment.documents !== "ready" || !payment.number)
    return "Preparing invoice and receipt";
  const base = billingPath + "/" + encodeURIComponent(payment.id);
  const number = "#" + escape(payment.number);
  return `<span>${number}</span>
    <a href="${base}/invoice.pdf" download aria-label="Download invoice ${number} (PDF)">Invoice</a>
    <a href="${base}/receipt.pdf" download aria-label="Download receipt ${number} (PDF)">Receipt</a>`;
}

function paymentRow(payment: BillingPayment) {
  const paid = new Date(payment.paid_at * 1000);
  const status = !payment.refunded
    ? "Paid"
    : payment.refunded >= payment.amount
      ? "Refunded"
      : `Partially refunded (${dollars.format(payment.refunded / 100)})`;
  return `<li class="setting-row payment-row">
    <div>
      <h3>${escape(payment.description)}</h3>
      <div class="setting-value"><time datetime="${paid.toISOString()}">${date.format(paid)}</time>${payment.method ? `<span>${escape(payment.method)}</span>` : ""}</div>
    </div>
    <div class="payment-amount">
      <strong>${dollars.format(payment.amount / 100)} USD</strong>
      <div class="setting-value">${status}</div>
    </div>
    <div class="payment-documents setting-value">${documents(payment)}</div>
  </li>`;
}

function historyPages(current: number, hasNext: boolean) {
  if (current === 1 && !hasNext) return "";
  return `<nav class="payment-pages" aria-label="Payment history">
    ${current > 1 ? `<a href="${billingPath}?page=${current - 1}" rel="prev">Newer</a>` : ""}
    <span>Page ${current}</span>
    ${hasNext ? `<a href="${billingPath}?page=${current + 1}" rel="next">Older</a>` : ""}
  </nav>`;
}

export function billingPage(
  c: Pick<Customer, "stripe_customer" | "apple_until">,
  payments: BillingPayment[],
  pageNumber: number,
  hasNext: boolean,
  appleHistory: boolean,
  syncing = false,
): Response {
  const appleActive = (c.apple_until ?? 0) > now();
  const apple = appleHistory || appleActive;
  const empty =
    !payments.length && !syncing && (!apple || pageNumber > 1)
      ? `<p class="settings-panel">${
          pageNumber > 1
            ? "No more payments on this page."
            : "No payments yet. Your invoices and receipts will appear here after your first payment through Phooey."
        }</p>`
      : "";
  return page(
    "Billing",
    `${accountTabs("billing")}
    <section class="payment-history" aria-labelledby="history-title">
      <div class="payment-heading">
        <h2 id="history-title">Payment history</h2>
        ${c.stripe_customer && !appleActive ? form("/cloud/billing", "Manage billing") : ""}
      </div>
      ${syncing ? `<p role="status">Your payment history is updating. <a href="${billingPath}?page=${pageNumber}">Refresh</a> to check for more payments.</p>` : ""}
      ${payments.length ? `<ul class="settings-panel">${payments.map(paymentRow).join("")}</ul>` : empty}
      ${historyPages(pageNumber, hasNext)}
      ${
        apple
          ? `<div class="settings-panel setting-row apple-billing">
        <div>
          <h3>App Store purchases</h3>
          <div class="setting-value">Apple issues your receipts. <a href="https://reportaproblem.apple.com/">View Apple purchase history</a></div>
        </div>
        <a class="button button-secondary" href="https://apps.apple.com/account/subscriptions">Manage Apple subscriptions</a>
      </div>`
          : ""
      }
    </section>`,
    200,
    "settings",
  );
}
