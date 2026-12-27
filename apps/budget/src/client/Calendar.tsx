import { useMemo, type ReactNode } from "react";
import { canTransact } from "../../../../packages/shared/account-kinds";
import {
  TransactionCalendar,
  useCalendar,
} from "../../../../packages/shared/TransactionCalendar";
import { currencyDigits } from "../currency";
import { useBudget } from "./workspace";
import { active, money } from "./format";
import { PayeeIcon } from "./LedgerIcons";
import { TransactionForm } from "./transaction-editor";
import { budgetCalendar } from "./calendar-data";

export default function Calendar({ heading }: { heading: ReactNode }) {
  const { data, today, edit, open, demo, go } = useBudget();
  const accounts = useMemo(
    () => active(data.accounts).filter(canTransact),
    [data.accounts],
  );
  const calendar = useCalendar(today, accounts, data.settings.currency);
  const { month, included, choice, selected } = calendar;
  const totals = useMemo(
    () => budgetCalendar(data, included, month, today),
    [data, included, month, today],
  );
  return (
    <TransactionCalendar
      heading={
        <>
          {heading}
          {demo && <span className="sample">Sample data</span>}
        </>
      }
      calendar={calendar}
      totals={totals}
      digits={currencyDigits(choice.currency)}
      money={(amount) => money(amount, choice.currency)}
      icon={(item) => (
        <PayeeIcon
          data={data}
          name={item.payee}
          payeeId={"transaction" in item ? item.transaction.payeeId : undefined}
        />
      )}
      status={
        !accounts.length && (
          <p className="muted">
            No transaction accounts.{" "}
            <button onClick={() => go("accounts")}>View accounts</button>
          </p>
        )
      }
      add={
        edit && accounts.length
          ? () =>
              open(
                <TransactionForm
                  initialDate={selected}
                  initialAccount={
                    choice.accountId ??
                    (included.length < accounts.length
                      ? included[0].id
                      : undefined)
                  }
                />,
              )
          : undefined
      }
      open={
        edit
          ? (item) =>
              open(
                "transaction" in item ? (
                  <TransactionForm transaction={item.transaction} />
                ) : (
                  <TransactionForm scheduled={item.schedule} />
                ),
              )
          : undefined
      }
    />
  );
}
