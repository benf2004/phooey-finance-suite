import { calculate } from "../engine";
import { categoryDonut, wordmark } from "./digest-images";
import { currencyDigits } from "../currency";
import { addDays } from "../engine-calendar";
import {
  activityReport,
  addAmount,
  cents,
  reportEntries,
  reportSource,
  totals,
} from "../engine-reports";
import type { Data, Flow } from "../model";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const palette = ["#2056d9", "#07826c", "#7647c2", "#b65a12", "#006d83"];
const table =
  'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const heading =
  "margin:0;font-size:19px;font-weight:650;line-height:27px;letter-spacing:-.35px";
const muted = "font-size:13px;line-height:19px;color:#57667b";
const line = "border-top:1px solid #dce2eb";

function label(value: string) {
  return value
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function summarize(data: Data, monday: string) {
  const start = addDays(monday, -7);
  const end = addDays(monday, -1);
  const previous = addDays(start, -7);
  const entries = reportEntries(
    data,
    reportSource(data).posted.filter(
      (t) => t.date >= previous && t.date < monday,
    ),
  );
  const report = activityReport(data, entries, start, end);
  const prior = entries.filter((t) => t.date < start && t.type === "expense");
  const daily = new Map<string, number>();
  for (const t of report.transactions)
    if (t.type === "expense") addAmount(daily, t.date, -t.amount);

  const days = weekdays.map((name, index) => ({
    name,
    amount: daily.get(addDays(start, index)) ?? 0,
  }));
  const categories = report.categories.filter((c) => c.amount !== 0);
  const groups = (rows: Flow[], fallback: string, count: number) => {
    if (rows.length <= count) return rows;
    const rest = rows.slice(count - 1);
    return [
      ...rows.slice(0, count - 1),
      {
        name: fallback,
        amount: cents(rest.reduce((sum, c) => sum + c.amount, 0)),
      },
    ];
  };
  return {
    report,
    previousSpending: prior.length ? totals(prior).expenses : null,
    days,
    // Keep net refunds separate so that the rows reconcile with net spending
    // even if a refund was for a purchase made in another week.
    rows: [
      ...groups(
        categories.filter((c) => c.amount > 0),
        "Other spending",
        5,
      ),
      ...groups(
        categories.filter((c) => c.amount < 0).reverse(),
        "Other refunds",
        2,
      ),
    ],
  };
}

type Row = { name: string; amount: number };
type Money = (value: number) => string;

// Daily bars are native table cells, so blocking images only removes the
// decorative wordmark and category graphic. Each bar has an exact text value.
function dailyChart(days: Row[], money: Money, currency: string) {
  const peak = Math.max(...days.map((d) => Math.abs(d.amount)));
  const columns = days.map(({ name, amount }) => {
    const height = peak ? Math.round((Math.abs(amount) / peak) * 96) : 0;
    const color =
      amount < 0 ? "#107452" : amount === peak ? "#2056d9" : "#93afe9";
    const value = escape(name + " " + money(amount));
    return `<td valign="bottom" align="center" title="${value}" aria-label="${value}" style="padding:0 4px;vertical-align:bottom">
      ${amount ? `<table role="presentation" width="76%" align="center" cellspacing="0" cellpadding="0" border="0" aria-hidden="true"><tr><td height="${height || 1}" bgcolor="${color}" style="border-radius:3px 3px 0 0;font-size:1px;line-height:1px"></td></tr></table>` : ""}
    </td>`;
  });
  return `<table width="100%" cellspacing="0" cellpadding="0" border="0" aria-label="Daily spending in ${currency}" style="table-layout:fixed;margin-top:14px">
    <tr>${columns.join("")}</tr>
    <tr>${days.map(({ name }) => `<th scope="col" style="${line};${muted};text-align:center;padding-top:7px;font-weight:500">${name}</th>`).join("")}</tr>
  </table>`;
}

function categoryChart(rows: Row[], money: Money, currency: string) {
  // A refund is never a positive slice. Keep net-negative rows separate and
  // label the subtotal when it differs from the net amount at the top.
  const spending = rows
    .filter((r) => r.amount > 0)
    .map((r, i) => ({ ...r, color: palette[i] }));
  const refunds = rows.filter((r) => r.amount < 0);
  const total = money(cents(spending.reduce((sum, r) => sum + r.amount, 0)));
  const chart = spending.length
    ? categoryDonut(spending, total, currency)
    : undefined;
  const legend = (items: (Row & { color?: string })[]) =>
    `<table ${table}>${items
      .map(
        ({ name, amount, color }) => `<tr>
    ${color ? `<td width="16" style="padding-right:4px"><span aria-hidden="true" style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${color}"></span></td>` : ""}
    <td style="text-align:left;font-size:16px;line-height:23px;padding:9px 6px 9px 0;overflow-wrap:anywhere;word-break:break-word">${escape(label(name))}</td>
    <td align="right" style="font-size:16px;line-height:23px;padding:9px 0;font-weight:600;color:${amount < 0 ? "#107452" : "#152238"};overflow-wrap:anywhere">${money(amount)}</td>
    </tr>`,
      )
      .join("")}</table>`;
  // Inline blocks wrap naturally in narrow clients without media queries.
  // The conditional table keeps the two columns in Outlook for Windows.
  const html = `<tr><td class="pad" style="padding:24px 32px 0">
    <h2 style="${heading};margin-bottom:12px">${chart ? "Spending by category" : "Refunds by category"}</h2>
    ${
      chart
        ? `<div style="text-align:center;font-size:0;line-height:0">
      <!--[if mso]><table ${table}><tr><td width="196"><![endif]-->
      <div class="donut" style="display:inline-block;width:196px;max-width:100%;vertical-align:middle;text-align:left">
        <img src="cid:${chart.content_id}" alt="Total ${escape(total)}" width="180" style="display:inline-block;width:180px;max-width:100%;height:auto;font-size:15px;line-height:21px;color:#152238">
      </div><!--[if mso]></td><td width="310"><![endif]-->
      <div class="legend" style="display:inline-block;width:310px;max-width:100%;vertical-align:middle;text-align:left;font-size:16px;line-height:23px">${legend(spending)}</div>
      <!--[if mso]></td></tr></table><![endif]-->
    </div>`
        : ""
    }
    ${refunds.length ? `${chart ? `<p style="${muted};margin:8px 0">The chart shows ${total} before net refunds in the categories below.</p>` : ""}${legend(refunds)}` : ""}
    </td></tr>`;
  return { html, chart };
}

function dateRange(start: string, end: string, month: "short" | "long") {
  const range = new Intl.DateTimeFormat("en-US", {
    month,
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(new Date(start), new Date(end));
  return month === "short" ? range.replace(/(\d)\s*–\s*(?=\d)/g, "$1–") : range;
}

// The report is for the completed week. Limits belong to the period active
// on the delivery Monday, even when that starts a new month or custom cycle.
function currentLimits(data: Data, monday: string, money: Money, plan: string) {
  if (!data.targets.length && !data.overrides.length) return;
  const { period, rows, planned } = calculate(data, monday, { horizon: 1 });
  const budgets = rows.filter((row) => row.budgetId);
  if (!budgets.length || !planned) return;
  const dates = dateRange(period.start, addDays(period.end, -1), "short");
  const left = (value: number) =>
    money(Math.abs(value)) + (value < 0 ? " over" : " left");
  // Keep the engine's planned totals. Children share their parent's money.
  const limits = budgets
    .flatMap((row) => [
      {
        name: label(row.name),
        spent: row.spent,
        available: row.available,
        remaining: row.remaining,
      },
      ...(row.limits ?? []).map((child) => ({
        name: label(row.name) + " › " + label(child.name),
        spent: child.spent,
        available: child.amount + child.carry,
        remaining: child.remaining,
      })),
    ])
    .sort((a, b) => a.remaining - b.remaining);
  const visible = limits.slice(0, 5);
  const title = "Current spending limits";
  const summary =
    money(planned.spent) + " spent of " + money(planned.available);
  const balance = left(planned.remaining);
  const hint =
    limits.length > visible.length
      ? `Showing the ${visible.length} tightest of ${limits.length} limits.`
      : "";
  const detail = (item: (typeof limits)[number]) =>
    money(item.spent) + " of " + money(item.available);
  const text = [
    title,
    dates,
    summary + " · " + balance,
    ...visible.map(
      (item) => item.name + "  " + detail(item) + " · " + left(item.remaining),
    ),
    hint,
    "View budget",
    plan,
  ]
    .filter(Boolean)
    .join("\n");
  const color = (n: number) => (n < 0 ? "#ac2b28" : "#152238");
  const html = `<tr><td class="pad" style="padding:24px 32px 0;overflow-wrap:anywhere">
    <h2 style="${heading};${line};padding-top:21px">${title}</h2>
    <p style="margin:2px 0 15px;color:#57667b;font-size:15px">${dates}</p>
    <p style="margin:0 0 4px;font-size:24px;line-height:30px;font-weight:650;letter-spacing:-.5px;color:${color(planned.remaining)}">${balance}</p>
    <p style="margin:0 0 12px;font-size:15px;color:#57667b">${summary}</p>
    <table ${table}>${visible
      .map((item) => {
        const ratio = Math.round(
          Math.min(
            1,
            Math.max(
              0,
              item.available > 0
                ? item.spent / item.available
                : item.spent > 0
                  ? 1
                  : 0,
            ),
          ) * 100,
        );
        return `<tr><td style="padding:10px 6px 0 0;font-weight:600;vertical-align:top">${escape(item.name)}</td>
        <td align="right" style="padding-top:10px;font-size:15px;font-weight:600;vertical-align:top;color:${color(item.remaining)}">${left(item.remaining)}</td></tr>
        <tr><td colspan="2" style="${muted};padding-bottom:6px">${detail(item)}</td></tr>
        <tr><td colspan="2" style="padding-bottom:5px">
          <table ${table} aria-hidden="true" bgcolor="#eef4ff" style="table-layout:fixed;border-radius:2px"><tr>
            ${ratio ? `<td width="${ratio}%" height="4" bgcolor="${item.remaining < 0 ? "#ac2b28" : "#2056d9"}" style="font-size:1px;line-height:1px;border-radius:2px"></td>` : ""}
            ${ratio < 100 ? '<td height="4" style="font-size:1px;line-height:1px"></td>' : ""}
          </tr></table></td></tr>`;
      })
      .join("")}</table>
    ${hint ? `<p style="${muted};margin:8px 0 0">${hint}</p>` : ""}
    <a href="${escape(plan)}" style="display:inline-block;padding:12px 0 4px;line-height:28px;color:#2056d9;font-size:15px;font-weight:600">View budget</a>
    </td></tr>`;
  return { html, text };
}

// Only the shared household content is cacheable. The mail formatter adds the
// recipient-specific unsubscribe link separately for each delivery.
export function weeklyDigest(
  data: Data,
  monday: string,
  links: { budget: string; settings: string; plan: string },
) {
  const { report, days, rows, previousSpending } = summarize(data, monday);
  const { currency } = data.settings;
  const household = label(data.settings.name);
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  });
  const scale = 10 ** currencyDigits(currency);
  const money = (value: number) => format.format(value / scale);
  const dates = dateRange(report.start, report.end, "long");
  const limits = currentLimits(data, monday, money, links.plan);
  const { expenses, net, income } = report;
  const metrics = [
    { name: "Income", value: money(income) },
    {
      name: expenses < 0 ? "Net refunds" : "Spending",
      value: money(Math.abs(expenses)),
    },
    {
      name: "Net cash flow",
      value: (net > 0 ? "+" : "") + money(net),
    },
  ];
  const hasExpenses = report.transactions.some((t) => t.type === "expense");
  const difference =
    previousSpending === null ? 0 : cents(expenses - previousSpending);
  const comparable =
    hasExpenses &&
    previousSpending !== null &&
    previousSpending >= 0 &&
    expenses >= 0 &&
    difference !== 0;
  function comparison() {
    if (!hasExpenses)
      return report.transactions.some((t) => t.type === "income")
        ? "No purchases or refunds posted this week."
        : "No income or spending posted this week.";
    if (expenses < 0)
      return `Refunds exceeded purchases by ${money(-expenses)} this week.`;
    if (previousSpending === null)
      return "No purchases or refunds posted the previous week.";
    if (previousSpending < 0)
      return `The previous week ended with ${money(-previousSpending)} in net refunds.`;
    if (!difference) return "Spending was the same as the previous week.";
    return `You spent ${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than the previous week.`;
  }
  const summary = comparison();
  const note = `Posted ${currency} activity only. Excludes transfers and pending transactions.`;
  const refundNote =
    days.some((d) => d.amount < 0) || rows.some((r) => r.amount < 0)
      ? "Green bars and negative amounts show net refunds."
      : "";
  const text = [
    "Your week in Budget",
    household,
    dates,
    "",
    ...metrics.map((m) => `${m.name}  ${m.value}`),
    summary,
    "",
    ...(hasExpenses
      ? [
          "Daily spending",
          ...days.map((d) => `${d.name}  ${money(d.amount)}`),
          "",
        ]
      : []),
    ...(rows.length
      ? [
          "Spending by category",
          ...rows.map((r) => `${label(r.name)}  ${money(r.amount)}`),
          "",
        ]
      : []),
    ...(refundNote ? [refundNote] : []),
    note,
    "",
    "View report",
    links.budget,
    "",
    ...(limits ? [limits.text, ""] : []),
    "Email preferences",
    links.settings,
  ].join("\n");
  const shortDates = dateRange(report.start, report.end, "short");
  const [earned, spent, flow] = metrics;
  const comparisonLine = comparable
    ? money(Math.abs(difference)).replace(/\.0+$/, "") +
      " " +
      (difference > 0 ? "more" : "less") +
      " than last week"
    : summary;
  const { html: categories, chart } = categoryChart(rows, money, currency);
  const large = spent.value.length > 10;
  const secondary = (value: string, color: string) =>
    `<div class="${value.length <= 10 ? "other" : ""}" style="font-size:${value.length <= 10 ? 18 : 16}px;font-weight:650;line-height:1.43;letter-spacing:-.5px;color:${color};overflow-wrap:anywhere">${value}</div>`;
  const html = `<tr><td class="pad" style="padding:23px 32px 12px">
    <img src="cid:${wordmark.content_id}" alt="phooey!" width="97" height="33" style="vertical-align:middle;display:inline-block;font-size:18px;line-height:30px;color:#4b2948;font-weight:bold"><span style="font-size:22px;color:#152238;font-weight:480;letter-spacing:-.85px;vertical-align:middle;margin-left:4px">budget</span>
    </td></tr>
    <tr><td class="pad" style="padding:13px 32px 0">
      <div style="${line};padding-top:19px">
        <h1 style="font-size:30px;line-height:36px;letter-spacing:-1px;font-weight:650;margin:0 0 3px">Your week in Budget</h1>
        <p style="font-size:15px;color:#57667b;margin:0;overflow-wrap:anywhere">${escape(household)} · <span title="${dates}">${shortDates}</span></p>
      </div>
      <table ${table} style="margin-top:23px;table-layout:fixed"><tr><td>
        <span style="font-size:16px;color:#57667b">${expenses < 0 ? "Net refunds" : "You spent"}</span>
        <div class="${large ? "" : "total"}" style="font-size:${large ? 28 : 49}px;font-weight:650;letter-spacing:-.04em;line-height:1.1;margin-top:2px;overflow-wrap:anywhere">${spent.value}</div>
        <p style="margin:5px 0 0;font-size:16px;color:${comparable && difference < 0 ? "#107452" : "#57667b"}">${comparisonLine}</p>
      </td></tr></table>
      <table ${table} style="margin-top:19px;${line};border-bottom:1px solid #dce2eb;table-layout:fixed"><tr>
        <td style="padding:12px 8px 12px 0"><span style="font-size:15px;color:#57667b">Income</span>${secondary(earned.value, income > 0 ? "#107452" : income < 0 ? "#ac2b28" : "#152238")}</td>
        <td style="padding:12px 0 12px 14px;border-left:1px solid #dce2eb"><span style="font-size:15px;color:#57667b">Net cash flow</span>${secondary(flow.value, net < 0 ? "#ac2b28" : "#152238")}</td>
      </tr></table>
    </td></tr>
    ${
      hasExpenses
        ? `<tr><td class="pad" style="padding:25px 32px 0">
      <h2 style="${heading}">Daily spending</h2>${dailyChart(days, money, currency)}
    </td></tr>`
        : ""
    }
    ${rows.length ? categories : ""}
    <tr><td class="pad" style="padding:18px 32px 0">
      <a href="${escape(links.budget)}" style="display:block;text-align:center;line-height:24px;border-radius:4px;padding:13px 16px;font-size:16px;font-weight:650;background:#2056d9;color:white;text-decoration:none">View report</a>
      <p style="${muted};margin:10px 0 0">${refundNote ? refundNote + " " : ""}${note}</p>
    </td></tr>
    ${limits?.html ?? ""}`.trimEnd();
  return {
    subject: "Your weekly digest from phooey! budget",
    text,
    html,
    household,
    settings: links.settings,
    attachments: chart ? [wordmark, chart] : [wordmark],
  };
}
