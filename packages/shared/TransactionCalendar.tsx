import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  PanelRight,
  Plus,
  Settings2,
  Landmark,
  Layers,
} from "lucide-react";
import { Select } from "./Select";
import {
  calendarMonth,
  visibleCalendarItems,
  type CalendarEntry,
  type calendarTotals,
} from "./transaction-calendar";
import "./transaction-calendar.css";

type Account = { id: string; name: string; currency: string };

type AccountFilter = { currency: string; ids: string[] };

export function calendarAccountScope<T extends Account>(
  accounts: T[],
  preferred: string,
  filter?: AccountFilter,
) {
  const currencies = [...new Set(accounts.map((a) => a.currency))];
  if (!currencies.length) currencies.push(preferred);
  const multiple = currencies.length > 1;
  const groups = currencies.map((currency) => ({
    value: "currency:" + currency,
    currency,
    icon: Layers,
    label: multiple ? "All " + currency + " accounts" : "All accounts",
    accountId: undefined,
  }));
  const options = accounts.map((a) => ({
    value: "account:" + a.id,
    currency: a.currency,
    icon: Landmark,
    label: a.name + (multiple ? " · " + a.currency : ""),
    accountId: a.id,
  }));
  const choices = [...groups, ...options];
  const all =
    groups.find((o) => o.currency === filter?.currency) ??
    groups.find((o) => o.currency === preferred) ??
    groups[0];
  const currency = all.currency;
  const ids = new Set(filter?.currency === currency ? filter.ids : []);
  const selected = options.filter(
    (o) => o.currency === currency && ids.has(o.accountId),
  );
  const included = accounts.filter(
    (a) => a.currency === currency && (!selected.length || ids.has(a.id)),
  );
  const choice =
    selected.length > 1
      ? {
          ...all,
          label:
            selected.length + (multiple ? " " + currency : "") + " accounts",
        }
      : (selected[0] ?? all);
  const values = selected.length ? selected.map((o) => o.value) : [all.value];

  function toggle(value: string): AccountFilter {
    const next = choices.find((o) => o.value === value)!;
    // An empty list means all accounts in one currency.
    if (!next.accountId) return { currency: next.currency, ids: [] };
    if (next.currency !== currency)
      return { currency: next.currency, ids: [next.accountId] };
    const current = selected.map((o) => o.accountId);
    return {
      currency,
      ids: ids.has(next.accountId)
        ? current.filter((id) => id !== next.accountId)
        : [...current, next.accountId],
    };
  }
  return { choices, choice, included, values, toggle };
}

export function useCalendar<T extends Account>(
  today: string,
  accounts: T[],
  preferred = "USD",
) {
  const [selected, select] = useState(today);
  const [filter, setFilter] = useState<AccountFilter>();
  const key = selected.slice(0, 7);
  const month = useMemo(() => calendarMonth(key), [key]);
  const scope = useMemo(
    () => calendarAccountScope(accounts, preferred, filter),
    [accounts, preferred, filter],
  );
  return {
    selected,
    select,
    month,
    today,
    ...scope,
    toggle: (value: string) => setFilter(scope.toggle(value)),
  };
}

