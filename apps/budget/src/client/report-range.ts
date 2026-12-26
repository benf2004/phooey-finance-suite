import type { Data } from "../model";
import {
  addDays,
  daysBetween,
  occurrenceDate,
  periodFor,
} from "../engine-calendar";

export const presets = {
  month: "This month",
  lastMonth: "Last month",
  last3: "Last 3 months",
  last6: "Last 6 months",
  last12: "Last 12 months",
  quarter: "This quarter",
  year: "This year",
  previousYear: "Previous year",
  all: "All time",
};

export type ReportDates = { start: string; end: string };
export type ReportRange = keyof typeof presets | ReportDates;

// Report endpoints are inclusive. Calendar presets follow the household clock,
// independent of the budget schedule or the period selected on another tab.
export function reportDates(
  today: string,
  selection: ReportRange,
  data?: Data | null,
): ReportDates {
  if (typeof selection !== "string") return selection;
  if (selection === "all") {
    let start = today,
      end = today;
    for (const records of [
      data?.transactions,
      data?.accounts,
      data?.observations,
      data?.assets,
    ]) {
      for (const { date } of records ?? []) {
        if (date < start) start = date;
        if (date > end) end = date;
      }
    }
    return { start, end };
  }
  const month = today.slice(0, 7) + "-01";
  const year = today.slice(0, 4) + "-01-01";
  if (selection === "previousYear")
    return previousReportDates({
      start: year,
      end: today.slice(0, 4) + "-12-31",
    });
  if (
    selection === "last3" ||
    selection === "last6" ||
    selection === "last12"
  ) {
    const schedule = { anchor: month, unit: "month", interval: 1 } as const;
    const months = selection === "last3" ? 3 : selection === "last6" ? 6 : 12;
    return {
      start: occurrenceDate(schedule, 1 - months),
      end: addDays(occurrenceDate(schedule, 1), -1),
    };
  }
  const period = periodFor(
    {
      anchor: year,
      unit: "month",
      interval: selection === "year" ? 12 : selection === "quarter" ? 3 : 1,
    },
    selection === "lastMonth" ? addDays(month, -1) : today,
  );
  return { start: period.start, end: addDays(period.end, -1) };
}

// Balances and projections need a single observation day within the range.
export function reportDay(today: string, { start, end }: ReportDates) {
  return today < start ? start : today > end ? end : today;
}

// Preserve whole calendar months across short months and leap years.
// For partial ranges compare the same number of days immediately before.
export function previousReportDates({ start, end }: ReportDates): ReportDates {
  const last = addDays(start, -1);
  if (start.endsWith("-01") && addDays(end, 1).endsWith("-01")) {
    const months =
      (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
      Number(end.slice(5, 7)) -
      Number(start.slice(5, 7)) +
      1;
    return {
      start: occurrenceDate(
        { anchor: start, unit: "month", interval: months },
        -1,
      ),
      end: last,
    };
  }
  return { start: addDays(last, -daysBetween(start, end)), end: last };
}
