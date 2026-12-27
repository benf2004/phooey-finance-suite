import { ArrowUpRight } from "lucide-react";
import { planQuery, type spendingPlan } from "../named";
import { categoryAppearance } from "./CategoryIcon";
import { money, reportQuery } from "./format";
import { useBudget } from "./workspace";

export function TopSpending({
  plan,
}: {
  plan?: ReturnType<typeof spendingPlan>;
}) {
  const { data, result, go } = useBudget();
  const { report, currency } = result;
  const budget = plan?.budgets.length ? plan : undefined;
  const rows = budget
    ? budget.budgetCategories.map((row) => ({
        id: row.categoryId,
        name: row.name,
        amount: row.spent,
        visit: () => go("transactions", planQuery(data, result, row)),
      }))
    : report.categories.map(({ id, name, amount }) => ({
        id,
        name,
        amount,
        visit: () =>
          go(
            "transactions",
            reportQuery(
              data,
              report.transactions.filter((t) => t.type === "expense"),
              currency,
              id,
            ),
          ),
      }));
  // A net refund isn't a slice of spending. Keep it in the budget totals.
  const spending = rows
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  const total = spending.reduce((n, r) => n + r.amount, 0);
  const net = rows.reduce((n, r) => n + r.amount, 0);
  let offset = 0;
  const top = spending.slice(0, 3).map((row) => {
    const category = data.categories.find((c) => c.id === row.id) ?? row;
    const { color } = categoryAppearance({
      category,
      categories: data.categories,
      day: report.end,
    });
    const start = offset;
    const share = (row.amount / total) * 100;
    offset += share;
    return { ...row, color, share, start };
  });
  return (
    <section className="home-widget home-top">
      <div className="home-section-head">
        <h2>Top spending categories</h2>
        <button
          className="home-more"
          onClick={() => go("reports")}
          title="Spending reports"
          aria-label="Spending reports"
        >
          <ArrowUpRight aria-hidden />
        </button>
      </div>
      {top.length ? (
        <>
          <div className="home-donut">
            <svg viewBox="0 0 100 100" aria-hidden>
              <circle cx="50" cy="50" r="44" stroke="var(--line)" />
              {top.map((row) => (
                <circle
                  key={row.id}
                  cx="50"
                  cy="50"
                  r="44"
                  pathLength="100"
                  stroke={row.color}
                  strokeDasharray={row.share + " 100"}
                  strokeDashoffset={-row.start}
                />
              ))}
            </svg>
            <small>{budget ? "In budget" : "Spending"}</small>
            <strong>{money(net, currency)}</strong>
          </div>
          {net !== total && (
            <small className="muted">
              Shares exclude categories with net refunds.
            </small>
          )}
          {top.map((row) => (
            <button key={row.id} className="home-category" onClick={row.visit}>
              <i style={{ backgroundColor: row.color }} />
              <span>{row.name}</span>
              <small>{row.share < 0.5 ? "<1" : Math.round(row.share)}%</small>
              <strong>{money(row.amount, currency)}</strong>
            </button>
          ))}
        </>
      ) : (
        <p className="home-empty">
          {budget
            ? "No spending in budget yet."
            : "No spending for these dates."}
        </p>
      )}
    </section>
  );
}
