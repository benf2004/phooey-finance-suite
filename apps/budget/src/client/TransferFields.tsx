import type { Transaction, TransferDetails } from "../model";
import { parseTags } from "../server/categorization";
import { TagField } from "./LedgerFields";
import { AccountIcon } from "./LedgerIcons";
import { PayeePicker } from "./Pickers";
import { ledgerIndex } from "./ledger-amount";
import { useBudget } from "./workspace";

export function transferDetails(t: Transaction): TransferDetails {
  return { id: t.id, payee: t.payee, note: t.note ?? "", tags: t.tags ?? [] };
}

export function TransferFields({
  entry,
  value,
  onChange,
}: {
  entry: Transaction;
  value: TransferDetails;
  onChange: (details: TransferDetails) => void;
}) {
  const { data } = useBudget();
  const account = ledgerIndex(data).accounts.get(entry.accountId);
  const side = entry.amount < 0 ? "From" : "To";
  const extra = [
    entry.time,
    entry.method,
    entry.location,
    entry.reference,
    entry.groupId,
    entry.excluded && "Excluded",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <fieldset className="stack transfer-fields" aria-label={side}>
      <strong>
        <AccountIcon account={account} />
        {side} · {account?.name}
      </strong>
      <label>
        Payee
        <PayeePicker
          label={side + " payee"}
          maxLength={500}
          required
          value={value.payee}
          onChange={(payee) => onChange({ ...value, payee })}
        />
      </label>
      {entry.rawPayee && <small>Original payee · {entry.rawPayee}</small>}
      <label>
        Note
        <textarea
          aria-label={side + " note"}
          placeholder="Add a note…"
          rows={2}
          maxLength={4000}
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </label>
      <TagField
        value={value.tags.join(", ")}
        onChange={(tags) => onChange({ ...value, tags: parseTags(tags) })}
      />
      {extra && <small>{extra}</small>}
      {entry.url && /^https?:\/\//i.test(entry.url) && (
        <a href={entry.url} target="_blank" rel="noopener noreferrer">
          Open link
        </a>
      )}
    </fieldset>
  );
}
