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
const heading = "margin:0;font-size:18px;line-height:24px;letter-spacing:-.4px";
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
    // Keep net refunds separate so that the bars reconcile with net spending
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

// All chart geometry uses table cells with solid backgrounds. The numbers
// and labels remain visible when images, styles or remote content are blocked.
function dailyChart(days: Row[], money: Money, currency: string) {
  const digits = currencyDigits(currency);
  const decimal = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const compact = new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumSignificantDigits: 3,
  });
  const peak = Math.max(...days.map((d) => Math.abs(d.amount)));
  const columns = days.map(({ name, amount }) => {
    const size = peak ? Math.round((Math.abs(amount) / peak) * 88) : 0;
    const color =
      amount < 0 ? "#107452" : amount === peak ? "#2056d9" : "#739afa";
    // Keep the seven columns legible on phones. Preserve exact values in
    // the accessible label and plain text when a large number needs rounding.
    const units = amount / 10 ** digits;
    const value = decimal.format(units);
    return `<td valign="bottom" align="center" style="padding:0 1px;vertical-align:bottom">
      <div class="day" title="${money(amount)}" aria-label="${name} ${money(amount)}" style="font-size:12px;line-height:17px;color:${amount < 0 ? "#107452" : "#152238"};padding-bottom:5px">${value.length > 6 ? compact.format(units) : value}</div>
      ${amount ? `<table role="presentation" width="55%" align="center" cellpadding="0" cellspacing="0" border="0" aria-hidden="true"><tr><td height="${size || 1}" bgcolor="${color}" style="font-size:1px;line-height:1px;border-radius:4px 4px 0 0"></td></tr></table>` : ""}
      </td>`;
  });
  return `<table width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;margin-top:16px" aria-label="Daily spending">
    <tr>${columns.join("")}</tr>
    <tr>${days.map(({ name }) => `<th scope="col" style="${line};${muted};padding-top:6px;font-weight:normal">${name}</th>`).join("")}</tr>
  </table>`;
}

function categoryChart(rows: Row[], money: Money) {
  const peak = Math.max(...rows.map((r) => Math.abs(r.amount)));
  return rows
    .map(({ name, amount }, i) => {
      const width = Math.max(1, Math.round((Math.abs(amount) / peak) * 100));
      const color = amount < 0 ? "#107452" : palette[i];
      return `<table ${table} style="margin-top:14px">
      <tr><td style="padding-right:10px;overflow-wrap:anywhere;word-break:break-word">${escape(label(name))}</td>
      <td align="right" style="font-weight:600;color:${amount < 0 ? color : "#152238"}">${money(amount)}</td></tr>
      <tr><td colspan="2" style="padding-top:6px">
        <table ${table} bgcolor="#eef4ff" aria-hidden="true" style="border-radius:3px;table-layout:fixed"><tr>
          <td width="${width}%" height="6" bgcolor="${color}" style="border-radius:3px;line-height:1px;font-size:1px"></td>${width < 100 ? "<td></td>" : ""}
        </tr></table>
      </td></tr></table>`;
    })
    .join("");
}

