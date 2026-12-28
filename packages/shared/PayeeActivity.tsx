import { useEffect, useState, type ReactNode } from "react";

export type PayeeActivityPage = {
  total: number;
  items: {
    id: string;
    date: string;
    account: string;
    name: string;
    original: string;
    merchant?: string;
    transfer: boolean;
    amount: number;
    currency: string;
  }[];
};

// Both the local ledger and the hosted directory show one entry per transaction,
// including each side of a transfer that belongs to this payee.
export function PayeeActivity({
  name,
  load,
  money,
  children,
}: {
  name: string;
  load: (offset: number) => Promise<PayeeActivityPage>;
  money: (amount: number, currency: string) => string;
  children?: ReactNode;
}) {
  const [page, setPage] = useState<PayeeActivityPage>();
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError("");
    load(offset)
      .then(({ items, total }) => {
        if (!current) return;
        setPage((old) => ({
          total,
          items: [...(old?.items.slice(0, offset) ?? []), ...items],
        }));
      })
      .catch((e: Error) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [load, offset, attempt]);
  return (
    <section className="pd-activity" aria-label={name}>
      <div className="pd-activity-heading">
        <strong>{name}</strong>
        {children}
      </div>
      {page && (
        <>
          <small role="status">
            {page.items.length < page.total && `${page.items.length} of `}
            {page.total} {page.total === 1 ? "transaction" : "transactions"}
          </small>
          <ul>
            {page.items.map((t) => (
              <li key={t.id}>
                <span>{t.name}</span>
                <strong>{money(t.amount, t.currency)}</strong>
                {t.merchant &&
                  t.merchant !== t.name &&
                  t.merchant !== t.original && (
                    <small>Merchant · {t.merchant}</small>
                  )}
                {t.original && t.original !== t.name && (
                  <small>Original · {t.original}</small>
                )}
                <small>
                  {t.transfer && <b>Transfer · </b>}
                  {t.date} · {t.account}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {busy ? (
        <small role="status">Loading transactions…</small>
      ) : error ? (
        <div role="alert">
          {error}
          <button
            type="button"
            className="pa-action"
            onClick={() => retry(attempt + 1)}
          >
            Retry
          </button>
        </div>
      ) : page && page.items.length < page.total ? (
        <button
          type="button"
          className="pa-action"
          onClick={() => setOffset(page.items.length)}
        >
          Show more transactions
        </button>
      ) : null}
    </section>
  );
}
