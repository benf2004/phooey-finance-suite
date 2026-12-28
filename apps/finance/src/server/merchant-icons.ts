import {
  enabled,
  initialize,
  matches,
  type MerchantBindings,
} from "../../../../packages/merchant-icons/catalog";
import { background, scan } from "../../../../packages/merchant-icons/scan";
import { publicDomain } from "../../../../packages/merchant-icons/source";
import { payeeFor, matchKey, recognize } from "../shared/payees";
import { readPayees, legacyPayees } from "./payees";
import type { AppEnv } from "./auth";

export const merchantJob = "merchant-discovery";
export function scanFinance(env: AppEnv) {
  return background(async () => {
    if (!enabled(env)) return;
    const db = env.DB;
    if (
      await scan(env, db, {
        ready: async () =>
          !(await db
            .prepare(
              "SELECT 1 FROM transfer_imports UNION ALL SELECT 1 FROM incomplete_csv_entries UNION ALL SELECT 1 FROM settings WHERE key='demo' LIMIT 1",
            )
            .first()),
        columns:
          "coalesce(nullif(trim(t.merchant),''),t.description) label,t.description ref",
        id: "t.id",
        // No manual edits or rule actions are sent for discovery. Only the
        // bank text is considered, and aliases resolve in the workspace.
        from: "transactions t WHERE t.user_edited=0 AND t.payee_manual=0 AND t.rule_id IS NULL AND t.deleted=0 AND t.pending=0 AND t.type!='transfer' AND t.transfer_id IS NULL AND NOT EXISTS(SELECT 1 FROM incomplete_csv_entries WHERE id=t.id)",
        payees: async () => {
          const { rows, frozen } = await readPayees(db);
          const original = frozen ? await legacyPayees(db) : [];
          const ignored = new Set(
            rows.filter((p) => p.ignored).map((p) => matchKey(p.name)),
          );
          return {
            domains: rows
              .filter((p) => !p.ignored)
              .map((p) => p.domain)
              .filter(Boolean),
            saved: rows
              .filter((p) => !p.domain && !p.ignored)
              .map((p) => p.name),
            resolve: ({ label, ref }) => {
              if (ignored.has(matchKey(label))) return "";
              const tx = { merchant: label, description: ref ?? "" };
              const { payee, ambiguous } = recognize(rows, tx);
              if (ambiguous || payee?.domain) return "";
              if (payee) return payee.name;
              if (recognize(original, tx).payee) return "";
              return label;
            },
          };
        },
      })
    )
      await env.JOBS.send({ jobId: merchantJob }, { delaySeconds: 2 });
  });
}

// Resolve private overrides against this workspace only. Never submit the alias
// or add the user-selected pairing to the public name directory.
export async function financeIcons(
  env: MerchantBindings & { DB: D1Database },
  names: string[],
) {
  if (!enabled(env)) return names.map(() => null);
  const { rows } = await readPayees(env.DB);
  const entries = names.map((label) =>
    payeeFor(rows, { merchant: label, description: "" }),
  );
  const db = env.MERCHANT_DB!;
  await initialize(db);
  const ids = await matches(
    db,
    names.map((n, i) => (entries[i]?.domain ? "" : entries[i]?.name || n)),
  );
  const domains = [
    ...new Set(entries.map((e) => e?.domain || "").filter(publicDomain)),
  ];
  if (domains.length) {
    const json = JSON.stringify(domains);
    const results = await db
      .prepare(
        "SELECT domain,asset FROM merchant_images WHERE domain IN (SELECT value FROM json_each(?))",
      )
      .bind(json)
      .all<{ domain: string; asset: string | null }>();
    const byDomain = new Map(results.results.map((r) => [r.domain, r.asset]));
    for (const [i, p] of entries.entries())
      if (p?.domain) ids[i] = byDomain.get(p.domain) ?? null;
  }
  return ids;
}
