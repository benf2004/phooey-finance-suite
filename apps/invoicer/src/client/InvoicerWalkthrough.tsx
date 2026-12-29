import { useRef, useState, type ReactNode } from "react";
import {
  WalkthroughProvider,
  type WalkthroughRequest,
  type WalkthroughState,
  type WalkthroughStep,
} from "@shared/Walkthrough";
import { api, body } from "./api";
import type { InvoiceDocument } from "../shared/model";

const send = (input: WalkthroughRequest) =>
  api<WalkthroughState>("/auth/walkthrough", {
    method: "POST",
    body: body(input),
  });

// These hints are local to a new draft. Keep the current field in the
// spotlight through the last keystroke, even after its value becomes valid.
export function useDraftWalkthrough(
  doc: InvoiceDocument,
  hasCustomers: boolean,
  active: boolean,
) {
  type Field = "billTo" | "description" | "rate";
  const [editing, setEditing] = useState<Field | null>(null);
  const [reviewedRate, setReviewedRate] = useState(false);
  const item = doc.items[0];
  const initialDescription = useRef(item.description);
  function nextField() {
    if (!doc.billTo.name.trim()) return hasCustomers ? "picker" : "billTo";
    if (!item.description.trim()) return "description";
    if (!item.rate.trim()) return "rate";
    // New invoices start with sample text and a zero rate. Keep a deliberate
    // zero valid, e.g. when a customer receives a complimentary service.
    if (!reviewedRate && item.rate === "0")
      return item.description === initialDescription.current
        ? "description"
        : "rate";
    return "save";
  }
  const target = editing ?? nextField();
  const field = (key: Field, title: string, detail: string, action: string) =>
    active
      ? {
          onFocus: () => setEditing(key),
          onBlur: () => {
            if (key === "rate") setReviewedRate(true);
            setEditing(null);
          },
          "data-walkthrough": target === key ? "draft" : undefined,
          "data-walkthrough-title": title,
          "data-walkthrough-detail": detail,
          "data-walkthrough-action": action,
        }
      : undefined;
  return {
    picker: active && target === "picker",
    billTo: field(
      "billTo",
      "Who is this invoice for?",
      "Type a name in Bill To. You can add the address on the next line, then move to the first item.",
      "Enter recipient",
    ),
    description: field(
      "description",
      "Describe the work",
      "Replace the sample text with your product or service. Check the quantity, then enter your rate.",
      "Edit description",
    ),
    rate: field(
      "rate",
      "Set a price",
      "Enter the price per unit. The amount updates with the quantity. For a free item, leave zero and choose Save draft.",
      "Enter rate",
    ),
    save: active && target === "save",
  };
}
export type DraftWalkthrough = ReturnType<typeof useDraftWalkthrough>;

export function InvoicerWalkthrough({
  path,
  compact,
  ready,
  navigate,
  children,
}: {
  path: string;
  compact: boolean;
  ready: boolean;
  navigate: (path: string) => void;
  children: ReactNode;
}) {
  const inEditor = path === "/new" || path.startsWith("/invoices/");
  const go = (to: string, label: string) =>
    path === to ? undefined : { label, run: () => navigate(to) };
  const invoices = go("/", "Go to Invoices");
  const viaInvoices = path !== "/new" && path !== "/" && !compact;
  const steps: WalkthroughStep[] = [
    {
      id: "business",
      title: "Set up your business",
      detail: compact
        ? "Open More, then Business settings. The details you save here appear on new invoices."
        : "Open Business settings to choose the name and address on new invoices.",
      action: go("/settings", "Go to Business settings"),
      target: path === "/settings" ? "business" : "nav-settings",
    },
    {
      id: "customer",
      title: "Add a customer",
      detail:
        path === "/customers"
          ? "Choose Add customer. You’ll be able to reuse their details on any invoice."
          : "Open Customers to save a contact for your first invoice.",
      action: go("/customers", "Go to Customers"),
      target: path === "/customers" ? "customer" : "nav-customers",
    },
    {
      id: "draft",
      title: "Create a draft invoice",
      detail: viaInvoices
        ? "Open Invoices to find New invoice, or start a draft here."
        : "Start a new invoice to add a customer and a line item. You’ll save it as a draft.",
      action: go("/new", "Start a new draft"),
      target:
        path === "/new"
          ? "draft"
          : viaInvoices
            ? "nav-invoices"
            : "new-invoice",
    },
    {
      id: "preview",
      title: "Preview the PDF",
      detail: inEditor
        ? "Choose Preview PDF to check the layout, customer and total. Previewing won’t send the invoice."
        : "Open a draft or choose New invoice to preview what your customer would receive.",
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
      detail: invoices
        ? "Return to Invoices to find out which customers still owe you money."
        : "Choose Overdue to find invoices past their due date. Drafts stay off this list.",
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
