import { parseCSV } from "../../../../packages/shared/csv";
import type { Data } from "../model";
import { portfolio, price, projection, type Price } from "../wealth";
import { parseCurrency } from "../currency";
import { balancesAt, historicalOpenings } from "../engine-reports";
import { addDays, periodAt } from "../engine-calendar";

// Share the dashboard's posted-entry reconstruction across every chart point.
// Keep balances in their own currency until portfolio applies links and rates.
function wealthReader(data: Data) {
  const { currency } = data.settings;
  const accounts = data.accounts.filter((a) => !a.archived && !a.excluded);
  const posted = data.transactions.filter((t) => !t.pending);
  const ledger = { ...data, assets: undefined };
  const openings = historicalOpenings(ledger, accounts, posted);
  return (day: string) => {
    const { balances } = balancesAt(
      ledger,
      accounts,
      posted,
      day,
      currency,
      undefined,
      openings,
    );
    // An account without history shouldn't erase the other balances. Never
    // count future purchases, or substitute zero for a missing price or rate.
    const available = balances.filter((b) => b.date !== null);
    const values = portfolio(data, day, currency, available);
    const replaced = new Set(values.rows.map((r) => r.asset?.accountId));
    const omitted = accounts.filter(
      (a, i) => balances[i].balance === null && !replaced.has(a.id),
    );
    const estimated =
      omitted.length > 0 ||
      values.rows.some((r) => r.account && r.reconstructedFrom);
    const unknown =
      !values.rows.length &&
      (omitted.length > 0 || accounts.some((a) => a.date > day));
    return {
      day,
      ...values,
      balances,
      omitted,
      estimated,
      ...(unknown ? { total: null, assets: null, debts: null } : {}),
    };
  };
}
export function datedWealth(data: Data, day: string) {
  return wealthReader(data)(day);
}
export type Snapshot = ReturnType<typeof datedWealth>;
export type WealthRow = Snapshot["rows"][number];
export function wealthHistory(data: Data, day: string) {
  const read = wealthReader(data);
  const dates = [day];
  for (let i = 1; i < 7; i++)
    dates.unshift(addDays(periodAt(data, dates[0]).start, -1));
  const history = dates.map(read);
  // A first import can cover part of one period. Show recent daily balances
  // until there are two period ends to compare.
  if (
    history.slice(0, -1).every((s) => !s.rows.length) &&
    history.at(-1)!.rows.length
  ) {
    const recent = Array.from({ length: 6 }, (_, i) =>
      read(addDays(day, i - 6)),
    );
    if (recent.some((s) => s.total !== null && s.rows.length))
      return [...recent, history.at(-1)!];
  }
  return history;
}

export function projectionSeries(
  start: number,
  annual: number,
  years: number,
  growth: number,
) {
  if (
    !Number.isInteger(years) ||
    years < 1 ||
    years > 100 ||
    growth < -100 ||
    growth > 100 ||
    !Number.isFinite(growth) ||
    annual < 0
  )
    return null;
  const result = [start];
  for (let i = 1; i <= years; i++) {
    const value = projection(result[i - 1], annual, 1, growth);
    if (!Number.isSafeInteger(value)) return null;
    result.push(value);
  }
  return result;
}
export type PricePreview = {
  line: number;
  label: string;
  value?: Price;
  error?: string;
  override?: string;
};
export function previewPrices(data: Data, text: string): PricePreview[] {
  const [headers, ...rows] = parseCSV(text);
  if (
    !headers ||
    headers.map((x) => x.trim().toLowerCase()).join(",") !==
      "symbol,date,price,currency"
  )
    throw Error(
      "Use these four columns in order — Symbol, Date, Price, Currency.",
    );
  if (!rows.length || rows.length > 250)
    throw Error("Include 1–250 prices in this file.");
  const keys = new Set<string>();
  return rows.map((row, i) => {
    const [symbol, date, amount, currency] = row.map((s) => s.trim());
    const line = i + 2,
      label = row.join(" · ");
    try {
      if (row.length !== 4 || !symbol)
        throw Error("Include a symbol, date, price and currency.");
      const matching =
        data.assets?.filter(
          (a) =>
            a.kind !== "loan" &&
            a.symbol?.toUpperCase() === symbol.toUpperCase() &&
            a.currency === currency.toUpperCase(),
        ) ?? [];
      if (matching.length !== 1)
        throw Error("Choose a symbol and currency matching one investment.");
      const asset = matching[0];
      const check = price.safeParse({
        id: crypto.randomUUID(),
        assetId: asset.id,
        date,
        amount: parseCurrency(amount, asset.currency),
        source: "file",
      });
      if (!check.success || date < asset.date)
        throw Error(
          "Check the value and date. Use YYYY-MM-DD on or after " +
            asset.date +
            ".",
        );
      const key = asset.id + ":" + date;
      if (keys.has(key)) throw Error("Duplicate symbol and date in this file.");
      keys.add(key);
      const override = data.prices
        ?.filter(
          (p) =>
            p.assetId === asset.id && p.source === "manual" && p.date <= date,
        )
        .sort((a, b) => b.date.localeCompare(a.date))[0]?.date;
      return { line, label, value: check.data, override };
    } catch (error) {
      return {
        line,
        label,
        error: error instanceof Error ? error.message : "Check this row.",
      };
    }
  });
}
