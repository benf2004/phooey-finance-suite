import { balancesAt, cents } from "../engine-reports";
import type { Account, Data } from "../model";

export type AccountGroup = {
  name: string;
  rows: { account: Account; balance: number | null }[];
  total: number | null;
};

export function groupedBalances(
  data: Data,
  visible: Account[],
  day: string,
  currency: string,
): AccountGroup[] {
  const accounts = visible.filter((a) => a.currency === currency);
  const { balances } = balancesAt(
    data,
    accounts,
    data.transactions.filter((t) => !t.pending),
    day,
    currency,
  );
  const groups = new Map<string, AccountGroup>();
  // balancesAt returns one signed balance per account in the same order.
  accounts.forEach((account, index) => {
    const name = account.groupId ?? "";
    let group = groups.get(name);
    if (!group) {
      group = { name, rows: [], total: 0 };
      groups.set(name, group);
    }
    const { balance } = balances[index];
    group.rows.push({ account, balance });
    // Budget exclusions affect reports, not the actual account balance.
    if (!account.archived && group.total !== null)
      group.total = balance === null ? null : cents(group.total + balance);
  });
  return [...groups.values()].sort((a, b) =>
    Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name),
  );
}
