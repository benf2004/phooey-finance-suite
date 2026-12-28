import { validCustomIcon } from "../../../../packages/shared/custom-icon";
import {
  cardLabel,
  extractedMerchant,
  merchantName,
} from "../../../../packages/shared/merchants";
import { resolvePayee } from "../../../../packages/shared/payee-matching";
import { z } from "zod";
import { tagsSchema } from "./models";
export { extractedMerchant, merchantName };
const name = z.string().trim().min(1).max(200);
const alias = z.string().trim().min(1).max(500);
export const domainPattern =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const payeeSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  name,
  aliases: z.array(alias).max(100),
  aliasModes: z
    .record(alias, z.enum(["contains", "starts", "exact"]))
    .optional(),
  ignored: z.boolean().optional(),
  tags: tagsSchema,
  category_id: z.string().min(1).max(100).nullable(),
  customIcon: z.string().refine(validCustomIcon, "Choose a 64px PNG icon.").optional(),
  domain: z.union([
    z.literal(""),
    z.string().toLowerCase().max(253).regex(domainPattern),
  ]),
});
export type Payee = z.infer<typeof payeeSchema>;
export type Purchase = {
  merchant: string;
  description: string;
  payee_label?: string | null;
  display_payee?: string;
};
export const matchKey = (s: string) => cardLabel(s).toLowerCase();
export function recognize(rows: Payee[], tx: Purchase) {
  return resolvePayee(
    rows.filter((p) => !p.ignored),
    tx.merchant.trim() || tx.description,
    "finance",
    tx.merchant.trim() ? tx.description : undefined,
  );
}
export function payeeFor(rows: Payee[], tx: Purchase) {
  const label = tx.display_payee ?? tx.payee_label;
  if (label != null)
    return rows.find((p) => !p.ignored && matchKey(p.name) === matchKey(label));
  return recognize(rows, tx).payee;
}
export function displayPayee(rows: Payee[], tx: Purchase) {
  return (
    tx.display_payee ||
    tx.payee_label ||
    payeeFor(rows, tx)?.name ||
    merchantName(tx.merchant.trim() || tx.description)
  );
}
// A directory groups by the current catalog even when a future-only alias
// leaves the register showing its previous label. Keep both searchable.
export function directoryName(rows: Payee[], tx: Purchase, legacy = rows) {
  const shown = displayPayee(legacy, tx);
  const name = tx.merchant.trim() || tx.description.trim() || shown;
  const label = tx.display_payee || tx.payee_label;
  const saved =
    label &&
    rows.find((p) => !p.ignored && matchKey(p.name) === matchKey(label));
  const payeeId =
    (saved || recognize(rows, tx).payee)?.id ??
    rows.find((p) => p.ignored && matchKey(p.name) === matchKey(name))?.id ??
    null;
  const names = [
    ...new Set(
      [name, tx.description.trim(), tx.payee_label, shown].filter(
        (value): value is string => !!value,
      ),
    ),
  ];
  return { name, payeeId, names };
}

export function defaults(
  rows: Payee[],
  tx: Purchase & {
    type: string;
    category_id?: string | null;
    tags?: string[];
    splits?: unknown[];
  },
  categories: { id: string; type: string }[],
) {
  if (tx.type === "transfer" || tx.splits?.length) return {};
  const payee = payeeFor(rows, tx);
  if (!payee) return {};
  const category =
    !tx.category_id &&
    categories.find((c) => c.id === payee.category_id && c.type === tx.type);
  return {
    ...(category ? { category_id: category.id } : {}),
    ...(tx.tags === undefined && payee.tags.length ? { tags: payee.tags } : {}),
  };
}
