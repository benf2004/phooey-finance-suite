import { canTransact } from "../../../packages/shared/account-kinds";
import type { Bill, Data, Schedule, Transaction } from "./model";
import {
  addDays,
  daysBetween,
  occurrenceDate,
  occurrences,
  periodFor,
} from "./engine-calendar";
import { applyLedger } from "./server/ledger";

export function billTitle(bill: Bill) {
  return bill.title || bill.name;
}

export function skipped(b: Bill, day: string) {
  return !!(
    (b.ends && day >= b.ends) ||
    (b.paused && (!b.pausedFrom || day >= b.pausedFrom)) ||
    b.pauses?.some((p) => day >= p.start && day < p.end) ||
    b.skipped?.includes(day)
  );
}
export function plannedAmount(b: Bill, day: string) {
  const revision = b.versions
    ?.filter((r) => r.from <= day)
    .sort((a, b) => b.from.localeCompare(a.from))[0];
  return (
    b.changed?.find((r) => r.date === day)?.amount ??
    revision?.amount ??
    b.amount
  );
}
export function dueDates(b: Bill, start: string, end: string) {
  if (end <= start || b.due >= end) return [];
  if (!b.repeat) return b.due >= start && !skipped(b, b.due) ? [b.due] : [];
  const schedule = { ...b.repeat, anchor: b.due };
  const offset =
    start > b.due ? occurrences(schedule, { start: b.due, end: start }) : 0;
  const count = occurrences(schedule, { start, end });
  if (count > 10000)
    throw Error("Choose a shorter period for scheduled activity.");
  return Array.from({ length: count }, (_, i) =>
    occurrenceDate(schedule, offset + i),
  ).filter((date) => !skipped(b, date));
}
const normalized = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");
const external = (t: Transaction) =>
  !!(t.importId || t.providerId || (t.source && t.source !== "manual"));

// Use integer minor units, so the boundary is inclusive in every currency.
export const variablePercent = 5;
export function amountTolerance(estimate: number) {
  return Math.floor((Math.abs(estimate) * variablePercent) / 100);
}

function matchesAmount(b: Bill, day: string, amount: number) {
  const expected = plannedAmount(b, day);
  return (
    expected === amount ||
    !!(
      b.variableAmount &&
      b.repeat &&
      !b.toAccountId &&
      Math.abs(expected - amount) <= amountTolerance(expected)
    )
  );
}

// Auto-posts are provisional. Only replace an untouched estimate when one
// import and one occurrence match. Two real imports must agree on the amount.
export function matchScheduled(data: Data) {
  let changes = 0;
  if (!data.bills.length) return changes;
  const byOccurrence = new Map(
    data.transactions.filter((t) => t.occurrence).map((t) => [t.occurrence, t]),
  );
  const matches = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (
      t.pending ||
      t.occurrence ||
      t.type === "transfer" ||
      !external(t) ||
      t.excluded ||
      t.refundOf ||
      t.paymentId
    )
      continue;
    const options: string[] = [];
    for (const b of data.bills) {
      if (
        b.toAccountId ||
        b.accountId !== t.accountId ||
        normalized(b.name) !== normalized(t.payee)
      )
        continue;
      for (const day of dueDates(b, addDays(t.date, -3), addDays(t.date, 4))) {
        if (!matchesAmount(b, day, t.amount) || b.reverted?.includes(day))
          continue;
        const id = b.id + ":" + day;
        const previous = byOccurrence.get(id);
        if (
          !previous ||
          (previous.id.startsWith("auto-") && !previous.edited) ||
          (t.providerId &&
            previous.source === "csv" &&
            previous.amount === t.amount &&
            !previous.edited &&
            previous.date === t.date)
        )
          options.push(id);
      }
    }
    if (options.length === 1)
      matches.set(options[0], [...(matches.get(options[0]) ?? []), t]);
  }
  for (const [id, rows] of matches) {
    if (rows.length !== 1) continue;
    const t = rows[0],
      previous = byOccurrence.get(id);
    if (previous) {
      if (
        previous.transferId ||
        previous.paymentId ||
        previous.splits?.length ||
        data.transactions.some((x) => x.refundOf === previous.id)
      )
        continue;
      t.importId ??= previous.importId;
      t.note ??= previous.note;
      t.tags ??= previous.tags;
      for (const p of [...(data.projects ?? []), ...(data.goals ?? [])])
        if (p.entries)
          p.entries = p.entries.map((x) => (x === previous.id ? t.id : x));
      for (const a of data.assets ?? [])
        for (const e of a.activity ?? [])
          if (e.transactionId === previous.id) e.transactionId = t.id;
      data.transactions = data.transactions.filter((x) => x !== previous);
    }
    t.occurrence = id;
    if (!t.splits?.length)
      t.categoryId ??=
        previous?.categoryId ??
        data.bills.find((b) => id.startsWith(b.id + ":"))?.categoryId;
    changes++;
  }
  return changes;
}

