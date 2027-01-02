import { baseValue } from "../../src/client/ledger-amount";
import { isCash } from "../../../../packages/shared/account-kinds";
import { reportDates, reportDay, previousReportDates } from "../../src/client/report-range";
import {
  reportCSV,
  breakdown,
  dailyChanges,
} from "../../src/client/reports-data";
import {
  limitOwners,
  limitActions,
  limitSelection,
} from "../../src/client/limit-draft";
import { collisions, compareAssignments } from "../../src/client/limit-review";
import {
  allocationCandidates,
  transferMatches,
  transferCandidates,
  canLinkTransfer,
  unlinkPair,
} from "../../src/transfers";
import { moneyFlow } from "../../src/client/flow";
import { pathAt } from "../../src/planning";
import { allocations, balancesAt, historicalOpenings, totals } from "../../src/engine-reports";
// The same pure ledger calculations and validation used by Budget on the web.
// No network, DOM, or user-provided scripts enter this context.
import { applyActions } from "../../src/actions";
import { initial, starterCategories } from "../../src/initial";
import { calculate } from "../../src/engine";
import {
  addDays,
  occurrenceDate,
  periodAt,
  dateInZone,
  daysBetween,
} from "../../src/engine-calendar";
import {
  spendingPlan,
  planQuery,
  budgetOwnerIds,
  budgetConflicts,
} from "../../src/named";
import { envelopeSummary } from "../../src/envelopes";
import { activeTargets, planAccounts } from "../../src/planning";
import { projectSummary, goalScenario } from "../../src/trackers";
import {
  dueDates,
  amountTolerance,
  variablePercent,
  plannedAmount,
  repeatSuggestions,
} from "../../src/planned-postings";
import {
  findPayee,
  payeeDirectory,
  previewPayee,
  previewRun,
  savedPayees,
  unrecognizedPayees,
} from "../../src/server/categorization";
import { paymentMatches } from "../../src/client/edits";
import { previewPaste, cellText, rowFromDraft } from "../../src/client/sheet";
import { baseValue } from "../../src/client/ledger-amount";
import { currencyDigits } from "../../src/currency";
import {
  accountImpact,
  valuation,
  repayment,
  valueChange,
  paymentSchedule,
  portfolio,
} from "../../src/wealth";
import {
  datedWealth,
  wealthHistory,
  previewPrices,
} from "../../src/client/wealth-view";
import { reminders } from "../../src/reminders";
import {
  previewCSV,
  inferMapping,
} from "../../src/server/import-plan";
import {
  statementText,
  normalizeStatement,
} from "../../src/client/file-codecs";
import {
  transactionRows,
  workbook,
  blankTemplate,
} from "../../src/client/portable";
import { parseCSV, encodeCSV } from "../../../../packages/shared/csv";
import { unzipSync, strFromU8 } from "fflate";

// Cash follows the same opening-vs-closing snapshot rules as balancesAt.
// Fold each day's activity once. A bank snapshot already includes that day's entries.
function cashHistory(data, period, today) {
  const accounts = data.accounts.filter(
    (a) =>
      !a.excluded &&
      !a.archived &&
      isCash(a.kind) &&
      a.currency === data.settings.currency,
  );
  const before = addDays(period.start, -1);
  const until = today < period.end ? today : addDays(period.end, -1);
  if (!accounts.length || until <= before) return [];
  const ids = new Set(accounts.map((a) => a.id));
  const posted = data.transactions.filter(
    (t) => !t.pending && ids.has(t.accountId),
  );
  const openings = historicalOpenings(data, accounts, posted);
  const opening = balancesAt(
    { ...data, assets: [] },
    accounts,
    posted,
    before,
    data.settings.currency,
    undefined,
    openings,
  );
  const current = new Map(
    opening.balances.map((b) => [b.accountId, b.balance]),
  );
  const events = new Map();
  function bucket(day) {
    if (!events.has(day)) events.set(day, { open: [], close: [], posted: [] });
    return events.get(day);
  }
  for (const [id, prior] of openings) {
    if (prior.date > before && prior.date <= until)
      bucket(prior.date).close.push([id, prior.balance]);
  }
  for (const a of accounts) {
    if (a.date > before && a.date <= until)
      bucket(a.date)[a.providerId ? "close" : "open"].push([a.id, a.balance]);
  }
  for (const o of data.observations) {
    if (ids.has(o.accountId) && o.date > before && o.date <= until)
      bucket(o.date).close.push([o.accountId, o.balance]);
  }
  for (const t of posted) {
    if (t.date > before && t.date <= until) bucket(t.date).posted.push(t);
  }
  const count = daysBetween(before, until);
  const points = [];
  let balance = opening.cash;
  function save(day) {
    if ([...current.values()].some((v) => v != null))
      points.push({ day, balance });
  }
  function set(id, value) {
    balance += value - (current.get(id) ?? 0);
    current.set(id, value);
  }
  save(before);
  // Bounded samples even for unusual multi-year custom budget periods.
  const dates = [...events.keys()].sort();
  let cursor = 0;
  const samples = Math.min(48, count);
  for (let i = 1; i <= samples; ++i) {
    const date = addDays(before, Math.round((i * count) / samples));
    while (cursor < dates.length && dates[cursor] <= date) {
      const e = events.get(dates[cursor++]);
      for (const [id, value] of e.open) set(id, value);
      for (const t of e.posted) {
        const value = current.get(t.accountId);
        if (value != null) set(t.accountId, value + t.amount);
      }
      for (const [id, value] of e.close) set(id, value);
    }
    save(date);
  }
  return points;
}

