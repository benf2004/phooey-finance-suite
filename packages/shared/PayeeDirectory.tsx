import { TagPills } from "./TagInput";
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Select } from "./Select";
import { aliasKey, type AliasPayee } from "./payee-matching";
import "./payee-aliases.css";

export interface DirectoryEntry<T> {
  key: string;
  name: string;
  names?: string[];
  transferOnly?: boolean;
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
  inspect,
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
  inspect: (entry: DirectoryEntry<T>) => void;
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
  const search = aliasKey(query);
  const matches = (s: string) => aliasKey(s).includes(search);
  const groups: Record<string, DirectoryEntry<T>[]> = {
    All: search ? entries : entries.filter((e) => !e.ignored),
    Saved: saved,
    Unrecognized: unknown,
  };
  if (ignored.length || tab === "Ignored") groups.Ignored = ignored;
  const matchesEntry = (e: DirectoryEntry<T>) =>
    matches(e.name) ||
    e.saved?.aliases?.some(matches) ||
    e.names?.some(matches) ||
    e.saved?.tags?.some(matches);
  const visible = groups[tab]
    .filter(matchesEntry)
    .sort(
      (a, b) =>
        (tab === "Saved"
          ? 0
          : b.uses - a.uses || b.last.localeCompare(a.last)) ||
        a.name.localeCompare(b.name),
    );
  const hiddenMatches =
    search &&
    tab !== "All" &&
    groups.All.filter(matchesEntry).length > visible.length;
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
              ? "Select saved payees to merge them."
              : tab === "Unrecognized"
                ? "Select bank names to link them to one payee."
                : "Unrecognized names aren’t saved yet. Counts include transfers."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="pd-list" aria-busy={loading}>
        <div className="pd-line pd-header">
          <span>Payee</span>
          <span>Defaults</span>
          <span>Transactions</span>
          <span>Last used</span>
        </div>
        {visible.slice(0, limit).map((e) => {
          const variant =
            search && !matches(e.name)
              ? (e.names?.find(matches) ?? e.saved?.aliases?.find(matches))
              : undefined;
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
                disabled={e.ignored && !e.uses}
                onClick={() => (e.ignored ? inspect(e) : edit(e.saved, [e]))}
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
                      {variant && <> · Matched “{variant}”</>}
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
              </button>
              {e.uses ? (
                <button
                  type="button"
                  className="pd-count"
                  aria-label={`View ${e.uses} transaction${e.uses === 1 ? "" : "s"} for ${e.name}`}
                  onClick={() => inspect(e)}
                >
                  {e.uses}
                  <span>{e.uses === 1 ? " entry" : " entries"}</span>
                </button>
              ) : (
                <span className="pd-count">0</span>
              )}
              <span className="pd-last">{e.last || "—"}</span>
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
      {hiddenMatches && (
        <button
          type="button"
          className="pa-action"
          onClick={() => {
            reset();
            setTab("All");
            setLimit(60);
          }}
        >
          Show matches in other views
        </button>
      )}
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
