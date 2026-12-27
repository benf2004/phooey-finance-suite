import { ReportDatePicker as SharedDatePicker } from "../../../../packages/shared/ReportDatePicker";
import { calendarRange } from "./format";
import { Dialog } from "./shared";
import { presets, type ReportDates, type ReportRange } from "./report-range";

export function ReportDatePicker({
  dates,
  value,
  onChange,
}: {
  dates: ReportDates;
  value: ReportRange;
  onChange: (range: ReportRange) => void;
}) {
  return (
    <SharedDatePicker
      dates={dates}
      value={value}
      onChange={onChange}
      presets={presets}
      summary={calendarRange(dates.start, dates.end)}
      Dialog={Dialog}
    />
  );
}
