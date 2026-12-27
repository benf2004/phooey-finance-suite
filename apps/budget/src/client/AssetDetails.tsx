import { useState } from "react";
import {
  CalendarDays,
  Pencil,
  Plus,
  Trash2,
  Receipt,
  History,
  List,
  Info,
} from "lucide-react";
import { Select } from "../../../../packages/shared/Select";
import { addDays, periodAt } from "../engine-calendar";
import {
  convert,
  valuation,
  repayment,
  valueChange,
  paymentSchedule,
  type Asset,
  type Price,
} from "../wealth";
import { inputFor, parseCurrency } from "../currency";
import { money, calendarDate, transactionLabel } from "./format";
import { AssetForm, assetTypes } from "./AssetForm";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";
import { RecordPicker } from "./Pickers";
import { PayeeIcon } from "./LedgerIcons";
import "./asset-details.css";

type Entry = NonNullable<Asset["activity"]>[number];
const dateLabel = (d: string) => calendarDate(d, true);
const labels = {
  repayment: "Payment",
  buy: "Purchase",
  sale: "Sale",
  expense: "Expense",
  distribution: "Distribution",
  contribution: "Contribution",
};
const uid = () => crypto.randomUUID();

export function Activity({
  a,
  asOf,
  activity = false,
  entry,
  price,
  onClose,
}: {
  a: Asset;
  asOf: string;
  activity?: boolean;
  entry?: Entry;
  price?: Price;
  onClose?: () => void;
}) {
  const { data, close, save } = useBudget();
  const unitPrice = a.kind === "holding" || a.kind === "watch";
  const original = entry ?? price;
  const [date, day] = useState(
      original?.date ?? (asOf < a.date ? a.date : asOf),
    ),
    [kind, set] = useState<string>(
      entry?.kind ??
        (a.kind === "loan" ? "repayment" : activity ? "buy" : "price"),
    ),
    [amount, value] = useState(
      original ? inputFor(original.amount, a.currency) : "",
    ),
    [units, count] = useState(entry?.units ?? ""),
    [interest, fee] = useState(inputFor(entry?.interest ?? 0, a.currency)),
    [link, match] = useState(entry?.transactionId ?? "");
  const used = new Set(
    data.assets?.flatMap((x) =>
      (x.activity ?? [])
        .filter((e) => x.id !== a.id || e.id !== entry?.id)
        .map((e) => e.transactionId),
    ),
  );
  const payment = kind === "repayment";
  const action = payment
    ? entry
      ? "Edit payment"
      : "Record payment"
    : kind === "price"
      ? price
        ? unitPrice
          ? "Edit price"
          : "Edit value"
        : unitPrice
          ? "Update price"
          : "Update value"
      : entry
        ? "Edit activity"
        : "Add activity";
  const fmt = (n: number) => money(n, a.currency);
  const prior =
    payment && date >= a.date
      ? valuation(data, a, date).basis +
        (entry && entry.date <= date ? entry.amount - (entry.interest ?? 0) : 0)
      : 0;
  const split = payment
    ? paymentSplit(amount, interest, a.currency, prior)
    : null;
  const rows = data.transactions
    .filter(
      (t) =>
        t.date >= a.date &&
        !used.has(t.id) &&
        !t.pending &&
        data.accounts.some(
          (ac) => ac.id === t.accountId && ac.currency === a.currency,
        ) &&
        ((!t.splits?.length && t.type === "expense" && t.amount < 0) ||
          kind !== "repayment"),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    <Dialog
      title={action + " · " + a.name}
      action={
        kind === "price"
          ? unitPrice
            ? "Save price"
            : "Save value"
          : payment
            ? entry
              ? "Save payment"
              : "Record payment"
            : "Save activity"
      }
      close={onClose ?? close}
      onSave={async () => {
        const total = parseCurrency(amount, a.currency);
        if (total < 0 || (payment && total === 0))
          throw Error(
            payment
              ? "Enter a payment greater than zero."
              : "Enter zero or a positive amount.",
          );
        if (split?.error) throw Error(split.error);
        if (kind === "price")
          return save({
            kind: "price",
            value: {
              id: price?.id ?? uid(),
              date,
              assetId: a.id,
              amount: total,
              source: "manual",
            },
          });
        const next = {
          id: entry?.id ?? uid(),
          kind: kind as NonNullable<Asset["activity"]>[number]["kind"],
          amount: total,
          date,
          transactionId: link || undefined,
          units: units || undefined,
          interest:
            kind === "repayment"
              ? parseCurrency(interest, a.currency)
              : undefined,
        };
        await save({
          kind: "asset",
          value: {
            ...a,
            activity: entry
              ? a.activity?.map((e) => (e.id === entry.id ? next : e))
              : [...(a.activity ?? []), next],
          },
        });
      }}
    >
      {kind !== "price" && !payment && (
        <label>
          Activity
          <Select
            value={kind}
            onChange={(choice) => {
              set(choice);
              match("");
              count("");
            }}
            options={[
              "buy",
              "sale",
              "distribution",
              "contribution",
              "expense",
            ].map((k) => ({
              value: k,
              label: labels[k as Entry["kind"]],
            }))}
          />
        </label>
      )}
      <small>
        {a.currency}
        {payment ? " · Principal before payment " + fmt(prior) : ""}
      </small>
      {kind !== "price" && (
        <label>
          Match ledger entry
          <RecordPicker
            label="Match ledger entry"
            empty="Record separately"
            value={link}
            onChange={(id) => {
              match(id);
              const t = rows.find((t) => t.id === id);
              if (t) {
                value(inputFor(Math.abs(t.amount), a.currency));
                day(t.date);
              }
            }}
            options={rows.map((t) => ({
              value: t.id,
              label: t.payee,
              detail: money(t.amount, a.currency),
              subtitle: [
                calendarDate(t.date, true),
                transactionLabel(t, data.categories),
                data.accounts.find((x) => x.id === t.accountId)?.name,
              ].join(" · "),
              keywords: t.date + " " + inputFor(Math.abs(t.amount), a.currency),
              icon: (
                <PayeeIcon name={t.payee} data={data} payeeId={t.payeeId} />
              ),
            }))}
          />
        </label>
      )}
      <div className="pair">
        <label>
          Date
          <input
            required
            disabled={!!link}
            type="date"
            min={a.date}
            value={date}
            onChange={(e) => day(e.target.value)}
          />
        </label>
        <label>
          {kind === "price"
            ? unitPrice
              ? "Price per unit"
              : "Value"
            : "Amount"}
          <input
            data-focus
            required
            inputMode="decimal"
            disabled={!!link}
            value={amount}
            onChange={(e) => value(e.target.value)}
          />
        </label>
      </div>
      {kind === "price" && unitPrice && (
        <small>
          Budget uses your manual price from this date, even if you import newer
          prices.
        </small>
      )}
      {kind === "repayment" && (
        <label>
          Interest included
          <input
            required
            inputMode="decimal"
            value={interest}
            onChange={(e) => fee(e.target.value)}
          />
        </label>
      )}
      {payment && split && (
        <div className="payment-split" aria-live="polite">
          {split.error ? (
            <span className="negative">{split.error}</span>
          ) : (
            <>
              <span>
                To principal <b>{fmt(split.principal)}</b>
              </span>
              <span>
                Remaining <b>{fmt(split.remaining)}</b>
              </span>
            </>
          )}
        </div>
      )}
      {payment && !link && (
        <small>
          This updates the loan only. Match a posted expense to connect the
          payment to your ledger.
        </small>
      )}
      {["buy", "sale"].includes(kind) && a.kind === "holding" && (
        <label>
          Units
          <input
            required
            inputMode="decimal"
            value={units}
            onChange={(e) => count(e.target.value)}
          />
        </label>
      )}
    </Dialog>
  );
}

