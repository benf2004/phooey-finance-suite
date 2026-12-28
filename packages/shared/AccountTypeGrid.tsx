import { ChevronDown, Receipt } from "lucide-react";
import { accountIcons } from "./AccountFields";
import {
  accountGroups,
  accountLabels,
  type AccountKind,
  type accountKinds,
} from "./account-kinds";
import "./account-type-grid.css";

const descriptions = {
  "Everyday money": "These all work the same. Pick the name that fits.",
  Credit: "What you owe counts as debt in your net worth.",
  "Other holdings": "Like everyday money, but they can’t be part of a budget.",
  "Things you own":
    "These don’t take income, expenses or transfers. You set an asset’s value by date. A vehicle loses value automatically over time.",
};

function TypeIcon({ kind }: { kind: AccountKind }) {
  const Icon = accountIcons[kind];
  return (
    <span className="account-type-icon" data-kind={kind} aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

export function AccountTypeGrid<K extends AccountKind>({
  existing,
  includeValued = true,
  selected,
  onSelect,
}: {
  existing?: K;
  includeValued?: boolean;
  selected?: AccountKind;
  onSelect: (kind: (typeof accountKinds)[number] | K) => void;
}) {
  return (
    <div className="account-type-grid">
      {accountGroups.map(({ name, kinds }) => {
        if (
          name === "Loans" ||
          ((existing || !includeValued) && name === "Things you own")
        )
          return null;
        const options =
          name === "Everyday money" &&
          (existing === "asset" || existing === "other")
            ? [...kinds, existing]
            : kinds;
        return (
          <div
            className="account-type-group"
            role="group"
            aria-label={name}
            key={name}
          >
            <h3>{name}</h3>
            <p>{descriptions[name]}</p>
            <div className="account-type-choices">
              {options.map((kind) => (
                <button
                  type="button"
                  key={kind}
                  aria-current={selected === kind || undefined}
                  onClick={() => onSelect(kind)}
                >
                  <TypeIcon kind={kind} />
                  {accountLabels[kind]}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      <button
        type="button"
        className="account-type-loan"
        aria-current={selected === "loan" || undefined}
        onClick={() => onSelect("loan")}
      >
        <Receipt size={16} aria-hidden="true" />
        {selected ? "Loan" : "Add a loan"}
      </button>
    </div>
  );
}

export function AccountTypeField({
  kind,
  onChangeType,
}: {
  kind: AccountKind;
  onChangeType?: () => void;
}) {
  return (
    <div className="field account-kind-field">
      <span>Account type</span>
      <button
        type="button"
        aria-label={
          onChangeType
            ? "Change account type, " + accountLabels[kind]
            : accountLabels[kind]
        }
        disabled={!onChangeType}
        onClick={onChangeType}
      >
        <TypeIcon kind={kind} />
        {accountLabels[kind]}
        {onChangeType && <ChevronDown size={15} aria-hidden="true" />}
      </button>
    </div>
  );
}