function fullDay(date: string) {
  return new Date(date).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

function DayTransactions<T extends CalendarEntry>({
  items,
  children,
}: {
  items: T[];
  children: (item: T) => ReactNode;
}) {
  const list = useRef<HTMLSpanElement>(null);
  const [limit, setLimit] = useState(1);
  const total = items.length;
  useLayoutEffect(() => {
    if (total <= 1) return;
    const element = list.current!;
    const fit = (height: number) => {
      if (!height) return; // Compact calendars show dots instead.
      const style = getComputedStyle(element);
      setLimit(
        visibleCalendarItems(
          total,
          height,
          parseFloat(style.getPropertyValue("--tc-row-min")),
          parseFloat(style.rowGap),
        ),
      );
    };
    fit(element.getBoundingClientRect().height);
    const observer = new ResizeObserver(([entry]) =>
      fit(entry.contentRect.height),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [total]);

  const visible = total === 1 ? 1 : limit;
  return (
    <span className="tc-entries" ref={list}>
      {items.slice(0, visible).map(children)}
      {total > visible && (
        <span className="tc-more">+{total - visible} more</span>
      )}
    </span>
  );
}

type Props<T extends CalendarEntry> = {
  calendar: ReturnType<typeof useCalendar>;
  heading: ReactNode;
  totals?: ReturnType<typeof calendarTotals<T>>;
  status?: ReactNode;
  money: (n: number) => string;
  digits: number;
  icon: (item: T) => ReactNode;
  add?: () => void;
  open?: (item: T) => void;
  estimated?: boolean;
};

export function TransactionCalendar<T extends CalendarEntry>({
  calendar,
  heading,
  totals,
  status,
  money,
  digits,
  icon,
  add,
  open,
  estimated,
}: Props<T>) {
  const { month, selected, select, today, choice, choices } = calendar;
  const [panel, setPanel] = useState(true);
  const [balances, showBalances] = useState(true);
  const [payees, showPayees] = useState(false);
  const [settings, showSettings] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const name = new Date(month.start).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const day = totals?.days.find((d) => d.date === selected);
  const relative = (Date.parse(selected) - Date.parse(today)) / 86400000;
  const compact = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: choice.currency,
    currencyDisplay: "narrowSymbol",
    notation: "compact",
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
  const short = (amount: number) => compact.format(amount / 10 ** digits);
  const signed = (amount: number) => (amount > 0 ? "+" : "") + short(amount);
  const balance = (amount: number | null, date: string) =>
    amount === null
      ? "—"
      : (estimated || date > today ? "≈ " : "") + money(amount);
  const move = (start: string) =>
    select(start.slice(0, 7) === today.slice(0, 7) ? today : start);
  const choose = (date: string) => {
    select(date);
    setPanel(true);
  };
  const caption = (item: T) => (payees ? item.payee : item.label);
  const other = (item: T) => (payees ? item.label : item.payee);
  const state = (item: T) =>
    item.pending
      ? "Pending"
      : item.scheduled && item.date < today
        ? "Past due"
        : item.scheduled || item.date > today
          ? "Planned"
          : "";
  return (
    <section className="tx-calendar" aria-label="Transaction calendar">
      <div className="tc-toolbar">
        {heading}
        <div className="tc-month">
          <button
            aria-label="Previous month"
            onClick={() => move(month.previous)}
          >
            <ChevronLeft size={17} />
          </button>
          <strong aria-live="polite">{name}</strong>
          <button aria-label="Next month" onClick={() => move(month.next)}>
            <ChevronRight size={17} />
          </button>
        </div>
        <button className="tc-control" onClick={() => choose(today)}>
          Today
        </button>
        <Select
          aria-label="Calendar accounts"
          options={choices}
          multiple={{
            values: calendar.values,
            label: choice.label,
            icon: choice.icon,
            onToggle: calendar.toggle,
          }}
        />
        <button
          className="tc-control tc-icon"
          aria-label="Calendar settings"
          title="Calendar settings"
          aria-expanded={settings}
          onClick={() => showSettings(!settings)}
        >
          <Settings2 size={17} />
        </button>
      </div>
      {settings && (
        <div className="tc-settings">
          <label>
            <input
              type="checkbox"
              checked={balances}
              onChange={() => showBalances(!balances)}
            />
            Show daily balances
          </label>
          <label>
            <input
              type="checkbox"
              checked={payees}
              onChange={() => showPayees(!payees)}
            />
            Show payees first
          </label>
        </div>
      )}
      {status}
      {totals && day && (
        <div className="tc-body">
          <div className="tc-month-view">
            <div className="tc-summary">
              <dl>
                {(
                  [
                    ["In", totals.income],
                    ["Out", totals.out],
                    ["Net so far", totals.net],
                    ["Still planned", totals.planned],
                    ["Balance at month end", totals.endBalance],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd
                      className={
                        label !== "Out" &&
                        label !== "Balance at month end" &&
                        value &&
                        value > 0
                          ? "tc-in"
                          : ""
                      }
                    >
                      {label === "Balance at month end"
                        ? balance(value, month.end)
                        : money(value!)}
                    </dd>
                  </div>
                ))}
              </dl>
              <button
                className="tc-control tc-icon"
                aria-label="Day details"
                title={panel ? "Hide day details" : "Show day details"}
                aria-expanded={panel}
                onClick={() => setPanel(!panel)}
              >
                <PanelRight size={17} />
              </button>
            </div>
            <div className="tc-grid" ref={grid} role="group" aria-label={name}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((w, i) => (
                <span
                  key={w}
                  className="tc-weekday"
                  data-today={
                    today.startsWith(month.start.slice(0, 7)) &&
                    i === new Date(today).getUTCDay()
                  }
                >
                  {w}
                </span>
              ))}
              {month.leading.map((n) => (
                <span className="tc-adjacent" aria-hidden key={"before" + n}>
                  {n}
                </span>
              ))}
              {totals.days.map(({ date, items, net, balance: closing }, i) => (
                <button
                  key={date}
                  className="tc-day"
                  aria-pressed={date === selected}
                  aria-current={date === today ? "date" : undefined}
                  aria-label={
                    fullDay(date) +
                    ", " +
                    items.length +
                    (items.length === 1 ? " item, " : " items, ") +
                    money(net)
                  }
                  tabIndex={date === selected ? 0 : -1}
                  onClick={() => choose(date)}
                  onKeyDown={(e) => {
                    const offset = {
                      ArrowLeft: -1,
                      ArrowRight: 1,
                      ArrowUp: -7,
                      ArrowDown: 7,
                    }[e.key];
                    if (!offset) return;
                    e.preventDefault();
                    const next = month.dates[i + offset];
                    if (!next) return;
                    choose(next);
                    grid.current
                      ?.querySelectorAll("button")
                      [i + offset].focus();
                  }}
                >
                  <span className="tc-date">
                    <b>{i + 1}</b>
                    {net !== 0 && (
                      <span
                        title={money(net)}
                        className={net > 0 ? "tc-in" : ""}
                      >
                        {signed(net)}
                      </span>
                    )}
                  </span>
                  {items.length > 0 && (
                    <DayTransactions items={items}>
                      {(item) => (
                        <span
                          key={item.id}
                          className={
                            "tc-chip" + (item.amount > 0 ? " tc-in" : "")
                          }
                          data-status={state(item)}
                          title={[
                            state(item),
                            caption(item),
                            other(item),
                            money(item.amount),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {icon(item)}
                          <span>{caption(item)}</span>
                        </span>
                      )}
                    </DayTransactions>
                  )}
                  {items.length > 0 && (
                    <span className="tc-dots" aria-hidden>
                      {items.slice(0, 3).map((item) => (
                        <i
                          key={item.id}
                          className={item.amount > 0 ? "tc-in" : ""}
                        />
                      ))}
                    </span>
                  )}
                  {balances && closing !== null && (
                    <span className="tc-closing" title={balance(closing, date)}>
                      {short(closing)}
                    </span>
                  )}
                </button>
              ))}
              {month.trailing.map((n) => (
                <span className="tc-adjacent" aria-hidden key={"after" + n}>
                  {n}
                </span>
              ))}
            </div>
          </div>
          {panel && (
            <section className="tc-details" aria-label="Day details">
              <div className="tc-sticky">
                <div aria-live="polite">
                  <h2>{fullDay(selected)}</h2>
                  <span>
                    {new Intl.RelativeTimeFormat("en", {
                      numeric: "auto",
                    }).format(relative, "day")}{" "}
                    · {day.items.length}{" "}
                    {day.items.length === 1 ? "item" : "items"}
                  </span>
                </div>
                <div className="tc-balance">
                  <span>
                    {estimated || selected > today
                      ? "Estimated balance"
                      : "Balance"}{" "}
                    at end of day · {choice.label}
                  </span>
                  <strong>{balance(day.balance, selected)}</strong>
                </div>
                {!day.items.length && <p>No transactions on this day.</p>}
                {day.items.map((item) => {
                  const content = (
                    <>
                      {icon(item)}
                      <span className="tc-description">
                        <strong>{caption(item)}</strong>
                        <span>
                          {[state(item), other(item), item.account]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      <strong className={item.amount > 0 ? "tc-in" : "tc-out"}>
                        {money(item.amount)}
                      </strong>
                    </>
                  );
                  return open ? (
                    <button
                      key={item.id}
                      className="tc-item"
                      onClick={() => open(item)}
                    >
                      {content}
                    </button>
                  ) : (
                    <div key={item.id} className="tc-item">
                      {content}
                    </div>
                  );
                })}
                <div className="tc-total">
                  <span>Day total</span>
                  <strong>{money(day.net)}</strong>
                </div>
                {day.items.some(
                  (item) => item.pending || state(item) === "Past due",
                ) && (
                  <small>
                    Pending and past due items are excluded from totals.
                  </small>
                )}
                {add && (
                  <button className="tc-control tc-add" onClick={add}>
                    <Plus size={17} />
                    Add transaction on this day
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}
