import { z } from "zod";
import { assert, id } from "./util";
import type { Ledger } from "./ledger";

export const selection = z
  .array(
    z.object({ id: z.string().min(1), revision: z.number().int().positive() }),
  )
  .max(500);
export type Historical = {
  id: string;
  revision: number;
  payee_label: string | null;
  category_id?: string | null;
  type?: string;
  tags?: string;
  rule_id?: string | null;
};
export function guard(
  db: D1Database,
  sql: string,
  ...args: (string | number)[]
) {
  const key = id();
  return [
    db
      .prepare("INSERT INTO write_guards VALUES(?,COALESCE((" + sql + "),0))")
      .bind(key, ...args),
    db.prepare("DELETE FROM write_guards WHERE id=?").bind(key),
  ];
}

// Compare every revision in the batch, including when undoing. A concurrent
// bank update or edit makes the whole batch stale rather than partially applied.
export function applyChanges(
  ledger: Ledger,
  action: "payee.apply" | "rule.apply" | "history.undo",
  before: Historical[],
  after: Historical[],
) {
  const db = ledger.db;
  const undoId = id();
  const refs = before.map(({ id, revision }) => ({ id, revision }));
  assert(
    new Set(refs.map((tx) => tx.id)).size === refs.length,
    400,
    "Duplicate selection.",
  );
  // Name-only edits (including rule renames and their undo) can touch
  // linked transfers. Never write their category, type, splits or tags.
  const classify = after[0]?.tags !== undefined;
  const trackRule = after[0]?.rule_id !== undefined;
  const statements = guard(
    db,
    `SELECT COUNT(*)=? FROM transactions t JOIN accounts a ON t.account_id=a.id
    JOIN json_each(?) j ON t.id=json_extract(j.value,'$.id') AND t.revision=json_extract(j.value,'$.revision')
    WHERE t.deleted=0 AND a.archived=0 AND t.payee_manual=0
    ${classify ? "AND t.transfer_id IS NULL" : ""}`,
    refs.length,
    JSON.stringify(refs),
  );
  for (let offset = 0; offset < after.length; offset += 50) {
    statements.push(
      db
        .prepare(
          `UPDATE transactions AS t SET payee_label=json_extract(j.value,'$.payee_label'),
      ${classify ? "category_id=json_extract(j.value,'$.category_id'), type=json_extract(j.value,'$.type'), tags=json_extract(j.value,'$.tags')," : ""}
      ${trackRule ? "rule_id=(SELECT id FROM rules WHERE id=json_extract(j.value,'$.rule_id'))," : ""}
      revision=t.revision+1 FROM json_each(?) j WHERE t.id=json_extract(j.value,'$.id')`,
        )
        .bind(JSON.stringify(after.slice(offset, offset + 50))),
    );
  }
  for (let i = 0; i < before.length; i++) {
    statements.push(
      ledger.auditStatement(action, before[i].id, before[i], {
        ...after[i],
        revision: before[i].revision + 1,
        undoId,
      }),
    );
  }
  return { statements, undoId };
}
export async function undoHistory(ledger: Ledger, undoId: string) {
  const rows = await ledger.db
    .prepare(
      `SELECT entity_id,before_json,after_json FROM audit WHERE actor=? AND action IN ('payee.apply','rule.apply')
  AND json_extract(after_json,'$.undoId')=?`,
    )
    .bind(ledger.actor, undoId)
    .all<{ entity_id: string; before_json: string; after_json: string }>();
  assert(
    rows.results.length && rows.results.length <= 500,
    409,
    "Cannot undo this selection.",
  );
  const before: Historical[] = [],
    after: Historical[] = [];
  for (const row of rows.results) {
    const prior = JSON.parse(row.before_json);
    const saved = JSON.parse(row.after_json);
    assert(
      prior.id === row.entity_id && saved.id === row.entity_id,
      409,
      "Invalid selection.",
    );
    before.push(saved);
    after.push(prior);
  }
  await ledger.db.batch(
    applyChanges(ledger, "history.undo", before, after).statements,
  );
  return { updated: before.length };
}