// The period can be entered from either end. Match the cash chart's closing
// date and use the same historical estimates as Assets & Debt, scoped to
// Home's currency. Keep the stricter report and forecast totals intact.
function homeBalances(data, report, today, history) {
  if (report.start > today) return null;
  const day = reportDay(today, report);
  const inCurrency = (row) => row.currency === data.settings.currency;
  const snapshot = datedWealth({
    ...data,
    accounts: data.accounts.filter(inCurrency),
    assets: data.assets?.filter(inCurrency),
  }, day);
  return {
    day,
    cash: history.at(-1)?.balance ?? null,
    netWorth: snapshot.rows.length ? snapshot.total : null,
    assets: snapshot.assets,
    debts: snapshot.debts,
    estimated: snapshot.estimated,
    omitted: snapshot.omitted.map((a) => a.name),
    missingPrices: snapshot.rows.filter((r) => r.value === null).map((r) => r.name),
  };
}

// Within one budget period, plot daily amounts from the same filtered transactions.
function dailyFlow({ report, trend }) {
  if (trend.length !== 1) return [];
  const count = daysBetween(report.start, report.end) + 1;
  if (count < 2 || count > 62) return [];
  const days = Array.from({ length: count }, () => []);
  for (const row of report.transactions) {
    days[daysBetween(report.start, row.date)]?.push(row);
  }
  return days.map((rows, offset) => ({
    start: addDays(report.start, offset),
    ...totals(rows),
  }));
}

// Report trends have only one closing value for a monthly report. Sample
// the same scoped balances as the report, including the opening day.
function worthHistory(data, result, accountId, start, day) {
  const ids = new Set(result.balances.map((b) => b.accountId));
  const accounts = data.accounts.filter((a) => ids.has(a.id));
  const posted = data.transactions.filter((t) => !t.pending && ids.has(t.accountId));
  const openings = historicalOpenings(data, accounts, posted);
  const before = addDays(start, -1);
  const count = daysBetween(before, day);
  const samples = Math.min(count, 48);
  const points = [];
  const scoped = { ...data, assets: data.assets?.filter((a) => a.currency === result.currency) };
  function sample(date, { netWorth, balances }) {
    if (netWorth === null) return { day: date, netWorth };
    const { assets, debts, total } = portfolio(scoped, date, result.currency, balances, accountId);
    // Only chart components that reconcile to the scoped report.
    if (total !== netWorth || assets === null || debts === null || assets - debts !== netWorth)
      return { day: date, netWorth };
    return { day: date, netWorth, assets, debts };
  }
  for (let i = 0; i < samples; i++) {
    const date = addDays(before, Math.round((i * count) / samples));
    points.push(sample(date, balancesAt(
      data, accounts, posted, date, result.currency, accountId, openings,
    )));
  }
  points.push(sample(day, result));
  return points;
}

