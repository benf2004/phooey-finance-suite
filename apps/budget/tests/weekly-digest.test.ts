import { describe, expect, it } from "vitest";
import { initial } from "../src/initial";
import type { Transaction } from "../src/model";
import { weeklyDigest } from "../src/server/weekly-digest";

const monday = "2027-01-04";
const links = {
  budget: "https://budget.example.test/?household=one#budget",
  settings: "https://budget.example.test/?household=one#notifications",
};

function household(currency = "USD") {
  const data = initial("2026-12-01");
  data.settings.currency = currency;
  data.settings.timeZone = "America/Los_Angeles";
  data.accounts.push({
    id: "a",
    name: "Private bank",
    date: "2026-12-01",
    balance: 456789,
    kind: "checking",
    currency,
  });
  data.categories.push(
    { id: "food", name: "Food" },
    { id: "coffee", name: "Coffee", parentId: "food" },
  );
  return data;
}

function post(
  amount: number,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id: "p" + amount,
    accountId: "a",
    date: "2026-12-28",
    type: "expense",
    categoryId: "food",
    payee: "Private payee",
    note: "Private notes",
    amount,
    ...overrides,
  };
}

describe("weekly digest", () => {
  it("uses the completed local Monday–Sunday and compares the preceding seven days across years", () => {
    const data = household();
    data.transactions.push(
      post(-100000, { date: "2026-12-20" }),
      post(-1100, { date: "2026-12-21" }),
      post(-3000, { date: "2026-12-27" }),
      post(9500, { type: "income" }),
      post(-1500, {
        splits: [
          { categoryId: "food", amount: -1000 },
          { categoryId: "coffee", amount: -500 },
        ],
      }),
      post(-1108, { date: "2027-01-03" }),
      post(-200000, { date: monday }),
    );
    const mail = weeklyDigest(data, monday, links);
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain("December 28, 2026");
      expect(body).toContain("January 3, 2027");
      expect(body).toContain("$95.00");
      expect(body).toContain("$26.08");
      expect(body).toContain("+$68.92");
      expect(body).toContain("$14.92 less than the previous week");
      expect(body).toContain(links.settings);
      expect(body).toContain(links.budget);
      expect(body).not.toContain("Private");
    }
    expect(mail.text).toContain("Mon  $15.00");
    expect(mail.text).toContain("Sun  $11.08");
    expect(mail.text).toContain("Food  $21.08");
    expect(mail.text).toContain("Food › Coffee  $5.00");
    expect(mail.html).toContain("Daily spending");
    expect(mail.html).toContain("Spending by category");
  });

  it("keeps full daily amounts accessible and leaves the wrapper to the recipient formatter", () => {
    const data = household();
    data.transactions.push(post(-123456789));
    const { html, text } = weeklyDigest(data, monday, links);
    expect(html).toContain('aria-label="Mon $1,234,567.89"');
    expect(html).toContain(">1.23M</div>");
    expect(text).toContain("Mon  $1,234,567.89");
    expect(html).toMatch(/^<tr>.*<\/tr>$/s);
    expect(html).not.toMatch(/<html|<body|<style|unsubscribe/i);
    for (const body of [html, text]) {
      expect(body).toContain("View this week in Reports");
    }
  });

  it("matches Reports for exclusions, partial transfers and loan principal", () => {
    const data = household();
    data.accounts.push(
      { ...data.accounts[0], id: "other", currency: "CAD" },
      { ...data.accounts[0], id: "hidden", excluded: true },
    );
    data.transactions.push(
      post(-1500, { pending: true }),
      post(-1400, { excluded: true }),
      post(-1200, { accountId: "other" }),
      post(-1300, { accountId: "hidden" }),
      post(-1100, { type: "transfer" }),
      post(-1000, {
        type: "transfer",
        transferOrigin: {
          type: "expense",
          categoryId: "food",
          automatic: false,
          allocated: -400,
        },
      }),
      post(-5000, { id: "loan" }),
    );
    data.assets = [
      {
        id: "car",
        kind: "loan",
        name: "Private car",
        date: "2026-12-01",
        currency: "USD",
        cost: 20000,
        activity: [
          {
            id: "repayment",
            kind: "repayment",
            amount: 5000,
            interest: 101,
            date: "2026-12-28",
            transactionId: "loan",
          },
        ],
      },
    ];
    const { text } = weeklyDigest(data, monday, links);
    expect(text).toContain("Spending  $7.01");
    expect(text).toContain("Net cash flow  -$7.01");
    expect(text).toContain("Food  $7.01");
    expect(text).toContain("No purchases or refunds posted the previous week.");
  });

  it("keeps net refunds distinct and respects household currency precision", () => {
    const data = household("JPY");
    data.transactions.push(
      post(-175),
      post(290, { categoryId: "coffee", date: "2027-01-01" }),
    );
    const { text, html } = weeklyDigest(data, monday, links);
    expect(text).toContain("Net refunds  ¥115");
    expect(text).toContain("Net cash flow  +¥115");
    expect(text).toContain("Fri  -¥290");
    expect(text).toContain("Food › Coffee  -¥290");
    expect(html).toContain("Refunds exceeded purchases by ¥115");
    expect(html).not.toMatch(/NaN|Infinity|width="-/);
  });

  it("limits the number of bars without losing spending or refunds", () => {
    const data = household();
    for (const amount of [-100, -200, -300, -400, -500, -600, 50, 75, 100]) {
      data.categories.push({ id: String(amount), name: "Category " + amount });
      data.transactions.push(post(amount, { categoryId: String(amount) }));
    }
    const { text } = weeklyDigest(data, monday, links);
    expect(text).toContain("Spending  $18.75");
    expect(text).toContain("Other spending  $3.00");
    expect(text).toContain("Other refunds  -$1.25");
  });

  it("leaves charts out of an empty or transfers-only week", () => {
    const data = household();
    data.transactions.push(post(-500, { type: "transfer" }));
    const { text, html } = weeklyDigest(data, monday, links);
    for (const body of [text, html]) {
      expect(body).toContain("No income or spending posted this week.");
      expect(body).not.toMatch(
        /Daily spending|Spending by category|NaN|Infinity/,
      );
      expect(body).toContain("Manage email preferences");
    }
  });

  it("escapes untrusted household and category names, keeps the subject private and uses no external resources", () => {
    const data = household();
    data.settings.name = 'Family\n<script> & "friends"';
    data.categories[0].name = '<img src="x">\nPrivate budget';
    data.transactions.push(post(-300));
    const mail = weeklyDigest(data, monday, links);
    const { subject, html, text } = mail;
    expect(subject).toBe("Your weekly digest from phooey! budget");
    expect(mail.household).toBe('Family <script> & "friends"');
    expect(html).not.toContain("Family");
    expect(html).toContain("&lt;img src=&quot;x&quot;&gt; Private budget");
    expect(text).not.toContain("\nPrivate budget");
    expect(html).not.toMatch(/<(script|img|svg|iframe|link)\b|url\(/i);
  });
});
