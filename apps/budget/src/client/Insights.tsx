import { useMemo, useState } from "react";
import { ArrowLeftRight, BookmarkPlus, Download, X } from "lucide-react";
import { useBudget } from "./workspace";
import {
  money,
  downloadCSV,
  describeError,
  calendarRange,
  calendarMonth,
} from "./format";
import { inputFor } from "../currency";
import { matchingPurchases, type SpendingGroup } from "./reports-data";
import type { Data, Filters, Result, Transaction } from "../model";
import { calculate } from "../engine";
import { previousReportDates } from "./report-range";
import { allocations } from "../engine-reports";
import { pathAt } from "../planning";
import type { View } from "../wealth";
import { Dialog } from "./shared";
export type Drill = (
  rows: Transaction[],
  categoryId?: string | string[],
) => void;
export type DonutSlice = {
  id: string;
  name: string;
  amount: number;
  color: string;
  start: number;
  portion: number;
};
export function donutSlices(
  rows: Pick<DonutSlice, "id" | "amount" | "name" | "color">[],
) {
  const positive = rows.reduce((sum, r) => sum + Math.max(0, r.amount), 0);
  let spent = 0;
  return rows
    .filter((row) => row.amount > 0)
    .map((row) => {
      const start = spent / positive;
      spent += row.amount;
      return { ...row, start, portion: row.amount / positive };
    });
}
export function DonutChart({
  result,
  group,
  drill,
  slices,
  active,
  highlight,
  setFocused,
}: {
  result: Result;
  group: SpendingGroup;
  drill: Drill;
  slices: DonutSlice[];
  active?: string;
  highlight: (id?: string) => void;
  setFocused: (id?: string) => void;
}) {
  if (!slices.length)
    return <p className="rp-note">No positive spending in this period.</p>;
  function showPurchases(id: string) {
    drill(
      matchingPurchases(result.report, group, id),
      group === "category" ? id : undefined,
    );
  }
  const current = slices.find((s) => s.id === active);
  const amount = money(
    current?.amount ?? result.report.expenses,
    result.currency,
  );
  const refunds =
    slices.reduce((sum, s) => sum + s.amount, 0) !== result.report.expenses;
  return (
    <>
      <div className="donut-chart">
        <svg
          viewBox="-105 -105 210 210"
          role="img"
          aria-label={"Positive spending by " + group}
        >
          {slices.map((slice) => {
            const gap =
              slices.length === 1 ? 0 : Math.min(0.003, slice.portion / 6);
            const length = slice.portion - gap;
            return (
              <circle
                key={slice.id}
                r="80"
                fill="none"
                stroke={slice.color}
                strokeWidth="33"
                pathLength="1"
                strokeDasharray={length + " " + (1 - length)}
                strokeDashoffset={-slice.start - gap / 2}
                transform="rotate(-90)"
                className={
                  current
                    ? current.id === slice.id
                      ? "highlight"
                      : "dim"
                    : undefined
                }
                onPointerEnter={() => highlight(slice.id)}
                onPointerLeave={() => highlight()}
                onClick={() => showPurchases(slice.id)}
              >
                <title>
                  {[
                    slice.name,
                    money(slice.amount, result.currency),
                    (slice.portion * 100).toFixed(1) + "%",
                  ].join(" · ")}
                </title>
              </circle>
            );
          })}
        </svg>
        <div className="donut-total">
          <span>{current?.name ?? "Net spending"}</span>
          <strong style={{ fontSize: Math.min(9, 83 / amount.length) + "cqi" }}>
            {amount}
          </strong>
          {current && <span>{(100 * current.portion).toFixed(1)}%</span>}
        </div>
      </div>
      <div
        className="donut-legend"
        role="group"
        aria-label={"Spending shares by " + group}
      >
        {slices.map(({ id, name, color, portion, amount }) => {
          const share = (portion * 100).toFixed(1) + "%";
          return (
            <button
              key={id}
              className={active === id ? "active-slice" : undefined}
              aria-label={[
                name,
                share,
                money(amount, result.currency),
                "view purchases",
              ].join(", ")}
              onPointerEnter={() => highlight(id)}
              onPointerLeave={() => highlight()}
              onFocus={() => setFocused(id)}
              onBlur={() => setFocused()}
              onClick={() => showPurchases(id)}
            >
              <i aria-hidden="true" style={{ backgroundColor: color }} />
              <span>{name}</span>
              <span>{share}</span>
            </button>
          );
        })}
      </div>
      {refunds && (
        <small className="donut-refunds">
          Shares exclude net refunds. The total includes them.
        </small>
      )}
    </>
  );
}
export function pivot(
  data: Data,
  result: Result,
  row: View["dimension"],
  column: View["column"],
) {
  type Cell = {
    amount: number;
    transactions: Set<Transaction>;
    categories: Set<string>;
  };
  const grid = new Map<string, Map<string, Cell>>(),
    columns = new Set<string>();
  for (const t of result.report.transactions) {
    if (t.type !== "expense") continue;
    for (const part of allocations(t)) {
      const fields = {
        category: part.categoryId
          ? pathAt(data.categories, part.categoryId, t.date)
          : "Uncategorized",
        account:
          data.accounts.find((a) => a.id === t.accountId)?.name ?? "Unknown",
        payee: t.payee,
        month: t.date.slice(0, 7),
        type: t.type,
      };
      const name = fields[row],
        col = fields[column];
      columns.add(col);
      if (!grid.has(name)) grid.set(name, new Map());
      const line = grid.get(name)!;
      if (!line.has(col))
        line.set(col, {
          amount: 0,
          transactions: new Set(),
          categories: new Set(),
        });
      const cell = line.get(col)!;
      cell.amount -= part.amount;
      cell.transactions.add(t);
      cell.categories.add(part.categoryId);
    }
  }
  return { grid, columns: [...columns].sort() };
}
export function usePreviousReport(result: Result, filters: Filters) {
  const { data } = useBudget();
  const {
    report: { start, end },
    currency,
  } = result;
  return useMemo(() => {
    const dates = previousReportDates({ start, end });
    return calculate(data, dates.end, {
      ...filters,
      ...dates,
      currency,
      horizon: 1,
    });
  }, [data, start, end, currency, filters]);
}

