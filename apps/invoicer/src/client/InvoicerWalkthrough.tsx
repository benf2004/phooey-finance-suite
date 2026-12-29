import type { ReactNode } from "react";
import {
  WalkthroughProvider,
  type WalkthroughRequest,
  type WalkthroughState,
  type WalkthroughStep,
} from "@shared/Walkthrough";
import { api, body } from "./api";

const send = (input: WalkthroughRequest) =>
  api<WalkthroughState>("/auth/walkthrough", {
    method: "POST",
    body: body(input),
  });

export function InvoicerWalkthrough({
  path,
  ready,
  navigate,
  children,
}: {
  path: string;
  ready: boolean;
  navigate: (path: string) => void;
  children: ReactNode;
}) {
  const inEditor = path === "/new" || path.startsWith("/invoices/");
  const go = (to: string, label: string) =>
    path === to ? undefined : { label, run: () => navigate(to) };
  const invoices = go("/", "Go to Invoices");
  const steps: WalkthroughStep[] = [
    {
      id: "business",
      title: "Set up your business",
      detail:
        "Enter your name and address, then choose Save settings to reuse them on new invoices.",
      action: go("/settings", "Go to Business settings"),
      target: path === "/settings" ? "business" : "nav-settings",
    },
    {
      id: "customer",
      title: "Add a customer",
      detail:
        "Choose Add customer to save a name, email and billing address for future invoices.",
      action: go("/customers", "Go to Customers"),
      target: path === "/customers" ? "customer" : "nav-customers",
    },
    {
      id: "draft",
      title: "Create a draft invoice",
      detail:
        "Fill in Bill To and add a line item. Choose Save draft to keep the invoice editable without issuing it.",
      action: go("/new", "Start a new draft"),
      target: path === "/new" ? "draft" : "new-invoice",
    },
    {
      id: "preview",
      title: "Preview the PDF",
      detail: inEditor
        ? "Choose Preview PDF to check the details and layout. You can still edit your draft."
        : "Open a draft or choose New invoice, then use Preview PDF to see what your customer would receive.",
      action: inEditor ? undefined : invoices,
      target: inEditor
        ? "preview"
        : path === "/"
          ? "new-invoice"
          : "nav-invoices",
    },
    {
      id: "payments",
      title: "Track payments",
      detail:
        "Choose Paid to see settled invoices or Overdue to find payments past their due date. Your draft stays editable.",
      action: invoices,
      target: invoices ? "nav-invoices" : "payments",
      canContinue: !invoices,
    },
  ];
  return (
    <WalkthroughProvider
      product="Invoicer"
      enabled={ready}
      steps={steps}
      request={send}
    >
      {children}
    </WalkthroughProvider>
  );
}
