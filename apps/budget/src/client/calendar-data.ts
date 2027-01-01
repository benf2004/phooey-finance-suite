import {
  calendarTotals,
  type CalendarMonth,
  type CalendarEntry,
} from "../../../../packages/shared/transaction-calendar";
import { addDays } from "../engine-calendar";
import { balancesAt, historicalOpenings } from "../engine-reports";
import type { Account, Bill, Data, Transaction } from "../model";
import { dueDates, plannedAmount } from "../planned-postings";
import { transactionLabel } from "./format";

type BudgetEntry = CalendarEntry &
  (
    | { transaction: Transaction }
    | { schedule: { bill: Bill; date: string; occurrence: string } }
  );

export function budgetCalendar(
  data: Data,
  accounts: Account[],
  month: CalendarMonth,
  today: string,
) {
  const included = new Map(accounts.map((a) => [a.id, a]));
  const recorded = new Set(data.transactions.map((t) => t.occurrence));
  const entries: BudgetEntry[] = [];
  const posted: Transaction[] = [];
  for (const t of data.transactions) {
    const account = included.get(t.accountId);
    if (!account) continue;
    if (!t.pending) posted.push(t);
    if (t.date < month.start || t.date > month.end) continue;
    entries.push({
      id: t.id,
      date: t.date,
      amount: t.amount,
      label: transactionLabel(t, data.categories),
      payee: t.payee || t.note || "Transaction",
      account: account.name,
      pending: t.pending,
      transaction: t,
    });
  }

  let priorScheduled = 0;
  const end = addDays(month.end, 1);
  for (const bill of data.bills) {
    const from = included.get(bill.accountId);
    const to = bill.toAccountId ? included.get(bill.toAccountId) : undefined;
    if (!from && !to) continue;
    if (
      bill.toAccountId &&
      ![bill.accountId, bill.toAccountId].every((id) =>
        data.accounts.some((a) => a.id === id && !a.archived),
      )
    )
      continue;
    for (const date of dueDates(
      bill,
      today < month.start ? today : month.start,
      end,
    )) {
      const occurrence = bill.id + ":" + date;
      if (recorded.has(occurrence)) continue;
      const amount = plannedAmount(bill, date);
      const label = bill.toAccountId
        ? "Transfer"
        : (data.categories.find((c) => c.id === bill.categoryId)?.name ??
          (amount > 0 ? "Income" : "Uncategorized"));
      function append(account: Account, value: number) {
        if (date < month.start) {
          priorScheduled += value;
          return;
        }
        entries.push({
          id: occurrence + ":" + account.id,
          date,
          amount: value,
          label: bill.title || label,
          payee: bill.name,
          account: account.name,
          scheduled: true,
          schedule: { bill: { ...bill, amount }, date, occurrence },
        });
      }
      if (from) append(from, amount);
      if (to) append(to, -amount);
    }
  }
  // Reuse the report engine's opening and reconciliation rules. Investments
  // tracked separately from these ledger accounts don't belong in this total.
  const ledger = { ...data, assets: undefined };
  const openings = historicalOpenings(ledger, accounts, posted);
  return calendarTotals(
    month,
    today,
    entries,
    (date) =>
      accounts.length
        ? balancesAt(
            ledger,
            accounts,
            posted,
            date,
            accounts[0].currency,
            undefined,
            openings,
          ).netWorth
        : null,
    priorScheduled,
  );
}