export function weeklyDigest(
  data: Data,
  monday: string,
  links: { budget: string; settings: string },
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
  const dates = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(new Date(report.start), new Date(report.end));
  const { expenses, net, income } = report;
  const metrics = [
    { name: "Income", value: money(income), color: "#152238" },
    {
      name: expenses < 0 ? "Net refunds" : "Spending",
      value: money(Math.abs(expenses)),
      color: "#152238",
    },
    {
      name: "Net cash flow",
      value: (net > 0 ? "+" : "") + money(net),
      color: net > 0 ? "#107452" : net < 0 ? "#ac2b28" : "#152238",
    },
  ];
  const hasExpenses = report.transactions.some((t) => t.type === "expense");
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
    const difference = cents(expenses - previousSpending);
    if (!difference) return "Spending was the same as the previous week.";
    return `You spent ${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than the previous week.`;
  }
  const summary = comparison();
  const note = `Based on posted ${currency} activity. Transfers and pending transactions are excluded.`;
  const refundNote =
    days.some((d) => d.amount < 0) || rows.some((r) => r.amount < 0)
      ? "Negative spending means refunds exceeded purchases."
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
    "Open Budget",
    links.budget,
    "",
    "Manage email preferences",
    links.settings,
  ].join("\n");
  const html = `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <style>@media(max-width:500px){.day{font-size:10px!important;letter-spacing:-.25px}.metric{display:block!important;text-align:left!important;padding:4px 0!important}.metric strong{float:right;font-size:16px!important}.metric span{line-height:24px!important}.metric br{display:none}.pad{padding-left:14px!important;padding-right:14px!important}}</style>
</head><body style="margin:0;padding:0;background:#f8fafd">
  <div style="display:none;max-height:0;overflow:hidden">Your weekly income, spending and cash flow summary.</div>
  <table ${table} bgcolor="#f8fafd"><tr><td align="center" style="padding:22px 8px">
  <table ${table} bgcolor="#ffffff" style="max-width:600px;table-layout:fixed;border:1px solid #dce2eb;border-radius:8px;color:#152238;font:14px/20px 'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-variant-numeric:tabular-nums">
    <tr><td class="pad" style="padding:18px 32px">
      <table ${table} style="table-layout:fixed"><tr>
        <td style="font-size:20px;letter-spacing:-.8px;font-weight:bold;color:#4b2948">phooey! <span style="color:#2056d9;font-weight:600">budget</span></td>
        <td align="right" style="${muted};overflow-wrap:anywhere;word-break:break-word">${escape(household)}</td>
      </tr></table>
    </td></tr>
    <tr><td class="pad" bgcolor="#eef4ff" style="padding:24px 32px">
      <div style="color:#2056d9;font-weight:600">${dates}</div>
      <h1 style="margin:4px 0 20px;font-size:28px;line-height:34px;letter-spacing:-1px">Your week in Budget</h1>
      <table ${table}><tr>${metrics
        .map(
          (
            { name, value, color },
            i,
          ) => `<td class="metric" align="${["left", "center", "right"][i]}" style="overflow-wrap:anywhere">
        <span style="${muted}">${name}</span><br><strong style="font-size:${value.length > 11 ? 16 : 21}px;line-height:26px;letter-spacing:-.45px;color:${color}">${value}</strong>
      </td>`,
        )
        .join("")}</tr></table>
      <p style="margin:16px 0 0;padding-top:14px;border-top:1px solid #cfddf9">${summary}</p>
    </td></tr>
    ${
      hasExpenses
        ? `<tr><td class="pad" style="padding:24px 32px">
      <h2 style="${heading}">Daily spending <span style="${muted};font-weight:normal;letter-spacing:0">&nbsp;${currency}</span></h2>${dailyChart(days, money, currency)}
    </td></tr>`
        : ""
    }
    ${
      rows.length
        ? `<tr><td class="pad" style="padding:0 32px 24px">
      <h2 style="${heading};${line};padding-top:22px">Spending by category</h2>${categoryChart(rows, money)}
    </td></tr>`
        : ""
    }
    <tr><td class="pad" style="${line};padding:22px 32px">
      <a href="${escape(links.budget)}" style="display:inline-block;padding:11px 19px;background:#2056d9;color:white;border-radius:5px;text-decoration:none;font-weight:600">Open Budget &nbsp;→</a>
      <p style="${muted};margin:16px 0 8px">${refundNote} ${note}</p>
      <a href="${escape(links.settings)}" style="font-size:13px;color:#2056d9">Manage email preferences</a>
    </td></tr>
  </table></td></tr></table>
</body></html>`;
  return { subject: "Your weekly digest from phooey! budget", text, html };
}
