import { Select } from "../../../../packages/shared/Select";
import { isValued } from "../../../../packages/shared/account-kinds";
import { useState, useMemo } from "react";
import {
  BriefcaseBusiness,
  Receipt,
  Search,
  ArrowRight,
  ArrowUpRight,
  ArrowDownRight,
  Plus,
  Landmark,
  ChartNoAxesCombined,
  Wallet,
  House,
  Car,
  Gem,
  CreditCard,
  Eye,
  ChartLine,
  Upload,
  RefreshCw,
  ChevronRight,
  TriangleAlert,
} from "lucide-react";
import { Dialog } from "./shared";
import { Bank } from "./Imports";
import { AssetDetails, Activity } from "./AssetDetails";
import { useBudget } from "./workspace";
import { parseCurrency } from "../currency";
import { AccountForm, Accounts, Reconcile } from "./Accounts";
import {
  includedAsset,
  observation,
  valuation,
  type Asset,
  type Rate,
} from "../wealth";
import { money, describeError, calendarDate } from "./format";
import { request } from "../api";
import { ReportChart } from "./ReportChart";
import { IconBadge } from "./CategoryIcon";
import { AccountIcon } from "./LedgerIcons";
import {
  datedWealth,
  wealthHistory,
  previewPrices,
  projectionSeries,
  type Snapshot,
  type WealthRow,
  type PricePreview,
} from "./wealth-view";
import "./wealth.css";
import { AssetForm, assetTypes } from "./AssetForm";
const uid = () => crypto.randomUUID();
function Rates({ currency, asOf }: { currency: string; asOf: string }) {
  const { data, close, save } = useBudget();
  const base = data.settings.currency;
  const [from, set] = useState(currency),
    [date, day] = useState(asOf),
    [rate, value] = useState("");
  const to = from === currency ? base : currency;
  return (
    <Dialog
      title="Exchange rate"
      close={close}
      onSave={() =>
        save({
          kind: "rate",
          value: { id: uid(), date, from, to, value: rate, source: "manual" },
        })
      }
    >
      <label>
        Conversion
        <Select
          value={from}
          onChange={(choice) => {
            set(choice);
            value("");
          }}
          options={[
            { value: currency, label: `${currency} to ${base}` },
            { value: base, label: `${base} to ${currency}` },
          ]}
        />
      </label>
      <div className="pair">
        <label>
          1 {from} in {to}
          <input
            inputMode="decimal"
            value={rate}
            onChange={(e) => value(e.target.value)}
            required
          />
        </label>
        <label>
          Effective date
          <input
            type="date"
            required
            value={date}
            onChange={(e) => day(e.target.value)}
          />
        </label>
      </div>
      <small>
        Manual rates take priority over{" "}
        <a href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html">
          ECB reference rates
        </a>{" "}
        from the effective date until removed.
      </small>
    </Dialog>
  );
}

const groups = {
  accounts: ["Accounts", Landmark, "#2661d7"],
  holding: ["Investments", ChartNoAxesCombined, "#0b836a"],
  property: ["Property", House, "#7647c2"],
  vehicle: ["Vehicles", Car, "#277ea6"],
  other: ["Other assets", Gem, "#aa4e14"],
  loan: ["Debts", CreditCard, "#bc4d34"],
} as const;
type Group = keyof typeof groups;
function groupOf(row: WealthRow): Group {
  if (row.debt) return "loan";
  if (row.account) {
    if (row.account.kind === "vehicle") return "vehicle";
    if (row.account.kind === "real_asset") return "other";
    return "accounts";
  }
  const kind = row.asset.kind;
  return kind === "holding" || kind === "property" || kind === "vehicle"
    ? kind
    : "other";
}
function rowLabel(row: WealthRow) {
  if (row.value === null)
    return row.account ? "Missing balance" : "Missing price";
  if (row.amount === null) return "Missing rate";
  return "";
}
const displayDate = (d: string) => calendarDate(d, true);
const signed = (value: number | null, c: string) =>
  (value !== null && value > 0 ? "+" : "") + money(value, c);

