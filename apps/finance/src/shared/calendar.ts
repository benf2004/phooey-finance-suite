import {
  calendarTotals,
  type CalendarMonth,
} from "../../../../packages/shared/transaction-calendar";
import type { Account, Transaction } from "./models";

export type CalendarRow = Pick<
  Transaction,
  | "id"
  | "posted"
  | "account_id"
  | "amount"
  | "pending"
  | "category_name"
  | "description"
  | "merchant"
  | "type"
  | "split_count"
>;
export type CalendarData = {
  openings: { id: string; balance: number }[];
  items: CalendarRow[];
};

export function financeCalendar(
  data: CalendarData,
  accounts: Account[],
  month: CalendarMonth,
  today: string,
  payee: (row: CalendarRow) => string,
) {
  const included = new Map(accounts.map((a) => [a.id, a.name]));
  const openings = data.openings.filter((a) => included.has(a.id));
  let running = openings.reduce((sum, a) => sum + a.balance, 0);
  const entries = data.items
    .filter((t) => included.has(t.account_id))
    .map((t) => {
      const label = t.split_count
        ? "Split · " + t.split_count
        : t.type === "transfer"
          ? "Transfer"
          : t.category_name ||
            (t.type === "income" ? "Income" : "Uncategorized");
      return {
        id: t.id,
        date: t.posted,
        amount: t.amount,
        label,
        payee: payee(t) || t.description,
        account: included.get(t.account_id)!,
        pending: !!t.pending,
      };
    });
  return calendarTotals(month, today, entries, (_, change) => {
    running += change;
    return openings.length && openings.length === accounts.length
      ? running
      : null;
  });
}
