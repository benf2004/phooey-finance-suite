-- A signed notification queues a Stripe object. Only a verified charge
-- becomes visible in Account. The Invoicer business owns the issued document.
CREATE TABLE billing_payments (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  customer TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  source TEXT NOT NULL UNIQUE,
  reference TEXT UNIQUE,
  paid_at INTEGER,
  amount INTEGER CHECK (amount > 0),
  refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded BETWEEN 0 AND amount),
  method TEXT,
  description TEXT,
  request TEXT,
  invoice_id TEXT UNIQUE,
  number TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_after INTEGER NOT NULL DEFAULT 0,
  CHECK ((invoice_id IS NULL) = (number IS NULL))
);
CREATE INDEX billing_history ON billing_payments(customer,paid_at DESC,id DESC);
CREATE INDEX billing_pending ON billing_payments(retry_after)
  WHERE invoice_id IS NULL AND refunded=0;

-- Only the buyer gets the documents, even if redemption happens immediately.
CREATE TRIGGER queue_gift_payment AFTER UPDATE OF state ON suite_gifts
WHEN NEW.state='paid' AND OLD.state='pending' AND NEW.buyer IS NOT NULL
 AND NEW.payment IS NOT NULL AND NEW.checkout IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM suite_closures WHERE customer=NEW.buyer)
BEGIN
  INSERT INTO billing_payments(customer,source) VALUES(NEW.buyer,NEW.checkout)
    ON CONFLICT(source) DO NOTHING;
END;

-- Closure anonymizes customers in place. Remove account links and any
-- transient billing contact details, leaving the seller's books intact.
CREATE TRIGGER close_billing_history AFTER INSERT ON suite_closures
BEGIN
  DELETE FROM billing_payments WHERE customer=NEW.customer;
END;