function Breakdown({
  snapshot,
  previous,
  mode,
}: {
  snapshot: Snapshot;
  previous?: Snapshot;
  mode: "Net worth" | "Assets" | "Debts" | "Change";
}) {
  const { data, close, open } = useBudget();
  const c = data.settings.currency;
  const rows = snapshot.rows.filter((r) =>
    mode === "Assets" ? !r.debt : mode === "Debts" ? r.debt : true,
  );
  const total =
    mode === "Assets"
      ? snapshot.assets
      : mode === "Debts"
        ? snapshot.debts
        : snapshot.total;
  function key(row: WealthRow) {
    return row.asset ? "asset-" + row.asset.id : "account-" + row.account.id;
  }
  const prior = new Map(previous?.rows.map((row) => [key(row), row]));
  const delta = !!previous;
  const all = delta
    ? [
        ...rows,
        ...[...prior.values()].filter(
          (r) => !rows.some((x) => key(r) === key(x)),
        ),
      ]
    : rows;
  return (
    <Dialog title={mode + " · " + displayDate(snapshot.day)} close={close}>
      {previous && (
        <p>
          From {money(previous.total, c)} on {displayDate(previous.day)} to{" "}
          {money(total, c)} on {displayDate(snapshot.day)}.
        </p>
      )}
      {[previous, snapshot].map(
        (s) =>
          s?.estimated && (
            <small key={s.day}>
              {displayDate(s.day)} ·{" "}
              {s.omitted.length
                ? "No balance history for " +
                  s.omitted.map((a) => a.name).join(", ") +
                  ". These accounts are left out."
                : "Estimated from posted transactions and recorded balances."}
            </small>
          ),
      )}
      <div className="worth-items">
        {all.map((row) => {
          const before = prior.get(key(row));
          const from = before ? before.amount : 0;
          const to = rows.includes(row) ? row.amount : 0;
          const amount = delta
            ? from === null || to === null
              ? null
              : to - from
            : to;
          return (
            <button
              key={key(row)}
              onClick={() =>
                open(
                  <ItemDetails
                    row={row}
                    day={rows.includes(row) ? snapshot.day : previous!.day}
                  />,
                )
              }
            >
              <span>
                {row.name}
                <small>
                  {previous?.omitted.some((a) => a.id === row.account?.id)
                    ? "First available balance"
                    : rowLabel(row) ||
                      (row.account && row.reconstructedFrom
                        ? "Estimated"
                        : groups[groupOf(row)][0])}
                </small>
              </span>
              <strong>{delta ? signed(amount, c) : money(amount, c)}</strong>
              <ChevronRight aria-hidden />
            </button>
          );
        })}
        {!all.length && <p>No items on this date.</p>}
      </div>
      <div className="worth-total">
        <b>{mode}</b>
        <strong>
          {previous
            ? signed(
                previous.total === null || total === null
                  ? null
                  : total - previous.total,
                c,
              )
            : money(total, c)}
        </strong>
      </div>
      <small>
        Net worth is the value of your assets less any outstanding debt. Linked
        holdings replace their account balance.
      </small>
    </Dialog>
  );
}

function ManageAsset({ id, day }: { id: string; day: string }) {
  const { data, open } = useBudget();
  const a = data.assets?.find((x) => x.id === id);
  if (!a) return null;
  const outside = !includedAsset(data, a, day);
  return (
    <AssetDetails
      a={a}
      day={day}
      outside={outside}
      addRate={() => open(<Rates currency={a.currency} asOf={day} />)}
    />
  );
}

