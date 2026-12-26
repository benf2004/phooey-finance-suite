import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, Check, ChevronDown } from "lucide-react";
import { calendarRange } from "./format";
import { Dialog } from "./shared";
import { presets, type ReportDates, type ReportRange } from "./report-range";

const choices = { ...presets, custom: "Custom" };
const keys = Object.keys(choices) as (keyof typeof choices)[];

export function ReportDatePicker({
  dates,
  value,
  onChange,
}: {
  dates: ReportDates;
  value: ReportRange;
  onChange: (range: ReportRange) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<ReportDates>();
  const [cursor, point] = useState<number | null>(null);
  const selected = typeof value === "string" ? value : "custom";
  const list = useId();
  const description = useId();
  const summary = calendarRange(dates.start, dates.end);
  const reversed = !!draft?.end && draft.start > draft.end;
  const open = cursor !== null;

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!trigger.current?.parentElement?.contains(event.target as Node))
        point(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  useEffect(() => {
    if (open)
      document
        .getElementById(list + cursor)
        ?.scrollIntoView({ block: "nearest" });
  }, [list, cursor, open]);

  function choose(key: keyof typeof choices) {
    point(null);
    if (key === "custom") setDraft(dates);
    else onChange(key);
  }

  return (
    <>
      <div className="range-picker">
        <button
          type="button"
          className="report-range"
          ref={trigger}
          role="combobox"
          aria-label="Date range"
          aria-describedby={description}
          aria-expanded={open}
          aria-controls={list}
          aria-activedescendant={open ? list + cursor : undefined}
          onBlur={() => point(null)}
          onClick={() => point(open ? null : keys.indexOf(selected))}
          onKeyDown={(event) => {
            const { key } = event;
            if (key === "ArrowDown" || key === "ArrowUp") {
              const step = key === "ArrowDown" ? 1 : -1;
              point(
                cursor === null
                  ? keys.indexOf(selected)
                  : (cursor + step + keys.length) % keys.length,
              );
            } else if (open && key === "Home") point(0);
            else if (open && key === "End") point(keys.length - 1);
            else if (open && key === "Escape") point(null);
            else if (cursor !== null && (key === "Enter" || key === " "))
              choose(keys[cursor]);
            else return;
            event.preventDefault();
          }}
        >
          <CalendarDays aria-hidden />
          <span id={description}>
            {selected !== "custom" && <strong>{presets[selected]}</strong>}
            <span>{summary}</span>
          </span>
          <ChevronDown aria-hidden />
        </button>
        <div
          id={list}
          role="listbox"
          aria-label="Date range"
          className="range-options"
          hidden={!open}
          onMouseDown={(event) => event.preventDefault()}
        >
          {keys.map((key, index) => (
            <div
              key={key}
              id={list + index}
              role="option"
              aria-selected={selected === key}
              data-active={cursor === index || undefined}
              onClick={() => choose(key)}
            >
              {choices[key]}
              {selected === key && <Check aria-hidden />}
            </div>
          ))}
        </div>
      </div>
      {draft && (
        <Dialog
          title="Custom date range"
          action="Apply"
          close={() => {
            setDraft(undefined);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
          saveDisabled={!draft.start || !draft.end || reversed}
          onSave={async () => onChange(draft)}
        >
          <div className="pair">
            <label>
              From
              <input
                type="date"
                max="9999-12-31"
                required
                data-focus
                value={draft.start}
                onChange={(e) => setDraft({ ...draft, start: e.target.value })}
              />
            </label>
            <label>
              Through
              <input
                type="date"
                max="9999-12-31"
                required
                value={draft.end}
                onChange={(e) => setDraft({ ...draft, end: e.target.value })}
              />
            </label>
          </div>
          {reversed && (
            <p className="negative" role="alert">
              Choose an end date on or after the start date.
            </p>
          )}
        </Dialog>
      )}
    </>
  );
}
