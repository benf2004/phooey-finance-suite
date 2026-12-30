import { expect, it } from "vitest";
import { initial } from "../src/initial";
import { reminders } from "../src/reminders";
import { runScheduled } from "../src/planned-postings";
import { applyActions } from "../src/actions";

const day = "2026-12-21";
function household() {
  const d = initial(day);
  d.accounts.push({
    id: "a",
    kind: "cash",
    currency: "USD",
    balance: 0,
    name: "Bank",
    date: day,
  });
  d.bills.push({
    id: "rent",
    name: "Rent",
    accountId: "a",
    due: day,
    from: day,
    mode: "scheduled",
    amount: -50000,
  });
  return d;
}

it("distinguishes no reminder from the due date and honors the inclusive lead window per occurrence", () => {
  const d = household();
  const bill = d.bills[0];
  expect(reminders(d, day)).toEqual([]);
  bill.reminderDays = 0;
  expect(reminders(d, "2026-12-20")).toEqual([]);
  expect(reminders(d, day)).toHaveLength(1);
  bill.repeat = { anchor: day, unit: "week", interval: 1 };
  bill.reminderDays = 2;
  expect(reminders(d, "2026-12-18")).toEqual([]);
  expect(reminders(d, "2026-12-19")).toEqual(reminders(d, day));
  expect(reminders(d, "2026-12-22")).toEqual([]);
  bill.skipped = [day];
  expect(reminders(d, day)).toEqual([]);
  expect(reminders(d, "2026-12-26")[0].id).toBe("bill:rent:2026-12-28");
});

it("still reminds on the due date for automatic entries until matched to a payment", () => {
  const d = household();
  Object.assign(d.bills[0], { autoPost: true, reminderDays: 0 });
  runScheduled(d, day);
  expect(d.transactions).toHaveLength(1);
  expect(reminders(d, day)).toHaveLength(1);
  d.transactions.push({
    id: "bank",
    source: "csv",
    date: day,
    payee: "Rent",
    accountId: "a",
    amount: -50000,
    type: "expense",
  });
  runScheduled(d, day);
  expect(d.transactions).toHaveLength(1);
  expect(reminders(d, day)).toEqual([]);
});

it("uses one date per tag, independently of tagged purchases, until cleared or moved", () => {
  const d = household();
  const tag = { id: "receipt", name: "Receipts" };
  const set = (reminder?: string) =>
    applyActions(d, [{ kind: "tag", value: { ...tag, reminder } }]);
  set(day);
  expect(reminders(d, "2026-12-20")).toEqual([]);
  expect(reminders(d, day)[0].id).toBe("tag:receipt:" + day);
  expect(reminders(d, "2026-12-28")).toEqual(reminders(d, day));
  set("2026-12-29");
  expect(reminders(d, "2026-12-28")).toEqual([]);
  expect(reminders(d, "2026-12-29")[0].id).toBe("tag:receipt:2026-12-29");
  set();
  expect(reminders(d, "2026-12-29")).toEqual([]);
});
