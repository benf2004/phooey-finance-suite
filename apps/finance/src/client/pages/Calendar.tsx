import { useMemo, useState } from "react";
import { canTransact } from "../../../../../packages/shared/account-kinds";
import {
  TransactionCalendar,
  useCalendar,
} from "../../../../../packages/shared/TransactionCalendar";
import { financeCalendar, type CalendarData } from "../../shared/calendar";
import { formatMoney, today } from "../../shared/money";
import { api } from "../api";
import { useWorkspace } from "../context";
import { canLeaveTransaction } from "../transaction-guard";
import { PayeeIcon, usePayeeName } from "../Payees";
import { ErrorNotice, Loading, useAsync } from "../ui";
import { TransactionEditor } from "./Transactions";

export default function Calendar() {
  const { accounts, version, navigate } = useWorkspace();
  const active = useMemo(
    () => accounts.filter((a) => !a.archived && canTransact(a)),
    [accounts],
  );
  const calendar = useCalendar(today(), active);
  const { month, included, choice, selected } = calendar;
  const payee = usePayeeName();
  const [editor, setEditor] = useState<{
    id?: string;
    date: string;
    account: string;
  }>();
  const [retry, setRetry] = useState(0);
  const path =
    "/calendar?month=" + month.start.slice(0, 7) + "&today=" + calendar.today;
  const { data, loading, error } = useAsync(
    async () => ({
      path,
      result: await api<CalendarData>(path),
    }),
    [path, version, retry],
  );
  const totals = useMemo(
    () =>
      data?.path === path && !error
        ? financeCalendar(data.result, included, month, calendar.today, payee)
        : undefined,
    [data, path, error, included, month, calendar.today, payee],
  );
  function edit(id?: string) {
    if (canLeaveTransaction())
      setEditor({ id, date: selected, account: included[0].id });
  }
  return (
    <div className="finance-layout">
      <TransactionCalendar
        heading={<h1>Calendar</h1>}
        calendar={calendar}
        totals={totals}
        estimated
        digits={2}
        money={(amount) => formatMoney(amount, choice.currency)}
        icon={(item) => <PayeeIcon name={item.payee} />}
        status={
          error ? (
            <>
              <ErrorNotice error={error} />
              <button
                className="tc-control"
                onClick={() => setRetry(retry + 1)}
              >
                Retry
              </button>
            </>
          ) : loading && !totals ? (
            <Loading />
          ) : (
            !active.length && (
              <p>
                No transaction accounts.{" "}
                <button
                  className="tc-control"
                  onClick={() => navigate("/accounts")}
                >
                  View accounts
                </button>
              </p>
            )
          )
        }
        add={included.length ? () => edit() : undefined}
        open={(item) => edit(item.id)}
      />
      {editor && (
        <TransactionEditor
          key={editor.id ?? editor.date + ":" + editor.account}
          initialDate={editor.date}
          initialAccount={editor.account}
          transactionId={editor.id}
          onClose={() => setEditor(undefined)}
        />
      )}
    </div>
  );
}
