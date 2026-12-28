import { z } from "zod";
import {
  payeeSchema,
  matchKey,
  displayPayee,
  directoryName,
  type Purchase,
  recognize,
  type Payee,
} from "../shared/payees";
import { assert } from "./util";
import { aliasMode } from "../../../../packages/shared/payee-matching";
import { merchantDomain } from "../../../../packages/shared/merchant-domain";
import {
  applyChanges,
  guard,
  selection,
  type Historical,
} from "./payee-history";
import type { Ledger } from "./ledger";

export const catalogSchema = z.array(payeeSchema).superRefine((rows, ctx) => {
  const keys = new Map<string, string>(),
    ids = new Set<string>();
  for (const p of rows) {
    if (ids.has(p.id))
      ctx.addIssue({ code: "custom", message: "Duplicate payee." });
    ids.add(p.id);
    for (const s of [p.name, ...p.aliases]) {
      const key = matchKey(s);
      if (keys.has(key) && keys.get(key) !== p.id)
        ctx.addIssue({
          code: "custom",
          message: "A payee already uses this name or alias.",
        });
      keys.set(key, p.id);
    }
  }
});
export async function readPayees(db: D1Database) {
  const stored = await db
    .prepare(
      "SELECT value,revision,EXISTS(SELECT 1 FROM settings WHERE key='finance-payees-legacy') AS frozen FROM settings WHERE key='finance-payees'",
    )
    .first<{ value: string; revision: number; frozen: number }>();
  return {
    revision: stored?.revision ?? 0,
    frozen: !!stored?.frozen,
    rows: stored ? catalogSchema.parse(JSON.parse(stored.value)) : [],
  };
}
export async function legacyPayees(db: D1Database) {
  const prior = await db
    .prepare(
      "SELECT value FROM settings WHERE key IN ('finance-payees','finance-payees-legacy') ORDER BY key DESC LIMIT 1",
    )
    .first<{ value: string }>();
  return prior ? catalogSchema.parse(JSON.parse(prior.value)) : [];
}
const visibleTransactions = `FROM transactions t JOIN accounts a ON a.id=t.account_id
  WHERE t.deleted=0 AND a.archived=0`;

// Resolve each distinct label combination once. Only the history request
// needs membership IDs. Never serialize them with directory search data.
async function directoryGroups(db: D1Database, includeIds = false) {
  const { rows, frozen } = await readPayees(db);
  const legacy = frozen ? await legacyPayees(db) : rows;
  const result = await db
    .prepare(
      `SELECT t.merchant, t.description, t.payee_label, count(*) AS uses, max(t.posted) AS last,
        min(t.type='transfer' OR t.transfer_id IS NOT NULL) AS transferOnly
      ${includeIds ? ", json_group_array(t.id) AS ids" : ""}
      ${visibleTransactions}
      GROUP BY t.merchant, t.description, t.payee_label ORDER BY last DESC`,
    )
    .all<
      Purchase & {
        uses: number;
        last: string;
        transferOnly: number;
        ids?: string;
      }
    >();
  return { rows, legacy, groups: result.results };
}

export async function payeeNames(db: D1Database, includeNames = false) {
  const { rows, legacy, groups } = await directoryGroups(db);
  const grouped = new Map<
    string,
    {
      name: string;
      merchant: number;
      uses: number;
      last: string;
      payeeId: string | null;
      transferOnly: boolean;
      names?: Set<string>;
    }
  >();
  for (const group of groups) {
    const { name, payeeId, names } = directoryName(rows, group, legacy);
    const key = JSON.stringify([name.toLowerCase(), payeeId]);
    const entry = grouped.get(key) ?? {
      name,
      payeeId,
      uses: 0,
      last: group.last,
      merchant: 0,
      transferOnly: true,
      names: includeNames ? new Set<string>() : undefined,
    };
    entry.uses += group.uses;
    entry.transferOnly &&= !!group.transferOnly;
    if (group.merchant.trim()) entry.merchant = 1;
    if (entry.names) for (const variant of names) entry.names.add(variant);
    grouped.set(key, entry);
  }
  return [...grouped.values()]
    .map(({ names, transferOnly, ...entry }) =>
      names ? { ...entry, transferOnly, names: [...names] } : entry,
    )
    .sort(
      (a, b) =>
        b.uses - a.uses ||
        b.last.localeCompare(a.last) ||
        a.name.localeCompare(b.name),
    );
}

