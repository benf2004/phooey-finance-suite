import { skipped } from "../planned-postings";
import type {
  Action,
  Category,
  Data,
  Period,
  Schedule,
  Target,
  Transaction,
} from "../model";
import {
  addDays,
  occurrenceDate,
  periodAt,
  validateSchedule,
} from "../engine-calendar";
import { amount, amountFor, inputFor } from "./format";

export function currentTarget(data: Data, categoryId: string, start: string) {
  return data.targets.reduce<Target | undefined>(
    (latest, target) =>
      target.categoryId === categoryId &&
      target.from <= start &&
      (!latest || target.from > latest.from)
        ? target
        : latest,
    undefined,
  );
}

export type TargetEdit = {
  category?: Category;
  name: string;
  period: Period;
  value: string;
  temporary: boolean;
  rollover: boolean;
  schedule?: Schedule;
  id: string;
};
export function targetActions(edit: TargetEdit): Action[] {
  const categoryId = edit.category?.id ?? edit.id;
  const start = edit.period.start;
  const actions: Action[] = [];
  const name = edit.name.trim();
  if (!name) throw new Error("Give this category a name.");
  if (edit.category?.name !== name)
    actions.push({ kind: "category", value: { id: categoryId, name } });
  const cents = amount(edit.value, true);
  actions.push(
    edit.temporary
      ? {
          kind: "override",
          value: { categoryId, period: start, amount: cents },
        }
      : {
          kind: "target",
          value: {
            categoryId,
            from: start,
            amount: cents,
            rollover: edit.rollover,
            schedule: edit.schedule,
          },
        },
  );
  return actions;
}

export function schedulePreview(s: Schedule) {
  if (!validateSchedule(s)) return [];
  try {
    return [0, 1, 2].map((i) => ({
      start: occurrenceDate(s, i),
      end: occurrenceDate(s, i + 1),
    }));
  } catch {
    return [];
  }
}
export function paymentMatches(
  data: Data,
  account: string,
  day: string,
  selected?: string,
) {
  // Recent unpaid and upcoming dates remain selectable for payments made off-schedule.
  const matched = new Set(
    data.transactions.map((t) => t.occurrence).filter(Boolean),
  );
  const close = (date: string) =>
    day && date >= addDays(day, -45) && date <= addDays(day, 90);
  return data.bills
    .filter((b) => b.accountId === account)
    .flatMap((bill) => {
      const dates = new Set([bill.due]);
      if (selected?.startsWith(bill.id + ":"))
        dates.add(selected.slice(bill.id.length + 1));
      if (bill.repeat && day) {
        // Locate the previous occurrence without cycling through every historical period.
        const schedule = { ...bill.repeat, anchor: bill.due };
        const stub = { settings: { ...data.settings, schedule, history: [] } };
        let date = periodAt(stub, addDays(day, -45)).start;
        while (date <= addDays(day, 90)) {
          if (date >= bill.due) dates.add(date);
          date = periodAt(stub, date).end;
        }
      }
      return [...dates].flatMap((date) => {
        const occurrence = bill.id + ":" + date;
        return selected === occurrence ||
          (!matched.has(occurrence) &&
            !skipped(bill, date) &&
            (date === bill.due || close(date)))
          ? [{ bill, occurrence, date }]
          : [];
      });
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
export type Draft = {
  id: string;
  current?: Transaction;
  type: "income" | "expense" | "refund" | "transfer";
  accountId: string;
  to: string;
  date: string;
  payee: string;
  value: string;
  note: string;
  pending: boolean;
  categoryId: string;
  currency?: string;
  tags: string[];
  parts: {
    categoryId: string;
    value: string;
    tags?: string[];
    note?: string;
  }[];
  occurrence?: string;
};
// Keep saved tag names intact, including commas in imported or mobile tags.
export function draftDetails(seed: Transaction | undefined, currency: string) {
  return {
    note: seed?.note ?? "",
    tags: seed?.tags ?? [],
    parts:
      seed?.splits?.map((s) => ({
        categoryId: s.categoryId,
        value: inputFor(Math.abs(s.amount), currency),
        tags: s.tags,
        note: s.note,
      })) ?? [],
  };
}
// A single account can cover just one category of a multi-account receipt.
// Keep its allocation intact, including any note, tags and linked refunds.
function minimumParts(current?: Transaction) {
  return current?.paymentId && current.splits?.length === 1 ? 1 : 2;
}
// Compute in currency minor units, using the same parser as the saved transaction.
export function splitBalance(
  draft: Pick<Draft, "value" | "parts" | "current">,
  currency: string,
) {
  try {
    const total = amountFor(draft.value, currency);
    const assigned = draft.parts.reduce(
      (sum, part) =>
        sum + (part.value.trim() ? amountFor(part.value, currency) : 0),
      0,
    );
    const empty = draft.parts.findIndex((part) => !part.value.trim());
    const remaining = total - assigned;
    return {
      remaining,
      empty,
      valid:
        remaining === 0 &&
        empty < 0 &&
        draft.parts.length >= minimumParts(draft.current) &&
        draft.parts.every((p) => p.categoryId),
    };
  } catch {
    return { remaining: null, empty: -1, valid: false };
  }
}
export function transactionAction(draft: Draft): Action {
  const {
    accountId,
    date,
    type,
    payee,
    note,
    pending,
    occurrence,
    categoryId,
    current,
  } = draft;
  const parse = (v: string) =>
    draft.currency ? amountFor(v, draft.currency) : amount(v);
  const total = parse(draft.value);
  if (type === "transfer" && !current) {
    if (!draft.to || draft.to === accountId)
      throw new Error("Choose a different destination account.");
    return {
      kind: "transfer",
      amount: total,
      date,
      from: accountId,
      to: draft.to,
      occurrence: occurrence || undefined,
    };
  }
  const sign =
    type === "expense" || (type === "transfer" && (current?.amount ?? 0) < 0)
      ? -1
      : 1;
  const splits = draft.parts.length
    ? draft.parts.map((part) => ({
        categoryId: part.categoryId,
        amount: sign * parse(part.value),
        ...(part.note?.trim() && { note: part.note.trim() }),
        ...(part.tags?.length && { tags: part.tags }),
      }))
    : undefined;
  if (
    splits &&
    (splits.length < minimumParts(current) ||
      splits.reduce((n, s) => s.amount + n, 0) !== sign * total)
  )
    throw new Error(
      "Split this purchase between at least two categories and match the amount above.",
    );
  if (!payee.trim()) throw new Error("Enter the name on the transaction.");
  return {
    kind: "transaction",
    value: {
      id: current?.id ?? draft.id,
      accountId,
      date,
      payee: payee.trim(),
      note: note.trim(),
      tags: draft.tags,
      pending,
      type: type === "refund" ? "expense" : type,
      amount: sign * total,
      categoryId: splits ? undefined : categoryId || undefined,
      splits,
      occurrence: occurrence || undefined,
    },
  };
}
