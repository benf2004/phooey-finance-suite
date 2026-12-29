-- A verified new signup may still need two-factor setup, a Budget login
-- invitation, or a retry if product storage was unavailable. This intent
-- does not confer access. Only product_trials starts the clock.
CREATE TABLE signup_trials (
  customer TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  product TEXT NOT NULL CHECK (product IN ('budget','finance','invoicer','mobile')),
  budget_email TEXT,
  created INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Once sent, only the invitation owns the address (including changes or
-- cancellation). Never re-send the first address on a subsequent visit.
CREATE TRIGGER signup_invitation_sent AFTER INSERT ON suite_budget_invites
BEGIN
  UPDATE signup_trials SET budget_email=NULL WHERE customer=NEW.sponsor;
END;

-- Account closure anonymizes the customer in place, so deletion of the
-- customer row cannot be relied upon to clear an unsent address.
CREATE TRIGGER close_signup AFTER INSERT ON suite_closures
BEGIN
  DELETE FROM signup_trials WHERE customer=NEW.customer;
END;
