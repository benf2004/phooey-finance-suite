import { useState } from "react";
import {
  BriefcaseBusiness,
  Car,
  ChartNoAxesCombined,
  Eye,
  Gem,
  House,
  SlidersHorizontal,
} from "lucide-react";
import {
  canTransact,
  defaultVehicle,
} from "../../../../packages/shared/account-kinds";
import { VehicleFields } from "../../../../packages/shared/AccountFields";
import { Select } from "../../../../packages/shared/Select";
import { inputFor, parseCurrency } from "../currency";
import type { Asset } from "../wealth";
import { AccountPicker, CurrencyPicker } from "./Pickers";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import "./payee-dialog.css";

export const assetTypes = [
  { value: "holding", label: "Investment", icon: ChartNoAxesCombined },
  { value: "property", label: "Property", icon: House },
  { value: "vehicle", label: "Vehicle", icon: Car },
  { value: "valuable", label: "Valuable", icon: Gem },
  { value: "venture", label: "Venture", icon: BriefcaseBusiness },
  { value: "watch", label: "Watchlist", icon: Eye },
] as const;

export function AssetForm({
  item,
  debt = false,
  asOf,
  onCreated,
  onClose,
}: {
  item?: Asset;
  debt?: boolean;
  asOf?: string;
  onCreated?: () => void;
  onClose?: () => void;
}) {
  const { data, save, close, today } = useBudget();
  const [a, set] = useState<Asset>(
    item ?? {
      id: crypto.randomUUID(),
      name: "",
      date: asOf ?? today,
      kind: debt ? "loan" : "holding",
      cost: 0,
      currency: data.settings.currency,
    },
  );
  const change = (values: Partial<Asset>) => set({ ...a, ...values });
  const [cost, edit] = useState(item ? inputFor(a.cost, a.currency) : ""),
    [alert, warn] = useState(
      a.alert === undefined ? "" : inputFor(a.alert, a.currency),
    ),
    [quote, price] = useState("");
  const loan = a.kind === "loan",
    holding = ["holding", "watch"].includes(a.kind);
  const linkedAccount = (
    <label>
      Replace account balance in net worth
      <AccountPicker
        label="Replace account balance in net worth"
        empty="Separate from accounts"
        accounts={data.accounts.filter(
          (x) =>
            canTransact(x) &&
            x.currency === a.currency &&
            ((!x.excluded && !x.archived) || x.id === a.accountId),
        )}
        value={a.accountId ?? ""}
        onChange={(accountId) => change({ accountId: accountId || undefined })}
      />
      <small>
        {a.accountId
          ? "This item replaces the linked account balance in net worth from " +
            (a.date || "its start date") +
            ". The account stays in your ledger."
          : "Link an account only if the items you track here cover its full balance."}
      </small>
    </label>
  );
  return (
    <Dialog
      title={item ? "Edit " + item.name : loan ? "Add loan" : "Add asset"}
      action={item ? "Save changes" : loan ? "Add loan" : "Add asset"}
      close={onClose ?? close}
      onSave={async () => {
        await save([
          {
            kind: "asset",
            value: {
              ...a,
              cost:
                a.kind === "watch"
                  ? a.cost
                  : parseCurrency(cost || quote, a.currency),
              alert: alert ? parseCurrency(alert, a.currency) : undefined,
            },
          },
          ...(!loan && quote
            ? [
                {
                  kind: "price" as const,
                  value: {
                    id: crypto.randomUUID(),
                    assetId: a.id,
                    date: a.date,
                    amount: parseCurrency(quote, a.currency),
                    source: "manual" as const,
                  },
                },
              ]
            : []),
        ]);
        onCreated?.();
      }}
    >
      <div className="pair compact-fields">
        <label>
          Name
          <input
            data-focus
            required
            maxLength={120}
            value={a.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        {!loan && (
          <label>
            Type
            <Select
              disabled={!!item}
              value={a.kind}
              aria-label="Type"
              onChange={(choice) => {
                price("");
                edit("");
                warn("");
                set({
                  id: a.id,
                  name: a.name,
                  date: a.date,
                  currency: a.currency,
                  cost: 0,
                  kind: choice as Asset["kind"],
                  vehicle: choice === "vehicle" ? defaultVehicle : undefined,
                });
              }}
              options={assetTypes}
            />
          </label>
        )}
        <label>
          Start date
          <input
            type="date"
            value={a.date}
            required
            onChange={(e) => change({ date: e.target.value })}
          />
        </label>
        <label>
          Currency
          <CurrencyPicker
            label="Currency"
            value={a.currency}
            disabled={!!item}
            required
            onChange={(currency) => change({ currency, accountId: undefined })}
          />
        </label>
        {(loan || a.kind === "holding" || (item && a.kind !== "watch")) && (
          <label>
            {loan ? "Principal" : "Total cost"}
            <input
              required
              inputMode="decimal"
              value={cost}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
        )}
        {!loan && !item && (
          <label>
            Opening {holding ? "unit price" : "value"}
            <input
              required={a.kind !== "watch"}
              inputMode="decimal"
              value={quote}
              onChange={(e) => price(e.target.value)}
            />
          </label>
        )}
        {holding && (
          <>
            <label>
              Symbol
              <input
                value={a.symbol ?? ""}
                onChange={(e) =>
                  change({ symbol: e.target.value || undefined })
                }
              />
            </label>
            <label>
              Units
              <input
                required
                inputMode="decimal"
                value={a.units ?? "1"}
                onChange={(e) => change({ units: e.target.value })}
              />
            </label>
          </>
        )}
        {loan && (
          <>
            <label>
              Term in months
              <input
                type="number"
                min={1}
                max={1200}
                value={a.months ?? ""}
                onChange={(e) =>
                  change({ months: Number(e.target.value) || undefined })
                }
              />
            </label>
            <label>
              Annual interest (%)
              <input
                type="number"
                step="any"
                min={0}
                max={100}
                value={a.annualRate ?? ""}
                onChange={(e) =>
                  change({
                    annualRate: e.target.value
                      ? Number(e.target.value)
                      : undefined,
                  })
                }
              />
            </label>
          </>
        )}
      </div>
      {a.kind === "holding" && !item && (
        <small>
          Track one investment by unit price. To track a brokerage account with
          deposits and withdrawals, use Add account.
        </small>
      )}
      {a.kind === "watch" && (
        <small>Watchlist items track prices and stay out of net worth.</small>
      )}
      {a.kind === "vehicle" && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={!!a.vehicle}
              onChange={(e) =>
                change({
                  vehicle: e.target.checked ? defaultVehicle : undefined,
                })
              }
            />
            Estimate depreciation from the latest value
          </label>
          {a.vehicle && (
            <div className="pair">
              <VehicleFields
                value={a.vehicle}
                onChange={(vehicle) => change({ vehicle })}
              />
            </div>
          )}
        </>
      )}
      {loan ? (
        <>
          <small>
            Enter the amount owed on the start date as a positive number. Add a
            term to see the payment schedule.
          </small>
          {linkedAccount}
        </>
      ) : (
        <details className="dialog-fold">
          <summary>
            <SlidersHorizontal aria-hidden="true" />
            {a.kind === "venture"
              ? "Venture details, alerts & financing"
              : a.kind === "watch"
                ? "Price alerts"
                : !holding && !item
                  ? "Cost, alerts, financing & accounts"
                  : "Alerts, financing & accounts"}
          </summary>
          <div className="stack">
            <div className="pair">
              {!holding && !item && (
                <label>
                  Total cost (optional)
                  <input
                    inputMode="decimal"
                    value={cost}
                    onChange={(e) => edit(e.target.value)}
                    placeholder="Same as opening value"
                  />
                </label>
              )}
              {a.kind === "venture" && (
                <>
                  <label>
                    Platform
                    <input
                      value={a.platform ?? ""}
                      onChange={(e) =>
                        change({ platform: e.target.value || undefined })
                      }
                    />
                  </label>
                  <label>
                    Deal status
                    <input
                      value={a.status ?? ""}
                      onChange={(e) =>
                        change({ status: e.target.value || undefined })
                      }
                    />
                  </label>
                </>
              )}
              <label>
                Alert when {holding ? "price" : "value"} reaches
                <input
                  inputMode="decimal"
                  value={alert}
                  onChange={(e) => warn(e.target.value)}
                />
              </label>
              {a.kind !== "watch" && (
                <label>
                  Financing
                  <Select
                    value={a.loanId ?? ""}
                    onChange={(choice) =>
                      change({ loanId: choice || undefined })
                    }
                    options={[
                      { value: "", label: "No loan" },
                      ...(data.assets
                        ?.filter((x) => x.kind === "loan")
                        .map((x) => ({ value: x.id, label: x.name })) ?? []),
                    ]}
                  />
                </label>
              )}
            </div>
            {a.kind !== "watch" && linkedAccount}
          </div>
        </details>
      )}
    </Dialog>
  );
}
