import { TagPills } from "./TagInput";
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Select } from "./Select";
import { aliasKey, type AliasPayee } from "./payee-matching";
import "./payee-aliases.css";

export interface DirectoryEntry<T> {
  key: string;
  name: string;
  saved?: T;
  uses: number;
  last: string;
  ignored?: boolean;
}

export function PayeeDirectory<
  T extends AliasPayee & { id: string; tags?: string[] },
>({
  entries,
  query,
  edit,
  ignore,
  merge,
  renderIcon,
  renderCategory,
  readOnly,
  loading,
  children,
}: {
  entries: DirectoryEntry<T>[];
  query: string;
  edit: (item: T | undefined, rows: DirectoryEntry<T>[]) => void;
  ignore: (entry: DirectoryEntry<T>) => Promise<void>;
  merge: (target: T, others: T[]) => void;
  renderIcon: (entry: DirectoryEntry<T>) => ReactNode;
  renderCategory: (item: T) => ReactNode;
  readOnly?: boolean;
  loading?: boolean;
  children?: ReactNode;
}) {
  const [tab, setTab] = useState("All"),
    [limit, setLimit] = useState(60);
  const [checked, set] = useState<string[]>([]),
    [target, choose] = useState("");
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const saved = entries.filter((e) => e.saved && !e.ignored);
  const unknown = entries.filter((e) => !e.saved && !e.ignored);
  const ignored = entries.filter((e) => e.ignored);
  const groups: Record<string, DirectoryEntry<T>[]> = {
    All: entries.filter((e) => !e.ignored),
    Saved: saved,
    Unrecognized: unknown,
  };
  if (ignored.length || tab === "Ignored") groups.Ignored = ignored;
  const visible = groups[tab]
    .filter((e) =>
      [e.name, ...(e.saved?.aliases ?? []), ...(e.saved?.tags ?? [])].some(
        (s) => aliasKey(s).includes(aliasKey(query)),
      ),
    )
    .sort(
      (a, b) =>
        (tab === "Saved"
          ? 0
          : b.uses - a.uses || b.last.localeCompare(a.last)) ||
        a.name.localeCompare(b.name),
    );
  const selected = visible.filter((e) => checked.includes(e.key));
  const merging = !!selected[0]?.saved;
  const destination = saved.find((e) => e.saved!.id === target)?.saved;
  const sources = selected.flatMap((e) =>
    e.saved && e.saved.id !== target ? [e.saved] : [],
  );
  function reset() {
    set([]);
    choose("");
    fail("");
  }
  return (
    <div className="pd-root">
      <div className="pd-tabs" role="group" aria-label="Payee view">
        {Object.entries(groups).map(([name, group]) => (
          <button
            type="button"
            key={name}
            aria-pressed={tab === name}
            onClick={() => {
              reset();
              setTab(name);
              setLimit(60);
            }}
          >
            {name} <span>{group.length}</span>
          </button>
        ))}
        {children}
      </div>
      {selected.length ? (
        <div className="pd-bulk">
          <strong>{selected.length} selected</strong>
          <Select
            searchLabel="Search payees"
            aria-label={merging ? "Merge into" : "Link to payee"}
            value={target}
            onChange={choose}
            options={[
              { value: "", label: merging ? "Merge into…" : "New payee" },
              ...saved
                .map((e) => ({
                  value: e.saved!.id,
                  label: e.name,
                  keywords: e.saved!.aliases.join(" "),
                }))
                .sort((a, b) => a.label.localeCompare(b.label)),
            ]}
          />
          <button
            type="button"
            className="pa-action"
            disabled={merging && (!destination || !sources.length)}
            onClick={() => {
              if (merging && destination) merge(destination, sources);
              else edit(destination, selected);
              reset();
            }}
          >
            {merging ? "Review merge" : destination ? "Link names" : "Set up"}
          </button>
          <button type="button" className="pa-action" onClick={reset}>
            Cancel
          </button>
        </div>
      ) : (
        <p className="pa-note">
          {tab === "Ignored"
            ? "These names stay out of Unrecognized. Restore one to set it up."
            : tab === "Saved"
              ? "Aliases identify repeat purchases. Select payees to merge them."
              : tab === "Unrecognized"
                ? "Select bank names to link them to one payee."
                : "Saved payees and names seen only in transactions."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="pd-list" aria-busy={loading}>
        <div className="pd-line pd-header">
          <span>Payee</span>
          <span>Defaults</span>
          <span>Uses</span>
          <span>Last used</span>
        </div>
        {visible.slice(0, limit).map((e) => {
          const p = e.ignored ? undefined : e.saved,
            isChecked = selected.includes(e);
          return (
            <div key={e.key} className="pd-entry" data-checked={isChecked}>
              {!readOnly && !e.ignored && (
                <label className="pd-tick">
                  <input
                    aria-label={`Select ${e.name}`}
                    type="checkbox"
                    checked={isChecked}
                    disabled={!!selected.length && merging !== !!p}
                    onChange={() =>
                      set(
                        isChecked
                          ? selected.filter((v) => v !== e).map((v) => v.key)
                          : [...selected.map((v) => v.key), e.key],
                      )
                    }
                  />
                </label>
              )}
              <button
                type="button"
                className="pd-line"
                disabled={e.ignored}
                onClick={() => edit(e.saved, [e])}
              >
                <span className="pd-name">
                  {renderIcon(e)}
                  <span>
                    <strong>{e.name}</strong>
                    <small>
                      {p
                        ? `Saved${p.aliases.length ? ` · ${p.aliases.length} alias${p.aliases.length === 1 ? "" : "es"}` : ""}`
                        : e.ignored
                          ? "Ignored"
                          : "Unrecognized"}
                    </small>
                  </span>
                </span>
                <span className="pd-category">
                  {p ? (
                    <span>
                      {renderCategory(p)}
                      {!!p.tags?.length && <TagPills value={p.tags} />}
                    </span>
                  ) : !readOnly && !e.ignored ? (
                    <b>Set up</b>
                  ) : null}
                </span>
                <span className="pd-count">
                  {e.uses}
                  <span>{e.uses === 1 ? " use" : " uses"}</span>
                </span>
                <span className="pd-last">{e.last || "—"}</span>
              </button>
              {p || readOnly ? (
                <ChevronRight size={16} aria-hidden />
              ) : (
                <button
                  type="button"
                  className="pa-action"
                  disabled={busy}
                  onClick={async () => {
                    wait(true);
                    fail("");
                    try {
                      await ignore(e);
                      reset();
                    } catch (err) {
                      fail((err as Error).message);
                    } finally {
                      wait(false);
                    }
                  }}
                >
                  {e.ignored ? "Restore" : "Ignore"}
                </button>
              )}
            </div>
          );
        })}
        {!visible.length && (
          <p className="pd-empty" role="status">
            {loading
              ? "Loading payees…"
              : query.trim()
                ? "No matching payees."
                : tab === "Unrecognized"
                  ? "No unrecognized names."
                  : tab === "Ignored"
                    ? "No ignored names."
                    : "Add a payee to recognize repeat purchases."}
          </p>
        )}
      </div>
      {visible.length > limit && (
        <button
          type="button"
          className="pa-action"
          onClick={() => setLimit(limit + 60)}
        >
          Show more payees
        </button>
      )}
    </div>
  );
}
