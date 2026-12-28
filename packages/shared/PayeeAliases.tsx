import { useState, useId, useRef, useLayoutEffect } from "react";
import { ArrowRight, CircleHelp, Link2, Plus, X } from "lucide-react";
import { Select } from "./Select";
import {
  aliasKey,
  aliasMode,
  type AliasMode,
  type AliasPayee,
} from "./payee-matching";
import "./payee-aliases.css";

export type AliasRow = { text: string; mode?: AliasMode };
export const aliasRows = (item: AliasPayee): AliasRow[] =>
  item.aliases.map((text) => ({ text, mode: aliasMode(item, text) }));

export function withAliases<T extends AliasPayee>(
  item: T,
  rows: AliasRow[],
): T {
  const aliases: string[] = [];
  const modes: [string, AliasMode][] = [];
  for (const { text, mode } of rows) {
    const name = text.trim();
    if (!name || aliases.includes(name)) continue;
    aliases.push(name);
    if (mode) modes.push([name, mode]);
  }
  return {
    ...item,
    name: item.name.trim(),
    aliases,
    aliasModes: Object.fromEntries(modes),
  };
}

export function linkNames(item: AliasPayee, names: string[]): AliasRow[] {
  const rows: AliasRow[] = [];
  const linked = new Set([item.name, ...item.aliases].map(aliasKey));
  for (const text of names) {
    if (!text.trim() || linked.has(aliasKey(text))) continue;
    rows.push({ text, mode: "contains" });
    linked.add(aliasKey(text));
  }
  // Keep newly linked names and the live example visible above existing aliases.
  return [...rows, ...aliasRows(item)];
}