export async function payeeTransactions(
  db: D1Database,
  key: string,
  offset: number,
) {
  const { rows, legacy, groups } = await directoryGroups(db, true);
  const ids: string[] = [];
  for (const group of groups) {
    const { name, payeeId } = directoryName(rows, group, legacy);
    if ((payeeId ?? "bank:" + name.trim().toLowerCase()) === key) {
      for (const id of JSON.parse(group.ids!)) ids.push(id);
    }
  }
  if (offset >= ids.length) return { items: [], total: ids.length };
  const page = await db
    .prepare(
      `SELECT t.id, t.posted AS date, t.merchant, t.description, t.payee_label,
      t.amount, a.currency, a.name AS account, (t.type='transfer' OR t.transfer_id IS NOT NULL) AS transfer
      ${visibleTransactions} AND t.id IN (SELECT value FROM json_each(?))
      ORDER BY t.posted DESC,t.id LIMIT 50 OFFSET ?`,
    )
    .bind(JSON.stringify(ids), offset)
    .all<
      Purchase & {
        id: string;
        date: string;
        amount: number;
        currency: string;
        account: string;
        transfer: number;
      }
    >();
  return {
    items: page.results.map((tx) => ({
      id: tx.id,
      date: tx.date,
      name: displayPayee(legacy, tx),
      original: tx.description.trim() || tx.merchant.trim(),
      ...(tx.merchant.trim() &&
      tx.description.trim() &&
      tx.merchant.trim() !== tx.description.trim()
        ? { merchant: tx.merchant.trim() }
        : {}),
      amount: tx.amount,
      currency: tx.currency,
      account: tx.account,
      transfer: !!tx.transfer,
    })),
    total: ids.length,
  };
}

export const changeSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  value: payeeSchema
    .omit({ id: true, revision: true })
    .extend({
      domain: z.string().trim().max(2048),
    })
    .nullable(),
  merge: selection.optional(),
  items: selection.optional(),
  correction: z
    .object({ id: z.string(), revision: z.number().int().positive() })
    .optional(),
});
type Change = z.infer<typeof changeSchema>;