export function runScheduled(data: Data, day: string) {
  let changed = matchScheduled(data);
  const matched = new Set(
    [
      ...data.transactions,
      ...(data.trash ?? []).flatMap((item) => item.rows),
    ].map((t) => t.occurrence),
  );
  for (const b of data.bills) {
    if (
      !b.autoPost ||
      b.paused ||
      !data.accounts.some((a) => a.id === b.accountId && !a.archived)
    )
      continue;
    const first = [b.autoStart ?? day, addDays(day, -366)].sort().at(-1)!;
    for (const date of dueDates(b, first, addDays(day, 1))) {
      const occurrence = b.id + ":" + date;
      if (matched.has(occurrence) || b.reverted?.includes(date)) continue;
      const amount = plannedAmount(b, date);
      if (b.toAccountId) {
        if (!data.accounts.some((a) => a.id === b.toAccountId && !a.archived))
          continue;
        applyLedger(data, {
          kind: "transfer",
          date,
          amount: Math.abs(amount),
          from: b.accountId,
          to: b.toAccountId,
          occurrence,
        });
        const auto = data.transactions.find((t) => t.occurrence === occurrence);
        if (auto) auto.id = "auto-" + auto.id;
      } else {
        const categoryId = data.categories.find(
          (c) => c.id === b.categoryId && !c.archived,
        )?.id;
        applyLedger(data, {
          kind: "transaction",
          value: {
            id: "auto-" + crypto.randomUUID(),
            date,
            payee: b.name,
            amount,
            type: amount < 0 ? "expense" : "income",
            categoryId,
            accountId: b.accountId,
            occurrence,
          },
        });
        const auto = data.transactions.find((t) => t.occurrence === occurrence);
        if (auto) auto.edited = false;
      }
      changed++;
      matched.add(occurrence);
    }
  }
  return changed;
}

const cadences = [
  { unit: "week", interval: 1, days: 7 },
  { unit: "week", interval: 2, days: 14 },
  { unit: "month", interval: 1, days: 30 },
  { unit: "month", interval: 2, days: 61 },
  { unit: "month", interval: 3, days: 91 },
  { unit: "month", interval: 6, days: 183 },
  { unit: "year", interval: 1, days: 365 },
] as const;

// Fit the postings to one calendar schedule. Try each as the anchor
// so a short February or a weekend shift doesn't move every future payment.
function inferRepeat(rows: Transaction[]): Schedule | undefined {
  const steps = rows.length - 1;
  const span = daysBetween(rows[0].date, rows[steps].date);
  const cadence = cadences.find((c) => Math.abs(span - steps * c.days) <= 6);
  if (!cadence) return;
  const { unit, interval } = cadence;
  const tolerance = unit === "week" ? 1 : 2;
  let best: Schedule | undefined;
  let error = Infinity;
  for (const [i, row] of rows.entries()) {
    const schedule = { unit, interval, anchor: row.date };
    const offsets = rows.map((r, j) =>
      Math.abs(daysBetween(occurrenceDate(schedule, j - i), r.date)),
    );
    const total = offsets.reduce((s, n) => s + n, 0);
    if (total < error && Math.max(...offsets) <= tolerance) {
      best = {
        unit,
        interval,
        anchor: occurrenceDate(schedule, rows.length - i),
      };
      error = total;
    }
  }
  return best;
}

function alreadyScheduled(
  b: Bill,
  t: Transaction,
  due: string,
  amount: number,
) {
  if (
    !b.repeat ||
    b.toAccountId ||
    b.accountId !== t.accountId ||
    normalized(b.name) !== normalized(t.payee) ||
    (b.ends && b.ends <= due)
  )
    return false;
  const { start, end } = periodFor({ ...b.repeat, anchor: b.due }, due);
  return [start, end].some(
    (day) =>
      day >= b.due &&
      Math.abs(daysBetween(day, due)) <= 3 &&
      matchesAmount(b, day, amount),
  );
}

