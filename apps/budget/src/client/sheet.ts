import { canTransact } from "../../../../packages/shared/account-kinds";
import type { Data, Transaction } from "../model";
import { cleanList } from "../server/categorization";
import { pathAt } from "../planning";
import { parseCurrency, inputFor } from "../currency";
import { canPostDetached, entrySchema } from "../server/ledger";
import { describeError, registerPayee } from "./format";
import { baseValue } from "./ledger-amount";

export const headings = {
  date: "Date",
  categoryId: "Category",
  amount: "Amount",
  baseAmount: "Base amount",
  accountId: "Account",
  payee: "Payee",
  note: "Note",
  tags: "Tags",
  type: "Type",
  groupId: "Group",
  method: "Method",
  location: "Location",
  reference: "Reference",
  time: "Time",
  url: "Link",
  pending: "Status",
  excluded: "Budget",
} as const;
export type Column = keyof typeof headings;
export const allColumns = Object.keys(headings) as Column[];
const legacyColumns = [
  "date",
  "payee",
  "type",
  "accountId",
  "categoryId",
  "amount",
  "tags",
  "note",
];
export type SheetSettings = {
  layoutVersion?: number;
  columns: Column[];
  sort: Column;
  reverse: boolean;
  grid: boolean;
};
export const defaults: SheetSettings = {
  layoutVersion: 2,
  columns: allColumns.slice(0, 8),
  sort: "date",
  reverse: true,
  grid: false,
};
export function settingsFor(value: string | null): SheetSettings {
  try {
    const saved: SheetSettings = JSON.parse(value || "{}");
    if (
      !Array.isArray(saved.columns) ||
      !saved.columns.length ||
      !saved.columns.every((c) => allColumns.includes(c)) ||
      !allColumns.includes(saved.sort)
    )
      return defaults;
    // Only upgrade an untouched layout. A user can still recreate it explicitly.
    const migrate =
      !saved.layoutVersion &&
      saved.columns.length === legacyColumns.length &&
      saved.columns.every((c, i) => c === legacyColumns[i]);
    return {
      ...defaults,
      ...saved,
      columns: migrate ? defaults.columns : [...new Set(saved.columns)],
    };
  } catch {
    return defaults;
  }
}
export function typeName(t: Transaction) {
  return t.type === "transfer"
    ? "Transfer"
    : t.type === "income"
      ? "Income"
      : t.amount > 0
        ? "Refund"
        : "Expense";
}
// Keep simple lists compatible with external spreadsheets. Use the same JSON
// array format as CSV exports when a plain cell would change a tag on paste.
export function tagCellText(tags: string[] = []) {
  const plain = tags.join(", ");
  return tags.some((tag) => tag.includes(",")) ||
    plain.startsWith("[") ||
    clipboardCell(plain) !== plain
    ? JSON.stringify(tags)
    : plain;
}
function parseTags(value: string) {
  if (value.startsWith("[")) {
    try {
      const items: unknown = JSON.parse(value);
      if (Array.isArray(items) && items.every((tag) => typeof tag === "string"))
        return cleanList(items);
    } catch {
      // An ordinary tag can start with a bracket.
    }
  }
  return cleanList(value.split(","));
}
export function cellText(data: Data, t: Transaction, key: Column) {
  switch (key) {
    case "note":
    case "payee":
      return registerPayee(data, t)[key] ?? "";
    case "accountId":
      return data.accounts.find((a) => a.id === t.accountId)?.name ?? "";
    case "categoryId":
      return t.splits?.length
        ? "Split (" + t.splits.length + ")"
        : t.categoryId
          ? pathAt(data.categories, t.categoryId)
          : "";
    case "amount":
      return inputFor(
        t.amount,
        data.accounts.find((a) => a.id === t.accountId)?.currency ??
          data.settings.currency,
      );
    case "baseAmount": {
      const amount = baseValue(data, t);
      return amount === null ? "" : inputFor(amount, data.settings.currency);
    }
    case "tags":
      return tagCellText(t.tags);
    case "type":
      return typeName(t);
    case "pending":
      return t.pending ? "Pending" : "Posted";
    case "excluded":
      return t.excluded ? "Exclude" : "Include";
    default:
      return t[key] ?? "";
  }
}
export function lockedCell(
  t: Transaction | undefined,
  key: Column,
  data?: Data,
) {
  if (key === "baseAmount") return true;
  if (!t) return false;
  if (t.transferId) return true;
  if (t.type === "transfer" && (key === "type" || key === "categoryId"))
    return true;
  if (
    (t.providerId || t.source === "simplefin") &&
    (["accountId", "date", "amount"].includes(key) ||
      (key === "pending" && (!data || !canPostDetached(data, t))))
  )
    return true;
  if (
    (t.paymentId || t.refundOf || t.splits?.length) &&
    ["type", "amount", "accountId", "categoryId"].includes(key)
  )
    return true;
  return !!(t.paymentId && ["date", "pending"].includes(key));
}
export function rowFromDraft(
  data: Data,
  original: Transaction | undefined,
  values: Partial<Record<Exclude<Column, "tags">, string>> & {
    tags?: string | string[];
  },
  today: string,
  accountId?: string,
): Transaction {
  const t: Transaction = original
    ? { ...original }
    : {
        id: crypto.randomUUID(),
        date: today,
        payee: "",
        type: "expense",
        amount: 0,
        accountId:
          accountId ||
          data.accounts.find((a) => !a.archived && canTransact(a))?.id ||
          "",
      };
  const changes: Partial<Record<Column, string>> = {};
  for (const key of Object.keys(values) as Column[]) {
    if (original && cellText(data, original, key) === values[key]) continue;
    // Allow a full-row paste to span the computed column without shifting cells.
    if (key === "baseAmount") continue;
    if (original && lockedCell(original, key, data))
      throw Error(
        headings[key] + " is protected. Review the linked transaction.",
      );
    const value = values[key];
    if (Array.isArray(value)) t.tags = cleanList(value);
    else changes[key] = value?.trim();
  }
  const unique = (choices: { id: string }[], label: string) => {
    if (choices.length !== 1)
      throw Error(
        choices.length
          ? "Ambiguous " + label + ". Use the full name."
          : "Unknown " + label + ". Choose an existing " + label + ".",
      );
    return choices[0].id;
  };
  if (changes.accountId !== undefined) {
    const name = changes.accountId.toLowerCase();
    t.accountId = unique(
      data.accounts.filter(
        (a) => !a.archived && canTransact(a) && a.name.toLowerCase() === name,
      ),
      "account",
    );
  }
  const unit = data.accounts.find(
    (a) => a.id === t.accountId && !a.archived && canTransact(a),
  )?.currency;
  if (!unit) throw Error("Choose an active account.");
  if (
    original &&
    t.accountId !== original.accountId &&
    unit !== data.accounts.find((a) => a.id === original.accountId)?.currency
  )
    throw Error("Use the form to change currency.");
  if (changes.categoryId !== undefined) {
    const name = changes.categoryId.toLowerCase();
    t.categoryId = name
      ? unique(
          data.categories.filter(
            (c) =>
              !c.archived &&
              (c.name.toLowerCase() === name ||
                pathAt(data.categories, c.id).toLowerCase() === name),
          ),
          "category",
        )
      : undefined;
  }
  for (const key of ["date", "payee"] as const)
    if (changes[key] !== undefined) t[key] = changes[key]!;
  if (!t.payee) throw Error("Enter a payee.");
  if (changes.amount !== undefined)
    t.amount = parseCurrency(changes.amount, unit);
  if (!t.amount) throw Error("Enter a nonzero amount.");
  const type = changes.type?.toLowerCase();
  if (type !== undefined) {
    if (type === "transfer")
      throw Error(
        "Choose both accounts in Add transaction to create a transfer.",
      );
    if (!["expense", "income", "refund"].includes(type))
      throw Error("Use Expense, Income or Refund.");
    t.type = type === "income" ? "income" : "expense";
    if (type !== "expense" && changes.amount !== undefined && t.amount < 0)
      throw Error("Income and refunds must be positive.");
    t.amount = (type === "expense" ? -1 : 1) * Math.abs(t.amount);
  } else if (!original) t.type = t.amount > 0 ? "income" : "expense";
  else if (t.type === "income" && t.amount < 0)
    throw Error("Change Type to Expense first.");
  else if (
    t.type === "expense" &&
    original.amount < 0 &&
    t.amount > 0 &&
    changes.amount !== undefined &&
    !changes.amount.startsWith("+")
  )
    t.amount = -t.amount;
  if (
    original &&
    (original.providerId || original.source === "simplefin") &&
    original.amount !== t.amount
  )
    throw Error("The bank controls the sign of this entry.");
  if (changes.tags !== undefined) t.tags = parseTags(changes.tags);
  for (const key of [
    "groupId",
    "method",
    "reference",
    "time",
    "location",
    "note",
    "url",
  ] as const)
    if (changes[key] !== undefined) t[key] = changes[key] || undefined;
  if (changes.pending !== undefined) {
    if (!/^pending$|^posted$/i.test(changes.pending))
      throw Error("Choose Pending or Posted.");
    t.pending = changes.pending.toLowerCase() === "pending";
  }
  if (changes.excluded !== undefined) {
    if (!/^include$|^exclude$/i.test(changes.excluded))
      throw Error("Choose Include or Exclude.");
    t.excluded = changes.excluded.toLowerCase() === "exclude";
  }
  const pastedBase = values.baseAmount?.trim();
  if (pastedBase && pastedBase !== cellText(data, t, "baseAmount"))
    throw Error(
      "Base amount is calculated. Leave its cell blank when pasting.",
    );
  const check = entrySchema.safeParse(t);
  if (!check.success) {
    const issue = check.error.issues[0];
    throw Error(headings[issue.path[0] as Column] + " · " + issue.message);
  }
  return t;
}

export function parseRange(text: string) {
  if (text.length > 1_500_000)
    throw Error("Paste a smaller range, or import this file.");
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((s) => s.split("\t"));
}
export function previewPaste(
  data: Data,
  rows: Transaction[],
  columns: Column[],
  matrix: string[][],
  today: string,
  accountId?: string,
) {
  return matrix.map((cells, i) => {
    const original = rows[i];
    try {
      if (cells.length > columns.length)
        throw Error("The row extends beyond the visible columns.");
      if (cells.every((s) => s === ""))
        throw Error("Blank row. Fill it or exclude it.");
      const draft = Object.fromEntries(
        cells.map((text, c) => [columns[c], text]),
      );
      const value = rowFromDraft(data, original, draft, today, accountId);
      return { original, value, error: "" };
    } catch (e) {
      return { original, value: undefined, error: describeError(e) };
    }
  });
}
export function clipboardCell(text: string) {
  // A copied note or payee must not become an executable spreadsheet formula.
  const plain = text.replace(/[\r\n\t]/g, " ");
  return /^\s*[=+@-]/.test(plain) && !/^[-+]?\d+(?:\.\d+)?$/.test(plain)
    ? "'" + plain
    : plain;
}
