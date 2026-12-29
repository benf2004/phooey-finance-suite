import type { ReactNode } from "react";
import { canTransact } from "../../../../packages/shared/account-kinds";
import {
  WalkthroughProvider,
  type WalkthroughRequest,
  type WalkthroughState,
  type WalkthroughStep,
} from "../../../../packages/shared/Walkthrough";
import { post } from "./api";
import { useWorkspace } from "./context";
import { isPreview } from "./preview";

const send = (input: WalkthroughRequest) =>
  post<WalkthroughState>("/walkthrough", input);

export function FinanceWalkthrough({
  active,
  ready,
  children,
}: {
  active: string;
  ready: boolean;
  children: ReactNode;
}) {
  const { navigate, accounts } = useWorkspace();
  const hasAccount = accounts.some(canTransact);
  const onLedger =
    active === "/transactions" &&
    !new URLSearchParams(location.search).has("transfers");
  const visit = (path: string, label: string) =>
    active === path && (path !== "/transactions" || onLedger)
      ? undefined
      : { label: "Go to " + label, run: () => navigate(path) };
  const accountAction = visit("/accounts", "Accounts");
  const accountTarget = accountAction ? "nav-accounts" : "account";
  const steps: WalkthroughStep[] = [
    {
      id: "account",
      title: hasAccount ? "Review your accounts" : "Add a business account",
      detail: hasAccount
        ? "Use an existing account or add another to track your income and expenses."
        : accountAction
          ? "Start with an account you use for business. You can enter the balance by hand or connect a bank."
          : "Choose Add account to enter a balance by hand. You can connect a bank later.",
      action: accountAction,
      target: accountTarget,
      canContinue: hasAccount && !accountAction,
    },
    {
      id: "transaction",
      title: "Record a transaction",
      detail: !hasAccount
        ? "You need an account like checking or cash to record a transaction. Add one now or continue to Payees."
        : onLedger
          ? "Choose Add transaction and enter a recent purchase. Include a payee to track who you paid."
          : "Record a recent purchase or payment to see how it affects your cash flow.",
      action: hasAccount
        ? visit("/transactions", "Transactions")
        : accountAction,
      target: !hasAccount
        ? accountTarget
        : onLedger
          ? "transaction"
          : "nav-transactions",
      canContinue: !hasAccount,
    },
    {
      id: "payees",
      title: "Manage your payees",
      detail:
        "Choose New payee or open an existing name to group bank descriptions and set a default category.",
      action: visit("/payees", "Payees"),
      target: active === "/payees" ? "payees" : "nav-payees",
      canContinue: active === "/payees",
    },
    {
      id: "reports",
      title: "See where your money goes",
      detail:
        "Pick a date range on Overview to see cash flow and expenses by category. Select a total to see its transactions.",
      action: visit("/", "Overview"),
      target: active === "/" ? "reports" : "nav-overview",
      canContinue: active === "/",
    },
  ];
  return (
    <WalkthroughProvider
      product="Finance"
      steps={steps}
      request={send}
      enabled={ready && !isPreview && active !== "/oauth/authorize"}
    >
      {children}
    </WalkthroughProvider>
  );
}