// Work from report rows so these widgets honor the existing period, currency and exclusion rules.
function spendingActivity(report) {
  const dates = new Map([[addDays(report.start, -1), 0]]);
  const tags = new Map();
  let tagged = 0;
  for (const row of report.transactions) {
    if (row.type !== "expense") continue;
    dates.set(row.date, (dates.get(row.date) ?? 0) - row.amount);
    for (const part of allocations(row)) {
      const labels = new Set([...(row.tags ?? []), ...(part.tags ?? [])]);
      if (labels.size) tagged -= part.amount;
      for (const name of labels) tags.set(name, (tags.get(name) ?? 0) - part.amount);
    }
  }
  let total = 0;
  const pace = [...dates.keys()].sort().map((date) => {
    total += dates.get(date);
    return { date, total };
  });
  return {
    pace, tagged,
    tags: [...tags].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
  };
}

function summary(data, day, today) {
  const result = calculate(data, day);
  const history = cashHistory(data, result.period, today);
  const start = result.period.start;
  const plan = spendingPlan(data, result);
  const conflicts = budgetConflicts(data);
  for (const row of [
    ...plan.budgets,
    ...plan.budgets.flatMap((row) => row.limits ?? []),
    ...plan.outside,
    ...plan.envelopes,
  ]) {
    row.principal = planQuery(data, result, row).principal;
  }
  return {
    ...result,
    cashHistory: history,
    spendingActivity: spendingActivity(result.report),
    // The register compares foreign amounts with the same dated rates as the web ledger.
    registerBase: Object.fromEntries(
      data.accounts.some((a) => a.currency !== data.settings.currency)
        ? data.transactions.map((t) => [t.id, baseValue(data, t)])
        : [],
    ),
    homeBalances: homeBalances(data, result.report, today, history),
    plan,
    conflicts,
    collisions: conflicts.length ? collisions(data) : [],
    transferMatches: transferMatches(data),
    envelope: envelopeSummary(data, today),
    targets: Object.fromEntries(activeTargets(data, start)),
    owners: Object.fromEntries(budgetOwnerIds(data, start)),
    planAccounts: planAccounts(data, start),
    projectStats: Object.fromEntries(
      (data.projects ?? []).map((p) => [p.id, projectSummary(data, p)]),
    ),
    nextOccur: Object.fromEntries(
      data.bills.map((b) => [
        b.id,
        dueDates(
          b,
          addDays(today, -31),
          addDays(b.due > today ? b.due : today, 366),
        )
          .slice(0, 100)
          .map((date) => ({ date, amount: plannedAmount(b, date) })),
      ]),
    ),
    suggestions: repeatSuggestions(data, today),
    variablePercent,
    currentPeriod: periodAt(data, today),
    thisMonth: reportDates(today, "month"),
    lastMonth: reportDates(today, "lastMonth"),
  };
}
function preview(data, action, day, today) {
  applyActions(data, action);
  data.revision++;
  return { data, result: summary(data, day, today) };
}
import { readCSV } from "../../src/client/jobs";
function binary(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 16384)
    out += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return out;
}
function unpack(bytes) {
  let total = 0,
    count = 0;
  const files = unzipSync(
    typeof bytes === "string"
      ? Uint8Array.from(bytes, (ch) => ch.charCodeAt(0))
      : Uint8Array.from(bytes),
    {
      filter: (f) => {
        if (++count > 500 || (total += f.originalSize) > 24_000_000)
          throw Error("Use a smaller workbook.");
        if (/\.bin$|macrosheet|externalLinks/i.test(f.name))
          throw Error("Save a workbook without macros or external links.");
        return /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml|workbook\.xml|_rels\/workbook\.xml\.rels)$/.test(
          f.name,
        );
      },
    },
  );
  return Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k, strFromU8(v)]),
  );
}
// The picker previews the same operations the server will commit in one batch.
// Restore just the anchor so its current partner stays out of the choices.
function transferOptions(data, anchor, previous = "", draft = false) {
  if (!anchor) return transferCandidates(data);
  let transactions = data.transactions;
  const row = transactions.find((t) => t.id === anchor.id);
  if (draft) {
    if (row) throw Error("This entry already exists.");
    if (!anchor.amount) {
      const account = data.accounts.find(
        (a) => a.id === anchor.accountId && !a.archived,
      );
      if (!account) return [];
      const accounts = new Set(
        data.accounts
          .filter((a) => a.currency === account.currency)
          .map((a) => a.id),
      );
      const credits = new Set(
        transactions
          .filter((t) => accounts.has(t.accountId) && t.amount > 0)
          .map((t) => t.id),
      );
      return transferCandidates(data).filter((id) => credits.has(id));
    }
    transactions = [...transactions, anchor];
  } else if (previous) {
    const other = transactions.find((t) => t.id === previous);
    if (!row || !other) throw Error("This match changed.");
    const [restored] = unlinkPair(data, row, other);
    transactions = transactions.map((t) => (t.id === row.id ? restored : t));
  }
  return transferCandidates({ ...data, transactions }, anchor.id);
}

