import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowUpRight, Download, RefreshCw } from "lucide-react";
import { money, type Invoice } from "../shared/model";
import { receiptPdf } from "./api";
import { Modal } from "./components";
import { downloadBytes } from "./local-files";

const PdfViewer = lazy(() => import("./pdf-viewer"));

export function ReceiptPreview({
  invoice,
  onClose,
  openInvoice,
}: {
  invoice: Invoice;
  onClose: () => void;
  openInvoice?: () => void;
}) {
  const [bytes, setBytes] = useState<Uint8Array>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const { document: doc, totals } = invoice;

  // Recheck the payment on each open and download exactly what was previewed.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBytes(undefined);
    setError("");
    receiptPdf(invoice.id, signal)
      .then((data) => {
        if (!signal.aborted) setBytes(data);
      })
      .catch((err) => {
        if (!signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [invoice.id, retry]);

  const loading = (
    <div className="loading-state" role="status">
      Preparing receipt…
    </div>
  );
  return (
    <Modal
      className="receipt-preview"
      title={`Receipt for ${invoice.number}`}
      onClose={onClose}
    >
      <div className="receipt-pages">
        {error ? (
          <div className="inline-error" role="alert">
            {error}
            <button className="button" onClick={() => setRetry((n) => n + 1)}>
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        ) : bytes ? (
          <>
            <div className="receipt-details">
              <span>{doc.billTo.name}</span>
              <strong>
                {money(totals.amountPaid, doc.currency, doc.locale)} paid
              </strong>
            </div>
            <Suspense fallback={loading}>
              <PdfViewer data={bytes} kind="Receipt" />
            </Suspense>
          </>
        ) : (
          loading
        )}
      </div>
      <div className="modal-actions">
        {openInvoice ? (
          <button className="text-button" onClick={openInvoice}>
            Open invoice <ArrowUpRight size={15} />
          </button>
        ) : (
          <button className="text-button" onClick={onClose}>
            Back to invoice
          </button>
        )}
        <button
          className="button primary"
          disabled={!bytes}
          onClick={() =>
            bytes && downloadBytes(bytes, `receipt-${invoice.number}.pdf`)
          }
        >
          <Download size={16} /> Download receipt
        </button>
      </div>
    </Modal>
  );
}
