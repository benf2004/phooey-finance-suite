// Treat ISO ledger dates as civil days, including across DST and time zones.
export function calendarMonth(key: string) {
  const start = key + "-01";
  const first = new Date(start);
  const date = (offset: number, day: number) => {
    const d = new Date(first);
    d.setUTCMonth(d.getUTCMonth() + offset, day);
    return d.toISOString().slice(0, 10);
  };
  const end = date(1, 0);
  const count = Number(end.slice(-2));
  const before = first.getUTCDay();
  return {
    start,
    end,
    previous: date(-1, 1),
    next: date(1, 1),
    dates: Array.from({ length: count }, (_, i) => date(0, i + 1)),
    leading: Array.from({ length: before }, (_, i) =>
      Number(date(0, i - before + 1).slice(-2)),
    ),
    trailing: Array.from(
      { length: (7 - ((before + count) % 7)) % 7 },
      (_, i) => i + 1,
    ),
  };
}

export type CalendarMonth = ReturnType<typeof calendarMonth>;
export type CalendarEntry = {
  id: string;
  date: string;
  amount: number;
  label: string;
  payee: string;
  account: string;
  pending?: boolean;
  scheduled?: boolean;
};

export function visibleCalendarItems(
  total: number,
  height: number,
  row: number,
  gap: number,
) {
  // The overflow label takes one full row, only when some items won't fit.
  const capacity = Math.floor((height + gap) / (row + gap));
  return total <= capacity ? total : Math.max(0, capacity - 1);
}

// Recorded future entries already affect the ledger's closing balances.
// Only unrecorded schedules need to be added to the projection.
export function calendarTotals<T extends CalendarEntry>(
  month: CalendarMonth,
  today: string,
  entries: T[],
  closingBalance: (date: string, recordedChange: number) => number | null,
  priorScheduled = 0,
) {
  let income = 0,
    out = 0,
    planned = 0,
    projection = priorScheduled;
  const groups = new Map<string, T[]>();
  for (const item of entries) {
    if (item.date < month.start || item.date > month.end) continue;
    const group = groups.get(item.date) ?? [];
    group.push(item);
    groups.set(item.date, group);
  }
  const days = month.dates.map((date) => {
    const items = groups.get(date) ?? [];
    let net = 0,
      recordedChange = 0;
    for (const item of items) {
      if (item.pending || (item.scheduled && date < today)) continue;
      net += item.amount;
      if (item.scheduled) projection += item.amount;
      else recordedChange += item.amount;
      if (item.scheduled || date > today) planned += item.amount;
      else if (item.amount > 0) income += item.amount;
      else out -= item.amount;
    }
    const balance = closingBalance(date, recordedChange);
    return {
      date,
      items,
      net,
      balance: balance === null ? null : balance + projection,
    };
  });
  return {
    days,
    income,
    out,
    planned,
    net: income - out,
    endBalance: days.at(-1)!.balance,
  };
}