// Calendar spending follows Insights filters, even with a weekly or custom plan.
// Cash and plan availability always use the household's current day.
function widgetTotals(data, today) {
  const start = today.slice(0, 8) + "01";
  const result = calculate(data, today, { start, end: today });
  const { currency, report, planned } = result;
  if (!data.accounts.some((a) => a.currency === currency && !a.excluded && !a.archived))
    return null;
  const daily = Array(Number(today.slice(-2))).fill(0);
  for (const t of report.transactions) {
    if (t.type === "expense") daily[Number(t.date.slice(-2)) - 1] -= t.amount;
  }
  const history = cashHistory(data, { start, end: addDays(today, 1) }, today);
  return {
    currency,
    digits: currencyDigits(currency),
    month: Number(today.slice(5, 7)),
    spending: report.expenses,
    income: report.income,
    daily,
    cash: history.length ? result.cash : null,
    worth: result.netWorth,
    history: history.map((point) => point.balance),
    budget: spendingPlan(data, result).budgets.length
      ? { remaining: planned.remaining, spent: planned.spent, capacity: planned.available }
      : null,
  };
}

const methods = {
  widgetTotals,
  transferOptions,
  allocationCandidates,
  canLinkTransfer,
  transferMatches,
  transferCandidates,
  limitOwners,
  limitSelection,
  compareAssignments,
  collisions,
  limitActions(
    data,
    catalog,
    start,
    picked,
    editing,
    inputs,
    id,
    settings,
    editName,
  ) {
    const selection = limitSelection(
      data,
      catalog,
      start,
      picked,
      editing || undefined,
    );
    return limitActions(
      data,
      selection,
      new Map(Object.entries(inputs)),
      id,
      settings,
      editName || undefined,
    );
  },
  reportCSV,
  homePeriods(data, today) {
    const periods = Object.fromEntries(["month", "last3", "last6", "last12", "year", "previousYear", "all"]
      .map(key => [key, reportDates(today, key, data)]));
    periods.year.end = today;
    return periods;
  },
  homeReport(data, today, dates) {
    const { report, trend } = calculate(data, reportDay(today, dates), dates);
    const period = { start: report.start, end: addDays(report.end, 1) };
    const history = cashHistory(data, period, today);
    const previous = previousReportDates(dates);
    const nextStart = period.end;
    // Preserve whole calendar months, otherwise move by the exact number of days.
    const months = (Number(nextStart.slice(0, 4)) - Number(period.start.slice(0, 4))) * 12
      + Number(nextStart.slice(5, 7)) - Number(period.start.slice(5, 7));
    const nextEnd = period.start.endsWith("-01") && nextStart.endsWith("-01")
      ? addDays(occurrenceDate({ anchor: nextStart, interval: months, unit: "month" }, 1), -1)
      : addDays(nextStart, daysBetween(dates.start, dates.end));
    return {
      report, trend, period, previous, next: { start: nextStart, end: nextEnd },
      cashHistory: history,
      spendingActivity: spendingActivity(report),
      homeBalances: homeBalances(data, report, today, history),
    };
  },
  calculateReport(data, today, selection, filters, includeWorth = false) {
    const dates = reportDates(today, selection);
    const day = reportDay(today, dates);
    const result = calculate(data, day, { ...filters, ...dates });
    return {
      ...result,
      asOf: day,
      dailyFlow: dailyFlow(result),
      worthHistory: includeWorth
        ? worthHistory(data, result, filters.accountId, dates.start, day)
        : [],
    };
  },
  breakdown,
  dailyChanges,
  moneyFlow,
  pivot,
  sheetCells: (data, rows, keys) =>
    rows.map((t) => keys.map((key) => cellText(data, t, key))),
  summary,
  cashHistory,
  preview,
  initial,
  starterCategories,
  calculate,
  addDays,
  dateInZone,
  periodAt,
  goalScenario,
  previewRun,
  findPayee: (payees, name) => findPayee(payees, name) ?? null,
  previewPayee,
  payeeDirectory: (data) =>
    [...payeeDirectory(data).values()].map(({ history, ...row }) => ({
      ...row,
      history: history.map((t) => t.id),
      transferOnly: history.length > 0 && history.every((t) => t.type === "transfer" || t.transferId),
    })),
  savedPayees,
  unrecognizedPayees,
  paymentMatches,
  amountTolerance,
  previewPaste,
  cellText,
  rowFromDraft,
  baseValue,
  currencyDigits,
  balancesAt,
  accountImpact,
  reminders,
  datedWealth,
  wealthHistory,
  valuation,
  repayment,
  valueChange,
  paymentSchedule,
  previewPrices,
  readCSV,
  previewCSV,
  inferMapping,
  statementText,
  parseCSV,
  normalizeStatement,
  encodeCSV,
  unpack,
  exportRows: (data, rows, format) =>
    format === "csv"
      ? encodeCSV(transactionRows(data, rows))
      : binary(workbook(transactionRows(data, rows), sheets(data, rows))),
  template: (format) =>
    format === "csv" ? blankTemplate(format) : binary(blankTemplate(format)),
};
export function call(name, raw) {
  try {
    if (!Object.hasOwn(methods, name)) throw Error("Unknown Budget operation.");
    const value = methods[name](...JSON.parse(raw));
    return JSON.stringify({ value }, (_, v) =>
      v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v,
    );
  } catch (error) {
    return JSON.stringify({
      error:
        error.issues
          ?.map((i) =>
            [i.path.join(" "), i.message].filter(Boolean).join(" — "),
          )
          .join("\n") ||
        error.message ||
        String(error),
    });
  }
}