async function prepareChange(ledger: Ledger, change: Change) {
  const db = ledger.db,
    { rows, revision, frozen } = await readPayees(db);
  const prior = rows.find((p) => p.id === change.id);
  assert(
    (prior?.revision ?? 0) === change.revision && (prior || change.value),
    409,
    "This payee changed. Refresh before saving.",
  );
  const next = change.value
    ? { ...change.value, id: change.id, revision: change.revision + 1 }
    : null;
  if (next?.domain && prior?.domain !== next.domain) {
    next.domain = merchantDomain(next.domain);
    assert(next.domain, 400, "Enter a public website address.");
  }
  if (next && prior) {
    next.ignored ??= prior.ignored;
    next.customIcon ??= prior.customIcon;
    if (!next.aliasModes && prior.aliasModes)
      next.aliasModes = Object.fromEntries(
        Object.entries(prior.aliasModes).filter(([alias]) =>
          next.aliases.includes(alias),
        ),
      );
  }
  const merged = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  for (const ref of change.merge ?? []) {
    const source = rows.find((p) => p.id === ref.id);
    assert(
      source &&
        source.revision === ref.revision &&
        !merged.has(ref.id) &&
        next &&
        !next.ignored &&
        next.id !== ref.id,
      409,
      "Check the payees to merge.",
    );
    merged.add(ref.id);
    for (const alias of [source.name, ...source.aliases]) {
      if (
        [next.name, ...next.aliases].some(
          (name) => matchKey(name) === matchKey(alias),
        )
      )
        continue;
      next.aliases.push(alias);
      const mode = aliasMode(source, alias);
      if (mode) next.aliasModes = { ...next.aliasModes, [alias]: mode };
    }
    stmts.push(
      ledger.auditStatement("payee.merge", source.id, source, { id: next.id }),
    );
  }
  if (next?.category_id)
    assert(
      await db
        .prepare("SELECT id FROM categories WHERE id=? AND type!='transfer'")
        .bind(next.category_id)
        .first(),
      400,
      "Choose an income or expense category.",
    );
  const catalog = rows.filter((p) => p.id !== change.id && !merged.has(p.id));
  if (next) catalog.push(next);
  const value = JSON.stringify(catalogSchema.parse(catalog));
  assert(
    new TextEncoder().encode(value).length < 1_900_000,
    400,
    "The payee directory is full.",
  );
  stmts.push(
    ...guard(
      db,
      "SELECT COALESCE((SELECT revision FROM settings WHERE key='finance-payees'),0)=? AND (?='' OR EXISTS(SELECT 1 FROM categories WHERE id=? AND type!='transfer'))",
      revision,
      next?.category_id ?? "",
      next?.category_id ?? "",
    ),
  );
  // Freeze the old, dynamically resolved names once. This preserves historical
  // labels without rewriting every transaction when choosing future-only.
  if (
    !frozen &&
    (change.items || change.merge || next?.aliasModes || next?.ignored)
  ) {
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO settings(key,value) VALUES('finance-payees-legacy',?)",
        )
        .bind(
          JSON.stringify(
            rows.map((p) => ({
              ...p,
              tags: [],
              category_id: null,
              domain: "",
            })),
          ),
        ),
    );
  }
  if (next)
    for (const source of rows.filter(
      (p) => merged.has(p.id) || p.id === change.id,
    )) {
      if (source.name !== next.name)
        stmts.push(
          db
            .prepare(
              "UPDATE rules SET set_payee=? WHERE set_payee=? COLLATE NOCASE",
            )
            .bind(next.name, source.name),
        );
    }
  stmts.push(
    db
      .prepare(
        "INSERT INTO settings(key,value) VALUES('finance-payees',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,revision=settings.revision+1",
      )
      .bind(value),
    ledger.auditStatement("payee.save", change.id, prior, next),
  );
  return { prior, next, stmts, rows, catalog, merged };
}
type Candidate = Historical & {
  merchant: string;
  description: string;
  posted: string;
  amount: number;
  currency: string;
};
async function evaluate(
  ledger: Ledger,
  prepared: Awaited<ReturnType<typeof prepareChange>>,
  items?: Change["items"],
) {
  const { next, catalog, rows, merged } = prepared;
  const matches: (Candidate & {
    before: string;
    after: string;
    transfer: boolean;
  })[] = [];
  const conflicts = new Set<string>();
  if (next && !next.ignored) {
    const legacy = await legacyPayees(ledger.db);
    const query = ledger.db
      .prepare(`SELECT t.id,t.revision,t.payee_label,t.merchant,t.description,t.posted,t.amount,a.currency,
      (t.type='transfer' OR t.transfer_id IS NOT NULL) AS transfer
      FROM transactions t JOIN accounts a ON t.account_id=a.id LEFT JOIN rules r ON r.id=t.rule_id
      WHERE t.deleted=0 AND a.archived=0 AND t.payee_manual=0
      AND (t.user_edited=0 OR t.merchant='' OR t.type='transfer' OR t.transfer_id IS NOT NULL) AND coalesce(r.set_payee,'')=''
      ${items ? "AND t.id IN (SELECT json_extract(value,'$.id') FROM json_each(?))" : ""}
      ORDER BY t.posted DESC,t.id`);
    const candidates = await (
      items ? query.bind(JSON.stringify(items)) : query
    ).all<Candidate & { transfer: number }>();
    for (const tx of candidates.results) {
      const before = displayPayee(legacy, tx);
      if (before === next.name) continue;
      const prior = rows.find((p) => p.name === before);
      const resolution = recognize(catalog, tx);
      if (
        resolution.ambiguous ||
        (resolution.payee?.id === next.id &&
          prior &&
          prior.id !== next.id &&
          !merged.has(prior.id))
      ) {
        if (conflicts.size < 20) conflicts.add(before);
        continue;
      }
      if (
        resolution.payee?.id === next.id ||
        (prior &&
          (merged.has(prior.id) ||
            (prior.id === next.id && prepared.prior?.name !== next.name)))
      )
        matches.push({
          ...tx,
          transfer: !!tx.transfer,
          before,
          after: next.name,
        });
    }
  }
  return { matches, conflicts: [...conflicts] };
}
export async function previewPayee(ledger: Ledger, input: unknown) {
  return evaluate(
    ledger,
    await prepareChange(ledger, changeSchema.parse(input)),
  );
}
export async function preparePayeeEdit(ledger: Ledger, change: Change) {
  const prepared = await prepareChange(ledger, change);
  const { prior, next, stmts } = prepared;
  let undoId: string | undefined;
  if (change.items?.length) {
    const { matches } = await evaluate(ledger, prepared, change.items);
    assert(
      matches.length === change.items.length &&
        matches.every((tx) =>
          change.items!.some(
            (ref) => ref.id === tx.id && ref.revision === tx.revision,
          ),
        ),
      409,
      "Matches changed. Preview again before saving.",
    );
    const before = matches.map(({ id, revision, payee_label }) => ({
      id,
      revision,
      payee_label,
    }));
    const batch = applyChanges(
      ledger,
      "payee.apply",
      before,
      before.map((tx) => ({ ...tx, payee_label: next!.name })),
    );
    stmts.push(...batch.statements);
    undoId = batch.undoId;
  }
  return { prior, next, stmts, undoId };
}

