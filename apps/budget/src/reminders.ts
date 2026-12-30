import type { Data, Tag } from "./model";
import { dueDates } from "./planned-postings";
import { addDays } from "./engine-calendar";
import { valuation } from "./wealth";
export const topics = {
  bills: "Upcoming payments",
  tags: "Tag reminders",
  prices: "Price targets",
  invitations: "Invitation activity",
  household: "Household changes",
};
export type Topic = keyof typeof topics;
export type Reminder = { id: string; topic: Topic; text: string };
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
        list.push({
          id: "bill:" + id,
          topic: "bills",
          text: bill.name + " · due " + date,
        });
    }
  }
  for (const t of data.tags ?? [])
    if (t.reminder && t.reminder <= today)
      list.push({
        id: tagReminderId(t),
        topic: "tags",
        text: "Review tag “" + t.name + "” · " + t.reminder,
      });
  for (const a of data.assets ?? []) {
    if (a.alert == null) continue;
    const v = valuation(data, a, today);
    if (v.alert && v.price)
      list.push({
        id: "price:" + a.id + ":" + v.price.id,
        topic: "prices",
        text: a.name + " · price target reached",
      });
  }
  return list;
}
