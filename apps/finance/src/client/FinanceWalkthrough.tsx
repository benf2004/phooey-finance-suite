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
  const onConnections = active === "/connections";
  const manualPath = hasAccount && active === "/accounts";
  const steps: WalkthroughStep[] = [
    {
      id: "account",
      title: hasAccount ? "Review your accounts" : "Add a business account",
      detail: hasAccount
        ? "Open Accounts to review your balances, or use SimpleFIN to check bank syncing."
        : accountAction
          ? "Choose Accounts to enter a balance yourself, or use SimpleFIN to import bank activity."
          : "Choose Add account to enter a balance by hand. You can connect a bank later.",
      action: accountAction,
      alternative: {
        label: "Use SimpleFIN",
        step: "simplefin",
        run: () => navigate("/connections"),
      },
      target: accountTarget,
      canContinue: hasAccount && !accountAction,
    },
    {
      id: "simplefin",
      title: "Sync with SimpleFIN (optional)",
      detail: onConnections
        ? "Use Bank connection to set up SimpleFIN or check your current sync."
        : "Open Connections to import transactions from your bank. You can skip this if you prefer manual entries.",
      action: visit("/connections", "Connections"),
      target: onConnections
        ? "simplefin"
        : active === "/accounts"
          ? "connect-bank"
          : "nav-connections",
      skipLabel: manualPath ? "Go to Transactions" : undefined,
      onSkipStep: manualPath ? () => navigate("/transactions") : undefined,
    },
    {
      id: "transaction",
      title: "Record a transaction",
      detail: !hasAccount
        ? onConnections
          ? "If your import is running, wait here for your accounts to appear. You can also add a manual account or continue to Payees."
          : "You need an account like checking or cash to record a transaction. Add one now or continue to Payees."
        : onLedger
          ? "Choose Add transaction for a purchase or payment that isn’t already in your ledger."
          : "Open Transactions to review any bank imports and add a missing purchase or payment.",
      action: hasAccount
        ? visit("/transactions", "Transactions")
        : accountAction,
      target: !hasAccount
        ? onConnections
          ? "sync-queue"
          : accountTarget
        : onLedger
          ? "transaction"
          : "nav-transactions",
      canContinue: !hasAccount,
    },
    {
      id: "payees",
      title: "Manage your payees",
      detail:
        "Open Payees to group bank descriptions under a familiar name and set a default category.",
      action: visit("/payees", "Payees"),
      target: active === "/payees" ? "payees" : "nav-payees",
      canContinue: active === "/payees",
    },
    {
      id: "reports",
      title: "See where your money goes",
      detail: "Open Overview to see your cash flow and expenses by category.",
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
