// Shared D1, separate SQL namespaces. Product code receives a capability for
// exactly one namespace. There are no unscoped product tables on a shard.
export type Product = "budget" | "finance" | "invoicer";
export const tables = {
  budget:
    "web_walkthroughs merchant_scan merchant_dirty budget_changes budget_cleanup budget_approvals budget_grants budget_recovery budget_import_batches budget_events budget_push budget_push_events budget_bank_skips budget_connection budget_job_guards budget_deliveries budget_generation budget_commits budget_settings budget_notifications budget_consent budget_identity budget_sessions budget_access_log budget_codes budget_jobs budget_households budget_records_v4 budget_members budget_records budget_clients budget_limits budget_attempts budget_invites",
  finance:
    "web_walkthroughs merchant_scan merchant_dirty product_identity transfer_scan transfer_queue automatic_transfer_pairs incomplete_csv_entries transfer_imports transfer_eligible transactions automatic_transfer_options categories admin_credentials accounts transfer_options write_guards attachment_cleanup transfer_dismissals tax_payments rate_limits splits transfer_suggestions rules transaction_search balance_snapshots settings idempotency transaction_attachments sessions audit connections imports jobs oauth_codes access_tokens transfer_links oauth_clients legacy_transfer_dismissals ledger_entries",
  invoicer:
    "web_walkthroughs invoices idempotency settings businesses product_identity login_attempts sessions api_keys customers shares presets counters assets",
};
const names = Object.fromEntries(
  Object.entries(tables).map(([p, list]) => [p, new Set(list.split(" "))]),
) as Record<Product, Set<string>>;
export function prefix(cell: string) {
  if (!/^[a-f0-9]{16}$/.test(cell)) throw Error("Invalid storage namespace");
  return "px_" + cell + "_";
}

// Only application SQL templates are accepted. Values always go through bind.
// Also qualify table.column, FTS MATCH, UPSERT and FK references. Skip string
// literals (including escaped apostrophes, JSON paths and SQL-like user data).
export function qualify(
  sql: string,
  cell: string,
  product: Product,
  ddlNames?: Set<string>,
) {
  const ns = prefix(cell);
  if (!ddlNames) {
    if (
      !/^\s*(?:(?:SELECT|WITH|INSERT|DELETE|UPDATE|REPLACE)\b|PRAGMA table_info\(\w+\)\s*$)/i.test(
        sql,
      ) ||
      /px_|sqlite_|_cf_|pragma_|shard_|d1_migrations|[\u0000]/i.test(sql)
    )
      throw Error("Unsupported shard query");
  }
  const objects = ddlNames ?? names[product];
  return sql.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|\x60[^\x60]*\x60|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|[a-zA-Z_][\w$]*|[;']/g,
    (token: string, at: number) => {
      if (
        !ddlNames &&
        (token === ";" ||
          token === "'" ||
          /^(?:attach|detach|vacuum|load_extension|eval|fts3_tokenizer)$/i.test(
            token,
          ))
      )
        throw Error("Unsupported shard statement");
      if (token.startsWith("'")) return token;
      const key = token.replace(/^["\x60\[]|["\x60\]]$/g, "").toLowerCase();
      if (!objects.has(key)) return token;
      // A result alias such as "(SELECT ...) splits FROM ..." is not a relation.
      if (
        !ddlNames &&
        /\)\s*$/.test(sql.slice(0, at)) &&
        !/^\s*\./.test(sql.slice(at + token.length))
      )
        return token;
      return ns + key;
    },
  );
}
export function scopedDatabase(
  raw: D1Database,
  cell: string,
  product: Product,
): D1Database {
  const own = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  function wrap(s: D1PreparedStatement): D1PreparedStatement {
    const out = {
      bind: (...values: unknown[]) => wrap(s.bind(...values)),
      first: s.first.bind(s),
      run: s.run.bind(s),
      all: s.all.bind(s),
      raw: (...args: []) => s.raw(...args),
    } as D1PreparedStatement;
    own.set(out, s);
    return Object.freeze(out);
  }
  return Object.freeze({
    prepare(sql: string) {
      return wrap(raw.prepare(qualify(sql, cell, product)));
    },
    batch(statements: D1PreparedStatement[]) {
      return raw.batch(
        statements.map((s) => {
          const stmt = own.get(s);
          if (!stmt) throw Error("Foreign statement in shard batch");
          return stmt;
        }),
      );
    },
  }) as D1Database;
}
