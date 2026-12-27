import {
  AccountTypeGrid,
  AccountTypeField,
} from "../../../../packages/shared/AccountTypeGrid";
import {
  accountLabels,
  isCredit,
  isValued,
  defaultVehicle,
} from "../../../../packages/shared/account-kinds";
import { accountImpact } from "../wealth";
import { balancesAt } from "../engine-reports";
import { inputFor, parseCurrency, currencyDigits } from "../currency";
import { House, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { calculate } from "../engine";
import type { Account } from "../model";
import { calendarDate, money } from "./format";
import { AccountIcon } from "./LedgerIcons";
import { AccountGroupPicker, CurrencyPicker } from "./Pickers";
import { AssetForm } from "./AssetForm";
import { Bank } from "./Imports";
import { Dialog } from "./shared";
import { useBudget } from "./workspace";
import "./accounts-dialog.css";

import {
  AccountHint,
  VehicleFields,
} from "../../../../packages/shared/AccountFields";
export function AccountForm({ account }: { account?: Account }) {
  const { data, save, close, today, open, go } = useBudget();
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Account["kind"]>(
    account?.kind ?? "checking",
  );
  const [vehicle, setVehicle] = useState(account?.vehicle ?? defaultVehicle);
  const valued = isValued(kind);
  const [currency, setCurrency] = useState(
    account?.currency ?? data.settings.currency,
  );
  const [balance, setBalance] = useState(
    account ? inputFor(account.balance, currency) : "0.00",
  );
  const [date, setDate] = useState(account?.date ?? today);
  const [archived, setArchived] = useState(!!account?.archived);
  const [group, setGroup] = useState(account?.groupId ?? "");
  const [newGroup, setNewGroup] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const groups = [
    ...new Set(
      [...data.accounts.map((a) => a.groupId), group].filter(
        (name): name is string => !!name,
      ),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const [logo, setLogo] = useState(account?.logo ?? "");
  const [excluded, setExcluded] = useState(!!account?.excluded);
  const [credit, setCredit] = useState(
    account?.creditLimit != null ? inputFor(account.creditLimit, currency) : "",
  );
  const [includeCredit, setIncludeCredit] = useState(!!account?.includeCredit);
  const linked = !!account?.providerId;
  const [picker, setPicker] = useState<"create" | "change" | null>(
    account ? null : "create",
  );
  if (newGroup !== null) {
    const trimmed = newGroup.trim();
    const existing = groups.find(
      (g) => g.toLowerCase() === trimmed.toLowerCase(),
    );
    return (
      <Dialog
        key="new-group"
        title="New account group"
        action={existing ? "Use existing group" : "Create group"}
        saveDisabled={!trimmed}
        close={() => setNewGroup(null)}
        onSave={async () => {
          setGroup(existing ?? trimmed);
        }}
      >
        <label className="account-group-name">
          Group name
          <input
            data-focus
            required
            maxLength={120}
            placeholder="Household"
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
          />
        </label>
        <small role="status">
          {existing
            ? `“${existing}” already exists. You can use it for this account.`
            : "You can reuse this group after you save the account."}
        </small>
      </Dialog>
    );
  }
  if (picker)
    return (
      <Dialog
        key="types"
        wide
        title={picker === "create" ? "Create account" : "Change account type"}
        close={picker === "create" ? close : () => setPicker(null)}
      >
        <AccountTypeGrid
          includeValued={false}
          existing={account?.kind}
          selected={picker === "change" ? kind : undefined}
          onSelect={(kind) => {
            if (picker === "create" && kind === "loan") {
              open(<AssetForm debt onCreated={() => go("assets")} />);
              return;
            }
            setKind(kind);
            setPicker(null);
          }}
        />
        {picker === "create" && (
          <div className="account-asset-link">
            <small>
              Track the value of a home, vehicle or investment without a
              transaction account.
            </small>
            <button
              type="button"
              className="secondary"
              onClick={() => open(<AssetForm onCreated={() => go("assets")} />)}
            >
              <House aria-hidden /> Add asset
            </button>
          </div>
        )}
      </Dialog>
    );
  return (
    <Dialog
      title={account ? "Edit account" : "Add account"}
      action={account ? "Save account" : "Add account"}
      close={close}
      onSave={async () => {
        const precision = currencyDigits(currency);
        if (
          archived &&
          !account?.archived &&
          data.bills.some(
            (b) =>
              (b.accountId === account?.id || b.toAccountId === account?.id) &&
              (b.repeat || b.due >= today),
          )
        )
          throw new Error(
            "Move upcoming scheduled items to another account first.",
          );
        await save({
          kind: "account",
          value: {
            id: account?.id ?? crypto.randomUUID(),
            name: name.trim(),
            kind,
            currency,
            precision,
            groupId: group || undefined,
            logo: logo.trim() || undefined,
            excluded,
            vehicle: kind === "vehicle" ? vehicle : undefined,
            includeCredit: isCredit(kind) && includeCredit,
            creditLimit:
              isCredit(kind) && credit
                ? parseCurrency(credit, currency)
                : undefined,
            balance: parseCurrency(balance, currency),
            date,
            archived,
          },
        });
      }}
    >
      <label>
        Account name
        <input
          data-focus={optionsOpen ? undefined : true}
          required
          maxLength={100}
          value={name}
          placeholder="Everyday checking"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="pair">
        <AccountTypeField
          kind={kind}
          onChangeType={
            isValued(account?.kind) ? undefined : () => setPicker("change")
          }
        />
        <label>
          Currency
          <CurrencyPicker
            label="Currency"
            disabled={!!account}
            required
            value={currency}
            onChange={setCurrency}
          />
        </label>
      </div>
      <AccountHint kind={kind} />
      {kind === "vehicle" && (
        <div className="pair">
          <VehicleFields value={vehicle} onChange={setVehicle} />
        </div>
      )}
      {linked ? (
        <p className="muted">Your bank updates the balance for this account.</p>
      ) : (
        <>
          <div className="pair">
            <label>
              {kind === "vehicle"
                ? "Purchase price"
                : valued
                  ? "Starting value"
                  : "Opening balance"}
              <input
                required
                disabled={valued && !!account}
                value={balance}
                onChange={(e) => setBalance(e.target.value)}
              />
            </label>
            <label>
              {kind === "vehicle"
                ? "Purchase date"
                : valued
                  ? "As of"
                  : "Opening date"}
              <input
                required
                type="date"
                disabled={valued && !!account}
                max={valued ? today : undefined}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
          </div>
          {!valued && (
            <small>
              Use the balance before transactions on the opening date.{" "}
              {kind === "loan" && "Enter debt as a negative amount."}
            </small>
          )}
        </>
      )}
      {isCredit(kind) && (
        <div className="pair account-credit">
          <label>
            Credit limit
            <input
              inputMode="decimal"
              value={credit}
              onChange={(e) => setCredit(e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={includeCredit}
              onChange={(e) => setIncludeCredit(e.target.checked)}
            />
            Show available credit
          </label>
        </div>
      )}
      {currency !== data.settings.currency && (
        <small>
          Your budget uses {data.settings.currency}. This account appears in
          separate currency reports.
        </small>
      )}
      <details
        className="dialog-fold"
        open={optionsOpen}
        onToggle={(e) => setOptionsOpen(e.currentTarget.open)}
      >
        <summary>
          Account options
          {excluded && " · Excluded"}
          {archived && " · Archived"}
        </summary>
        <div className="stack">
          <div className="pair account-group-fields">
            <label>
              Account group
              <AccountGroupPicker
                data-focus={optionsOpen || undefined}
                label="Account group"
                groups={groups}
                value={group}
                onChange={setGroup}
                onCreate={(query) =>
                  query ? setGroup(query) : setNewGroup("")
                }
              />
            </label>
            <label>
              Logo initials
              <input
                maxLength={8}
                value={logo}
                onChange={(e) => setLogo(e.target.value)}
              />
            </label>
          </div>
          {group && !data.accounts.some((a) => a.groupId === group) && (
            <small role="status">
              New group “{group}” will be saved with this account.
            </small>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={excluded}
              onChange={(e) => setExcluded(e.target.checked)}
            />
            Exclude from the budget and reports
          </label>
          {account && (
            <label className="check">
              <input
                type="checkbox"
                checked={archived}
                onChange={(e) => setArchived(e.target.checked)}
              />
              Archive account and keep its history
            </label>
          )}
        </div>
      </details>
    </Dialog>
  );
}

export function Reconcile({ account }: { account: Account }) {
  const { today, save, close, data } = useBudget();
  const valued = isValued(account.kind);
  const [date, setDate] = useState(today);
  const [balance, setBalance] = useState("");
  return (
    <Dialog
      title={(valued ? "Update value · " : "Reconcile ") + account.name}
      action={valued ? "Save value" : "Reconcile"}
      close={close}
      onSave={() =>
        save({
          kind: "reconcile",
          accountId: account.id,
          balance: parseCurrency(balance, account.currency),
          date,
        })
      }
    >
      <div className="pair">
        <label>
          {valued ? "As of" : "Statement date"}
          <input
            type="date"
            required
            min={account.date}
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label>
          {valued ? "Value" : "Closing balance"} ({account.currency})
          <input
            required
            data-focus
            value={balance}
            placeholder="0.00"
            onChange={(e) => setBalance(e.target.value)}
          />
        </label>
      </div>
      {valued ? (
        <div className="stack">
          <small>Saving on an existing date replaces that value.</small>
          {data.observations
            .filter((o) => o.accountId === account.id)
            .sort((a, b) => b.date.localeCompare(a.date))
            .map((o) => (
              <button
                key={o.date}
                type="button"
                className="quiet"
                onClick={() => {
                  setDate(o.date);
                  setBalance(inputFor(o.balance, account.currency));
                }}
              >
                {calendarDate(o.date, true)} ·{" "}
                {money(o.balance, account.currency)}
              </button>
            ))}
          <small>
            Starting value · {calendarDate(account.date, true)} ·{" "}
            {money(account.balance, account.currency)}
          </small>
        </div>
      ) : (
        <small>
          Budget records any difference from your statement as a transfer
          adjustment.
        </small>
      )}
    </Dialog>
  );
}

function RemoveAccount({ account }: { account: Account }) {
  const { data, save, close, demo } = useBudget(),
    [name, setName] = useState("");
  const impact = accountImpact(data, account.id),
    blocked = !!(
      impact.linked ||
      impact.bills ||
      impact.assets ||
      account.providerId
    );
  return (
    <Dialog
      title={"Delete " + account.name + "?"}
      danger
      action="Delete permanently"
      close={close}
      onSave={
        blocked
          ? undefined
          : async () => {
              await save({ kind: "deleteAccount", id: account.id, name });
            }
      }
    >
      <p>
        {impact.rows} transactions · {impact.bills} schedules · {impact.assets}{" "}
        linked assets
      </p>
      {blocked ? (
        <p>
          Archive the account to preserve linked records. Resolve its{" "}
          {!demo && "bank, "}transfer, payment, schedule, budget or asset links
          before deleting.
        </p>
      ) : (
        <>
          <p>
            This permanently removes this account, its history, rules and
            templates.
          </p>
          <label>
            Type “{account.name}” to confirm
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </>
      )}
    </Dialog>
  );
}
export function Accounts() {
  const { data, today, go, edit, open, owner, household, session, demo } =
    useBudget();
  const currencies = [...new Set(data.accounts.map((a) => a.currency))];
  return (
    <div className="stack sections">
      {!currencies.length && (
        <p className="empty">
          No accounts yet. Add a manual account
          {!demo && owner && " or connect your bank below"}.
        </p>
      )}
      {currencies.map((currency) => {
        const { cash, netWorth } = calculate(data, today, {
          currency,
          horizon: 1,
        });
        const { balances } = balancesAt(
          data,
          data.accounts.filter((a) => a.currency === currency),
          data.transactions.filter((t) => !t.pending),
          today,
          currency,
        );
        return (
          <section key={currency}>
            <div className="heading">
              <h2>{currency} accounts</h2>
              <span className="muted">{calendarDate(today, true)}</span>
            </div>
            <dl className="account-totals">
              <div>
                <dt>Cash</dt>
                <dd>{money(cash, currency)}</dd>
              </div>
              <div>
                <dt>Net worth</dt>
                <dd>{money(netWorth, currency)}</dd>
              </div>
            </dl>
            <div className="scroll">
              <table className="account-table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      Account
                    </th>
                    <th role="columnheader" scope="col">
                      Balance
                    </th>
                    {edit && (
                      <th
                        role="columnheader"
                        scope="col"
                        className="account-actions-heading"
                      >
                        Manage
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {data.accounts
                    .filter(
                      (a) =>
                        a.currency === currency &&
                        (!a.archived ||
                          localStorage.getItem(
                            "budget-archive:" +
                              household.id +
                              ":" +
                              session.userId,
                          ) !== "hide"),
                    )
                    .sort((a, b) =>
                      (a.groupId ?? "").localeCompare(b.groupId ?? ""),
                    )
                    .map((account) => {
                      const balance =
                        balances.find((b) => b.accountId === account.id)
                          ?.balance ?? null;
                      return (
                        <tr key={account.id} role="row">
                          <td role="cell">
                            <button
                              className="link"
                              disabled={
                                isValued(account.kind) &&
                                (!edit || account.archived)
                              }
                              onClick={() =>
                                isValued(account.kind)
                                  ? open(<Reconcile account={account} />)
                                  : go("transactions", { account: account.id })
                              }
                            >
                              {account.logo ? (
                                <b className="mark">{account.logo}</b>
                              ) : (
                                <AccountIcon account={account} />
                              )}
                              {account.name}
                            </button>
                            <small>
                              {account.groupId && account.groupId + " · "}
                              {account.excluded && "Excluded · "}
                              {accountLabels[account.kind]} ·{" "}
                              {account.providerId ? "Connected" : "Manual"}
                              {account.archived ? " · Archived" : ""}
                            </small>
                          </td>
                          <td
                            role="cell"
                            className={
                              balance != null && balance < 0
                                ? "debit"
                                : "credit"
                            }
                          >
                            {money(balance, currency)}
                            {account.creditLimit != null && (
                              <small>
                                Limit {money(account.creditLimit, currency)}{" "}
                                {account.includeCredit &&
                                  balance !== null &&
                                  " · Available " +
                                    money(
                                      account.creditLimit + balance,
                                      currency,
                                    )}
                              </small>
                            )}
                          </td>
                          {edit && (
                            <td role="cell" className="account-actions">
                              {!account.archived && !account.providerId && (
                                <button
                                  className="quiet"
                                  onClick={() =>
                                    open(<Reconcile account={account} />)
                                  }
                                >
                                  {isValued(account.kind)
                                    ? "Update value"
                                    : "Reconcile"}
                                </button>
                              )}
                              <button
                                type="button"
                                className="quiet account-action-icon"
                                aria-label={"Edit " + account.name}
                                title="Edit account"
                                onClick={() =>
                                  open(<AccountForm account={account} />)
                                }
                              >
                                <Pencil aria-hidden="true" />
                              </button>
                              {owner && (
                                <button
                                  type="button"
                                  className="quiet account-action-icon danger-action"
                                  aria-label={"Delete " + account.name}
                                  title="Delete account"
                                  onClick={() =>
                                    open(<RemoveAccount account={account} />)
                                  }
                                >
                                  <Trash2 aria-hidden="true" />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <Bank />
    </div>
  );
}
