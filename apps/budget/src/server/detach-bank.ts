import { addDays } from "../engine-calendar";
import { addAmount } from "../engine-reports";
import { minor } from "./ledger";
import { storage } from "./storage";

// Shared custody has no future bank owner. Preserve imported transactions and
// earlier snapshots, but let editors reconcile the accounts from now on.
export async function detachBankAccounts(db: D1Database, householdId: string) {
  const ledger = storage(db, householdId, "custody:" + householdId);
  const data = await ledger.load();
  const linked = new Map(
    data.accounts.filter((a) => a.providerId).map((a) => [a.id, a]),
  );
  if (!linked.size) return;

  // A restored ledger can have a later reconciliation, or no observation
  // duplicating the bank snapshot. Keep all earlier closing balances.
  const missing = new Map(linked);
  for (const o of data.observations)
    if (missing.get(o.accountId)?.date === o.date) missing.delete(o.accountId);
  for (const { id: accountId, date, balance } of missing.values())
    data.observations.push({ accountId, date, balance });
  for (const o of data.observations) {
    const account = linked.get(o.accountId);
    if (account && o.date >= account.date) {
      account.date = o.date;
      account.balance = o.balance;
    }
  }

  // A bank balance closes the day. A manual opening precedes all posted
  // activity that day, and a same-day observation would mask new entries.
  const posted = new Map<string, number>();
  for (const t of data.transactions)
    if (!t.pending && linked.get(t.accountId)?.date === t.date)
      addAmount(posted, t.accountId, t.amount);
  data.observations = data.observations.filter(
    (o) => linked.get(o.accountId)?.date !== o.date,
  );
  for (const account of linked.values()) {
    delete account.providerId;
    const opening = account.balance - (posted.get(account.id) ?? 0);
    if (minor.safeParse(opening).success) account.balance = opening;
    else {
      // If the reconstructed opening exceeds the supported amount, keep
      // the closing observation and carry it into the following day.
      const { id: accountId, date, balance } = account;
      data.observations.push({ accountId, date, balance });
      account.date = addDays(date, 1);
    }
  }

  // Retain funding confirmations so newly manual cash accounts require the
  // same explicit review as any other change of funding source.
  const guard = crypto.randomUUID();
  await ledger.save(
    data,
    [
      db
        .prepare(
          "INSERT INTO budget_job_guards(id,valid) VALUES(?,NOT EXISTS(SELECT 1 FROM budget_connection))",
        )
        .bind(guard),
      db.prepare("DELETE FROM budget_job_guards WHERE id=?").bind(guard),
    ],
    "detach-bank",
  );
}
