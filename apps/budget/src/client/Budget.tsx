import { canTransact } from "../../../../packages/shared/account-kinds";
import { lazy, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CashOverview } from "./CashOverview";
import { TopSpending } from "./TopSpending";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  CirclePlus,
  ListChecks,
  PiggyBank,
  SlidersHorizontal,
  CornerDownRight,
  ReceiptText,
  TrendingUp,
} from "lucide-react";
import { addDays, calculate } from "../engine";
import type { Result } from "../model";
import { reportDay, type ReportDates } from "./report-range";
import { descendants } from "../planning";
import {
  dashboardKey,
  dashboardLayout,
  widgetNames,
  type Layout,
} from "./dashboard";
import { starterCategories } from "../initial";
import {
  active,
  calendarDate,
  money,
  registerRows,
  reportQuery,
  transactionLabel,
} from "./format";
import { Dialog } from "./shared";
import { TransactionForm } from "./transaction-editor";
import { Context, useBudget } from "./workspace";
import { CategoryIcon, IconBadge } from "./CategoryIcon";
import { PayeeIcon, TransactionIcon } from "./LedgerIcons";
import { openPlan } from "./plan-navigation";
import {
  budgetOwnerIds,
  hasPlan,
  limitLookup,
  planQuery,
  spendingPlan,
} from "../named";
import { envelopeSummary } from "../envelopes";
import { SidePanel } from "./SidePanel";
import "./planning.css";
import "./dashboard-actions.css";
import "./home.css";

const DashboardSettings = lazy(async () => ({
  default: (await import("./DashboardSettings")).DashboardSettings,
}));
function StartingPoint() {
  const { data, edit, open, owner, close, save, go } = useBudget();
  if (
    !edit ||
    (active(data.accounts).filter(canTransact).length && data.categories.length)
  )
    return null;
  return (
    <section className="setup home-setup">
      <div>
        <h2>Set up your budget</h2>
        <p>
          {!active(data.accounts).filter(canTransact).length
            ? "Add a cash account or import your bank transactions. "
            : ""}
          Choose the categories you want to budget for.
        </p>
      </div>
      <div className="row">
        {!active(data.accounts).filter(canTransact).length && (
          <button className="secondary" onClick={() => go("accounts")}>
            Open Accounts
          </button>
        )}
        {owner && (
          <button className="quiet" onClick={() => go("settings")}>
            Household settings
          </button>
        )}
        {!data.categories.length && (
          <button
            className="secondary"
            onClick={() =>
              open(
                <Dialog
                  title="Start with eight categories"
                  action="Use starter categories"
                  close={close}
                  onSave={() =>
                    save(
                      starterCategories().map((value) => ({
                        kind: "category" as const,
                        value,
                      })),
                    )
                  }
                >
                  <p>
                    Add housing, food, transport, utilities, health, personal,
                    entertainment and travel. Food includes groceries and dining
                    out.
                  </p>
                </Dialog>,
              )
            }
          >
            Use starter categories
          </button>
        )}
      </div>
    </section>
  );
}

function fullPeriod({ report, period }: Result) {
  return (
    report.start === period.start && report.end === addDays(period.end, -1)
  );
}

