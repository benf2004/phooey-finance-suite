import { merchantName } from "../../../../packages/shared/merchants";
import {
  aliasKey,
  resolvePayee,
} from "../../../../packages/shared/payee-matching";
import type { Data, Payee, Rule, Transaction } from "../model";

export function cleanList(items: string[] = []) {
  const seen = new Set<string>();
  return items
    .map((s) => s.trim())
    .filter((s) => {
      const key = s.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Each source is validated separately, but defaults and rules can add tags.
// Check the final lists at write time so previews can still show every match.
export const MAX_TAGS = 100;
export const tagLimitMessage = `Use at most ${MAX_TAGS} tags per transaction or split, including defaults and rules.`;
export function withinTagLimit(t: Transaction) {
  return (
    (t.tags?.length ?? 0) <= MAX_TAGS &&
    !t.splits?.some((s) => (s.tags?.length ?? 0) > MAX_TAGS)
  );
}

export function findPayee(
  payees: Payee[] = [],
  description: string,
  bankText?: string,
) {
  return resolvePayee(payees, description, "budget", bankText).payee;
}

// Older ledgers recorded an edit on the entire row, without identifying the
// field. Treat an unexplained change from the original label as a manual rename.
export function manuallyNamed(t: Transaction) {
  return (
    t.payeeEdited ??
    Boolean(
      // Linking sets edited even when the bank name hasn't been touched.
      (t.transferOrigin ? t.transferOrigin.edited : t.edited) &&
      t.rawPayee &&
      t.rawPayee !== t.payee &&
      !t.payeeId &&
      !t.ruleFields?.payee,
    )
  );
}

// Present older, untouched imports without rewriting the saved ledger.
export function registerPayee(_data: Data, t: Transaction) {
  if (
    t.edited ||
    t.payeeId ||
    t.rawPayee ||
    t.ruleFields?.payee ||
    t.type === "transfer" ||
    !t.source ||
    t.source === "manual"
  )
    return t;
  const { payee, rawPayee } = statementPayee({}, t.payee);
  return { payee, note: t.note ?? rawPayee };
}

// Direct transfer links cannot be restored when a leg becomes a reserved
// reconciliation adjustment. Keep the synthetic adjustment itself intact too.
export function canNameTransfer(t: Transaction, name: string) {
  return (
    (t.type !== "transfer" && !t.transferId) ||
    (t.source && t.source !== "manual") ||
    (t.payee !== "Balance adjustment" &&
      t.rawPayee !== "Balance adjustment" &&
      name !== "Balance adjustment")
  );
}

// Keep old bank cleanup consistent with imports and the register. A cleaned
// label must never turn an explicit exact alias into a looser match.
function matchLabel(
  payees: Payee[],
  label: string,
  bank: string | undefined,
  display: string,
) {
  const match = resolvePayee(payees, label, "budget", bank);
  if (match.payee || match.ambiguous || display === label) return match.payee;
  return resolvePayee(payees, display, "budget", undefined, true).payee;
}

type DirectoryRecord = {
  key: string;
  name: string;
  saved?: Payee;
  ignored?: boolean;
  uses: number;
  last: string;
  history: Transaction[];
  names: string[];
};

// Group identical bank labels once, including when an alias only applies to
// future imports. This projection never changes the saved transaction name.
export function payeeDirectory(data: Data) {
  const entries = new Map<string, DirectoryRecord>();
  const skipped = new Set(data.settings.ignoredPayees?.map(aliasKey));
  const resolved = new Map<string, string>();
  const variants = new Map<string, Set<string>>();
  for (const p of data.payees ?? [])
    entries.set(p.id, {
      key: p.id,
      name: p.name,
      saved: p,
      uses: 0,
      last: "",
      history: [],
      names: [],
    });
  for (const t of data.transactions) {
    const label = t.payee.trim() || t.rawPayee?.trim();
    if (!label) continue;
    const display = registerPayee(data, t).payee;
    let id = t.payeeId && entries.get(t.payeeId)?.saved?.id;
    if (!id) {
      // A one-off rename keeps its own identity, but its bank text remains
      // searchable. Distinct descriptions can match different saved aliases.
      const bank =
        manuallyNamed(t) || t.ruleFields?.payee ? undefined : t.rawPayee;
      const cacheKey = JSON.stringify([label, bank, display]);
      id = resolved.get(cacheKey);
      if (!id) {
        const saved = matchLabel(data.payees ?? [], label, bank, display);
        id = saved?.id ?? "bank:" + aliasKey(label);
        resolved.set(cacheKey, id);
      }
      if (!entries.has(id))
        entries.set(id, {
          key: id,
          name: label,
          uses: 0,
          last: "",
          history: [],
          names: [],
          ignored: skipped.has(aliasKey(label)),
        });
    }
    const entry = entries.get(id)!;
    const names = variants.get(id) ?? new Set<string>();
    for (const name of [label, t.rawPayee?.trim(), display]) {
      if (name && name !== entry.name && !names.has(name)) {
        names.add(name);
        entry.names.push(name);
      }
    }
    variants.set(id, names);
    entry.history.push(t);
    entry.uses++;
    if (t.date > entry.last) entry.last = t.date;
  }
  return entries;
}

export function savedPayees(data: Data) {
  return [...payeeDirectory(data).values()].flatMap(({ saved, uses, last }) =>
    saved ? [{ ...saved, uses, last }] : [],
  );
}

export function unrecognizedPayees(data: Data, ignored = false) {
  return [...payeeDirectory(data).values()]
    .filter((row) => !row.saved && row.ignored === ignored)
    .map(({ name, uses, last }) => ({ name, uses, last }))
    .sort(
      (a, b) =>
        b.uses - a.uses ||
        b.last.localeCompare(a.last) ||
        a.name.localeCompare(b.name),
    );
}

// Only relabel selected rows. Never rerun rules or defaults on a past purchase.
export function previewPayee(data: Data, payee: Payee) {
  const directory = (data.payees ?? []).filter((p) => p.id !== payee.id);
  const old = data.payees?.find((p) => p.id === payee.id);
  directory.push(payee);
  const name = payee.name.trim();
  if (!name) return [];
  return data.transactions.flatMap((before) => {
    if (
      !canNameTransfer(before, name) ||
      before.ruleFields?.payee ||
      manuallyNamed(before)
    )
      return [];
    if (before.payeeId) {
      if (before.payeeId !== payee.id || before.payee === name) return [];
    } else if (
      before.payee !== old?.name &&
      matchLabel(
        directory,
        before.payee,
        before.rawPayee,
        registerPayee(data, before).payee,
      ) !== payee
    )
      return [];
    const after = { ...before, payee: name, payeeId: payee.id, edited: true };
    if (name !== before.payee) after.rawPayee ??= before.payee;
    return [{ before, after }];
  });
}

export function orderedRules(data: Data) {
  return [...data.rules].sort(
    (a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity),
  );
}
export function matches(data: Data, r: Rule, t: Transaction) {
  const has = (value?: string, search?: string) =>
    !search || !!value?.toLowerCase().includes(search.toLowerCase());
  return (
    has(t.payee, r.match) &&
    has(t.rawPayee || t.payee, r.merchant) &&
    has(t.note, r.noteMatch) &&
    (!r.type || t.type === r.type) &&
    (!r.source || r.source === (t.source || "manual")) &&
    (!r.accountId || t.accountId === r.accountId) &&
    (!r.groupId ||
      data.accounts.find((a) => a.id === t.accountId)?.groupId === r.groupId) &&
    (!r.day || Number(t.date.slice(-2)) === r.day) &&
    (r.minAmount === undefined || Math.abs(t.amount) >= r.minAmount) &&
    (r.maxAmount === undefined || Math.abs(t.amount) <= r.maxAmount) &&
    (!r.categoryId ||
      data.categories.some((c) => c.id === r.categoryId && !c.archived))
  );
}
// Only a pure payee rename is meaningful for a transfer. Mixed rules
// must not change its classification, notes, tags or budget treatment.
function renameOnly(r: Rule) {
  return (
    !!r.setPayee &&
    !r.categoryId &&
    !r.tags?.length &&
    !r.setNote &&
    r.exclude === undefined
  );
}

function apply(data: Data, t: Transaction, rule?: Rule, manual = false) {
  const before = { ...t };
  const rename =
    rule?.setPayee && !manuallyNamed(t) ? rule.setPayee : undefined;
  const name = rename || t.payee;
  // Running a historical category rule must not silently apply a future-only alias.
  const payee = rename
    ? findPayee(data.payees, name)
    : data.payees?.find((p) => p.id === t.payeeId && p.name === name);
  const canonical = payee?.name || name;
  if (!canNameTransfer(t, canonical)) return;
  if (canonical !== t.payee) {
    t.rawPayee ??= t.payee;
    t.payee = canonical;
  }
  if (payee) t.payeeId = payee.id;
  else if (rename) delete t.payeeId;
  if (t.type === "transfer" || t.transferId) {
    if (rule && before.payee !== t.payee) {
      t.ruleId = rule.id;
      t.ruleFields = { ...t.ruleFields, payee: rule.id };
    }
    return;
  }
  if (!t.categoryId && !t.splits?.length) {
    const choice =
      rule?.categoryId || (!manual ? payee?.categoryId : undefined);
    if (choice && data.categories.some((c) => c.id === choice && !c.archived))
      t.categoryId = choice;
  } else if (manual && rule?.categoryId && !t.splits?.length)
    t.categoryId = rule.categoryId;
  if (!manual && !t.location && payee?.location) t.location = payee.location;
  const defaults = (id?: string) =>
    data.categories.find((c) => c.id === id)?.defaultTags || [];
  const tags = cleanList([
    ...(t.tags || []),
    ...(rule?.tags || []),
    ...(!manual ? payee?.tags || [] : []),
    ...(!manual || rule?.categoryId ? defaults(t.categoryId) : []),
  ]);
  if (tags.length) t.tags = tags;
  if (!manual && t.splits?.length)
    t.splits = t.splits.map((s) => {
      const tags = cleanList([...(s.tags || []), ...defaults(s.categoryId)]);
      return tags.length ? { ...s, tags } : s;
    });
  if (rule) {
    if (rule.setNote && (!t.note || manual)) t.note = rule.setNote;
    if (rule.exclude !== undefined && (manual || t.excluded === undefined))
      t.excluded = rule.exclude;
    const fields = (
      ["payee", "categoryId", "note", "tags", "excluded"] as const
    ).filter((k) => JSON.stringify(t[k]) !== JSON.stringify(before[k]));
    if (fields.length) {
      t.ruleId = rule.id;
      t.ruleFields = {
        ...t.ruleFields,
        ...Object.fromEntries(fields.map((k) => [k, rule.id])),
      };
    }
  }
}

// Resolve the original label before stripping a branch or processor so
// explicit aliases still win. Keep the statement for rules and search.
export function statementPayee(
  data: Pick<Data, "payees">,
  label: string,
  description = label,
) {
  const cleaned = merchantName(label);
  const saved = matchLabel(data.payees ?? [], label, description, cleaned);
  const payee = saved?.name || (cleaned.length <= 500 ? cleaned : label);
  return {
    payee,
    payeeId: saved?.id,
    rawPayee: description !== payee ? description : undefined,
  };
}

// Called only for new entries. Explicit fields win over automatic assignments.
export function annotate(data: Data, t: Transaction, resolved = false) {
  const transfer = t.type === "transfer" || !!t.transferId;
  const payee = resolved
    ? undefined
    : findPayee(data.payees, t.payee, t.rawPayee);
  if (payee && !canNameTransfer(t, payee.name)) return;
  if (payee) t.payeeId = payee.id;
  if (payee && payee.name !== t.payee) {
    t.rawPayee ??= t.payee;
    t.payee = payee.name;
  }
  const rule = orderedRules(data).find(
    (r) =>
      !r.paused &&
      (!transfer || renameOnly(r)) &&
      matches(data, r, t) &&
      (!r.categoryId ||
        (!t.categoryId && !t.splits?.length) ||
        r.setPayee ||
        r.setNote ||
        r.tags?.length ||
        r.exclude !== undefined),
  );
  apply(data, t, rule);
}

export function previewRun(data: Data, rule: Rule) {
  return data.transactions.flatMap((before) => {
    if (
      ((before.type === "transfer" || before.transferId) &&
        !renameOnly(rule)) ||
      before.paymentId ||
      !matches(data, rule, before) ||
      (before.splits?.length && rule.categoryId)
    )
      return [];
    const after = { ...before };
    apply(data, after, rule, true);
    if (
      JSON.stringify({ ...after, ruleId: undefined }) ===
      JSON.stringify({ ...before, ruleId: undefined })
    )
      return [];
    after.edited = true;
    return [{ before, after }];
  });
}
