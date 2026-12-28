import {
  useId,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Select } from "./Select";
import "./report-date-picker.css";

type Dates = { start: string; end: string };
export type RangeDialogProps = {
  title: string;
  action: string;
  saveDisabled: boolean;
  close: () => void;
  onSave: () => Promise<void>;
  children: ReactNode;
};

export function ReportDatePicker<Key extends string>({
  dates,
  value,
  onChange,
  summary,
  presets,
  Dialog,
  disabled,
  min,
  max = "9999-12-31",
}: {
  dates: Dates;
  value: Key | Dates;
  onChange: (range: Key | Dates) => void;
  summary: string;
  presets: Record<Key, string>;
  Dialog: ComponentType<RangeDialogProps>;
  disabled?: boolean;
  min?: string;
  max?: string;
}) {
  const options = [
    ...Object.keys(presets).map((value) => ({
      value,
      label: presets[value as Key],
    })),
    { value: "custom", label: "Custom" },
  ];
  const trigger = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Dates>();
  const selected = typeof value === "string" ? value : "custom";
  const description = useId();
  const reversed = !!draft?.end && draft.start > draft.end;

  function choose(key: string) {
    if (key === "custom") setDraft(dates);
    else onChange(key as Key);
  }

  return (
    <>
      <div className="range-picker">
        <Select
          className="report-range"
          disabled={disabled}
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
            {selected !== "custom" && (
              <strong>{presets[selected as Key]}</strong>
            )}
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
                min={min}
                max={max}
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
                min={min}
                max={max}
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