function percentChange(a: number, b: number) {
  return !b
    ? a
      ? "New"
      : "—"
    : (((a - b) / Math.abs(b)) * 100).toFixed(1) + "%";
}
const dimensions = {
  category: "Category",
  account: "Account",
  payee: "Payee",
  month: "Month",
  type: "Type",
};
function axisLabel(axis: View["dimension"], value: string) {
  return axis === "month" ? calendarMonth(value) : value || "Unknown";
}
export function Pivot({
  result,
  filters,
  drill,
  update,
}: {
  result: Result;
  filters: Filters;
  drill: Drill;
  update: (patch: Filters) => void;
}) {
  const { data, save, open, close, edit, notice } = useBudget(),
    r = result.report,
    c = result.currency;
  const [row, rows] = useState<View["dimension"]>("category"),
    [column, cols] = useState<View["column"]>("month"),
    [heat, toggle] = useState(true);
  const prior = usePreviousReport(result, filters);
  const { grid, columns } = useMemo(
    () => pivot(data, result, row, column),
    [data, result, row, column],
  );
  // Each row already identifies a month when the time axis is vertical.
  const compare = row !== "month";
  const baseline = useMemo(
    () => (compare ? pivot(data, prior, row, column).grid : undefined),
    [data, prior, row, column, compare],
  );
  const keys = [...new Set([...grid.keys(), ...(baseline?.keys() ?? [])])];
  keys.sort((a, b) => a.localeCompare(b));
  const showTotal = columns.length !== 1;
  const columnLabels = columns.map((name) => axisLabel(column, name));
  const columnTotals = new Map<string, number>();
  let peak = 1;
  for (const line of grid.values()) {
    for (const [name, cell] of line) {
      columnTotals.set(name, (columnTotals.get(name) ?? 0) + cell.amount);
      peak = Math.max(peak, Math.abs(cell.amount));
    }
  }
  const total = (values: Map<string, { amount: number }>) =>
    [...values.values()].reduce((s, v) => s + v.amount, 0);
  function swap() {
    rows(column);
    cols(row);
  }
  function axis(
    label: string,
    value: View["dimension"],
    other: View["dimension"],
    set: (v: View["dimension"]) => void,
  ) {
    return (
      <label>
        {label}
        <select
          value={value}
          onChange={(event) => {
            const next = event.target.value as View["dimension"];
            if (next === other) swap();
            else set(next);
          }}
        >
          {Object.entries(dimensions).map(([key, title]) =>
            key !== "type" || value === "type" ? (
              <option key={key} value={key}>
                {title}
              </option>
            ) : null,
          )}
        </select>
      </label>
    );
  }
  function saveView() {
    let name = "";
    open(
      <Dialog
        title="Save spending pivot"
        close={close}
        onSave={() =>
          save({
            kind: "view",
            value: {
              id: crypto.randomUUID(),
              name,
              dimension: row,
              column,
              currency: c,
              heatmap: heat,
              categoryId: filters.categoryId,
              accountId: filters.accountId,
            },
          })
        }
      >
        <label>
          Name
          <input
            required
            data-focus
            onChange={(e) => (name = e.target.value)}
          />
        </label>
        <p>Share this layout, account and category with your household.</p>
      </Dialog>,
    );
  }
  return (
    <div className="rp-pivot">
      <div className="rp-pivot-tools">
        <div className="rp-axes">
          {axis("Rows", row, column, rows)}
          <button
            aria-label="Swap rows and columns"
            title="Swap rows and columns"
            onClick={swap}
          >
            <ArrowLeftRight aria-hidden="true" />
          </button>
          {axis("Columns", column, row, cols)}
        </div>
        <div className="rp-actions">
          <label className="check">
            <input
              type="checkbox"
              checked={heat}
              onChange={(e) => toggle(e.target.checked)}
            />
            Heatmap
          </label>
          {edit && (
            <button onClick={saveView}>
              <BookmarkPlus aria-hidden="true" />
              Save view
            </button>
          )}
          <button
            disabled={!grid.size}
            onClick={() =>
              downloadCSV("spending-pivot.csv", [
                [row, ...columns, "Total " + c],
                ...[...grid]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([k, v]) => [
                    k,
                    ...columns.map((col) =>
                      inputFor(v.get(col)?.amount ?? 0, c),
                    ),
                    inputFor(total(v), c),
                  ]),
              ])
            }
          >
            <Download aria-hidden="true" /> Export pivot
          </button>
        </div>
      </div>
      {!!data.views?.length && (
        <div className="rp-saved" role="group" aria-label="Saved views">
          Saved views
          {data.views.map((v) => (
            <span key={v.id}>
              <button
                onClick={() => {
                  rows(v.dimension);
                  cols(v.column);
                  toggle(v.heatmap);
                  update({
                    currency: v.currency,
                    accountId: v.accountId,
                    categoryId: v.categoryId,
                  });
                }}
              >
                {v.name}
              </button>
              {edit && (
                <button
                  aria-label={"Remove " + v.name}
                  onClick={() =>
                    save({
                      kind: "removeValue",
                      collection: "views",
                      id: v.id,
                    }).catch((e) => notice(describeError(e)))
                  }
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {keys.length ? (
        <>
          <div
            className="rp-scroll"
            role="region"
            aria-label="Pivot table"
            tabIndex={0}
          >
            <table aria-label={"Spending by " + row + " and " + column}>
              <thead>
                <tr>
                  <th scope="col">{dimensions[row]}</th>
                  {columns.map((k, i) => (
                    <th scope="col" key={k}>
                      {columnLabels[i]}
                    </th>
                  ))}
                  {showTotal && <th scope="col">Total</th>}
                  {compare && !showTotal && <th scope="col">Previous</th>}
                  {compare && <th scope="col">Change</th>}
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => {
                  const line = grid.get(k);
                  const before = baseline?.get(k);
                  const name = axisLabel(row, k);
                  const amount = line ? total(line) : 0;
                  const previous = before ? total(before) : 0;
                  return (
                    <tr key={k}>
                      <th scope="row">{name}</th>
                      {columns.map((col, i) => {
                        const cell = line?.get(col);
                        return (
                          <td
                            key={col}
                            style={
                              heat && cell
                                ? {
                                    backgroundColor: `color-mix(in srgb, var(--blue) ${(Math.abs(cell.amount) / peak) * 18}%, var(--paper))`,
                                  }
                                : undefined
                            }
                          >
                            {cell ? (
                              <button
                                className="rp-link"
                                aria-label={[
                                  name,
                                  columnLabels[i],
                                  money(cell.amount, c),
                                  "view purchases",
                                ].join(", ")}
                                onClick={() =>
                                  drill(
                                    [...cell.transactions],
                                    [...cell.categories],
                                  )
                                }
                              >
                                {money(cell.amount, c)}
                              </button>
                            ) : (
                              "—"
                            )}
                          </td>
                        );
                      })}
                      {showTotal && (
                        <td>
                          <strong>{money(amount, c)}</strong>
                        </td>
                      )}
                      {compare && !showTotal && <td>{money(previous, c)}</td>}
                      {compare && (
                        <td className="muted">
                          {percentChange(amount, previous)}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  {columns.map((col) => (
                    <td key={col}>{money(columnTotals.get(col)!, c)}</td>
                  ))}
                  {showTotal && <td>{money(r.expenses, c)}</td>}
                  {compare && !showTotal && (
                    <td>{money(prior.report.expenses, c)}</td>
                  )}
                  {compare && (
                    <td>{percentChange(r.expenses, prior.report.expenses)}</td>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
          {compare && (
            <small>
              Change compares spending with{" "}
              {calendarRange(prior.report.start, prior.report.end)}. “New” means
              the previous total was zero.
            </small>
          )}
        </>
      ) : (
        <p className="rp-note">No posted expenses match these filters.</p>
      )}
    </div>
  );
}