export async function rememberRename(
  ledger: Ledger,
  key: string,
  payee: string | undefined,
  input: unknown,
) {
  const change = changeSchema.parse(input);
  assert(
    payee &&
      change.value?.name === payee &&
      !change.value.ignored &&
      !change.correction,
    400,
    "Check the preferred payee.",
  );
  change.items = (change.items ?? []).filter((ref) => ref.id !== key);
  return preparePayeeEdit(ledger, change);
}

export async function savePayee(
  ledger: Ledger,
  input: unknown,
  requestKey?: string,
) {
  const change = changeSchema.parse(input);
  const req = await ledger.prepareRequest<{
    payee: Payee | null;
    undoId?: string;
  }>("payee.save", change, requestKey);
  if (req.prior) return req.prior;
  const { prior, next, stmts, undoId } = await preparePayeeEdit(ledger, change);
  if (change.correction) {
    const tx = change.correction;
    assert(next?.category_id, 400, "Choose a default category.");
    stmts.push(
      ...guard(
        ledger.db,
        "SELECT EXISTS(SELECT 1 FROM transactions WHERE id=? AND revision=? AND deleted=0 AND category_id=?)",
        tx.id,
        tx.revision,
        next.category_id,
      ),
      ledger.auditStatement("payee.correction", tx.id, prior, {
        revision: tx.revision,
        payee: next,
      }),
    );
  }
  const result = { payee: next, undoId };
  await ledger.db.batch([...stmts, ...req.statements(result)]);
  return result;
}
export async function undoCorrection(
  ledger: Ledger,
  input: unknown,
  requestKey?: string,
) {
  const data = z
    .object({
      id: z.string(),
      revision: z.number().int().positive(),
      payeeId: z.string().uuid().optional(),
    })
    .parse(input);
  const req = await ledger.prepareRequest<{ revision: number }>(
    "category.undo",
    data,
    requestKey,
  );
  if (req.prior) return req.prior;
  const db = ledger.db;
  const history = await db
    .prepare(
      "SELECT action,before_json,after_json FROM audit WHERE entity_id=? AND actor=? AND action IN ('transaction.update','payee.correction') AND json_extract(after_json,'$.revision')=? ORDER BY rowid DESC",
    )
    .bind(data.id, ledger.actor, data.revision)
    .all<{ action: string; before_json: string | null; after_json: string }>();
  const edit = history.results.find(
    (r) =>
      r.action === "transaction.update" &&
      JSON.parse(r.after_json).field === "category_id",
  );
  assert(edit?.before_json, 409, "This edit can no longer be undone.");
  const old = JSON.parse(edit.before_json);
  const entries = [
    ...guard(
      db,
      "SELECT EXISTS(SELECT 1 FROM transactions t JOIN accounts a ON t.account_id=a.id WHERE t.id=? AND t.revision=? AND t.deleted=0 AND a.archived=0)",
      data.id,
      data.revision,
    ),
  ];
  if (data.payeeId) {
    const saved = history.results.find(
      (r) =>
        r.action === "payee.correction" &&
        JSON.parse(r.after_json).payee.id === data.payeeId,
    );
    assert(saved, 409, "This default changed. Refresh to check the payee.");
    const updated = JSON.parse(saved.after_json).payee;
    const change = changeSchema.parse({
      id: updated.id,
      revision: updated.revision,
      value: saved.before_json ? JSON.parse(saved.before_json) : null,
    });
    entries.push(...(await prepareChange(ledger, change)).stmts);
  }
  const result = { revision: data.revision + 1 };
  await db.batch([
    ...entries,
    db
      .prepare(
        "UPDATE transactions SET category_id=?,type=?,user_edited=?,rule_id=?,revision=revision+1 WHERE id=?",
      )
      .bind(old.category_id, old.type, old.user_edited, old.rule_id, data.id),
    ledger.auditStatement(
      "category.undo",
      data.id,
      JSON.parse(edit.after_json),
      old,
    ),
    ...req.statements(result),
  ]);
  return result;
}
