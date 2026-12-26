import { Select } from "../../../../packages/shared/Select";
import { useState } from "react";
import { ListFilter } from "lucide-react";
import type { Filters, Result } from "../model";
import { allocations } from "../engine-reports";
import { pathAt } from "../planning";
import { CategoryIcon } from "./CategoryIcon";
import { calendarRange, money } from "./format";
import { usePreviousReport, type Drill } from "./Insights";
import { categoryOptions, matchingOptions } from "./picker-options";
import { matchingPurchases, type reportLimits } from "./reports-data";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";

type Preferences = {
  watch: string[];
  income?: string;
  tax?: string;
  savings?: string;
};

export function watchPreferences(
  raw: string | null,
  ids: Set<string>,
): Preferences {
  try {
    const prefs = JSON.parse(raw ?? "{}");
    const valid = (id: unknown): id is string =>
      typeof id === "string" && ids.has(id);
    // Older reports stored a single category under the same household/user key.
    const watch = Array.isArray(prefs.watch) ? prefs.watch : [prefs.watch];
    return {
      watch: [...new Set<string>(watch.filter(valid))],
      income: valid(prefs.income) ? prefs.income : undefined,
      tax: valid(prefs.tax) ? prefs.tax : undefined,
      savings: valid(prefs.savings) ? prefs.savings : undefined,
    };
  } catch {
    return { watch: [] };
  }
}

function WatchSettings({
  current,
  day,
  save,
}: {
  current: string[];
  day: string;
  save: (watch: string[]) => void;
}) {
  const { data, close } = useBudget();
  const [selected, setSelected] = useState(current);
  const [query, search] = useState("");
  const options = categoryOptions(data.categories, data.categories, day);
  const matches = matchingOptions(options, query);
  return (
    <Dialog
      title="Watch categories"
      close={close}
      action="Save watchlist"
      onSave={async () => save(selected)}
    >
      <input
        aria-label="Search categories"
        data-focus
        type="search"
        placeholder="Search categories"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="plan-picks rp-watch-picks">
        {matches.map(({ value, path, category }) => (
          <label className="check" key={value}>
            <input
              type="checkbox"
              checked={selected.includes(value)}
              onChange={(e) =>
                setSelected(
                  e.target.checked
                    ? [...selected, value]
                    : selected.filter((id) => id !== value),
                )
              }
            />
            <CategoryIcon
              category={category}
              categories={data.categories}
              day={day}
            />
            {path}
          </label>
        ))}
        {!matches.length && <small>No matching categories.</small>}
      </div>
      {selected.length ? (
        <div className="row">
          <small>{selected.length} selected</small>
          <button
            type="button"
            className="rp-link"
            onClick={() => setSelected([])}
          >
            Clear selection
          </button>
        </div>
      ) : (
        <small>
          With no selection, the watchlist shows up to three categories with the
          most spending.
        </small>
      )}
    </Dialog>
  );
}

function Rates({
  report,
  prefs,
  save,
}: {
  report: Result["report"];
  prefs: Preferences;
  save: (prefs: Preferences) => void;
}) {
  const { data } = useBudget();
  const spent = (id: string) =>
    report.categories.find((c) => c.id === id)?.amount ?? 0;
  const income = prefs.income
    ? report.transactions
        .filter((t) => t.type === "income")
        .flatMap(allocations)
        .filter((s) => s.categoryId === prefs.income)
        .reduce((s, item) => s + item.amount, 0)
    : report.income;
  const percentage = (value: number) =>
    income > 0 ? ((value / income) * 100).toFixed(1) + "%" : "—";
  return (
    <details className="rp-details rp-rates">
      <summary>Tax and savings rates</summary>
      {(["income", "tax", "savings"] as const).map((key) => (
        <label key={key}>
          {key[0].toUpperCase() + key.slice(1)} category
          <Select
            value={prefs[key] ?? ""}
            onChange={(choice) => save({ ...prefs, [key]: choice })}
            options={[
              {
                value: "",
                label:
                  key === "income"
                    ? "All income"
                    : key === "savings"
                      ? "Income minus expenses"
                      : "None",
              },
              ...data.categories.map((c) => ({
                value: c.id,
                label: pathAt(data.categories, c.id, report.end),
              })),
            ]}
          />
        </label>
      ))}
      {income <= 0 ? (
        <small>No positive income matches this selection.</small>
      ) : (
        <>
          {prefs.tax && (
            <div>
              Average tax rate <strong>{percentage(spent(prefs.tax))}</strong>
            </div>
          )}
          <div>
            Savings rate{" "}
            <strong>
              {percentage(
                prefs.savings ? spent(prefs.savings) : income - report.expenses,
              )}
            </strong>
          </div>
        </>
      )}
    </details>
  );
}

