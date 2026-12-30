import { expect, it } from "vitest";
import { accountTabs, billingPage } from "../apps/account/src/billing-page";
import type { BillingPayment } from "../apps/account/src/billing-history";

const customer = { stripe_customer: "cus_private" };
const payment: BillingPayment = {
  id: "a".repeat(32),
  paid_at: Date.UTC(2026, 11, 1, 0, 1) / 1000,
  description: "Finance with Invoicer",
  amount: 1575,
  method: "Visa •••• 1234",
  number: "2026-12-01",
  documents: "ready",
};

it("links to Billing from Account and pairs both downloads with the same payment", async () => {
  expect(accountTabs("profile")).toContain(
    'href="/cloud/account/billing">Billing',
  );
  const res = billingPage(customer, [payment], 1, false, false);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const html = await res.text();
  expect(html).toContain('href="/cloud/account/billing" aria-current="page"');
  expect(html).toContain('method="post" action="/cloud/billing"');
  expect(html).not.toContain(customer.stripe_customer);
  expect(html).toContain("Dec 1, 2026");
  expect(html).toContain("$15.75 USD");
  expect(html).toContain("Visa •••• 1234");
  for (const type of ["invoice", "receipt"]) {
    expect(html).toContain(
      `href="/cloud/account/billing/${payment.id}/${type}.pdf" download`,
    );
    expect(html).toContain(`Download ${type} #2026-12-01 (PDF)`);
  }
});

it("escapes payment details and distinguishes missing documents from refunded payments", async () => {
  const pending = { ...payment, documents: "pending" as const, number: null };
  const html = await billingPage(
    customer,
    [
      { ...pending, method: "<script>", description: "Finance & <Invoicer>" },
      { ...pending, refunded: 500 },
      { ...pending, refunded: payment.amount },
    ],
    2,
    true,
    false,
  ).text();
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("Finance &amp; &lt;Invoicer&gt;");
  expect(html.match(/Preparing invoice and receipt/g)).toHaveLength(1);
  expect(html).toContain("Partially refunded ($5.00)");
  expect(html).toContain(">Refunded<");
  expect(html).not.toContain(".pdf");
  expect(html).toContain('href="/cloud/account/billing?page=1" rel="prev"');
  expect(html).toContain('href="/cloud/account/billing?page=3" rel="next"');
});

it("separates an empty history from a sync in progress", async () => {
  const empty = await billingPage(
    { stripe_customer: null },
    [],
    1,
    false,
    false,
  ).text();
  expect(empty).toContain("No payments yet");
  expect(empty).not.toContain("Manage billing");
  const syncing = await billingPage(customer, [], 1, false, false, true).text();
  expect(syncing).toContain("Your payment history is updating");
  expect(syncing).not.toContain("No payments yet");
});

it("shows Apple purchase history alongside earlier web payments without offering duplicate billing", async () => {
  const apple = {
    ...customer,
    apple_until: Math.floor(Date.now() / 1000) + 3600,
  };
  const html = await billingPage(apple, [payment], 1, false, true).text();
  expect(html).toContain("https://reportaproblem.apple.com/");
  expect(html).toContain("https://apps.apple.com/account/subscriptions");
  expect(html).toContain("/receipt.pdf");
  expect(html).not.toContain('action="/cloud/billing"');
  const past = await billingPage(customer, [], 1, false, true).text();
  expect(past).toContain("Apple issues your receipts");
  expect(past).not.toContain("No payments yet");
  expect(past).toContain("Manage billing");
});