function Watches({ ids }: { ids: string[] }) {
  const { data, result, go, today } = useBudget();
  const { currency, period, report } = result;
  const showPlan = fullPeriod(result);
  const owners = budgetOwnerIds(
    data,
    period.start <= today && today < period.end ? today : period.start,
  );
  const planRows = showPlan ? spendingPlan(data, result).budgets : [];
  const limitsFor = limitLookup(
    data.categories,
    period.start,
    planRows.flatMap((row) => row.limits ?? []),
  );
  const purchases = new Map(
    result.report.categories.map((c) => [c.id, c.amount]),
  );
  const list = ids.flatMap(
    (id) => data.categories.find((c) => c.id === id && !c.archived) ?? [],
  );
  if (!list.length)
    return (
      <p className="home-empty">
        Choose categories in Customize dashboard to keep an eye on them.
      </p>
    );
  return list.map((category) => {
    const key = category.id;
    const id = owners.get(key);
    const plan = limitsFor(key)[0] ?? planRows.find((b) => b.budgetId === id);
    const envelope = data.envelopes?.find((e) => e.id === id);
    const children = descendants(data.categories, key, report.end);
    const amount = children.reduce(
      (sum, child) => sum + (purchases.get(child) ?? 0),
      0,
    );
    const caption = plan
      ? (plan.name === category.name ? "" : plan.name + " · ") +
        money(Math.abs(plan.remaining), currency) +
        (plan.remaining < 0 ? " over" : " left")
      : (envelope?.name ?? "Outside budget");
    return (
      <button
        type="button"
        className="home-item"
        key={key}
        onClick={() => {
          if (showPlan) return openPlan(go, key);
          const expenses = report.transactions.filter(
            (t) => t.type === "expense",
          );
          go("transactions", reportQuery(data, expenses, currency, children));
        }}
      >
        <CategoryIcon
          category={category}
          categories={data.categories}
          day={report.end}
        />
        <span className="home-copy">
          {category.name}
          {showPlan && (
            <small className={plan && plan.remaining < 0 ? "negative" : ""}>
              {caption}
            </small>
          )}
        </span>
        <span>{money(amount, currency)}</span>
        <ChevronRight aria-hidden />
      </button>
    );
  });
}

function Envelopes({ size }: { size: number }) {
  const { data, result, go, today } = useBudget();
  const snapshot = envelopeSummary(data, today);
  const funded = snapshot.rows.filter((e) => !e.archived).slice(0, size);
  if (funded.length)
    return funded.map((e) => (
      <button
        key={e.id}
        className="home-item"
        onClick={() => openPlan(go, e.categories?.[0], "envelopes")}
      >
        <IconBadge color="#158063">
          <PiggyBank />
        </IconBadge>
        <span className="home-copy">
          {e.name}
          <small>Target {money(e.target, result.currency)}</small>
        </span>
        <span>{money(e.balance, result.currency)}</span>
        <ChevronRight aria-hidden />
      </button>
    ));
  const goals = snapshot.trackers.filter((g) => !g.skipped).slice(0, size);
  if (!goals.length)
    return (
      <div className="home-empty">
        <PiggyBank aria-hidden />
        <p>Set money aside for a trip, a repair, or a long-term goal.</p>
      </div>
    );
  return goals.map((g) => (
    <button
      key={g.id}
      className="home-item"
      onClick={() => openPlan(go, undefined, "envelopes")}
    >
      <IconBadge color="#158063">
        <PiggyBank />
      </IconBadge>
      <span className="home-copy">
        {g.name}
        <small>Review before funding</small>
      </span>
      <ChevronRight aria-hidden />
    </button>
  ));
}