export function Watch({
  result,
  filters,
  drill,
  plan,
}: {
  result: Result;
  filters: Filters;
  drill: Drill;
  plan?: ReturnType<typeof reportLimits>;
}) {
  const { household, session, data, open } = useBudget();
  const key = "budget-watch:" + household.id + ":" + session.userId;
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const [prefs, change] = useState(() =>
    watchPreferences(
      typeof window === "undefined" ? null : localStorage.getItem(key),
      new Set(categories.keys()),
    ),
  );
  function save(next: Preferences) {
    localStorage.setItem(key, JSON.stringify(next));
    change(next);
  }
  const { report, currency } = result;
  const previous = usePreviousReport(result, filters).report;
  const current = new Map(report.categories.map((c) => [c.id, c.amount]));
  const prior = new Map(previous.categories.map((c) => [c.id, c.amount]));
  const selected = prefs.watch.filter((id) => categories.has(id));
  const watch = selected.length
    ? selected
    : report.categories
        .filter((c) => c.amount > 0 && categories.has(c.id))
        .slice(0, 3)
        .map((c) => c.id);
  const fmt = (amount: number) => money(amount, currency);
  return (
    <div className="rp-watch">
      <div className="rp-watch-heading">
        <span>
          {selected.length ? "Selected categories" : "Top spending categories"}
        </span>
        {!!categories.size && (
          <button
            className="rp-link"
            onClick={() =>
              open(
                <WatchSettings
                  current={selected}
                  day={report.end}
                  save={(watch) => save({ ...prefs, watch })}
                />,
              )
            }
          >
            <ListFilter aria-hidden="true" />
            Edit categories
          </button>
        )}
      </div>
      {!watch.length && (
        <p className="rp-note">
          {categories.size
            ? "No category spending in this range. Choose categories to track even when spending is zero."
            : "Add a category in Organize to start your watchlist."}
        </p>
      )}
      {watch.map((id) => {
        const name = pathAt(data.categories, id, report.end);
        const amount = current.get(id) ?? 0;
        const before = prior.get(id) ?? 0;
        const delta = amount - before;
        const limit = plan?.get(id);
        return (
          <div className="rp-watch-item" key={id}>
            <div className="rp-watch-line">
              <span className="spending-label">
                <CategoryIcon
                  category={categories.get(id)!}
                  categories={data.categories}
                  day={report.end}
                />
                {name}
              </span>
              {current.has(id) ? (
                <button
                  className="rp-link"
                  aria-label={
                    "Watchlist, " +
                    name +
                    " " +
                    fmt(amount) +
                    ", view purchases"
                  }
                  onClick={() =>
                    drill(matchingPurchases(report, "category", id), id)
                  }
                >
                  {fmt(amount)}
                </button>
              ) : (
                <strong>{fmt(amount)}</strong>
              )}
            </div>
            <div className="rp-watch-line rp-watch-detail">
              <span>Previously {fmt(before)}</span>
              <span
                className={
                  delta > 0 ? "debit" : delta < 0 ? "credit" : undefined
                }
              >
                {delta
                  ? fmt(Math.abs(delta)) + (delta > 0 ? " more" : " less")
                  : "No change"}
              </span>
            </div>
            {limit && (
              <div className="rp-watch-limit">
                {limit.available > 0 && (
                  <div className="rp-watch-track" aria-hidden="true">
                    <div
                      style={{
                        width:
                          Math.min(
                            100,
                            Math.max(
                              0,
                              (1 - limit.remaining / limit.available) * 100,
                            ),
                          ) + "%",
                        background:
                          limit.remaining < 0 ? "var(--red)" : "var(--blue)",
                      }}
                    />
                  </div>
                )}
                <small className={limit.remaining < 0 ? "negative" : undefined}>
                  {fmt(Math.abs(limit.remaining))}{" "}
                  {limit.remaining < 0 ? "over" : "left"}
                </small>
              </div>
            )}
          </div>
        );
      })}
      {!!watch.length && (
        <small>
          Compared with {calendarRange(previous.start, previous.end)}
        </small>
      )}
      <Rates prefs={prefs} report={report} save={save} />
    </div>
  );
}
