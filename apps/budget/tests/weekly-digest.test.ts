import sharp from "sharp";
import { formatBudgetMail } from "../../../packages/shared/budget-mail";
import { describe, expect, it } from "vitest";
import { initial } from "../src/initial";
import type { Transaction } from "../src/model";
import { weeklyDigest } from "../src/server/weekly-digest";

const monday = "2027-01-04";
const links = {
  plan: "https://budget.example.test/#plan?household=one",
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

function assembled(data: ReturnType<typeof household>) {
  return formatBudgetMail({
    kind: "digest",
    origin: "https://budget.example.test",
    address: "Example Co, 123 Example St, Fiction, UT 00000",
    token: "a".repeat(64),
    digest: weeklyDigest(data, monday, links),
  });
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
    const mail = assembled(data);
    for (const body of [mail.text, mail.html]) {
      expect(body).toContain("December 28, 2026");
      expect(body).toContain("January 3, 2027");
      expect(body).toContain("$95.00");
      expect(body).toContain("$26.08");
      expect(body).toContain("+$68.92");
      expect(body).toContain("$14.92 less than");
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
    expect(html).toContain('title="Mon $1,234,567.89"');
    expect(text).toContain("Mon  $1,234,567.89");
    expect(html).toMatch(/^<tr>.*<\/tr>$/s);
    expect(html).not.toMatch(/<html|<body|<style|unsubscribe/i);
    for (const body of [html, text]) {
      expect(body).toContain("View report");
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
    expect(html).toContain("¥175 before net refunds");
    expect(html).toContain("-¥290");
    expect(html).not.toMatch(/NaN|Infinity|width="-/);
  });

  it("limits the number of slices without losing spending or refunds", () => {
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
    const { text, html, attachments } = assembled(data);
    expect(attachments?.map((a) => a.content_id)).toEqual(["phooey-logo"]);
    for (const body of [text, html]) {
      expect(body).toContain("No income or spending posted this week.");
      expect(body).not.toMatch(
        /Daily spending|Spending by category|NaN|Infinity/,
      );
      expect(body).toContain("Email preferences");
      expect(body).not.toContain("Current spending limits");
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
    expect(html).toContain("Family &lt;script&gt; &amp; &quot;friends&quot;");
    expect(html).toContain("&lt;img src=&quot;x&quot;&gt; Private budget");
    expect(text).not.toContain("\nPrivate budget");
    expect(html).not.toMatch(
      /<(script|svg|iframe|link)\b|url\(|src="(?!cid:)/i,
    );
  });

  it("embeds real PNGs with a centered amount and correctly scaled slices", async () => {
    const d = household();
    d.transactions.push(post(-7500), post(-2500, { categoryId: "coffee" }));
    const { html, attachments } = assembled(d);
    expect(attachments).toHaveLength(2);
    for (const a of attachments!) {
      expect(html).toContain('src="cid:' + a.content_id + '"');
      expect(a).not.toHaveProperty("path");
      expect(
        (await sharp(Buffer.from(a.content, "base64")).metadata()).format,
      ).toBe("png");
    }
    const png = sharp(Buffer.from(attachments![1].content, "base64"));
    const { data, info } = await png
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([360, 360]);
    const colors = new Map<string, number>();
    let ink = 0;
    for (let y = 0; y < 360; y++)
      for (let x = 0; x < 360; x++) {
        const i = 3 * (y * 360 + x);
        if (Math.hypot(x - 180, y - 180) < 98 && data[i] < 100) ink++;
        if (data[i] === 255) continue;
        const key = data.toString("hex", i, i + 3);
        colors.set(key, (colors.get(key) ?? 0) + 1);
      }
    expect(ink).toBeGreaterThan(200);
    expect(colors.get("2056d9")! / colors.get("07826c")!).toBeCloseTo(3, 1);
    expect(html).toContain('alt="Total $100.00"');
    expect(html).toContain("Food › Coffee");
    expect(html).toContain("$25.00");
  });

  it("omits the donut when all categories are net refunds", () => {
    const d = household();
    d.transactions.push(post(5500));
    const { html, text, attachments } = assembled(d);
    expect(attachments).toHaveLength(1);
    expect(html).toContain("Refunds by category");
    expect(html).not.toContain("cid:budget-categories");
    expect(text).toContain("Net refunds  $55.00");
  });

  it("shows Monday's current limits separately from last week, with rollover and no duplicate child spending", () => {
    const d = household();
    d.targets = [
      {
        categoryId: "food",
        from: "2026-12-01",
        amount: 10000,
        rollover: true,
        limits: [{ categoryId: "coffee", amount: 1000 }],
      },
    ];
    d.transactions.push(
      post(-8000),
      post(-1600, { date: "2027-01-04", categoryId: "coffee" }),
    );
    const { text, html } = assembled(d);
    for (const body of [text, html]) {
      expect(body).toContain("Jan 1–31, 2027");
      expect(body).toContain("$16.00 spent of $120.00");
      expect(body).toContain("$104.00 left");
      expect(body).toContain("Food › Coffee");
      expect(body).toContain("$6.00 over");
      expect(body).toContain(links.plan);
    }
    expect(text).toContain("Spending  $80.00");
    expect(text).toContain("Mon  $80.00");
  });

  it("uses current period adjustments and retains the total when showing only five limits", () => {
    const d = household();
    d.settings.schedule = { unit: "week", interval: 1, anchor: monday };
    d.targets = Array.from({ length: 7 }, (_, i) => {
      d.categories.push({ id: "l" + i, name: "Limit " + i });
      return {
        categoryId: "l" + i,
        from: monday,
        amount: 1000 + i * 100,
        rollover: false,
      };
    });
    d.overrides.push({ categoryId: "l6", period: monday, amount: 0 });
    const { text, html } = assembled(d);
    for (const body of [text, html]) {
      expect(body).toContain("Jan 4–10, 2027");
      expect(body).toContain("$75.00 left");
      expect(body).toContain("Limit 6");
      expect(body).not.toContain("Limit 5");
      expect(body).toContain("5 tightest of 7");
      expect(body).not.toMatch(/NaN|Infinity/);
    }
  });
});
