import { useState, useEffect } from "react";
import {
  HistoryChoices,
  useHistorySelection,
  linkNames,
  withAliases,
} from "../../../../packages/shared/PayeeAliases";
import { type AliasMode } from "../../../../packages/shared/payee-matching";
import { type Payee, matchKey } from "../shared/payees";
import { formatMoney } from "../shared/money";
import { post, useSubmit } from "./api";
import { useWorkspace } from "./context";
import { Button } from "./ui";

export const fresh = (name = "", id: string = crypto.randomUUID()): Payee => ({
  id,
  name,
  revision: 0,
  category_id: null,
  tags: [],
  aliases: [],
  domain: "",
});
type Revision = { id: string; revision: number };
type Change = Revision & { value: Payee; merge?: Revision[] };
export const ref = ({ id, revision }: Revision) => ({ id, revision });
type Preview = {
  matches: (Revision & {
    before: string;
    after: string;
    posted: string;
    transfer?: boolean;
    amount: number;
    currency: string;
  })[];
  conflicts: string[];
};

export function usePastNames(
  selectionFor: ReturnType<typeof useHistorySelection>,
  change?: Change,
  exclude?: string,
) {
  // Changing defaults or a website must not clear checked history rows.
  const key =
    change &&
    JSON.stringify({
      ...change,
      value: { ...change.value, category_id: null, tags: [], domain: "", customIcon: undefined },
    });
  const [state, set] = useState<{
    key: string;
    preview?: Preview;
    error?: string;
  }>();
  useEffect(() => {
    set(undefined);
    if (!key) return;
    let current = true;
    const timer = setTimeout(() => {
      post<Preview>("/payees/preview", JSON.parse(key))
        .then((preview) => {
          if (current) set({ key, preview });
        })
        .catch((e: Error) => {
          if (current) set({ key, error: e.message });
        });
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);
  const result = state?.key === key ? state : undefined;
  const matches =
    result?.preview?.matches.filter((r) => r.id !== exclude) ?? [];
  const { ids, pick } = selectionFor(matches);
  const selected = new Set(ids);
  const items = matches.filter((r) => selected.has(r.id)).map(ref);
  const blocked = !!change && !result?.preview;
  const review = !change ? null : !result ? (
    <p className="pa-note" role="status">
      Checking past names…
    </p>
  ) : result.error ? (
    <div role="alert">{result.error}</div>
  ) : (
    <>
      <HistoryChoices
        rows={matches.map((row) => ({
          ...row,
          date: row.posted,
          detail:
            (row.transfer ? "Transfer · " : "") +
            formatMoney(row.amount, row.currency),
        }))}
        selected={ids}
        limit={500}
        change={pick}
      />
      {!!result.preview?.conflicts.length && (
        <p className="pa-note">
          Skipped conflicting names including{" "}
          {result.preview.conflicts.slice(0, 3).join(", ")}.
        </p>
      )}
    </>
  );
  return { review, items, blocked };
}

export function useRememberName(
  raw: string,
  name: string,
  offer: boolean,
  exclude?: string,
) {
  const { payees = [] } = useWorkspace();
  const [id] = useState(() => crypto.randomUUID());
  const [enabled, toggle] = useState(false),
    [mode, setMode] = useState<AliasMode>("contains");
  const target =
    payees.find((p) => !p.ignored && matchKey(p.name) === matchKey(name)) ??
    fresh(name, id);
  const allowed =
    offer &&
    name.length > 0 &&
    name.length <= 200 &&
    !!raw &&
    raw.length <= 500 &&
    matchKey(name) !== matchKey(raw) &&
    !payees.some((p) =>
      [p.name, ...p.aliases].some((a) => matchKey(a) === matchKey(raw)),
    );
  const aliases = linkNames(target, [raw]);
  const change =
    enabled && allowed
      ? {
          ...ref(target),
          value: withAliases(
            target,
            aliases.map((a) => (a.text === raw ? { text: raw, mode } : a)),
          ),
        }
      : undefined;
  const selectionFor = useHistorySelection(500);
  const { items, review, blocked } = usePastNames(
    selectionFor,
    change,
    exclude,
  );
  return {
    allowed,
    blocked,
    rememberPayee: change && { ...change, items },
    review,
    props: { name, raw, enabled, onChange: toggle, mode, setMode },
  };
}

const undoKey = "phooey:history";
type UndoNotice = { id: string; count: number };
export function announceUndo(id: string, count: number) {
  window.dispatchEvent(
    new CustomEvent<UndoNotice>(undoKey, { detail: { id, count } }),
  );
}
export function HistoryUndo({ hidden }: { hidden: boolean }) {
  const { refresh, notify } = useWorkspace();
  const [notice, set] = useState<UndoNotice>();
  const [busy, wait] = useState(false);
  const submit = useSubmit();
  useEffect(() => {
    const show = (e: Event) => set((e as CustomEvent<UndoNotice>).detail);
    window.addEventListener(undoKey, show);
    return () => window.removeEventListener(undoKey, show);
  }, []);
  if (!notice || hidden) return null;
  const { id, count } = notice;
  return (
    <div className="pf-undo" role="status">
      <span>
        Updated {count} past {count === 1 ? "transaction" : "transactions"}.
      </span>
      <Button
        variant="secondary"
        busy={busy}
        onClick={async () => {
          wait(true);
          try {
            await submit("/payees/undo", { undoId: id });
            refresh();
            notify("Past transactions restored");
            set(undefined);
          } catch (e) {
            notify((e as Error).message);
          } finally {
            wait(false);
          }
        }}
      >
        Undo changes
      </Button>
      <Button variant="ghost" disabled={busy} onClick={() => set(undefined)}>
        Dismiss
      </Button>
    </div>
  );
}
