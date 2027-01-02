import type { Data } from "../model";
import type { BudgetRow } from "../named";
import { parentAt } from "../planning";

export type LimitGroup = {
  id: string;
  name: string;
  owner?: BudgetRow;
  rows: BudgetRow[];
  target: number;
  carry: number;
  spent: number;
  remaining: number;
};

// Keep the first occurrence of each group in the user's chosen sort order.
// Only top-level limits contribute money. Subcategory caps share their owner's funds.
export function groupLimits(
  rows: BudgetRow[],
  categories: Data["categories"],
  start: string,
) {
  const index = new Map(categories.map((c) => [c.id, c]));
  const items: (LimitGroup | BudgetRow)[] = [];
  const groups = new Map<string, LimitGroup>();
  for (const row of rows) {
    const owner = row.limits?.length ? row : undefined;
    const parents = new Set(
      row.categories.map((id) => {
        const category = index.get(id);
        return category && parentAt(category, start);
      }),
    );
    const [parentId] = parents;
    const parent = parents.size === 1 && parentId && index.get(parentId);
    const heading = owner
      ? { id: "limit." + row.budgetId, name: row.name }
      : parent && parent.name
        ? { id: "parent." + parent.id, name: parent.name }
        : undefined;
    if (!heading) {
      items.push(row);
      continue;
    }
    const { id, name } = heading;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        name,
        owner,
        rows: [],
        target: 0,
        carry: 0,
        spent: 0,
        remaining: 0,
      };
      groups.set(id, group);
      items.push(group);
    }
    group.rows.push(row);
    group.target += row.target;
    group.carry += row.carry;
    group.spent += row.spent;
    group.remaining += row.remaining;
  }
  return items;
}
