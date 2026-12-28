import {
  aliasKey,
  resolvePayee,
} from "../../../../packages/shared/payee-matching";
import {
  enabled,
  initialize,
  matches,
} from "../../../../packages/merchant-icons/catalog";
import { background, scan } from "../../../../packages/merchant-icons/scan";
import type { Payee } from "../model";
import { findPayee } from "./categorization";
import type { Env } from "./access";
import { transferScanReady } from "./jobs-common";
import { activeLedger } from "./generations";

export function scanBudget(env: Env, db: D1Database, householdId: string) {
  return background(async () => {
    if (!enabled(env)) return;
    if (
      await scan(env, db, {
        ready: async () =>
          (await transferScanReady(db)) &&
          !!(await db
            .prepare(
              "SELECT 1 FROM budget_identity WHERE version=1 AND household=? AND EXISTS(SELECT 1 FROM budget_generation WHERE schema_version=5)",
            )
            .bind(householdId)
            .first()),
        id: "record_id",
        columns: "body->>'payee' label, body->>'payeeId' ref",
        from:
          "budget_records WHERE ledger=" +
          activeLedger +
          " AND collection='transactions' AND body->>'type'!='transfer' AND NOT coalesce(body->>'pending',0) AND body->>'transferId' IS NULL AND NOT coalesce(body->>'payeeEdited',0) AND json_extract(body,'$.ruleFields.payee') IS NULL",
        payees: async () => {
          const rows = await savedPayees(db);
          const settings = await db
            .prepare(
              "SELECT json_extract(body,'$.ignoredPayees') ignored FROM budget_settings WHERE singleton=1",
            )
            .first<{ ignored: string | null }>();
          const ignored = new Set<string>(
            settings?.ignored ? JSON.parse(settings.ignored).map(aliasKey) : [],
          );
          return {
            domains: rows
              .filter((p) => !p.logo && p.domain)
              .map((p) => p.domain!),
            saved: rows.filter((p) => !p.logo && !p.domain).map((p) => p.name),
            resolve: ({ label, ref }) => {
              if (!label || ignored.has(aliasKey(label))) return "";
              const match = resolvePayee(rows, label, "budget");
              if (match.ambiguous) return "";
              const payee = rows.find((p) => p.id === ref) || match.payee;
              return payee?.logo || payee?.domain ? "" : payee?.name || label;
            },
          };
        },
      })
    )
      await env.JOBS.send(
        { kind: "merchants", householdId },
        { delaySeconds: 2 },
      );
  });
}

async function savedPayees(db: D1Database) {
  const { results } = await db
    .prepare(
      "SELECT body FROM budget_records WHERE ledger=" +
        activeLedger +
        " AND collection='payees'",
    )
    .all<{ body: string }>();
  return results.map((row) => JSON.parse(row.body) as Payee);
}

// The catalog sees domains or filtered merchant names, never the local pairing.
// A private asset may only be served while this ledger still references it.
export async function budgetIcons(env: Env, db: D1Database, names: string[]) {
  if (!enabled(env)) return names.map(() => null);
  const rows = await savedPayees(db);
  const entries = names.map((name) => findPayee(rows, name));
  const catalog = env.MERCHANT_DB!;
  await initialize(catalog);
  const icons = await matches(
    catalog,
    names.map((name, i) => {
      const p = entries[i];
      return p?.domain || p?.logo ? "" : p?.name || name;
    }),
  );
  const domains = [
    ...new Set(
      entries.flatMap((p) => (p?.domain && !p.logo ? [p.domain] : [])),
    ),
  ];
  if (domains.length) {
    const { results } = await catalog
      .prepare(
        "SELECT domain,asset FROM merchant_images WHERE domain IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify(domains))
      .all<{ domain: string; asset: string | null }>();
    const assets = new Map(results.map((row) => [row.domain, row.asset]));
    entries.forEach((p, i) => {
      if (p?.domain && !p.logo) icons[i] = assets.get(p.domain) ?? null;
    });
  }
  return icons;
}

export async function hasBudgetDomain(db: D1Database, domain: string) {
  return Boolean(
    await db
      .prepare(
        "SELECT 1 FROM budget_records WHERE ledger=" +
          activeLedger +
          " AND collection='payees' AND body->>'domain'=? AND body->>'logo' IS NULL LIMIT 1",
      )
      .bind(domain)
      .first(),
  );
}