function Cards({ layout }: { layout: Layout }) {
  const { result, data, go, open } = useBudget();
  const recent = useMemo(
    () =>
      registerRows(data, {
        start: result.report.start,
        end: result.report.end,
        currency: result.currency,
      }),
    [data, result],
  );
  const widgets = layout.widgets.filter((w) => w.visible);
  const compact =
    widgets.length === 1 &&
    widgets[0].name === "recent" &&
    Math.min(recent.length, widgets[0].size) <= 6;
  const fmt = (n: number) => (n > 0 ? "+" : "") + money(n, result.currency);
  const actions = {
    upcoming: ["View schedule", () => go("scheduled")],
    recent: [
      "All transactions",
      () =>
        go("transactions", {
          start: result.report.start,
          end: result.report.end,
          currency: result.currency,
        }),
    ],
    watch: ["Spending limits", () => openPlan(go)],
    goals: ["Savings envelopes", () => openPlan(go, undefined, "envelopes")],
  } as const;
  return (
    <div className={"home-grid" + (compact ? " home-short" : "")}>
      {widgets.map(({ name, size }) => {
        const [action, visit] = actions[name];
        return (
          <section className="home-widget" key={name}>
            <div className="home-section-head">
              <h2>{widgetNames[name]}</h2>
              <button
                className="home-more"
                title={action}
                aria-label={action}
                onClick={visit}
              >
                <ArrowUpRight aria-hidden />
              </button>
            </div>
            {name === "watch" && <Watches ids={layout.watch.slice(0, size)} />}
            {name === "goals" && <Envelopes size={size} />}
            {name === "upcoming" &&
              (result.forecast.events.length ? (
                result.forecast.events.slice(0, size).map((e) => {
                  const bill = data.bills.find((b) => b.id === e.billId);
                  return (
                    <button
                      type="button"
                      key={e.occurrence}
                      className="home-item"
                      onClick={visit}
                    >
                      <TransactionIcon
                        data={data}
                        transaction={{
                          type: bill?.toAccountId
                            ? "transfer"
                            : e.amount < 0
                              ? "expense"
                              : "income",
                          categoryId: bill?.categoryId,
                          date: e.date,
                        }}
                      />
                      <span className="home-copy">
                        {e.name}
                        <small>{calendarDate(e.date)}</small>
                      </span>
                      <span className={e.amount > 0 ? "positive-value" : ""}>
                        {fmt(e.amount)}
                      </span>
                      <ChevronRight aria-hidden />
                    </button>
                  );
                })
              ) : (
                <div className="home-empty">
                  <p>No scheduled cash changes in the next 30 days.</p>
                </div>
              ))}
            {name === "recent" &&
              (recent.length ? (
                recent.slice(0, size).map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    className="home-item"
                    onClick={() => open(<TransactionForm transaction={t} />)}
                  >
                    <PayeeIcon data={data} name={t.payee} payeeId={t.payeeId} />
                    <span className="home-copy">
                      {t.payee}
                      <small>
                        {transactionLabel(t, data.categories)}
                        {t.pending ? " · Pending" : ""}
                      </small>
                    </span>
                    <span className="home-amount">
                      <span
                        className={
                          t.type === "transfer"
                            ? ""
                            : t.amount > 0
                              ? "positive-value"
                              : "negative"
                        }
                      >
                        {fmt(t.amount)}
                      </span>
                      <small>
                        {calendarDate(
                          t.date,
                          result.report.start.slice(0, 4) !==
                            result.report.end.slice(0, 4),
                        )}
                      </small>
                    </span>
                  </button>
                ))
              ) : (
                <div className="home-empty">
                  <ReceiptText aria-hidden />
                  <p>No transactions this period.</p>
                  <button className="quiet" onClick={visit}>
                    View transactions
                  </button>
                </div>
              ))}
          </section>
        );
      })}
    </div>
  );
}

// A limit and its rollover belong to one budget period. For other ranges
// show the same posted cash flow and transaction breakdown as Reports.
function RangeOverview() {
  const { data, result, go } = useBudget();
  const { report, currency } = result;
  const totals = [
    ["Income", TrendingUp, money(report.income, currency), "income"],
    ["Total spent", ReceiptText, money(report.expenses, currency), "expense"],
    ["Posted transactions", ListChecks, report.transactions.length, undefined],
  ] as const;
  return (
    <section className="home-widget">
      <div className="home-section-head">
        <h2>Net cash flow</h2>
        <button onClick={() => go("reports")}>
          View reports <ArrowRight aria-hidden />
        </button>
      </div>
      <strong className="home-total">{money(report.net, currency)}</strong>
      <section aria-label="Range totals" className="home-stats">
        {totals.map(([label, Icon, amount, type]) => (
          <button
            key={label}
            onClick={() => {
              const rows = report.transactions.filter(
                (t) => !type || t.type === type,
              );
              go("transactions", reportQuery(data, rows, currency));
            }}
          >
            <Icon aria-hidden />
            {label}
            <strong>{amount}</strong>
            <ChevronRight aria-hidden />
          </button>
        ))}
      </section>
    </section>
  );
}

