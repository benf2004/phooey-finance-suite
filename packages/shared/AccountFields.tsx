import {
  Banknote,
  Bitcoin,
  Car,
  CreditCard,
  Gift,
  House,
  Landmark,
  PiggyBank,
  Receipt,
  Shield,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  accountGroups,
  accountLabels,
  canBudget,
  isCredit,
  isValued,
  patterns,
  vehicleClasses,
  type AccountKind,
  type Vehicle,
} from "./account-kinds";

export const accountIcons = {
  general: Wallet,
  cash: Banknote,
  checking: Landmark,
  savings: PiggyBank,
  credit: CreditCard,
  overdraft: CreditCard,
  bonus: Gift,
  insurance: Shield,
  investment: TrendingUp,
  crypto: Bitcoin,
  real_asset: House,
  vehicle: Car,
  loan: Receipt,
  asset: PiggyBank,
  other: Wallet,
};
export function AccountOptions({ existing }: { existing?: AccountKind }) {
  return (
    <>
      {accountGroups.map((group) => {
        const choices = group.kinds.filter(
          (k) =>
            !existing || (isValued(existing) ? k === existing : !isValued(k)),
        );
        return choices.length ? (
          <optgroup key={group.name} label={group.name}>
            {choices.map((k) => (
              <option key={k} value={k}>
                {accountLabels[k]}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
      {(existing === "asset" || existing === "other") && (
        <option value={existing}>{accountLabels[existing]}</option>
      )}
    </>
  );
}
export function AccountHint({ kind }: { kind: AccountKind }) {
  if (isValued(kind))
    return (
      <small>
        {kind === "vehicle"
          ? "Value decreases automatically from the purchase date or latest valuation."
          : "Record a value each time it changes."}{" "}
        No transactions or transfers.
      </small>
    );
  if (!canBudget({ kind }))
    return (
      <small>
        Transactions and balances appear in reports, outside your budget.
      </small>
    );
  if (isCredit(kind))
    return (
      <small>
        Enter debt as a negative balance. Unused credit doesn’t increase net
        worth.
      </small>
    );
  return null;
}
export function VehicleFields({
  value,
  onChange,
}: {
  value: Vehicle;
  onChange: (v: Vehicle) => void;
}) {
  return (
    <>
      <label className="field">
        Vehicle class
        <select
          value={value.category}
          onChange={(e) =>
            onChange({
              ...value,
              category: e.target.value as Vehicle["category"],
            })
          }
        >
          {Object.entries(vehicleClasses).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Depreciation
        <select
          value={value.pattern}
          onChange={(e) =>
            onChange({
              ...value,
              pattern: e.target.value as Vehicle["pattern"],
            })
          }
        >
          {Object.entries(patterns).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      {value.pattern === "custom" && (
        <label className="field">
          Annual loss (%)
          <input
            type="number"
            min="0"
            max="100"
            step="any"
            required
            defaultValue={value.rate}
            onChange={(e) =>
              onChange({ ...value, rate: Number(e.target.value) })
            }
          />
        </label>
      )}
      <label className="field">
        Minimum retained value (%)
        <input
          type="number"
          min="0"
          max="100"
          step="any"
          required
          defaultValue={value.floor}
          onChange={(e) =>
            onChange({ ...value, floor: Number(e.target.value) })
          }
        />
      </label>
    </>
  );
}
