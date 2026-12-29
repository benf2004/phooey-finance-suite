import {
  AccountTypeGrid,
  AccountTypeField,
} from "../../../../../packages/shared/AccountTypeGrid";
import {
  accountLabels,
  isValued,
  isCredit,
  isCash,
  defaultVehicle,
} from "../../../../../packages/shared/account-kinds";
import { requestSignIn } from "../preview";
import { ViewSwitch, useGridView } from "../LedgerGrid";
import { CatalogGrid } from "../CatalogGrid";
import { DeleteAccountButton } from "./DeleteAccount";
import { useState } from "react";
import { Plus, Pencil, Link2 } from "lucide-react";
import { useWorkspace } from "../context";
import { api, post, useSubmit } from "../api";
import {
  PageHeading,
  Panel,
  Button,
  Field,
  MoneyInput,
  Modal,
  ErrorNotice,
  Empty,
  useAsync,
} from "../ui";
import { formatMoney } from "../../shared/money";
import type { Account } from "../../shared/models";
import {
  AccountHint,
  VehicleFields,
} from "../../../../../packages/shared/AccountFields";
import { AccountSymbol } from "../FinancePicker";
import {
  useWalkthrough,
  WalkthroughGuide,
} from "../../../../../packages/shared/Walkthrough";
export default function Accounts() {
  const view = useGridView("accounts");
  const tour = useWalkthrough();
  const { accounts, navigate, refresh, notify } = useWorkspace();
  const groups = new Map<string, Account[]>();
  for (const account of accounts) {
    const group = groups.get(account.currency);
    if (group) group.push(account);
    else groups.set(account.currency, [account]);
  }
  const [edit, setEdit] = useState<Account | null | undefined>(undefined),
    [history, setHistory] = useState<Account | null>(null);
  return (
    <>
      <PageHeading
        title="Accounts"
        actions={
          <>
            <Button
              variant="secondary"
              data-walkthrough="connect-bank"
              data-walkthrough-detail="Choose Connect a bank to import activity from SimpleFIN. You can skip this step to keep entering transactions by hand."
              onClick={
                requestSignIn ??
                (() => {
                  tour.complete("account");
                  navigate("/connections");
                })
              }
            >
              <Link2 size={16} />
              Connect a bank
            </Button>
            <Button
              data-walkthrough="account"
              data-walkthrough-action="Choose account type"
              data-walkthrough-detail={
                tour.step === "account"
                  ? accounts.length
                    ? "Check your balances below. Choose Add account for a new manual account, or continue with the ones you have."
                    : "Choose Add account to pick an account type and enter your opening balance."
                  : undefined
              }
              onClick={() => setEdit(null)}
            >
              <Plus size={16} />
              Add account
            </Button>
          </>
        }
      />
      <ViewSwitch {...view} normal="List" />
      {view.grid ? (
        <CatalogGrid table="accounts" />
      ) : accounts.length ? (
        <div className="account-groups">
          {Array.from(groups, ([currency, group]) => {
            const active = group.filter((a) => !a.archived);
            const cash = active.reduce(
              (sum, a) => sum + (isCash(a.kind) ? a.balance : 0),
              0,
            );
            const net = active.reduce((sum, a) => sum + a.balance, 0);
            return (
              <Panel key={currency} title={currency + " accounts"}>
                <div className="panel-body">
                  <div className="account-totals">
                    <span>
                      Cash<strong>{formatMoney(cash, currency)}</strong>
                    </span>
                    <span>
                      Net worth<strong>{formatMoney(net, currency)}</strong>
                    </span>
                  </div>
                  <table
                    className="account-list"
                    aria-label={currency + " accounts"}
                  >
                    <thead>
                      <tr>
                        <th>Account</th>
                        <th>Balance</th>
                        <th>Manage</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.map((a) => (
                        <tr key={a.id}>
                          <th scope="row">
                            <button
                              className="text-link"
                              title={
                                isValued(a.kind)
                                  ? "Value history"
                                  : "View transactions"
                              }
                              onClick={() =>
                                isValued(a.kind)
                                  ? setHistory(a)
                                  : navigate("/transactions?account=" + a.id)
                              }
                            >
                              <AccountSymbol kind={a.kind} />
                              {a.name}
                            </button>
                            <small>
                              {a.institution && a.institution + " · "}
                              {accountLabels[a.kind]} ·{" "}
                              {a.source === "manual" ? "Manual" : "SimpleFIN"}
                              {!!a.archived && " · Archived"}
                            </small>
                            {isCredit(a.kind) && !!a.credit_limit && (
                              <small>
                                Limit {formatMoney(a.credit_limit, currency)} ·
                                Available{" "}
                                {formatMoney(
                                  a.credit_limit + a.balance,
                                  currency,
                                )}
                              </small>
                            )}
                          </th>
                          <td>
                            <strong>{formatMoney(a.balance, currency)}</strong>
                            {a.balance_at && (
                              <small>
                                {isValued(a.kind)
                                  ? "Last valuation " + a.balance_at
                                  : "Updated " +
                                    new Date(a.balance_at).toLocaleDateString()}
                              </small>
                            )}
                          </td>
                          <td>
                            <div className="actions">
                              {(isValued(a.kind) ||
                                a.source === "simplefin") && (
                                <button
                                  className="text-link"
                                  onClick={() => setHistory(a)}
                                >
                                  {isValued(a.kind)
                                    ? "Value history"
                                    : "History"}
                                </button>
                              )}
                              <button
                                className="icon-button"
                                aria-label={"Edit " + a.name}
                                onClick={() => setEdit(a)}
                              >
                                <Pencil size={15} />
                              </button>
                              <DeleteAccountButton account={a} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            );
          })}
        </div>
      ) : (
        <Panel title="Accounts">
          <Empty
            title="No accounts"
            detail="Connect SimpleFIN or add a manual account."
            action={
              <Button onClick={() => setEdit(null)}>
                <Plus size={16} />
                Add your first account
              </Button>
            }
          />
        </Panel>
      )}
      {edit !== undefined && (
        <AccountEditor
          account={edit}
          onClose={() => setEdit(undefined)}
          onSaved={() => {
            if (edit === null) tour.complete("account");
            refresh();
            notify("Account saved");
            setEdit(undefined);
          }}
        />
      )}
      {history && (
        <AccountHistory account={history} onClose={() => setHistory(null)} />
      )}
    </>
  );
}
function AccountEditor({
  account,
  onClose,
  onSaved,
}: {
  account: Account | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const submit = useSubmit();
  const { step } = useWalkthrough();
  const guide =
    !account && (step === "account" || step === "transaction")
      ? step
      : undefined;
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [record, setRecord] = useState(!account);
  const [vehicle, setVehicle] = useState(account?.vehicle ?? defaultVehicle);
  const [limit, setLimit] = useState(account?.credit_limit ?? 0);
  const [data, setData] = useState({
      name: account?.name ?? "",
      institution: account?.institution ?? "",
      kind: account?.kind ?? "checking",
      currency: account?.currency ?? "USD",
      balance: account?.balance ?? 0,
    }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const valued = isValued(data.kind);
  const [picker, setPicker] = useState<"create" | "change" | null>(
    account ? null : "create",
  );
  if (picker)
    return (
      <Modal
        key="types"
        wide
        title={picker === "create" ? "Create account" : "Change account type"}
        onClose={picker === "create" ? onClose : () => setPicker(null)}
      >
        {!account && (
          <WalkthroughGuide
            dialog
            onlyFor={["account", "simplefin", "transaction"]}
            title={
              step === "simplefin"
                ? "Bank sync is optional"
                : "Choose an account type"
            }
            detail={
              step === "simplefin"
                ? "Finish or close this form to explore SimpleFIN."
                : "Try Checking account for a bank balance or Credit card for purchases. Assets and vehicles track changes in value."
            }
          />
        )}
        <AccountTypeGrid
          existing={account?.kind}
          selected={picker === "change" ? data.kind : undefined}
          onSelect={(kind) => {
            setData({ ...data, kind });
            setPicker(null);
          }}
        />
      </Modal>
    );
  return (
    <Modal title={account ? "Edit account" : "Add account"} onClose={onClose}>
      {!account && (
        <WalkthroughGuide
          dialog
          onlyFor={["account", "simplefin", "transaction"]}
          title={
            step === "simplefin"
              ? "Bank sync is optional"
              : !data.name.trim()
                ? "Name your account"
                : valued
                  ? "Enter a value"
                  : "Check the balance"
          }
          detail={
            step === "simplefin"
              ? "Finish or close this form to explore SimpleFIN. Your changes are still here."
              : !data.name.trim()
                ? "Enter a name you’ll recognize in your ledger, like Studio checking."
                : valued
                  ? "Add the value and date, then save. To record transactions, you’ll need a separate spending account."
                  : "Enter the current balance, then choose Save account. You can update the balance later."
          }
        />
      )}
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (requestSignIn) return requestSignIn();
          setBusy(true);
          try {
            await submit(
              account ? "/accounts/" + account.id : "/accounts",
              {
                ...data,
                vehicle: data.kind === "vehicle" ? vehicle : undefined,
                credit_limit: isCredit(data.kind) ? limit : undefined,
                value_date: valued && record ? date : undefined,
              },
              account ? "PUT" : "POST",
            );
            onSaved();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Account name">
          <input
            autoFocus
            data-walkthrough={!data.name.trim() ? guide : undefined}
            required
            value={data.name}
            onChange={(e) => setData({ ...data, name: e.target.value })}
            placeholder="Everyday checking"
          />
        </Field>
        <Field label="Institution">
          <input
            value={data.institution}
            onChange={(e) => setData({ ...data, institution: e.target.value })}
            placeholder="Bank or institution name"
          />
        </Field>
        <div className="field-row">
          <AccountTypeField
            kind={data.kind}
            onChangeType={
              isValued(account?.kind) ? undefined : () => setPicker("change")
            }
          />
          <Field label="Currency">
            <input
              required
              pattern="[A-Z]{3}"
              maxLength={3}
              disabled={!!account}
              value={data.currency}
              onChange={(e) =>
                setData({ ...data, currency: e.target.value.toUpperCase() })
              }
            />
          </Field>
        </div>
        <AccountHint kind={data.kind} />
        {isCredit(data.kind) && (
          <Field label="Credit limit">
            <MoneyInput value={limit} onChange={setLimit} />
          </Field>
        )}
        {data.kind === "vehicle" && (
          <div className="field-row">
            <VehicleFields value={vehicle} onChange={setVehicle} />
          </div>
        )}
        {valued && account && (
          <label>
            <input
              type="checkbox"
              checked={record}
              onChange={(e) => setRecord(e.target.checked)}
            />{" "}
            Record a dated value
          </label>
        )}
        {valued && record && (
          <Field
            label={
              data.kind === "vehicle" && !account ? "Purchase date" : "As of"
            }
            hint={
              account
                ? "Saving on an existing date replaces that value."
                : undefined
            }
          >
            <input
              type="date"
              required
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
        )}
        {(!valued || record) && (
          <Field
            label={
              valued
                ? data.kind === "vehicle" && !account
                  ? "Purchase price"
                  : "Value"
                : "Current balance"
            }
            hint={
              data.kind === "loan"
                ? "Use a negative balance for money you owe."
                : undefined
            }
          >
            <MoneyInput
              required
              data-walkthrough={data.name.trim() ? guide : undefined}
              disabled={account?.source === "simplefin"}
              value={data.balance}
              onChange={(v) => setData({ ...data, balance: v })}
            />
          </Field>
        )}
        <ErrorNotice error={error} />
        <div className="form-footer">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy}>
            Save account
          </Button>
        </div>
      </form>
    </Modal>
  );
}
function AccountHistory({
  account,
  onClose,
}: {
  account: Account;
  onClose: () => void;
}) {
  const { data, error } = useAsync(
    () =>
      api<{ balance: number; captured_at: string }[]>(
        "/accounts/" + account.id + "/history",
      ),
    [account.id],
  );
  return (
    <Modal title={account.name + " history"} onClose={onClose}>
      <ErrorNotice error={error} />
      <table>
        <thead>
          <tr>
            <th>Captured</th>
            <th>Balance</th>
          </tr>
        </thead>
        <tbody>
          {data?.map((h) => (
            <tr key={h.captured_at}>
              <td>
                {isValued(account.kind)
                  ? h.captured_at
                  : new Date(h.captured_at).toLocaleString()}
              </td>
              <td className="money">
                {formatMoney(h.balance, account.currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}
