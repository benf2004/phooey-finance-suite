import { z } from "zod";

export const accountGroups = [
  { name: "Everyday money", kinds: ["general", "cash", "checking", "savings"] },
  { name: "Credit", kinds: ["credit", "overdraft"] },
  {
    name: "Other holdings",
    kinds: ["bonus", "insurance", "investment", "crypto"],
  },
  { name: "Things you own", kinds: ["real_asset", "vehicle"] },
  { name: "Loans", kinds: ["loan"] },
] as const;
export const accountLabels = {
  general: "General",
  cash: "Cash",
  checking: "Checking account",
  savings: "Saving account",
  credit: "Credit card",
  overdraft: "Overdraft",
  bonus: "Bonus",
  insurance: "Insurance",
  investment: "Investment",
  crypto: "Crypto",
  real_asset: "Asset",
  vehicle: "Vehicle",
  loan: "Loan",
  // Older Budget and Finance ledgers use these for ordinary transaction accounts.
  asset: "Other asset",
  other: "Other",
};
export type AccountKind = keyof typeof accountLabels;
export const accountKinds = accountGroups.flatMap((g) => [...g.kinds]);
export const isCash = (kind?: string) =>
  accountGroups[0].kinds.some((k) => k === kind);
export const isCredit = (kind?: string) =>
  kind === "credit" || kind === "overdraft";
export const isValued = (kind?: string) =>
  kind === "real_asset" || kind === "vehicle";
export const canTransact = (a: { kind: string }) => !isValued(a.kind);
export const canBudget = (a: { kind: string }) =>
  canTransact(a) && !accountGroups[2].kinds.some((k) => k === a.kind);

export const vehicleClasses = {
  sedan: "Sedan",
  suv: "SUV",
  truck: "Truck",
  luxury: "Luxury",
  ev: "Electric vehicle",
  motorcycle: "Motorcycle",
  other: "Other",
};
export const patterns = {
  average: "Class default",
  slow: "Slow",
  fast: "Fast",
  custom: "Custom rate",
};
const percent = z.number().min(0).max(100);
export const vehicleSchema = z.object({
  category: z.enum(
    Object.keys(vehicleClasses) as (keyof typeof vehicleClasses)[],
  ),
  pattern: z.enum(Object.keys(patterns) as (keyof typeof patterns)[]),
  rate: percent,
  floor: percent,
});
export type Vehicle = z.infer<typeof vehicleSchema>;
export const defaultVehicle: Vehicle = {
  category: "sedan",
  pattern: "average",
  rate: 15,
  floor: 10,
};

// Annual percentage assumptions from MoneyMatter's shared vehicle classes.
// An override starts a new depreciation period, including its own salvage floor.
const standard = [20, 15, 12, 10, 8, 7, 6, 5, 5, 4];
const rates = {
  sedan: standard,
  motorcycle: standard,
  other: standard,
  suv: [18, 14, 11, 10, 8, 7, 6, 5, 5, 4],
  truck: [15, 12, 10, 9, 8, 7, 6, 5, 5, 4],
  luxury: [25, 18, 14, 12, 10, 8, 7, 6, 5, 5],
  ev: [22, 17, 13, 10, 8, 7, 6, 5, 5, 4],
};
export function vehicleValue(
  start: number,
  date: string,
  day: string,
  vehicle: Vehicle,
) {
  const floor = Math.round((start * vehicle.floor) / 100);
  const end = Date.parse(day);
  let value = start;
  const cursor = new Date(date);
  for (let year = 0; cursor.getTime() < end && value > floor; year++) {
    const from = cursor.getTime();
    const month = cursor.getUTCMonth();
    cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
    if (cursor.getUTCMonth() !== month) cursor.setUTCDate(0); // Feb 29
    const fraction = Math.min(1, (end - from) / (cursor.getTime() - from));
    const scale =
      vehicle.pattern === "slow" ? 0.7 : vehicle.pattern === "fast" ? 1.3 : 1;
    const loss =
      vehicle.pattern === "custom"
        ? vehicle.rate
        : (rates[vehicle.category][year] ?? 4) * scale;
    value = Math.round(value * (1 - (fraction * loss) / 100));
  }
  return Math.max(floor, value);
}