function ItemDetails({ row, day }: { row: WealthRow; day: string }) {
  const { data, close, edit, open, go } = useBudget();
  const c = data.settings.currency;
  const account = row.account;
  if (row.asset) return <ManageAsset id={row.asset.id} day={day} />;
  const fmt = (n: number | null) => money(n, row.currency);
  const prior = row.account && row.reconstructedFrom;
  const source =
    prior ??
    (account
      ? data.observations
          .filter((o) => o.accountId === account.id && o.date <= day)
          .sort((a, b) => b.date.localeCompare(a.date))[0]
      : undefined);
  const opening = prior?.opening ?? (!source && !account?.providerId);
  return (
    <Dialog title={row.name} close={close}>
      <div className="worth-total">
        <span>
          {displayDate(day)} · {row.currency}
        </span>
        <strong>{fmt(row.value)}</strong>
      </div>
      {row.currency !== c && (
        <small>Household value · {money(row.amount, c)}</small>
      )}
      {rowLabel(row) && (
        <div className="worth-problem">
          {rowLabel(row)}
          {edit && row.value !== null && (
            <button
              className="quiet"
              onClick={() => open(<Rates currency={row.currency} asOf={day} />)}
            >
              Add rate
            </button>
          )}
        </div>
      )}
      {account && (
        <>
          <p>
            {opening ? "Opening balance on " : "Balance recorded on "}
            {displayDate(source?.date ?? account.date)} ·{" "}
            {fmt(source?.balance ?? account.balance)}
          </p>
          <small>
            {isValued(account.kind)
              ? account.kind === "vehicle"
                ? "Estimated from the last recorded value using your depreciation settings."
                : "The most recent dated value carries forward."
              : prior
                ? "Estimated by working backward from this balance using posted transactions."
                : "Includes posted transactions through " +
                  displayDate(day) +
                  "."}
          </small>
          <div className="row">
            {isValued(account.kind) ? (
              edit &&
              !account.archived && (
                <button
                  className="secondary"
                  onClick={() => open(<Reconcile account={account} />)}
                >
                  Update value
                </button>
              )
            ) : (
              <button
                className="secondary"
                onClick={() =>
                  go("transactions", {
                    account: account.id,
                    end: day,
                    status: "posted",
                  })
                }
              >
                View transactions <ArrowRight />
              </button>
            )}
            {edit && (
              <button
                className="quiet"
                onClick={() => open(<AccountForm account={account} />)}
              >
                Edit account
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

function Repair({ snapshot }: { snapshot: Snapshot }) {
  const { edit, open } = useBudget();
  const rows = snapshot.rows.filter((r) => rowLabel(r));
  if (!rows.length) return null;
  return (
    <div className="worth-problem">
      <strong>
        <TriangleAlert aria-hidden />
        Incomplete net worth
      </strong>
      {rows.map((row) => (
        <div key={row.asset?.id ?? row.account?.id}>
          <span>
            {rowLabel(row)} · {row.name} ({row.currency})
          </span>
          {edit && (
            <button
              className="quiet"
              onClick={() =>
                open(
                  row.value !== null ? (
                    <Rates asOf={snapshot.day} currency={row.currency} />
                  ) : row.asset ? (
                    <Activity a={row.asset} asOf={snapshot.day} />
                  ) : (
                    <AccountForm account={row.account} />
                  ),
                )
              }
            >
              {row.value !== null
                ? "Add rate"
                : row.asset
                  ? "Add price"
                  : "Check account"}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Overview({ history }: { history: Snapshot[] }) {
  const { data, edit, open } = useBudget();
  const current = history.at(-1)!,
    previous = history.at(-2)!;
  const { total, assets, debts, day } = current;
  const estimated = history.some((s) => s.estimated && s.total !== null);
  const firstPoint = history.findIndex(
    (s) => s.rows.length && s.total !== null,
  );
  const chart = firstPoint < 0 ? [] : history.slice(firstPoint);
  const c = data.settings.currency;
  const diff =
    total === null || previous.total === null ? null : total - previous.total;
  const inspect = (s: Snapshot) =>
    open(<Breakdown mode="Net worth" snapshot={s} />);
  const watch =
    data.assets?.filter((a) => a.kind === "watch" && a.date <= day) ?? [];
  const inactive =
    data.assets?.filter(
      (a) =>
        a.date > day ||
        (a.kind !== "watch" &&
          !current.rows.some((row) => row.asset?.id === a.id)),
    ) ?? [];
  function inspectUncounted(asset: Asset) {
    open(<ManageAsset id={asset.id} day={day} />);
  }
  return (
    <>
      <div className="worth-metrics">
        {(
          [
            ["Net worth", total, Wallet],
            [
              "Change",
              diff,
              diff === null || diff >= 0 ? ArrowUpRight : ArrowDownRight,
            ],
            ["Assets", assets, Landmark],
            ["Debts", debts, CreditCard],
          ] as const
        ).map(([name, value, Icon]) => (
          <button
            key={name}
            onClick={() =>
              open(
                <Breakdown
                  mode={name}
                  snapshot={current}
                  previous={name === "Change" ? previous : undefined}
                />,
              )
            }
          >
            <span>
              <Icon aria-hidden />
              {name}
            </span>
            <strong
              className={
                name === "Change" && diff !== null
                  ? diff < 0
                    ? "negative"
                    : "positive"
                  : ""
              }
            >
              {name === "Change" ? signed(value, c) : money(value, c)}
            </strong>
            <small>
              {name === "Change"
                ? (diff !== null && (previous.estimated || current.estimated)
                    ? "Estimated since "
                    : "Since ") + displayDate(previous.day)
                : name === "Net worth"
                  ? current.estimated
                    ? "Estimated from available balances"
                    : "Assets less debts"
                  : name === "Assets"
                    ? "Positive balances"
                    : "Outstanding balances"}
            </small>
          </button>
        ))}
      </div>
      <Repair snapshot={current} />
      {current.omitted.length > 0 && (
        <small>
          No balance history on {displayDate(day)} for{" "}
          {current.omitted.map((a) => a.name).join(", ")}. These accounts are
          left out.
        </small>
      )}
      {!current.rows.length && !current.omitted.length ? (
        <div className="pp-empty">
          <h2>What do you own and owe?</h2>
          <p>
            Start with a checking account, investment, property or loan to see
            your net worth.
          </p>
        </div>
      ) : (
        <div className="worth-grid">
          <section className="worth-graph">
            <h2>Net worth over time</h2>
            <small>
              {estimated
                ? "Estimates use posted transactions and skip accounts without balance history."
                : "Balances in " + c + " through " + displayDate(day) + "."}
            </small>
            {chart.filter((s) => s.total !== null).length > 1 ? (
              <ReportChart
                label="Net worth history"
                currency={c}
                labels={chart.map((s) => calendarDate(s.day))}
                series={[
                  {
                    name: "Net worth",
                    token: "--blue",
                    points: chart.map((s) => s.total),
                  },
                ]}
                onSelect={(i) => inspect(chart[i])}
              />
            ) : (
              <p className="empty">
                The chart needs balances on at least two dates. Import older
                posted transactions or add earlier values to see the trend.
              </p>
            )}
            <details>
              <summary>Balances by date</summary>
              <div className="worth-items">
                {history.map((s) => (
                  <button key={s.day} onClick={() => inspect(s)}>
                    <span>
                      {displayDate(s.day)}
                      {s.estimated && s.total !== null && (
                        <small>Estimated</small>
                      )}
                    </span>
                    <strong>
                      {s.total === null ? "Incomplete" : money(s.total, c)}
                    </strong>
                    <ChevronRight aria-hidden />
                  </button>
                ))}
              </div>
            </details>
          </section>
          <section className="worth-groups">
            <h2>Balance breakdown</h2>
            {(Object.keys(groups) as Group[]).map((group) => {
              const [label, Icon, color] = groups[group];
              const items = current.rows.filter(
                (row) => groupOf(row) === group,
              );
              if (!items.length) return null;
              return (
                <div key={group} className="worth-items">
                  <h3>{label}</h3>
                  {items.map((row) => {
                    const v = current.items.find((x) => x.id === row.asset?.id);
                    const date = v?.price?.date ?? day;
                    return (
                      <button
                        key={row.asset?.id ?? row.account?.id}
                        onClick={() =>
                          open(
                            row.account && edit ? (
                              <AccountForm account={row.account} />
                            ) : (
                              <ItemDetails row={row} day={day} />
                            ),
                          )
                        }
                      >
                        {row.account ? (
                          <AccountIcon account={row.account} />
                        ) : (
                          <IconBadge color={color}>
                            <Icon />
                          </IconBadge>
                        )}
                        <span>
                          {row.name}
                          {row.asset?.symbol && " · " + row.asset.symbol}
                          <small>
                            {v?.price &&
                              row.asset?.kind === "holding" &&
                              v.units +
                                " × " +
                                money(v.price.amount, row.currency) +
                                " · "}
                            {rowLabel(row) ||
                              (row.asset?.kind === "loan" && row.asset.months
                                ? (row.asset.annualRate ?? 0) +
                                  "% · " +
                                  row.asset.months +
                                  " months"
                                : displayDate(date))}
                            {row.account &&
                              row.reconstructedFrom &&
                              " · Estimated"}
                            {row.asset?.vehicle &&
                              date < day &&
                              " · Depreciated"}
                            {v?.stale &&
                              row.asset?.kind === "holding" &&
                              " · Stale price"}
                            {row.currency !== c &&
                              " · " + money(row.value, row.currency)}
                            {v?.alert && " · Target reached"}
                          </small>
                        </span>
                        <strong>{money(row.amount, c)}</strong>
                        <ChevronRight aria-hidden />
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </section>
        </div>
      )}
      <ExchangeRates snapshot={current} />
      {!!watch.length && (
        <section className="worth-items">
          <h2>Watchlist</h2>
          <small>Tracked separately from net worth.</small>
          {watch.map((asset) => {
            const v = valuation(data, asset, day);
            return (
              <button key={asset.id} onClick={() => inspectUncounted(asset)}>
                <Eye />
                <span>
                  {asset.name}
                  {asset.symbol && " · " + asset.symbol}
                  <small>
                    {v.price ? displayDate(v.price.date) : "Missing price"}
                    {v.stale && " · Stale price"}
                    {v.alert && " · Target reached"}
                  </small>
                </span>
                <strong>
                  {money(v.price?.amount ?? null, asset.currency)}
                </strong>
                <ChevronRight />
              </button>
            );
          })}
        </section>
      )}
      {!!inactive.length && (
        <details>
          <summary>Other tracked items ({inactive.length})</summary>
          {inactive.map((a) => (
            <div key={a.id} className="worth-other">
              <span>
                {a.name} ·{" "}
                {a.date > day
                  ? "Starts " + displayDate(a.date)
                  : "Linked account excluded"}
              </span>
              <button className="quiet" onClick={() => inspectUncounted(a)}>
                {a.kind === "loan" ? "View loan" : "View values"}
              </button>
              {edit && (
                <button
                  className="quiet"
                  onClick={() => open(<AssetForm item={a} />)}
                >
                  Edit details
                </button>
              )}
            </div>
          ))}
        </details>
      )}
    </>
  );
}

function PriceImport() {
  const { data, close, save, notice } = useBudget();
  const [preview, show] = useState<PricePreview[]>([]);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  async function quotes(file?: File) {
    show([]);
    fail("");
    if (!file) return;
    wait(true);
    try {
      if (file.size > 500000) throw Error("Choose a smaller price file.");
      show(previewPrices(data, await file.text()));
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Dialog
      title="Import prices"
      close={close}
      action="Save prices"
      saveDisabled={busy || !preview.length || preview.some((p) => !p.value)}
      onSave={async () => {
        await save(preview.map((p) => ({ kind: "price", value: p.value! })));
        notice(
          preview.length === 1
            ? "Price saved."
            : preview.length + " prices saved.",
        );
      }}
    >
      <label>
        Price file (CSV)
        <small>
          Use Symbol, Date, Price, Currency in that order. The symbol and
          currency must match an investment or watchlist item.
        </small>
        <input
          type="file"
          data-focus
          disabled={busy}
          accept=".csv"
          onChange={(e) => void quotes(e.currentTarget.files?.[0])}
        />
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!!preview.length && (
        <div className="price-preview">
          <h3>
            Review {preview.length} {preview.length === 1 ? "price" : "prices"}
          </h3>
          {preview.map((p) => (
            <p key={p.line} className={p.error ? "negative" : ""}>
              Row {p.line} · {p.label} {p.error && "— " + p.error}
              {p.override &&
                " · Overridden by manual price from " + displayDate(p.override)}
            </p>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function rateLabel(rate: Rate) {
  const value = rate.value.includes(".")
    ? rate.value.replace(/\.?0+$/, "")
    : rate.value;
  return "1 " + rate.from + " = " + value + " " + rate.to;
}

function ExchangeRates({ snapshot }: { snapshot: Snapshot }) {
  const { data, edit, open, save, household, refresh, demo, notice } =
    useBudget();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const base = data.settings.currency;
  const currencies = new Set(snapshot.rows.map((row) => row.currency));
  currencies.delete(base);
  if (!currencies.size) return null;

  async function refreshRates() {
    fail("");
    wait(true);
    try {
      await request(household.id, "/rates", {});
      await refresh();
      notice("Reference rates updated.");
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  }
  async function removeRate(id: string) {
    fail("");
    try {
      await save({ kind: "removeValue", collection: "rates", id });
    } catch (e) {
      fail(describeError(e));
    }
  }
  return (
    <section className="worth-rates">
      <div className="worth-total">
        <h2>Exchange rates</h2>
        {edit && !demo && (
          <button className="quiet" disabled={busy} onClick={refreshRates}>
            <RefreshCw aria-hidden />
            {busy ? "Refreshing…" : "Refresh ECB rates"}
          </button>
        )}
      </div>
      <small>
        Budget converts foreign balances to {base} for your net worth.
      </small>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {[...currencies].map((currency) => {
        const list = (data.rates ?? []).filter(
          (r) =>
            (r.from === currency && r.to === base) ||
            (r.from === base && r.to === currency),
        );
        const effective = observation(list, snapshot.day);
        return (
          <div key={currency} className="worth-rate">
            {list.length ? (
              <details>
                <summary>
                  {effective ? rateLabel(effective) : currency + " to " + base}
                  <small>
                    {effective
                      ? (effective.source === "manual"
                          ? "Manual"
                          : "European Central Bank") +
                        " · " +
                        displayDate(effective.date)
                      : "No rate on this date"}
                  </small>
                </summary>
                {list
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((r) => (
                    <div className="worth-rate-history" key={r.id}>
                      <span>
                        {rateLabel(r)}
                        <small>
                          {displayDate(r.date)} ·{" "}
                          {r.source === "manual" ? "Manual" : "ECB"}
                          {r.id === effective?.id
                            ? " · In use"
                            : r.date > snapshot.day
                              ? " · Later"
                              : effective?.source === "manual" &&
                                  r.source !== "manual"
                                ? " · Overridden by manual rate"
                                : ""}
                        </small>
                      </span>
                      {edit && (
                        <button
                          className="quiet"
                          onClick={() => removeRate(r.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
              </details>
            ) : (
              <div>
                {currency} to {base}
                <small>No rate recorded</small>
              </div>
            )}
            {edit && (
              <button
                className="secondary"
                onClick={() =>
                  open(<Rates currency={currency} asOf={snapshot.day} />)
                }
              >
                <Plus aria-hidden /> Add rate
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Growth({ snapshot }: { snapshot: Snapshot }) {
  const { data } = useBudget();
  const c = data.settings.currency;
  const [growth, setGrowth] = useState("5"),
    [years, setYears] = useState("10"),
    [deposit, contribute] = useState("0"),
    [annual, spend] = useState("");
  function parse(input: string) {
    try {
      return parseCurrency(input, c);
    } catch {
      return null;
    }
  }
  const cash = parse(deposit),
    living = parse(annual);
  const start = snapshot.total,
    year = Number(snapshot.day.slice(0, 4));
  const points =
    start !== null && cash !== null && growth !== ""
      ? projectionSeries(start, cash, Number(years), Number(growth))
      : null;
  const target = living !== null && living > 0 ? living * 25 : null;
  return (
    <div className="growth-grid">
      <section className="growth-fields">
        <h2>Assumptions</h2>
        <small>
          Start with your recorded net worth of {money(start, c)} on{" "}
          {displayDate(snapshot.day)}. This scenario won’t change your accounts.
        </small>
        <label>
          Annual contribution ({c})
          <input
            inputMode="decimal"
            value={deposit}
            onChange={(e) => contribute(e.target.value)}
          />
        </label>
        <div className="pair">
          <label>
            Annual growth (%)
            <input
              type="number"
              step="any"
              min={-100}
              max={100}
              value={growth}
              onChange={(e) => setGrowth(e.target.value)}
            />
          </label>
          <label>
            Years
            <input
              type="number"
              min={1}
              max={100}
              value={years}
              onChange={(e) => setYears(e.target.value)}
            />
          </label>
        </div>
        <label>
          Annual spending in retirement
          <input
            inputMode="decimal"
            value={annual}
            placeholder="Optional"
            onChange={(e) => spend(e.target.value)}
          />
        </label>
        {annual !== "" && (living === null || living < 0) && (
          <small role="alert">Enter a nonnegative amount.</small>
        )}
        {!!target && (
          <div className="worth-total">
            <span>Retirement target</span>
            <b>{money(target, c)}</b>
          </div>
        )}
        <small>
          A 4% annual withdrawal assumes a target of 25 times your yearly
          spending. Spending only changes this illustrative target.
        </small>
      </section>
      <section className="worth-graph">
        <h2>Projected net worth</h2>
        {start === null ? (
          <Repair snapshot={snapshot} />
        ) : !points ? (
          <p role="alert">
            Check the contribution, growth between −100% and 100%, and 1–100
            whole years. Very large projections may exceed the supported range.
          </p>
        ) : (
          <>
            <div className="worth-total" aria-live="polite">
              <strong>{money(points.at(-1)!, c)}</strong>
              <span>in {year + points.length - 1}</span>
            </div>
            <ReportChart
              label="Projected net worth by year"
              currency={c}
              labels={points.map((_, i) => String(year + i))}
              series={[
                { name: "Projected net worth", points, token: "--blue" },
              ]}
            />
            <p>
              Contributions arrive at year end. Growth stays constant. Taxes and
              inflation are excluded.
            </p>
            <div className="worth-years">
              <table>
                <thead>
                  <tr>
                    <th>Year</th>
                    <th>Projected net worth · {c}</th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((value, i) => (
                    <tr key={i}>
                      <td>{year + i}</td>
                      <td>{money(value, c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function AssetList({ snapshot }: { snapshot: Snapshot }) {
  const { data, edit, open } = useBudget();
  const { day, rows, items } = snapshot;
  const [search, find] = useState("");
  const [filter, choose] = useState("All");
  const query = search.trim().toLowerCase();
  const matches = (...parts: (string | undefined)[]) =>
    parts.join(" ").toLowerCase().includes(query);
  const assets = data.assets ?? [];
  const records = assets.filter((a) =>
    matches(
      a.name,
      a.symbol,
      assetTypes.find((type) => type.value === a.kind)?.label ?? "Loan",
    ),
  );
  // Older purchases and transaction-based loans retain their account editor.
  const accounts = rows.filter(
    ({ account }) =>
      account &&
      (isValued(account.kind) || account.kind === "loan") &&
      matches(account.name, account.kind),
  );
  const categories = ["Assets", "Loans", "Watchlist"] as const;
  const groups = categories
    .map((name) => ({
      name,
      holdings: records.filter(
        (a) =>
          (a.kind === "watch"
            ? "Watchlist"
            : a.kind === "loan"
              ? "Loans"
              : "Assets") === name,
      ),
      legacy: accounts.filter(
        (row) => (row.account?.kind === "loan" ? "Loans" : "Assets") === name,
      ),
    }))
    .filter(
      (g) =>
        (filter === "All" || filter === g.name) &&
        (g.holdings.length || g.legacy.length),
    );
  return (
    <section className="asset-list" aria-label="Assets and loans">
      <div className="asset-tools">
        <h2>Assets &amp; loans</h2>
        <label>
          <Search aria-hidden />
          <input
            type="search"
            aria-label="Search assets and loans"
            placeholder="Name or symbol"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        </label>
        <Select
          aria-label="Filter by type"
          value={filter}
          onChange={choose}
          options={["All", ...categories].map((value) => ({
            value,
            label: value === "All" ? "All types" : value,
          }))}
        />
      </div>
      {!groups.length && (
        <p role="status">
          {query || filter !== "All"
            ? "No matches. Try a different name or type."
            : edit
              ? "Add an asset or loan to start tracking values and payments."
              : "No assets or loans yet."}
        </p>
      )}
      {groups.map(({ name, holdings, legacy }) => (
        <div key={name} className="asset-group">
          <h3>{name}</h3>
          {holdings.map((a) => {
            const loan = a.kind === "loan";
            const watch = a.kind === "watch";
            const unit = watch || a.kind === "holding";
            const type = assetTypes.find((t) => t.value === a.kind);
            const Icon = type?.icon ?? Receipt;
            const included = items.find((v) => v.id === a.id);
            const v = included ?? valuation(data, a, day);
            const value = watch
              ? (v.price?.amount ?? null)
              : loan
                ? v.basis
                : v.value;
            const upcoming = a.date > day;
            const fmt = (n: number | null) => money(n, a.currency);
            const detail = loan
              ? [
                  (a.annualRate ?? 0) + "% annual rate",
                  a.months && a.months + " months",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : [
                  type?.label,
                  a.kind === "holding" && v.units + " units",
                  a.symbol,
                ]
                  .filter(Boolean)
                  .join(" · ");
            const color = loan ? "#bc4d34" : unit ? "#0b836a" : "#7647c2";
            return (
              <div key={a.id} className="asset-row">
                <button
                  className="asset-open"
                  onClick={() => open(<ManageAsset id={a.id} day={day} />)}
                >
                  <IconBadge color={color}>
                    <Icon />
                  </IconBadge>
                  <span>
                    {a.name}
                    <small>{detail}</small>
                  </span>
                  <span>
                    {upcoming
                      ? "Starts " + displayDate(a.date)
                      : value === null
                        ? unit
                          ? "Missing price"
                          : "Missing value"
                        : fmt(value)}
                    {!upcoming && (
                      <small>
                        {!included && !watch
                          ? "Outside net worth"
                          : loan
                            ? v.basis === 0
                              ? "Paid off"
                              : "Principal remaining"
                            : v.price
                              ? (watch ? "Per unit · " : "") +
                                displayDate(v.price.date)
                              : "No valuation"}
                      </small>
                    )}
                  </span>
                  <ChevronRight aria-hidden />
                </button>
                {edit && !upcoming && (!loan || v.basis > 0) && (
                  <button
                    className="secondary"
                    onClick={() => open(<Activity a={a} asOf={day} />)}
                  >
                    {loan
                      ? "Record payment"
                      : unit
                        ? "Update price"
                        : "Update value"}
                  </button>
                )}
              </div>
            );
          })}
          {legacy.map((row) => {
            const account = row.account!;
            return (
              <div className="asset-row" key={account.id}>
                <button
                  className="asset-open"
                  onClick={() =>
                    open(
                      edit ? (
                        <AccountForm account={account} />
                      ) : (
                        <ItemDetails row={row} day={day} />
                      ),
                    )
                  }
                >
                  <AccountIcon account={account} />
                  <span>
                    {account.name}
                    <small>
                      {account.kind === "loan" ? "Loan account" : "Account"}
                    </small>
                  </span>
                  <span>
                    {money(row.value, row.currency)}
                    <small>Balance</small>
                  </span>
                  <ChevronRight aria-hidden />
                </button>
                {edit && (
                  <button
                    className="secondary"
                    onClick={() => open(<Reconcile account={account} />)}
                  >
                    {isValued(account.kind) ? "Update value" : "Reconcile"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

const sections = [
  ["Overview", Wallet],
  ["Accounts", Landmark],
  ["Assets & loans", BriefcaseBusiness],
  ["Growth & retirement", ChartLine],
] as const;
export function Wealth({
  page = "wealth",
}: {
  page?: "wealth" | "accounts" | "assets";
}) {
  const accounts = page === "accounts";
  const assets = page === "assets";
  const { data, today, edit, open, go } = useBudget();
  const [date, change] = useState(today);
  const day =
    date && date >= "0005-01-01" && date <= "9997-12-31" ? date : today;
  const [section, select] = useState<"Overview" | "Growth & retirement">(
    "Overview",
  );
  const tab = accounts ? "Accounts" : assets ? "Assets & loans" : section;
  const history = useMemo(
    () =>
      accounts
        ? []
        : assets
          ? [datedWealth(data, day)]
          : wealthHistory(data, day),
    [accounts, assets, data, day],
  );
  return (
    <div className="wealth-root">
      <div className="worth-tabs" role="group" aria-label="Account sections">
        {sections.map(([name, Icon]) => (
          <button
            key={name}
            data-walkthrough={name === "Accounts" ? "nav-accounts" : undefined}
            aria-pressed={tab === name}
            onClick={() => {
              if (name === "Accounts") change(today);
              select(name === "Growth & retirement" ? name : "Overview");
              const target =
                name === "Accounts"
                  ? "accounts"
                  : name === "Assets & loans"
                    ? "assets"
                    : "wealth";
              if (target !== page) go(target);
            }}
          >
            <Icon aria-hidden />
            {name}
          </button>
        ))}
      </div>
      {accounts ? (
        <>
          {edit && (
            <div className="worth-toolbar">
              <div className="row">
                <button
                  className="secondary"
                  onClick={() =>
                    open(
                      <AssetForm
                        onCreated={() => {
                          change(today);
                          select("Overview");
                          go("assets");
                        }}
                      />,
                    )
                  }
                >
                  <Plus aria-hidden /> Add asset
                </button>
                <button
                  className="primary"
                  data-walkthrough="add-account"
                  data-walkthrough-action="Open account form"
                  onClick={() => open(<AccountForm />)}
                >
                  <Plus aria-hidden /> Add account
                </button>
              </div>
            </div>
          )}
          <Accounts />
        </>
      ) : (
        <div className="worth-toolbar">
          <label>
            As of
            <input
              aria-label="Value as of"
              required
              type="date"
              min="0005-01-01"
              max="9997-12-31"
              value={date}
              onChange={(e) => change(e.target.value)}
              onBlur={() => change(day)}
            />
          </label>
          {day !== today && (
            <button className="quiet" onClick={() => change(today)}>
              Today
            </button>
          )}
          <small>{data.settings.currency}</small>
          {edit && (tab === "Overview" || assets) && (
            <div className="row">
              {data.assets?.some((a) => a.kind !== "loan" && a.symbol) && (
                <button className="quiet" onClick={() => open(<PriceImport />)}>
                  <Upload aria-hidden />
                  Import prices
                </button>
              )}
              <button
                className="secondary"
                onClick={() => open(<AssetForm asOf={day} debt />)}
              >
                <Plus aria-hidden /> Add loan
              </button>
              <button
                className="secondary"
                onClick={() => open(<AssetForm asOf={day} />)}
              >
                <Plus aria-hidden /> Add asset
              </button>
              <button className="primary" onClick={() => open(<AccountForm />)}>
                <Plus aria-hidden /> Add account
              </button>
            </div>
          )}
        </div>
      )}
      {tab === "Overview" && <Overview history={history} />}
      {(tab === "Overview" || accounts) && (
        <Bank view={accounts ? "accounts" : "overview"} />
      )}
      {assets && <AssetList key={data.assets?.length} snapshot={history[0]} />}
      {!accounts && !assets && (
        <div hidden={tab !== "Growth & retirement"}>
          <Growth snapshot={history.at(-1)!} />
        </div>
      )}
    </div>
  );
}