function paymentSplit(
  amount: string,
  interest: string,
  currency: string,
  balance: number,
) {
  if (!amount || !interest) return null;
  try {
    const total = parseCurrency(amount, currency);
    const charge = parseCurrency(interest, currency);
    const principal = total - charge;
    const remaining = balance - principal;
    const error =
      total <= 0
        ? "Enter a payment greater than zero."
        : charge < 0 || charge > total
          ? "Interest must be between zero and the payment amount."
          : remaining < 0
            ? "The principal portion exceeds the balance on this date."
            : "";
    return { principal, remaining, error };
  } catch {
    // Allow partial input while typing. The save action validates precision.
    return null;
  }
}

type Mode =
  | { kind: "settings" | "remove" }
  | { kind: "activity"; entry?: Entry }
  | { kind: "value"; price?: Price }
  | { kind: "removeEntry"; entry: Entry }
  | { kind: "removePrice"; price: Price };

function Schedule({ a }: { a: Asset }) {
  const [page, setPage] = useState(0);
  const rows = paymentSchedule(a);
  const start = page * 12;
  return (
    <>
      <div className="schedule-nav">
        <button
          type="button"
          className="quiet"
          disabled={!page}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </button>
        <strong>
          Months {start + 1}–{Math.min(start + 12, rows.length)} of{" "}
          {rows.length}
        </strong>
        <button
          type="button"
          className="quiet"
          disabled={start + 12 >= rows.length}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
      </div>
      <div className="scroll">
        <table
          className="valuation-table"
          aria-label="Original repayment schedule"
        >
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Principal</th>
              <th scope="col">Interest</th>
              <th scope="col">Remaining</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + 12).map((r) => (
              <tr key={r.number}>
                <th scope="row">{r.number}</th>
                <td>{money(r.principal, a.currency)}</td>
                <td>{money(r.interest, a.currency)}</td>
                <td>{money(r.remaining, a.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>
        Based on the original term and fixed interest rate. Recorded payments
        appear in Payment history.
      </small>
    </>
  );
}

export function AssetDetails({
  a,
  day,
  outside,
  addRate,
}: {
  a: Asset;
  day: string;
  outside: boolean;
  addRate: () => void;
}) {
  const { data, edit, save, close } = useBudget();
  const [mode, show] = useState<Mode>();
  const [selected, select] = useState("history");
  const [limit, more] = useState(8);
  const back = () => show(undefined);
  const loan = a.kind === "loan";
  const watch = a.kind === "watch";
  const units = a.kind === "holding" || watch;
  const fmt = (n: number | null) => money(n, a.currency);
  const c = data.settings.currency;
  const v = valuation(data, a, day);
  const linked = data.accounts.find((x) => x.id === a.accountId);
  const financing = data.assets?.find((x) => x.id === a.loanId);
  const financed = data.assets?.filter((x) => x.loanId === a.id) ?? [];
  const prices = (data.prices ?? [])
    .filter((p) => p.assetId === a.id)
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const entries = [...(a.activity ?? [])]
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const active = a.date <= day;
  const monthly =
    loan && a.months && a.cost
      ? repayment(a.cost, a.annualRate ?? 0, a.months)
      : null;
  const heading = assetTypes.find((x) => x.value === a.kind);
  const Icon = heading?.icon ?? Receipt;
  const value = watch ? (v.price?.amount ?? null) : v.value;
  const converted =
    !outside && value !== null && c !== a.currency
      ? convert(data, value, a.currency, c, day)
      : null;
  const paid = a.cost - v.basis;
  const interest = entries
    .filter((e) => e.kind === "repayment" && e.date <= day)
    .reduce((n, e) => n + (e.interest ?? 0), 0);
  const breakdown = outside
    ? null
    : valueChange(data, a, addDays(periodAt(data, day).start, -1), day, c);
  const valueLabel = units ? "price" : "value";

  if (mode?.kind === "settings") return <AssetForm item={a} onClose={back} />;
  if (mode?.kind === "activity" || mode?.kind === "value")
    return (
      <Activity
        a={a}
        asOf={day}
        activity={mode.kind === "activity"}
        entry={mode.kind === "activity" ? mode.entry : undefined}
        price={mode.kind === "value" ? mode.price : undefined}
        onClose={back}
      />
    );
  if (mode?.kind === "remove")
    return (
      <Dialog
        title={"Remove " + a.name + "?"}
        danger
        action="Remove"
        close={back}
        onSave={async () => {
          await save({ kind: "removeValue", collection: "assets", id: a.id });
          close();
          return false;
        }}
      >
        <p>
          This permanently removes {a.name} and its entire history. Ledger
          transactions stay in place.
        </p>
        {linked && (
          <p>
            The {linked.name} account balance may count toward net worth again.
          </p>
        )}
      </Dialog>
    );
  if (mode?.kind === "removeEntry" || mode?.kind === "removePrice") {
    const entry = mode.kind === "removeEntry" ? mode.entry : undefined;
    const price = mode.kind === "removePrice" ? mode.price : undefined;
    const record = mode.kind === "removeEntry" ? mode.entry : mode.price;
    return (
      <Dialog
        title={
          "Remove " +
          (entry ? labels[entry.kind].toLowerCase() : valueLabel) +
          "?"
        }
        action="Remove"
        danger
        close={back}
        onSave={() =>
          price
            ? save({ kind: "removeValue", collection: "prices", id: price.id })
            : save({
                kind: "asset",
                value: {
                  ...a,
                  activity: a.activity?.filter((e) => e.id !== record.id),
                },
              })
        }
      >
        <p>
          {a.name} · {dateLabel(record.date)} · {fmt(record.amount)}
        </p>
        <p>
          Budget will recalculate the balance and history.{" "}
          {entry?.transactionId &&
            "The linked ledger transaction will stay in place."}
        </p>
      </Dialog>
    );
  }

  const tabs = [
    {
      id: "history",
      name: loan ? "Payment history" : "Valuation history",
      icon: History,
    },
    ...(!loan && !watch
      ? [{ id: "activity", name: "Activity", icon: List }]
      : []),
    ...(monthly !== null
      ? [{ id: "schedule", name: "Schedule", icon: CalendarDays }]
      : []),
    { id: "details", name: "Details", icon: Info },
  ];
  const section = tabs.some((t) => t.id === selected) ? selected : "history";
  const activity = section === "activity" || (loan && section === "history");
  const list = activity ? entries : prices;
  const household = (n: number) => (n > 0 ? "+" : "") + money(n, c);
  return (
    <Dialog key="manager" title={a.name} close={close}>
      <div className="asset-manager">
        <div className="asset-summary">
          <div>
            <span className="asset-type">
              <Icon aria-hidden />
              {heading?.label ?? "Loan"}
              {a.symbol && " · " + a.symbol} · {a.currency}
            </span>
            <div className="asset-amount">
              {!active
                ? "Starts " + dateLabel(a.date)
                : loan
                  ? fmt(v.basis)
                  : value === null
                    ? "No " + valueLabel + " recorded"
                    : fmt(value)}
            </div>
            <small>
              {loan ? "Principal remaining" : watch ? "Unit price" : "Value"} ·{" "}
              {dateLabel(day)}
            </small>
          </div>
          {edit && (
            <button
              className="quiet"
              type="button"
              onClick={() => show({ kind: "settings" })}
            >
              <Pencil aria-hidden /> Edit details
            </button>
          )}
        </div>
        {!outside && c !== a.currency && value !== null && (
          <div className="row">
            {converted !== null ? (
              <small>Household value · {money(converted, c)}</small>
            ) : (
              <>
                Missing exchange rate{" "}
                {edit && (
                  <button type="button" className="quiet" onClick={addRate}>
                    Add rate
                  </button>
                )}
              </>
            )}
          </div>
        )}
        {loan && active && (
          <>
            {a.cost > 0 && paid >= 0 && (
              <div className="loan-progress">
                <div>
                  <span>{fmt(paid)} paid off</span>
                  <span>of {fmt(a.cost)}</span>
                </div>
                <progress
                  max={a.cost}
                  value={paid}
                  aria-label="Principal repaid"
                />
              </div>
            )}
            <dl className="asset-facts">
              <div>
                <dt>Interest paid</dt>
                <dd>{fmt(interest)}</dd>
              </div>
              <div>
                <dt>Annual rate</dt>
                <dd>{a.annualRate ?? 0}%</dd>
              </div>
              {monthly !== null && (
                <div>
                  <dt>Monthly payment</dt>
                  <dd>{fmt(monthly)}</dd>
                </div>
              )}
            </dl>
          </>
        )}
        {!loan && active && !watch && (
          <dl className="asset-facts">
            {units && (
              <div>
                <dt>Units</dt>
                <dd>
                  {v.units.toLocaleString(undefined, {
                    maximumFractionDigits: 10,
                  })}
                </dd>
              </div>
            )}
            {units && (
              <div>
                <dt>Unit price</dt>
                <dd>{fmt(v.price?.amount ?? null)}</dd>
              </div>
            )}
            {!units && (
              <div>
                <dt>Cost</dt>
                <dd>{fmt(v.basis)}</dd>
              </div>
            )}
            <div>
              <dt>{units ? "Unrealized gain" : "Change from cost"}</dt>
              <dd
                className={
                  v.unrealized === null
                    ? ""
                    : v.unrealized < 0
                      ? "negative"
                      : "positive-value"
                }
              >
                {(v.unrealized ?? 0) > 0 ? "+" : ""}
                {fmt(v.unrealized)}
              </dd>
            </div>
          </dl>
        )}
        {v.price && (
          <small>
            {a.vehicle && v.price.date < day
              ? "Depreciated from " + fmt(v.price.amount) + " on "
              : "Last " + valueLabel + " on "}
            {dateLabel(v.price.date)}
            {v.stale && units && " · Stale price"}
            {v.alert && " · Target reached"}
          </small>
        )}
        {linked && !outside && (
          <small>Replaces {linked.name} in net worth.</small>
        )}
        {financing && <small>Financed by {financing.name}</small>}
        {edit && (!loan || v.basis > 0) && (
          <div className="asset-actions">
            <button
              type="button"
              className="primary"
              onClick={() => show({ kind: loan ? "activity" : "value" })}
            >
              <Plus aria-hidden />
              {loan
                ? "Record payment"
                : units
                  ? "Update price"
                  : "Update value"}
            </button>
            {!loan && !watch && (
              <button
                className="secondary"
                type="button"
                onClick={() => show({ kind: "activity" })}
              >
                <Plus aria-hidden />
                Add activity
              </button>
            )}
          </div>
        )}
        <div className="asset-tabs" role="group" aria-label="Item sections">
          {tabs.map(({ id, name, icon: TabIcon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              onClick={() => {
                select(id);
                more(8);
              }}
            >
              <TabIcon aria-hidden />
              {name}
            </button>
          ))}
        </div>
        {section === "schedule" && monthly !== null && <Schedule a={a} />}
        {section === "details" && (
          <>
            <dl className="asset-lines">
              <div>
                <dt>Start date</dt>
                <dd>{dateLabel(a.date)}</dd>
              </div>
              {loan && a.months && (
                <div>
                  <dt>Original term</dt>
                  <dd>{a.months} months</dd>
                </div>
              )}
              {loan && (
                <div>
                  <dt>Original principal</dt>
                  <dd>{fmt(a.cost)}</dd>
                </div>
              )}
              {financed.length > 0 && (
                <div>
                  <dt>Financing</dt>
                  <dd>{financed.map((f) => f.name).join(", ")}</dd>
                </div>
              )}
              {a.platform && (
                <div>
                  <dt>Platform</dt>
                  <dd>{a.platform}</dd>
                </div>
              )}
              {a.status && (
                <div>
                  <dt>Status</dt>
                  <dd>{a.status}</dd>
                </div>
              )}
              {a.alert != null && (
                <div>
                  <dt>Alert at</dt>
                  <dd>{fmt(a.alert)}</dd>
                </div>
              )}
              {!loan && !watch && (
                <>
                  <div>
                    <dt>Cost basis</dt>
                    <dd>{fmt(v.basis)}</dd>
                  </div>
                  <div>
                    <dt>Contributions</dt>
                    <dd>{fmt(v.contributions)}</dd>
                  </div>
                  <div>
                    <dt>Realized gain</dt>
                    <dd>{fmt(v.realized)}</dd>
                  </div>
                </>
              )}
            </dl>
            {breakdown && (
              <>
                <h3>Change this period</h3>
                <dl className="asset-lines">
                  {loan ? (
                    <div>
                      <dt>Debt reduction</dt>
                      <dd>{household(breakdown.debt)}</dd>
                    </div>
                  ) : (
                    <>
                      <div>
                        <dt>Cost basis</dt>
                        <dd>{household(breakdown.capital)}</dd>
                      </div>
                      <div>
                        <dt>Market value</dt>
                        <dd>{household(breakdown.market)}</dd>
                      </div>
                    </>
                  )}
                  {a.currency !== c && (
                    <div>
                      <dt>Currency</dt>
                      <dd>{household(breakdown.fx)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Total</dt>
                    <dd>{household(breakdown.change)}</dd>
                  </div>
                </dl>
              </>
            )}
            {edit &&
              (financed.length ? (
                <small>
                  Unlink this loan from {financed.map((f) => f.name).join(", ")}{" "}
                  before removing it.
                </small>
              ) : (
                <button
                  className="negative asset-remove"
                  type="button"
                  onClick={() => show({ kind: "remove" })}
                >
                  <Trash2 aria-hidden />
                  Remove {loan ? "loan" : "asset"}
                </button>
              ))}
          </>
        )}
        {(section === "history" || section === "activity") && (
          <div className="asset-history">
            {!list.length && (
              <p>
                {loan
                  ? "No payments recorded yet."
                  : activity
                    ? "No activity recorded yet."
                    : "No valuations recorded yet."}
              </p>
            )}
            {list.slice(0, limit).map((record) => {
              const entry = "kind" in record ? record : undefined;
              const price = "source" in record ? record : undefined;
              const title =
                (entry ? labels[entry.kind] : valueLabel) +
                " on " +
                dateLabel(record.date);
              const later = record.date > day;
              return (
                <div className="asset-record" key={record.id}>
                  <div>
                    <strong>
                      {dateLabel(record.date)}
                      {later && " · Later"}
                    </strong>
                    {entry && (
                      <small>
                        {entry.kind === "repayment"
                          ? fmt(entry.amount - (entry.interest ?? 0)) +
                            " principal · " +
                            fmt(entry.interest ?? 0) +
                            " interest"
                          : labels[entry.kind] +
                            (entry.units ? " · " + entry.units + " units" : "")}
                      </small>
                    )}
                    {entry?.transactionId && (
                      <small>
                        Linked to{" "}
                        {
                          data.transactions.find(
                            (t) => t.id === entry.transactionId,
                          )?.payee
                        }
                      </small>
                    )}
                    {price && (
                      <small>
                        {price.source === "file" ? "Imported" : "Manual"}
                        {v.price?.id === price.id
                          ? " · In use"
                          : !later &&
                              price.source === "file" &&
                              v.price?.source === "manual"
                            ? " · Overridden by manual price"
                            : ""}
                      </small>
                    )}
                  </div>
                  <b>{fmt(record.amount)}</b>
                  {edit && (
                    <div className="record-actions">
                      {price?.source !== "file" && (
                        <button
                          type="button"
                          aria-label={"Edit " + title}
                          title={"Edit " + title}
                          onClick={() =>
                            show(
                              entry
                                ? { kind: "activity", entry }
                                : { kind: "value", price },
                            )
                          }
                        >
                          <Pencil aria-hidden />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={"Remove " + title}
                        title={"Remove " + title}
                        onClick={() =>
                          show(
                            "kind" in record
                              ? { kind: "removeEntry", entry: record }
                              : { kind: "removePrice", price: record },
                          )
                        }
                      >
                        <Trash2 aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {limit < list.length && (
              <button
                className="quiet"
                type="button"
                onClick={() => more(limit + 12)}
              >
                Show more ({list.length - limit})
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