// Keep the transaction IDs and the contribution of each split for drill-down.
function pivot(data, result, row, column) {
  const cells = new Map();
  const columns = new Set();
  const accounts = new Map(data.accounts.map((a) => [a.id, a.name]));
  for (const entry of result.report.transactions) {
    if (entry.type !== "expense") continue;
    for (const part of allocations(entry)) {
      const fields = {
        category: part.categoryId
          ? pathAt(data.categories, part.categoryId, entry.date)
          : "Uncategorized",
        payee: entry.payee,
        account: accounts.get(entry.accountId) || "Unknown",
        month: entry.date.slice(0, 7),
        type: entry.type,
      };
      const name = fields[row],
        key = fields[column];
      columns.add(key);
      if (!cells.has(name)) cells.set(name, new Map());
      const line = cells.get(name);
      const cell = line.get(key) || { amount: 0, parts: new Map() };
      cell.amount -= part.amount;
      cell.parts.set(entry.id, (cell.parts.get(entry.id) || 0) + part.amount);
      line.set(key, cell);
    }
  }
  return { cells, columns: [...columns].sort() };
}

function sheets(data, transactions) {
  const ids = new Set(transactions.map((t) => t.accountId));
  const categoryIds = new Set(
    transactions.flatMap((t) => [
      t.categoryId,
      ...(t.splits ?? []).map((s) => s.categoryId),
    ]),
  );
  return [
    {
      name: "Accounts",
      rows: [
        ["Account ID", "Account", "Currency"],
        ...data.accounts
          .filter((a) => ids.has(a.id))
          .map((a) => [a.id, a.name, a.currency]),
      ],
    },
    {
      name: "Categories",
      rows: [
        ["Category ID", "Category", "Parent ID"],
        ...data.categories
          .filter((c) => categoryIds.has(c.id))
          .map((c) => [c.id, c.name, c.parentId]),
      ],
    },
    {
      name: "Splits",
      rows: [
        [
          "Transaction ID",
          "Split index",
          "Category ID",
          "Minor units",
          "Notes",
          "Tags",
        ],
        ...transactions.flatMap((t) =>
          (t.splits ?? []).map((s, i) => [
            t.id,
            i,
            s.categoryId,
            s.amount,
            s.note,
            s.tags ? JSON.stringify(s.tags) : "",
          ]),
        ),
      ],
    },
  ];
}
