import { useId, useRef, useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { calendarRange } from "./format";
import { Select } from "../../../../packages/shared/Select";
import { Dialog } from "./shared";
import { presets, type ReportDates, type ReportRange } from "./report-range";

const choices = { ...presets, custom: "Custom" };
const options = Object.entries(choices).map(([value, label]) => ({
  value,
  label,
}));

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
  const selected = typeof value === "string" ? value : "custom";
  const description = useId();
  const summary = calendarRange(dates.start, dates.end);
  const reversed = !!draft?.end && draft.start > draft.end;

  function choose(key: string) {
    if (key === "custom") setDraft(dates);
    else onChange(key as keyof typeof presets);
  }

  return (
    <>
      <div className="range-picker">
        <Select
          className="report-range"
          ref={trigger}
          aria-label="Date range"
          aria-describedby={description}
          value={selected}
          options={options}
          onChange={choose}
          onReselect={selected === "custom" ? () => setDraft(dates) : undefined}
        >
          <CalendarDays aria-hidden />
          <span id={description}>
            {selected !== "custom" && <strong>{presets[selected]}</strong>}
            <span>{summary}</span>
          </span>
          <ChevronDown aria-hidden />
        </Select>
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
