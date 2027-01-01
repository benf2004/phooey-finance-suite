import type { Data, Tag } from "./model";
import { billTitle, dueDates } from "./planned-postings";
import { addDays } from "./engine-calendar";
import { valuation } from "./wealth";
export const topics = {
  bills: "Upcoming payments",
  tags: "Tag reminders",
  prices: "Price targets",
  invitations: "Household invitations",
  household: "Household changes",
};
export type Topic = keyof typeof topics;
export type Reminder = {
  id: string;
  topic: Topic;
  title: string;
  date: string;
  text: string;
};

// Keep the single-line text for native clients. Render web and email from
// structured fields so a separator in a user-entered name is unambiguous.
export function reminder(
  id: string,
  topic: Topic,
  title: string,
  date: string,
): Reminder {
  const text = title + " · " + (topic === "bills" ? "due " : "") + date;
  return { id, topic, title, date, text };
}

export function byReminderDate(a: Reminder, b: Reminder, today: string) {
  if (!a.date || !b.date) return Number(!a.date) - Number(!b.date);
  if (a.date < today && b.date < today) return b.date.localeCompare(a.date);
  if (a.date < today || b.date < today) return a.date < today ? 1 : -1;
  return a.date.localeCompare(b.date);
}

export function tagReminderId(tag: Tag) {
  return "tag:" + tag.id + ":" + tag.reminder;
}

export function reminders(data: Data, today: string) {
  const list: Reminder[] = [];
  // Automatic entries are provisional. Budget can record a bill on its due
  // date before the user has paid it or the bank has matched it.
  // A zero-day reminder is explicit. Missing means “No reminder”.
  const bills = data.bills.filter((b) => b.reminderDays != null);
  const paid = new Set<string>();
  if (bills.length) {
    for (const t of data.transactions)
      if (t.occurrence && (!t.id.startsWith("auto-") || t.edited))
        paid.add(t.occurrence);
  }
  for (const bill of bills) {
    for (const date of dueDates(
      bill,
      today,
      addDays(today, 1 + bill.reminderDays!),
    )) {
      const id = bill.id + ":" + date;
      if (!paid.has(id))
        list.push(reminder("bill:" + id, "bills", billTitle(bill), date));
    }
  }
  for (const t of data.tags ?? [])
    if (t.reminder && t.reminder <= today)
      list.push(
        reminder(
          tagReminderId(t),
          "tags",
          "Review tag “" + t.name + "”",
          t.reminder,
        ),
      );
  for (const a of data.assets ?? []) {
    if (a.alert == null) continue;
    const v = valuation(data, a, today);
    if (v.alert && v.price)
      list.push(
        reminder(
          "price:" + a.id + ":" + v.price.id,
          "prices",
          a.name + " · price target reached",
          v.price.date,
        ),
      );
  }
  return list;
}
