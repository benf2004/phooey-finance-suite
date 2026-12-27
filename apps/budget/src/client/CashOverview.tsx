import { lazy, Suspense, useMemo } from "react";
import { ArrowUpRight } from "lucide-react";
import { dashboardCash } from "./dashboard";
import { calendarDate, money } from "./format";
import { useBudget } from "./workspace";

const ReportChart = lazy(async () => ({
  default: (await import("./ReportChart")).ReportChart,
}));

export function CashOverview() {
  const { data, result, today, go, darkMode } = useBudget();
  const { currency, report } = result;
  const points = useMemo(
    // Only plot dates with cash history. A new account may have just one closing balance.
    () => dashboardCash(data, result, today).filter((p) => p.amount !== null),
    [data, result, today],
  );
  const last = points.at(-1);
  const first = points[0];
  const change =
    first?.amount != null && last?.amount != null && first !== last
      ? last.amount - first.amount
      : null;
  const withYear = report.start.slice(0, 4) !== report.end.slice(0, 4);
  return (
    <section className="home-widget home-cash">
      <div className="home-section-head">
        <h2>Cash balance</h2>
        <button
          className="home-more"
          onClick={() => go("accounts")}
          aria-label="View accounts"
          title="View accounts"
        >
          <ArrowUpRight aria-hidden />
        </button>
      </div>
      {last?.amount != null ? (
        <>
          <div className="cash-summary">
            <div>
              <strong>{money(last.amount, currency)}</strong>
              <small>
                {last.date === today ? "Today" : calendarDate(last.date, true)}
              </small>
            </div>
            {change !== null && (
              <div className="cash-change">
                <span
                  className={
                    change > 0 ? "positive-value" : change < 0 ? "negative" : ""
                  }
                >
                  {change > 0 ? "+" : ""}
                  {money(change, currency)}
                  {first.amount !== null && first.amount > 0 && (
                    <b>
                      {change > 0 ? "+" : ""}
                      {((100 * change) / first.amount).toFixed(2)}%
                    </b>
                  )}
                </span>
                <small>Since {calendarDate(first.date, withYear)}</small>
              </div>
            )}
          </div>
          {points.length > 1 && (
            <div className="cash-plot">
              <Suspense fallback={null}>
                <ReportChart
                  key={String(darkMode)}
                  label={
                    "Cash balance through " +
                    calendarDate(last.date, true) +
                    ", " +
                    money(last.amount, currency)
                  }
                  currency={currency}
                  labels={points.map((p) => calendarDate(p.date, withYear))}
                  series={[
                    {
                      name: "Cash balance",
                      token: "--cash-line",
                      area: true,
                      points: points.map((p) => p.amount),
                    },
                  ]}
                />
              </Suspense>
            </div>
          )}
        </>
      ) : (
        <div className="home-empty">
          <p>
            {report.start > today
              ? "Cash history ends today."
              : "No cash balance recorded for these dates."}
          </p>
        </div>
      )}
    </section>
  );
}
