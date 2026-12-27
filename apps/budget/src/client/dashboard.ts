import { canBudget, isCash } from "../../../../packages/shared/account-kinds";
import { budgetPortion } from "../transfers";
import { addDays, daysBetween } from "../engine-calendar";
import { allocations, balancesAt, historicalOpenings } from "../engine-reports";
import type { Data, Result } from "../model";
import { activeTargets, displayCoverage, planAccounts } from "../planning";
import { principalOnly } from "../wealth";
import type { RegisterQuery } from "./format";

export const widgetNames = {
  recent: "Recent activity",
  upcoming: "Upcoming",
  watch: "Category watchlist",
  goals: "Savings envelopes",
};
type Section = keyof typeof widgetNames;
type Widget = { name: Section; size: number; visible: boolean };
export type Layout = { widgets: Widget[]; watch: string[] };
export function dashboardLayout(raw: string | null): Layout {
  const fallback: Layout = {
    widgets: (Object.keys(widgetNames) as Section[]).map((name) => ({
      name,
      size: name === "recent" ? 12 : 4,
      visible: name === "recent",
    })),
    watch: [],
  };
  if (!raw) return fallback;
  try {
    const layout = JSON.parse(raw) as Layout;
    if (
      !Array.isArray(layout.widgets) ||
      !Array.isArray(layout.watch) ||
      layout.widgets.length !== fallback.widgets.length ||
      new Set(layout.widgets.map((w) => w.name)).size !==
        fallback.widgets.length
    )
      return fallback;
    if (
      layout.widgets.some(
        (w) =>
          !Object.hasOwn(widgetNames, w.name) ||
          ![2, 4, 8, 12].includes(w.size) ||
          typeof w.visible !== "boolean",
      )
    )
      return fallback;
    return {
      widgets: layout.widgets,
      watch: layout.watch.filter((id) => typeof id === "string"),
    };
  } catch {
    return fallback;
  }
}
export function dashboardKey(household: string, person: string) {
  return "budget-dashboard:" + JSON.stringify([household, person]);
}

// Retain source rows for editing. A purchase can contribute to two targets
// with different account filters, so select individual split categories too.
export function budgetQuery(
  data: Data,
  result: Result,
  ids: string[],
  budgetScope = "Period spending",
): RegisterQuery {
  const { period, currency } = result;
  const accounts = new Set(
    data.accounts
      .filter((a) => canBudget(a) && !a.excluded && a.currency === currency)
      .map((a) => a.id),
  );
  const plan = planAccounts(data, period.start);
  const rules = activeTargets(data, period.start);
  const owners = displayCoverage(
    data.categories,
    rules,
    period.start,
    data.overrides,
  );
  const wanted = new Set(ids);
  const principal: Record<string, number> = Object.create(null);
  const allowed: Record<string, string[]> = Object.create(null);
  const sourceIds: string[] = [];
  for (const raw of data.transactions) {
    const t = budgetPortion(raw);
    if (
      t.excluded ||
      t.pending ||
      t.type !== "expense" ||
      !accounts.has(t.accountId) ||
      t.date < period.start ||
      t.date >= period.end ||
      (plan && !plan.includes(t.accountId))
    )
      continue;
    const repayment = principalOnly(data, t.id);
    if (repayment && t.amount + repayment === 0) continue;
    const parts = repayment
      ? [{ categoryId: t.categoryId ?? "" }]
      : allocations(t);
    const included = parts.filter((part) => {
      const eligible = rules.get(
        owners.get(part.categoryId) ?? part.categoryId,
      )?.accounts;
      if (eligible && !eligible.includes(t.accountId))
        return wanted.has("$outside");
      return wanted.has(part.categoryId);
    });
    if (included.length) {
      sourceIds.push(t.id);
      allowed[t.id] = included.map((p) => p.categoryId);
      if (repayment) principal[t.id] = repayment;
    }
  }
  return {
    budgetScope,
    sourceIds,
    allowed,
    principal,
    type: "expense",
    status: "posted",
    start: period.start,
    end: addDays(period.end, -1),
    currency,
  };
}

// Daily closing balances for short ranges. Bound the number of ledger passes
// for All time, keeping the first and last dates exact.
export function dashboardCash(
  data: Data,
  { report, currency }: Result,
  today: string,
) {
  const { start } = report;
  const end = report.end < today ? report.end : today;
  const days = daysBetween(start, end);
  const accounts = data.accounts.filter(
    (a) =>
      !a.archived && !a.excluded && a.currency === currency && isCash(a.kind),
  );
  if (!accounts.length || days < 0) return [];
  const ids = new Set(accounts.map((a) => a.id));
  // A transaction hidden from spending reports still changes bank cash.
  const posted = data.transactions.filter(
    (t) => !t.pending && ids.has(t.accountId),
  );
  const ledger = {
    ...data,
    assets: undefined,
    observations: data.observations.filter((o) => ids.has(o.accountId)),
  };
  const openings = historicalOpenings(ledger, accounts, posted);
  const intervals = Math.min(days, 92);
  return Array.from({ length: intervals + 1 }, (_, i) => {
    const date = addDays(
      start,
      intervals ? Math.round((days * i) / intervals) : 0,
    );
    const { cash, balances } = balancesAt(
      ledger,
      accounts,
      posted,
      date,
      currency,
      undefined,
      openings,
    );
    return {
      date,
      amount: balances.some((b) => b.balance !== null) ? cash : null,
    };
  });
}