export function Mapping({
  text,
  name,
  mode,
}: {
  text: string;
  name: string;
  mode?: AliasMode;
}) {
  return (
    <div className="pa-example">
      <span>
        {mode === "contains" && "ACH "}
        <mark>{text}</mark>
        {mode && mode !== "exact" && " #123"}
      </span>
      <ArrowRight aria-label="appears as" size={16} />
      <strong>{name}</strong>
    </div>
  );
}
export function PayeeTarget<T extends AliasPayee & { id: string }>({
  options,
  target,
  change,
}: {
  options: T[];
  target?: T;
  change: (payee?: T) => void;
}) {
  if (!options.length) return null;
  return (
    <Select
      aria-label="Link to existing payee"
      searchLabel="Search payees"
      className="pa-target"
      value={target?.id ?? ""}
      onChange={(id) => change(options.find((p) => p.id === id))}
      options={[
        {
          value: "",
          label: target ? "Create a new payee" : "Link to existing payee",
          icon: target ? Plus : Link2,
        },
        ...options
          .map((row) => ({
            value: row.id,
            label: row.name,
            keywords: row.aliases.join(" "),
          }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      ]}
    />
  );
}

function AliasHelp({ legacy }: { legacy?: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = trigger.current!,
      popup = panel.current!;
    const viewport = window.visualViewport;
    function place() {
      const rect = anchor.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0,
        y = viewport?.offsetTop ?? 0;
      const right = x + (viewport?.width ?? innerWidth),
        bottom = y + (viewport?.height ?? innerHeight);
      const below = bottom - rect.bottom - 16,
        above = rect.top - y - 16;
      const flip = below < popup.scrollHeight && above > below;
      popup.style.maxHeight = Math.max(0, flip ? above : below) + "px";
      popup.style.left =
        Math.max(
          x + 12,
          Math.min(rect.left - 16, right - popup.offsetWidth - 12),
        ) + "px";
      popup.style.top =
        (flip ? rect.top - popup.offsetHeight - 4 : rect.bottom + 4) + "px";
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
        anchor.focus({ preventScroll: true });
      }
    }
    function outside(e: Event) {
      if (
        !popup.contains(e.target as Node) &&
        !anchor.contains(e.target as Node)
      )
        setOpen(false);
    }
    popup.showPopover?.();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="pa-action"
        aria-label="How aliases work"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        ref={trigger}
        onClick={() => setOpen(!open)}
      >
        <CircleHelp size={17} />
      </button>
      {open && (
        <div
          className="pa-help"
          role="dialog"
          aria-label="How aliases work"
          id={id}
          popover="manual"
          ref={panel}
        >
          <div className="pa-head">
            <strong>How aliases work</strong>
            <button
              className="pa-action"
              type="button"
              aria-label="Close alias help"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          </div>
          <p>
            Match the highlighted text to show <b>Robinhood</b>.
          </p>
          <dl>
            <dt>Contains</dt>
            <dd>
              ACH <mark>ROBINHOOD CCB</mark> 123
            </dd>
            <dt>Starts with</dt>
            <dd>
              <mark>ROBINHOOD CCB</mark> 123
            </dd>
            <dt>Exact match</dt>
            <dd>
              <mark>ROBINHOOD CCB</mark>
            </dd>
          </dl>
          {legacy && (
            <p>
              <b>{legacy}</b> keeps the old match{" "}
              {legacy === "Bank prefix"
                ? "at a word boundary"
                : "after bank formatting is removed"}
              .
            </p>
          )}
          <p>
            Case and extra spaces don’t matter. Exact matches win, then
            prefixes, then contains.
          </p>
        </div>
      )}
    </>
  );
}

export function PayeeAliases({
  name,
  rows,
  change,
  budget = false,
  others = [],
}: {
  name: string;
  rows: AliasRow[];
  change: (rows: AliasRow[]) => void;
  budget?: boolean;
  others?: AliasPayee[];
}) {
  const [active, setActive] = useState(0);
  const example = rows[active]?.text.trim()
    ? rows[active]
    : rows.find((r) => r.text.trim());
  const warn = rows.find(
    ({ text, mode }) =>
      mode &&
      mode !== "exact" &&
      !!text.trim() &&
      (aliasKey(text).length < 4 ||
        /^(ach|card|payment|purchase|transfer|debit|credit|check|pos)$/i.test(
          text.trim(),
        )),
  );
  const conflict = rows.find(
    ({ text }, i) =>
      text.trim() &&
      rows.slice(0, i).some((r) => aliasKey(r.text) === aliasKey(text)),
  );
  const overlap = others.find((other) =>
    rows.some(
      ({ text, mode }) =>
        text.trim() &&
        [other.name, ...other.aliases].some((n) => {
          const a = aliasKey(text),
            b = aliasKey(n);
          return mode === "contains"
            ? b.includes(a)
            : mode === "starts"
              ? b.startsWith(a)
              : a === b;
        }),
    ),
  );
  return (
    <section className="pa-aliases" aria-label="Bank aliases">
      <div className="pa-head">
        <strong>Bank aliases</strong>
        <AliasHelp
          legacy={
            rows.some((row) => !row.mode)
              ? budget
                ? "Bank prefix"
                : "Bank match"
              : undefined
          }
        />
        <button
          type="button"
          className="pa-action"
          disabled={rows.length >= 100}
          onClick={() => {
            setActive(rows.length);
            change([...rows, { text: "", mode: "contains" }]);
          }}
        >
          <Plus size={16} />
          Add alias
        </button>
      </div>
      <p>Other names your bank uses for this payee.</p>
      {rows.map((row, i) => {
        const update = (patch: Partial<AliasRow>) => {
          setActive(i);
          change(rows.map((r, pos) => (pos === i ? { ...r, ...patch } : r)));
        };
        return (
          <div className="pa-row" key={i}>
            <Select
              aria-label={`Match alias ${i + 1}`}
              value={row.mode ?? "legacy"}
              options={[
                !row.mode && {
                  value: "legacy",
                  label: budget ? "Bank prefix" : "Bank match",
                },
                { value: "contains", label: "Contains" },
                { value: "starts", label: "Starts with" },
                { value: "exact", label: "Exact match" },
              ]}
              onChange={(m) => update({ mode: m as AliasMode })}
            />
            <input
              aria-label={`Bank name ${i + 1}`}
              autoFocus={i === active && !row.text}
              placeholder="ROBINHOOD CCB"
              value={row.text}
              maxLength={500}
              onFocus={() => setActive(i)}
              onChange={(e) => update({ text: e.target.value })}
            />
            <button
              type="button"
              className="pa-action"
              aria-label={`Remove alias ${i + 1}`}
              onClick={() => {
                setActive(Math.max(i - 1, 0));
                change(rows.filter((_, pos) => i !== pos));
              }}
            >
              <X size={17} />
            </button>
          </div>
        );
      })}
      {example ? (
        <Mapping
          text={example.text.trim()}
          mode={example.mode}
          name={name.trim() || "Payee name"}
        />
      ) : (
        <div aria-label="Example">
          <Mapping text="ROBINHOOD CCB" mode="contains" name="Robinhood" />
        </div>
      )}
      {(conflict || overlap || warn) && (
        <p className="pa-warning" role="status">
          {conflict
            ? `“${conflict.text}” appears twice. Keep one match type for this name.`
            : overlap
              ? `This may also match ${overlap.name}. Try a more specific alias.`
              : `“${warn?.text}” could match unrelated purchases. Try Exact match.`}
        </p>
      )}
    </section>
  );
}

export type PastMatch = {
  id: string;
  date: string;
  before: string;
  after: string;
  detail?: string;
};
// Undefined follows the current preview. An explicit empty selection means
// future only, even if a new preview arrives after the user edits an alias.
export function useHistorySelection(limit: number) {
  const [selection, set] = useState<string[]>();
  return (rows: { id: string }[]) => {
    const picked = selection && new Set(selection);
    const ids = rows
      .filter((row) => !picked || picked.has(row.id))
      .slice(0, limit)
      .map((row) => row.id);
    return { ids, pick: set };
  };
}

export function HistoryChoices({
  rows,
  selected,
  change,
  limit = Infinity,
}: {
  rows: PastMatch[];
  selected: string[];
  change: (ids: string[]) => void;
  limit?: number;
}) {
  const [open, show] = useState(false);
  if (!rows.length)
    return (
      <p className="pa-note">
        Future transactions only. No past names would change.
      </p>
    );
  const picked = new Set(selected);
  const n = rows.filter((row) => picked.has(row.id)).length;
  return (
    <div className="pa-history">
      <div className="pa-head">
        <button
          type="button"
          className="pa-action"
          aria-expanded={open}
          onClick={() => show(!open)}
        >
          {open ? "Hide" : "Review"} {rows.length} past{" "}
          {rows.length === 1 ? "match" : "matches"}
        </button>
        <button
          type="button"
          className="pa-action"
          onClick={() => change(n ? [] : rows.slice(0, limit).map((r) => r.id))}
        >
          {n
            ? "Future only"
            : rows.length > limit
              ? `Include ${limit}`
              : "Include all"}
        </button>
      </div>
      <p aria-live="polite">
        {n
          ? `Updating ${n === rows.length && n > 1 ? "all " : ""}${n} past transaction${n === 1 ? "" : "s"}. Categories and amounts stay the same.`
          : "Future transactions only. No past names selected."}
        {rows.length > limit &&
          ` Choose up to ${limit.toLocaleString()} per save.`}
      </p>
      {open && (
        <>
          {n > 0 && n < Math.min(rows.length, limit) && (
            <button
              className="pa-action"
              type="button"
              onClick={() => change(rows.slice(0, limit).map((row) => row.id))}
            >
              {rows.length > limit ? `Select first ${limit}` : "Select all"}
            </button>
          )}
          <div className="pa-past">
            {rows.map((row) => (
              <label key={row.id}>
                <input
                  type="checkbox"
                  checked={picked.has(row.id)}
                  disabled={!picked.has(row.id) && n >= limit}
                  onChange={(e) =>
                    change(
                      e.target.checked
                        ? [...selected, row.id]
                        : selected.filter((id) => id !== row.id),
                    )
                  }
                />
                <span>
                  <small>
                    {row.date}
                    {row.detail && " · " + row.detail}
                  </small>
                  <Mapping text={row.before} name={row.after} />
                </span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
export function RememberName({
  raw,
  name,
  enabled,
  onChange,
  mode,
  setMode,
}: {
  raw: string;
  name: string;
  enabled: boolean;
  onChange: (b: boolean) => void;
  mode: AliasMode;
  setMode: (m: AliasMode) => void;
}) {
  return (
    <div className="pa-remember">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        Remember this payee for future transactions
      </label>
      {enabled && (
        <Select
          aria-label="Match bank name"
          options={[
            { value: "contains", label: "Contains" },
            { value: "starts", label: "Starts with" },
            { value: "exact", label: "Exact match" },
          ]}
          value={mode}
          onChange={(m) => setMode(m as AliasMode)}
        />
      )}
      <Mapping text={raw} name={name} />
    </div>
  );
}
