import { useState } from "react";
import { ArrowRight, CircleHelp, Plus, X } from "lucide-react";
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
  const rows = aliasRows(item);
  const linked = new Set([item.name, ...item.aliases].map(aliasKey));
  for (const text of names) {
    if (!text.trim() || linked.has(aliasKey(text))) continue;
    rows.push({ text, mode: "contains" });
    linked.add(aliasKey(text));
  }
  return rows;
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
  const [help, toggle] = useState(false);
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
        <button
          className="pa-action"
          type="button"
          aria-expanded={help}
          aria-label="How aliases work"
          title="How aliases work"
          onClick={() => toggle(!help)}
        >
          <CircleHelp size={17} />
        </button>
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
      {help && (
        <div className="pa-help">
          <p>
            <b>Contains</b> matches anywhere. <b>Starts with</b> allows extra
            text at the end. <b>Exact match</b> needs the whole name.
          </p>
          <p>
            Case and extra spaces don’t matter. Exact wins, then starts with,
            then contains. Longer matches break ties.
          </p>
          {rows.some((row) => !row.mode) && (
            <p>
              {budget
                ? "Bank prefix keeps the old match at a word boundary."
                : "Cleaned name keeps the old match after bank formatting is removed."}
            </p>
          )}
          <p>Use a rule for conditions like account or amount.</p>
        </div>
      )}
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
                  label: budget ? "Bank prefix" : "Cleaned name",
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
      <button
        type="button"
        className="pa-action"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        {open ? "Hide" : "Review"} {rows.length} past{" "}
        {rows.length === 1 ? "match" : "matches"}
      </button>
      <p aria-live="polite">
        {n
          ? `Also rename ${n} past transaction${n === 1 ? "" : "s"}. Categories and amounts stay the same.`
          : "Future transactions only. No past names selected."}
      </p>
      {open && (
        <>
          <button
            type="button"
            className="pa-action"
            onClick={() =>
              change(n ? [] : rows.slice(0, limit).map((r) => r.id))
            }
          >
            {n
              ? "Clear selection"
              : rows.length > limit
                ? `Select first ${limit}`
                : "Select all"}
          </button>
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