export function repeatSuggestions(data: Data, today?: string) {
  const accounts = new Set(
    data.accounts.filter((a) => !a.archived && canTransact(a)).map((a) => a.id),
  );
  const merchants = new Map<string, Transaction[]>();
  for (const t of data.transactions) {
    if (
      t.pending ||
      t.occurrence ||
      t.type === "transfer" ||
      t.excluded ||
      t.refundOf ||
      t.paymentId ||
      !t.amount ||
      !t.payee.trim() ||
      !accounts.has(t.accountId) ||
      (today && t.date > today)
    )
      continue;
    const key = JSON.stringify([
      t.accountId,
      normalized(t.payee),
      Math.sign(t.amount),
    ]);
    if (!merchants.has(key)) merchants.set(key, []);
    merchants.get(key)!.push(t);
  }

  const suggestions: (Bill & { repeat: Schedule })[] = [];
  for (const rows of merchants.values()) {
    if (rows.length < 3) continue;
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const prices = new Map<number, Transaction[]>();
    for (const t of rows) {
      if (!prices.has(t.amount)) prices.set(t.amount, []);
      const charges = prices.get(t.amount)!;
      if (charges.at(-1)?.date !== t.date) charges.push(t);
    }

    function suggest(sample: Transaction[], estimate?: number) {
      const repeat = inferRepeat(sample);
      if (!repeat) return false;
      const due = repeat.anchor;
      const t = sample[2];
      const amount = estimate ?? t.amount;
      if (
        (!today || daysBetween(due, today) <= 3) &&
        !data.bills.some((b) => alreadyScheduled(b, t, due, amount))
      ) {
        suggestions.push({
          id: "",
          name: t.payee.trim(),
          amount,
          ...(estimate != null && { variableAmount: true }),
          accountId: t.accountId,
          from: due,
          due,
          repeat,
          mode: "scheduled",
          categoryId: data.categories.find(
            (c) => c.id === t.categoryId && !c.archived,
          )?.id,
        });
      }
      return true;
    }

    const used = new Set<number>();
    function suggestVariable(sample: Transaction[]) {
      // Compare the full range to prevent drift across successive payments.
      const [low, median, high] = sample
        .map((t) => Math.abs(t.amount))
        .sort((x, y) => x - y);
      if (low === high || high - low > amountTolerance(low)) return false;
      // Alternating prices on the same monthly date can be variable rent.
      // Two independent monthly dates can look biweekly over just 3 rows.
      const separate = sample.every((t) => {
        const charges = prices.get(t.amount)!;
        return charges.length >= 3 && inferRepeat(charges.slice(-3));
      });
      if (separate && !inferRepeat(rows.slice(-6))) return false;
      if (!suggest(sample, Math.sign(sample[2].amount) * median)) return false;
      for (const t of sample) used.add(t.amount);
      return true;
    }

    const recent = rows.slice(-3);
    if (!suggestVariable(recent)) {
      const [a, b, c] = recent;
      // Keep a one-time price change fixed when two consecutive amounts agree.
      const step = Math.abs(c.amount - a.amount);
      const base = Math.min(Math.abs(a.amount), Math.abs(c.amount));
      if (
        (a.amount === b.amount || b.amount === c.amount) &&
        step > amountTolerance(base) &&
        step * 10 <= base &&
        suggest(recent)
      ) {
        used.add(a.amount);
        used.add(c.amount);
      } else if (rows.length >= 4) {
        // An unrelated payment (e.g. a parking fee paid to the landlord)
        // can interrupt the series. Never discard a similar-sized charge.
        const four = rows.slice(-4);
        for (const extra of four) {
          if (
            four.some(
              (t) =>
                t !== extra &&
                Math.abs(t.amount - extra.amount) <= amountTolerance(t.amount),
            )
          )
            continue;
          if (suggestVariable(four.filter((t) => t !== extra))) break;
        }
      }
    }

    for (const [price, charges] of prices) {
      if (charges.length < 3 || used.has(price)) continue;
      // Two same-price subscriptions can alternate at the same merchant.
      // Require both patterns before treating them as independent streams.
      if (charges.length >= 6) {
        const recent = charges.slice(-6);
        const first = [recent[0], recent[2], recent[4]];
        const second = [recent[1], recent[3], recent[5]];
        if (!inferRepeat(recent) && inferRepeat(first) && inferRepeat(second)) {
          suggest(first);
          suggest(second);
          continue;
        }
      }
      if (suggest(charges.slice(-3))) continue;
      // Allow one unrelated purchase among the four most recent charges.
      if (charges.length >= 4) {
        const [w, x, y, z] = charges.slice(-4);
        if (!suggest([w, x, z]) && !suggest([w, y, z])) suggest([w, x, y]);
      }
    }
  }
  return suggestions.sort((a, b) => a.due.localeCompare(b.due));
}