export function Budget({
  dates,
  tools,
}: {
  dates?: ReportDates;
  tools?: HTMLElement | null;
}) {
  const workspace = useBudget();
  const { data, today, day, result } = workspace;
  const date = dates ? reportDay(today, dates) : day;
  const computed = useMemo(() => {
    if (
      !dates ||
      (date === day &&
        dates.start === result.report.start &&
        dates.end === result.report.end)
    )
      return result;
    try {
      return calculate(data, date, dates);
    } catch (error) {
      return error instanceof Error
        ? error.message
        : "Check the selected dates.";
    }
  }, [data, dates, date, day, result]);
  if (typeof computed === "string")
    return (
      <p className="error" role="alert">
        {computed}
      </p>
    );
  return (
    <Context.Provider
      value={{
        ...workspace,
        day: date,
        result: computed,
        go(page, query) {
          if (page === "plan") workspace.changeDay(date);
          workspace.go(page, query);
        },
      }}
    >
      <Dashboard
        tools={tools}
        key={computed.report.start + computed.report.end}
      />
    </Context.Provider>
  );
}

function Dashboard({ tools }: { tools?: HTMLElement | null }) {
  const { result, data, session, household, go, open } = useBudget();
  const key = dashboardKey(household.id, session.userId);
  const [layout, setLayout] = useState(() => {
    const raw =
      typeof localStorage === "undefined" ? null : localStorage.getItem(key);
    return dashboardLayout(raw);
  });
  const [detail, showDetail] = useState<"limits" | "rollover" | "outside">();
  const toggle = (name: typeof detail) =>
    showDetail(detail === name ? undefined : name);
  const sections = useMemo(
    () => (fullPeriod(result) ? spendingPlan(data, result) : undefined),
    [data, result],
  );
  const { currency, period } = result;
  const {
    target,
    carry,
    spent,
    remaining,
    available: total,
  } = result.planned ?? result;
  const outside = result.outsideSpent ?? 0;
  const ratio =
    total > 0 ? Math.max(0, Math.min(100, (100 * spent) / total)) : 0;
  const fmt = (n: number) => money(n, currency);
  const configured = hasPlan(data);
  const viewSpending = () => {
    const plan = sections;
    if (!plan) return;
    go(
      "transactions",
      planQuery(
        data,
        result,
        [...plan.budgets, ...plan.envelopes, ...plan.outside],
        "Period spending",
      ),
    );
  };
  const customize = () =>
    open(
      <DashboardSettings
        current={layout}
        onChange={(next) => {
          localStorage.setItem(key, JSON.stringify(next));
          setLayout(next);
        }}
      />,
    );
  const hasWidgets = layout.widgets.some((w) => w.visible);
  const control = (
    <button
      className="secondary home-customize"
      aria-label="Customize dashboard"
      title="Customize dashboard"
      onClick={customize}
    >
      <SlidersHorizontal aria-hidden />
      <span>Customize</span>
    </button>
  );
  return (
    <div className="budget-home">
      {tools ? createPortal(control, tools) : control}
      <StartingPoint />
      <div className={"home-layout" + (detail ? " inspecting" : "")}>
        <div className="home-body">
          <div className="home-columns">
            <div className="home-main">
              <CashOverview />
              <div className="home-overview">
                {!sections ? (
                  <RangeOverview />
                ) : (
                  <section className="home-widget">
                    <div className="home-section-head">
                      <h2>
                        {configured
                          ? remaining < 0
                            ? "Over budget"
                            : "Left in budget"
                          : "Spending limits"}
                      </h2>
                      <button onClick={() => openPlan(go)}>
                        {configured ? "View budget" : "Set up budget"}
                        <ArrowRight aria-hidden />
                      </button>
                    </div>
                    {configured ? (
                      <>
                        <strong
                          className={
                            "home-total" + (remaining < 0 ? " negative" : "")
                          }
                        >
                          {fmt(Math.abs(remaining))}
                        </strong>
                        <div className="home-meter">
                          <span style={{ width: ratio + "%" }} />
                        </div>
                        <span className="home-progress">
                          {fmt(spent)} spent of {fmt(total)}{" "}
                          <span>Resets {calendarDate(period.end)}</span>
                        </span>
                      </>
                    ) : (
                      <p>Set limits for the categories you want to track.</p>
                    )}
                    <section aria-label="Period totals" className="home-stats">
                      <button
                        onClick={() => toggle("limits")}
                        aria-expanded={detail === "limits"}
                      >
                        <ListChecks aria-hidden />
                        Spending limits<strong>{fmt(target)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                      <button
                        onClick={() => toggle("rollover")}
                        aria-expanded={detail === "rollover"}
                      >
                        <CornerDownRight aria-hidden />
                        Rollover<strong>{fmt(carry)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                      <button
                        onClick={() => toggle("outside")}
                        aria-expanded={detail === "outside"}
                      >
                        <ReceiptText aria-hidden />
                        Outside budget<strong>{fmt(outside)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                      <button
                        onClick={viewSpending}
                        aria-label={
                          "View period spending, " + fmt(result.spent)
                        }
                      >
                        <TrendingUp aria-hidden />
                        Total spent<strong>{fmt(result.spent)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                    </section>
                  </section>
                )}
                <TopSpending plan={sections} />
              </div>
            </div>
            {hasWidgets && <Cards layout={layout} />}
          </div>
          {!hasWidgets && (
            <button className="home-add" onClick={customize}>
              <CirclePlus />
              Choose sections
            </button>
          )}
        </div>
        {detail && sections && (
          <SidePanel
            title={
              detail === "outside"
                ? "Outside budget"
                : detail === "rollover"
                  ? "Rollover"
                  : "Period breakdown"
            }
            onClose={() => showDetail(undefined)}
          >
            <p className="muted">
              {calendarDate(period.start)} –{" "}
              {calendarDate(addDays(period.end, -1), true)}
            </p>
            {detail === "outside" ? (
              <>
                <strong className="home-detail-total">{fmt(outside)}</strong>
                {!sections.outside.length && (
                  <p>No purchases outside your budget this period.</p>
                )}
                {sections.outside.map((row) => (
                  <button
                    className="home-drill"
                    key={row.categoryId}
                    onClick={() =>
                      go("transactions", planQuery(data, result, row))
                    }
                  >
                    <span>{row.name}</span>
                    <strong>{fmt(row.spent)}</strong>
                    <ChevronRight aria-hidden />
                  </button>
                ))}
              </>
            ) : detail === "rollover" ? (
              <>
                <strong className="home-detail-total">{fmt(carry)}</strong>
                <p>These amounts carried over from the previous period.</p>
                {sections.budgets
                  .filter((row) => row.carry !== 0)
                  .map((row) => (
                    <button
                      className="home-drill"
                      key={row.budgetId}
                      onClick={() => openPlan(go, row.categories[0])}
                    >
                      <span>{row.name}</span>
                      <strong>{fmt(row.carry)}</strong>
                      <ChevronRight aria-hidden />
                    </button>
                  ))}
              </>
            ) : (
              <>
                <dl className="home-breakdown">
                  {[
                    ["Spending limits", target],
                    ["Rollover", carry],
                    ["Spent in budget", spent],
                    ["Left in budget", remaining],
                    ["Outside budget", outside],
                    ["From envelopes", result.envelopeSpent ?? 0],
                  ].map(([name, amount]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{fmt(Number(amount))}</dd>
                    </div>
                  ))}
                </dl>
                <p>
                  Limits track spending. Only protected payments and funded
                  envelopes set cash aside.
                </p>
              </>
            )}
            <button className="primary" onClick={() => openPlan(go)}>
              Open budget <ArrowRight />
            </button>
          </SidePanel>
        )}
      </div>
    </div>
  );
}
