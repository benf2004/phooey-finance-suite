import { cardLabel, merchantName } from "./merchants";

export type AliasMode = "exact" | "starts" | "contains";
export interface AliasPayee {
  name: string;
  aliases: string[];
  // Missing modes belong to older versions. Keep their original semantics.
  aliasModes?: Record<string, AliasMode>;
}
export const aliasKey = (text: string) =>
  text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

export function aliasMode(row: AliasPayee, alias: string) {
  return row.aliasModes && Object.hasOwn(row.aliasModes, alias)
    ? row.aliasModes[alias]
    : undefined;
}

export function resolvePayee<T extends AliasPayee>(
  payees: readonly T[],
  text: string,
  legacy: "budget" | "finance",
  additionalText?: string,
  legacyOnly = false,
): { payee?: T; ambiguous: boolean } {
  if (!payees.length) return { ambiguous: false };
  const inputs = [aliasKey(text)];
  if (additionalText?.trim()) inputs.push(aliasKey(additionalText));
  const finance = legacy === "finance";
  const original = text.trim().toLowerCase();
  const raw = finance ? cardLabel(text).toLowerCase() : original;
  const cleaned = finance ? cardLabel(merchantName(text)).toLowerCase() : raw;
  let best: T | undefined,
    priority = 0,
    length = 0,
    ambiguous = false;
  let explicit = false;
  // Before modes existed an equal legacy match was settled by directory order.
  function consider(row: T, rank: number, size: number, typed: boolean) {
    if (rank > priority || (rank === priority && size > length)) {
      best = row;
      priority = rank;
      length = size;
      explicit = typed;
      ambiguous = false;
    } else if (rank === priority && size === length) {
      if (best !== row && (explicit || typed)) ambiguous = true;
      explicit ||= typed;
    }
  }
  for (const row of payees) {
    if (finance) {
      const key = cardLabel(row.name).toLowerCase();
      if (key === raw || key === cleaned)
        consider(row, key === raw ? 5 : 3, 0, false);
    } else if (row.name.toLowerCase() === original) {
      return { payee: row, ambiguous: false };
    }
    for (const alias of row.aliases) {
      if (!alias) continue;
      const mode = aliasMode(row, alias);
      if (!mode) {
        if (finance) {
          const key = cardLabel(alias).toLowerCase();
          if (key === raw || key === cleaned)
            consider(row, key === raw ? 5 : 3, 0, false);
        } else if (
          raw.startsWith(alias.toLowerCase()) &&
          (raw.length === alias.length || /[\s#*._/-]/.test(raw[alias.length]))
        ) {
          consider(row, 2, alias.length, false);
        }
        continue;
      }
      if (legacyOnly) continue;
      const key = aliasKey(alias);
      if (!key) continue;
      if (mode === "exact" && inputs.includes(key))
        consider(row, 4, key.length, true);
      if (mode === "starts" && inputs.some((v) => v.startsWith(key)))
        consider(row, 2, key.length, true);
      if (mode === "contains" && inputs.some((v) => v.includes(key)))
        consider(row, 1, key.length, true);
    }
  }
  return { payee: ambiguous ? undefined : best, ambiguous };
}
