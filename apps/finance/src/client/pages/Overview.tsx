import { RecentTransaction } from "../../../../../packages/shared/RecentTransaction";
import {
  ReportDatePicker,
  type RangeDialogProps,
} from "../../../../../packages/shared/ReportDatePicker";
import { PayeeIcon, usePayeeName } from "../Payees";
import { Select } from "../../../../../packages/shared/Select";
import { useWalkthrough } from "../../../../../packages/shared/Walkthrough";
import { isCash } from "../../../../../packages/shared/account-kinds";
import { roundedTax, upcomingTaxes } from "../tax-schedule";
import { shortDate } from "../report-selection";
import { useReportDetails } from "../ReportDetails";
import { CategorySymbol } from "../CategorySymbol";
import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  Plus,
  ChevronRight,
} from "lucide-react";
import { calendarRanges, type CalendarPeriod } from "../DateRangeSelect";
import {
  CashFlowChart,
  CashFlowControls,
  type FlowView,
  type FlowPeriod,
} from "./CashFlowChart";
import { useWorkspace } from "../context";
import { TransactionAmount } from "../TransactionAmount";
import { api } from "../api";
import {
  Button,
  Modal,
  Panel,
  Empty,
  ErrorNotice,
  TextLink,
  useAsync,
} from "../ui";
import { formatMoney, today } from "../../shared/money";
import type { Ledger } from "../../server/ledger";
import type { taxState } from "../../server/taxes";
import type { Transaction } from "../../shared/models";
type Report = Awaited<ReturnType<Ledger["report"]>>;
type TaxState = Awaited<ReturnType<typeof taxState>>;
function RangeDialog({
  title,
  action,
  children,
  close,
  onSave,
  saveDisabled,
}: RangeDialogProps) {
  return (
    <Modal title={title} onClose={close}>
      <form
        className="form-stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (saveDisabled) return;
          await onSave();
          close();
        }}
      >
        {children}
        <div className="form-footer">
          <Button type="button" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={saveDisabled}>
            {action}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export default function Overview() {
  const { step } = useWalkthrough();
  const [showTotals, setShowTotals] = useState(false);
  const nameFor = usePayeeName();
  const {
    accounts,
    categories: catalog,
    navigate,
    version,
    theme,
  } = useWorkspace();
  const date = today();
  const ranges = calendarRanges();
  const details = useReportDetails("Overview", {
    period: "year-to-date" as CalendarPeriod | "custom",
    customRange: ranges["year-to-date"] as { from: string; to: string },
    currency: "USD",
    view: "Line" as FlowView,
    grouping: "Monthly" as FlowPeriod,
  });
  const [period, setPeriod] = useState(details.initial.period);
  const [customRange, setCustomRange] = useState(details.initial.customRange);
  const { from, to } = period === "custom" ? customRange : ranges[period];
  const [currency, setCurrency] = useState(details.initial.currency);
  const currencies = [...new Set(["USD", ...accounts.map((a) => a.currency)])];
  const presets = Object.fromEntries(
    Object.entries(ranges).map(([key, range]) => [key, range.label]),
  ) as Record<CalendarPeriod, string>;
  const valid = Boolean(from && to && from <= to);
  const report = useAsync(
    () =>
      valid
        ? api<Report>(`/report?from=${from}&to=${to}`)
        : Promise.resolve(null),
    [from, to, version],
  );
  const tax = useAsync(async () => {
    const year = Number(date.slice(0, 4));
    const plans = await Promise.all([
      api<TaxState>("/taxes/" + (year - 1)),
      api<TaxState>("/taxes/" + year),
    ]);
    return plans;
  }, [version, date]);
  const recent = useAsync(
    () =>
      valid
        ? api<{ items: Transaction[] }>(
            `/transactions?limit=8&from=${from}&to=${to}&currency=${currency}&pending=0`,
          )
        : Promise.resolve({ items: [] }),
    [from, to, currency, version],
  );
  const ready =
    valid &&
    !report.loading &&
    !report.error &&
    report.data?.from === from &&
    report.data?.to === to;
  const g = ready ? report.data?.groups[currency] : undefined;
  const [view, setView] = useState(details.initial.view);
  const [grouping, setGrouping] = useState(details.initial.grouping);
  const cash = accounts
    .filter((a) => !a.archived && a.currency === currency && isCash(a.kind))
    .reduce((s, a) => s + a.balance, 0);
  const balances = accounts.filter(
    (a) => !a.archived && a.currency === currency,
  );
  const netWorth = balances.reduce((sum, a) => sum + a.balance, 0);
  const debt = balances.reduce((sum, a) => sum + Math.max(0, -a.balance), 0);
  const plans = tax.data ?? [];
  const { next, federal, state, total } = upcomingTaxes(plans, date);
  const selectedPlan =
    plans.find((plan) => plan.profile === next?.profile) ?? plans.at(-1);
  const deadlineLabel = (day: string) =>
    shortDate(day) +
    (day.slice(0, 4) === date.slice(0, 4) ? "" : ", " + day.slice(0, 4));
  const categories = Object.entries(g?.categories ?? {})
    .sort((a, b) => b[1].amount - a[1].amount)
    .slice(0, 8);
  const income = Object.values(g?.months ?? {}).some(
    (m) => m.hasIncome || m.income,
  );
  const expenses = Object.values(g?.months ?? {}).some(
    (m) => m.hasExpenses || m.expenses,
  );
  const selected = details.detail.selection;
  const txPath = `/transactions?from=${from}&to=${to}&pending=0&currency=${currency}`;
  return (
    <div className="finance-layout">
      <div className="explorer">
        <header className="explorer-header">
          <h1>Overview</h1>
          <Button onClick={() => navigate("/transactions?new=1")}>
            <Plus size={16} /> Add transaction
          </Button>
          <div
            className="explorer-filters"
            data-walkthrough={showTotals ? undefined : "reports"}
            data-walkthrough-title="Choose a date range"
            data-walkthrough-detail="Pick a period to update cash flow and expenses by category. Try the month of a recent purchase."
          >
            <ReportDatePicker<CalendarPeriod>
              presets={presets}
              dates={{ start: from, end: to }}
              value={period === "custom" ? { start: from, end: to } : period}
              summary={
                valid
                  ? dateFormat.formatRange(new Date(from), new Date(to))
                  : "Choose dates"
              }
              Dialog={RangeDialog}
              onChange={(range) => {
                if (!details.reset()) return;
                if (step === "reports") setShowTotals(true);
                if (typeof range === "string") setPeriod(range);
                else {
                  setCustomRange({ from: range.start, to: range.end });
                  setPeriod("custom");
                }
              }}
            />
            {currencies.length > 1 ? (
              <Select
                aria-label="Report currency"
                className="report-currency"
                value={currency}
                onChange={(choice) => {
                  if (details.reset()) setCurrency(choice);
                }}
                options={currencies.map((c) => ({ value: c, label: c }))}
              />
            ) : (
              <span className="report-currency">{currency}</span>
            )}
          </div>
        </header>
        <ErrorNotice
          error={
            !valid
              ? "Choose an end date on or after the start date."
              : report.error
          }
        />
        <div className="overview-primary">
          <section className="flow-panel" aria-label="Cash flow">
            <div className="flow-head">
              <div
                className="flow-metrics"
                data-walkthrough={showTotals ? "reports" : undefined}
                data-walkthrough-title="Read your cash flow"
                data-walkthrough-detail={
                  income || expenses
                    ? "Select a total to see the transactions behind it. Net cash flow is income minus expenses."
                    : "These totals use posted transactions. Try another date range if no activity appears."
                }
              >
                {(
                  [
                    {
                      label: "Net",
                      flow: "net",
                      icon: null,
                      value: g?.net,
                      enabled: income || expenses,
                    },
                    {
                      label: "Income",
                      flow: "income",
                      icon: ArrowDownLeft,
                      value: g?.income,
                      enabled: income,
                    },
                    {
                      label: "Expenses",
                      flow: "expense",
                      icon: ArrowUpRight,
                      value: g?.expenses,
                      enabled: expenses,
                    },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.label}
                    className={"metric-" + m.flow}
                    disabled={!ready || !m.enabled}
                    aria-pressed={selected?.title === m.label}
                    onClick={() =>
                      details.select({
                        title: m.label,
                        flow: m.flow,
                        from,
                        to,
                        currency,
                      })
                    }
                  >
                    <span>
                      {m.icon && <m.icon size={16} />}
                      {m.flow === "net" ? "Net cash flow" : m.label}
                      {m.enabled && <ChevronRight size={14} />}
                    </span>
                    <strong>
                      {ready ? formatMoney(m.value ?? 0, currency) : "—"}
                    </strong>
                  </button>
                ))}
              </div>
              <CashFlowControls
                view={view}
                setView={setView}
                grouping={grouping}
                setGrouping={setGrouping}
              />
            </div>
            {ready && g && Object.keys(g.months).length ? (
              <CashFlowChart
                months={g.months}
                from={from}
                to={to}
                period={grouping}
                view={view}
                theme={theme}
                currency={currency}
                select={details.select}
              />
            ) : (
              <div className="flow-empty">
                {report.loading ? (
                  <p role="status">Loading cash flow…</p>
                ) : ready ? (
                  <Empty
                    title="No posted transactions in this period"
                    detail="Choose another period or add a transaction."
                    action={
                      <TextLink onClick={() => navigate("/accounts")}>
                        Manage accounts
                      </TextLink>
                    }
                  />
                ) : (
                  <p>Cash flow is unavailable for this period.</p>
                )}
              </div>
            )}
          </section>
          <Panel
            className="recent-activity"
            title="Recent transactions"
            action={
              <TextLink onClick={() => navigate(txPath)}>View all</TextLink>
            }
          >
            <ErrorNotice error={recent.error} />
            {recent.loading ? (
              <p className="flow-message" role="status">
                Loading transactions…
              </p>
            ) : valid && !recent.error && recent.data?.items.length ? (
              <div className="recent-list">
                {recent.data.items.map((t) => {
                  const name = nameFor(t);
                  return (
                    <RecentTransaction
                      key={t.id}
                      current={details.detail.transaction === t.id}
                      onOpen={() => details.openTransaction(t.id)}
                      icon={<PayeeIcon name={name} />}
                      name={name}
                      category={
                        t.split_count
                          ? "Split transaction"
                          : (t.category_name ?? "Uncategorized")
                      }
                      amount={
                        <TransactionAmount
                          amount={t.amount}
                          currency={t.currency}
                          showPositiveSign
                        />
                      }
                      date={
                        shortDate(t.posted) +
                        (from.slice(0, 4) === to.slice(0, 4)
                          ? ""
                          : ", " + t.posted.slice(0, 4))
                      }
                    />
                  );
                })}
              </div>
            ) : (
              !recent.error && (
                <p className="flow-message">
                  No transactions to show for this period.
                </p>
              )
            )}
          </Panel>
        </div>
        <div className="explorer-details">
          <Panel
            title="Expenses by category"
            action={
              <span className="flow-total">
                {g && formatMoney(g.expenses, currency)}
              </span>
            }
          >
            {categories.length ? (
              <div className="flow-categories">
                {categories.map(([key, c]) => (
                  <button
                    key={key}
                    aria-pressed={selected?.category === key}
                    onClick={() =>
                      details.select({
                        title: c.name,
                        flow: "expense",
                        category: key,
                        from,
                        to,
                        currency,
                      })
                    }
                  >
                    <CategorySymbol
                      name={c.name}
                      {...catalog.find((item) => item.id === key)}
                    />
                    <span>{c.name}</span>
                    <i>
                      <b
                        style={{
                          width:
                            Math.max(
                              0,
                              (c.amount /
                                Math.max(1, categories[0][1].amount)) *
                                100,
                            ) + "%",
                        }}
                      />
                    </i>
                    <strong>{formatMoney(c.amount, currency)}</strong>
                  </button>
                ))}
              </div>
            ) : (
              <p className="flow-message">
                {report.loading
                  ? "Loading expenses…"
                  : ready
                    ? "No posted expenses in this period."
                    : "Category totals unavailable."}
              </p>
            )}
          </Panel>
          <Panel
            title="Account balances"
            action={
              <TextLink onClick={() => navigate("/accounts")}>
                View accounts
              </TextLink>
            }
          >
            <div className="account-summary">
              <span>Cash on hand · {currency}</span>
              <strong>{formatMoney(cash, currency)}</strong>
            </div>
            <div className="account-summary">
              <span>Debt · {currency}</span>
              <strong>{formatMoney(debt, currency)}</strong>
            </div>
            <div className="account-summary">
              <span>Net worth · {currency}</span>
              <strong>{formatMoney(netWorth, currency)}</strong>
            </div>
            {!!report.data?.reviewCount && (
              <div className="account-summary">
                <span>{report.data.reviewCount} transactions need review</span>
                <TextLink onClick={() => navigate("/transactions?reviewed=0")}>
                  Review
                </TextLink>
              </div>
            )}
          </Panel>
          <div>
            <ErrorNotice error={tax.error} />
            <section className="panel tax-card">
              <header className="panel-heading">
                <h2>Quarterly taxes</h2>
                <CalendarDays size={16} />
              </header>
              <div className="panel-body">
                <span className="due">
                  <CalendarDays size={13} />
                  {tax.loading
                    ? "Loading estimate…"
                    : tax.error
                      ? "Estimate unavailable"
                      : next
                        ? `Next estimate · ${deadlineLabel(next.due)}`
                        : "No upcoming installment"}
                </span>
                <div className="tax-amount">
                  {tax.loading || tax.error
                    ? "—"
                    : formatMoney(total, "USD", 0)}
                </div>
                <p style={{ fontSize: 12 }}>
                  Estimated tax for this date · USD
                </p>
                <div style={{ marginTop: 18 }}>
                  {[federal, state].map(
                    (item) =>
                      item && (
                        <div className="tax-split" key={item.jurisdiction}>
                          <span>
                            {item.jurisdiction === "federal"
                              ? "Federal"
                              : item.profile.stateName || "State"}
                            {item.quarter === null && " (annual)"} ·{" "}
                            {deadlineLabel(item.due)}
                          </span>
                          <span className="money">
                            {tax.loading || tax.error
                              ? "—"
                              : formatMoney(roundedTax(item.target), "USD", 0)}
                          </span>
                        </div>
                      ),
                  )}
                </div>
                <Button
                  onClick={() =>
                    navigate(
                      "/taxes?year=" +
                        (selectedPlan?.profile.year ?? date.slice(0, 4)),
                    )
                  }
                >
                  {selectedPlan?.revision ? "Tax planner" : "Set up taxes"}
                  <ArrowUpRight size={15} />
                </Button>
              </div>
            </section>
          </div>
        </div>
      </div>
      {details.modal({ period, customRange, currency, view, grouping })}
    </div>
  );
}
