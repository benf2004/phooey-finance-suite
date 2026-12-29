import type { ReactNode } from "react";
import {
  WalkthroughProvider,
  type WalkthroughStep,
} from "../../../../packages/shared/Walkthrough";
import { walkthrough } from "../api";
import { hasPlan } from "../named";
import { hasSpendingAccount } from "./format";
import { useBudget, type Page } from "./workspace";

// The household frame remounts when access changes. Keep one visit per sign-in
// and let the replacement frame pick up the latest write, even while it saves.
export function createWalkthroughRequest(): typeof walkthrough {
  let latest: ReturnType<typeof walkthrough> | undefined;
  return (input) => {
    if (input.action === "visit" && latest) return latest;
    const previous = latest;
    const request = walkthrough(input);
    latest = request;
    request.catch(() => {
      if (latest === request && previous) latest = previous;
    });
    return request;
  };
}

// IDs stay stable when a member changes households or gets different access.
// Re-evaluate the available actions from the current household on every step.
export function BudgetWalkthrough({
  page,
  needsAccount,
  request,
  children,
}: {
  page: Page;
  needsAccount: boolean;
  request: typeof walkthrough;
  children: ReactNode;
}) {
  const { data, demo, edit, owner, go } = useBudget();
  // Highlight navigation first, then the actual control on the destination.
  const visit = (
    destination: Page,
    label: string,
    target: string,
    nav = destination,
  ) =>
    page === destination
      ? { target }
      : {
          // Accounts and Payees live one level below the sidebar item.
          target: "nav-" + (page === nav ? destination : nav),
          action: { label: "Go to " + label, run: () => go(destination) },
        };
  const createAccount = edit && needsAccount;
  const accountHere = page === "budget" || page === "accounts";
  const createTransaction = edit && !needsAccount;
  const existing = hasPlan(data);
  const trashed = data.plans?.some((p) => p.type === "trash");
  const canBudget = hasSpendingAccount(data, data.settings.currency);
  const limitsAvailable = canBudget && !trashed;
  const createLimit = edit && limitsAvailable && !existing;
  // Accounts includes the full bank form too. Keep edits there intact.
  const bankOpen = page === "connections" || page === "accounts";
  const sync: WalkthroughStep = {
    id: "simplefin",
    title: "Sync with SimpleFIN",
    detail:
      "Open Connections to import bank transactions automatically. SimpleFIN is optional and billed separately.",
    ...(bankOpen
      ? { target: "simplefin" }
      : visit("connections", "Connections", "simplefin")),
    // Offer a direct manual path, but never navigate away from a token or
    // account selection in progress when someone skips the sync step.
    ...(!needsAccount &&
      page === "budget" && {
        skipLabel: "Go to Transactions",
        onSkipStep: () => go("transactions"),
      }),
  };
  const steps: WalkthroughStep[] = [
    {
      id: "account",
      title: createAccount
        ? "Add your first account"
        : "Explore household accounts",
      detail: createAccount
        ? (accountHere ? "Choose Add account" : "Open Accounts") +
          " to enter a balance by hand" +
          (owner ? ", or use SimpleFIN to import from your bank." : ".")
        : needsAccount
          ? "When a household member adds an account, its balance will appear here."
          : "Open Accounts to check the balances your household already tracks.",
      ...(createAccount && page === "budget"
        ? { target: "add-account" }
        : visit(
            "accounts",
            "Accounts",
            createAccount ? "add-account" : "accounts",
            "wealth",
          )),
      alternative:
        owner && createAccount
          ? {
              label: "Use SimpleFIN",
              run: () => {
                if (!bankOpen) go("connections");
              },
              step: "simplefin",
            }
          : undefined,
      canContinue: !createAccount && page === "accounts",
    },
    ...(owner ? [sync] : []),
    {
      id: "transaction",
      resumeFrom: !owner ? "simplefin" : undefined,
      title: createTransaction ? "Record a purchase" : "Find a transaction",
      detail: createTransaction
        ? "Open Transactions and add a purchase that isn’t already in your account."
        : needsAccount
          ? bankOpen && owner
            ? "Once a bank account appears, you can record a purchase. You can explore Payees while you wait."
            : "Transactions need an account. Continue to Payees and come back when the household has one."
          : "Use Filters to narrow the list by account, payee or date.",
      ...(!needsAccount &&
        visit(
          "transactions",
          "Transactions",
          edit ? "add-transaction" : "filters",
        )),
      canContinue: needsAccount || (!edit && page === "transactions"),
    },
    {
      id: "payees",
      title: edit ? "Manage your payees" : "Look up a payee",
      detail: edit
        ? "Open Organize, then Payees. You can group different bank names under one person or business."
        : "Search Payees under Organize to see the people and businesses your household pays.",
      ...visit(
        "payees",
        "Payees",
        edit ? "add-payee" : "search-payees",
        "organize",
      ),
      canContinue: page === "payees",
    },
    {
      id: "limits",
      title: createLimit ? "Set a spending limit" : "Review spending limits",
      detail: trashed
        ? "The household budget is in the trash. Continue to Reports to explore your spending."
        : !canBudget
          ? "Limits need a spending account in the household currency. You can still explore Reports."
          : createLimit
            ? "Open Budget to choose a period and set a spending limit for one category."
            : existing
              ? "Compare what the household planned to spend with what’s left this period."
              : "Once an owner or editor sets a limit, you can see what’s left for each category.",
      ...(limitsAvailable &&
        visit("plan", "Budget", createLimit ? "setup-budget" : "view-limits")),
      canContinue: !limitsAvailable || (!createLimit && page === "plan"),
    },
    {
      id: "reports",
      title: "See where your money goes",
      detail:
        "Open Reports to see spending by category and compare your income with expenses.",
      ...visit("reports", "Reports", "reports"),
      canContinue: page === "reports",
    },
  ];
  return (
    <WalkthroughProvider
      product="Budget"
      steps={steps}
      request={request}
      enabled={!demo}
    >
      {children}
    </WalkthroughProvider>
  );
}
