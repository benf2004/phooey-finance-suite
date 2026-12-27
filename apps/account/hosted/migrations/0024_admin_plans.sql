-- Existing complimentary accounts keep their full suite. Only the bundle
-- sets the legacy all-products flag. Product-specific lifetime access uses
-- the last representable UTC second in the same term fields as other grants,
-- so older workspace, MCP, mobile and household readers stay product-scoped.
ALTER TABLE free_accounts ADD COLUMN plan TEXT NOT NULL DEFAULT 'bundle'
  CHECK(plan IN ('budget','finance','bundle'));

DROP VIEW hosted_accounts;
CREATE VIEW hosted_accounts AS
  SELECT c.*, EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) AS is_admin,
    f.plan AS free_plan, COALESCE(f.plan='bundle',0) AS complimentary,
    MAX(finance_trial_until, CASE WHEN f.plan='finance' THEN 253402300799
         WHEN c.plan IN ('finance','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS finance_until,
    MAX(budget_trial_until, CASE WHEN f.plan='budget' THEN 253402300799
         WHEN c.plan IN ('budget','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS budget_until
  FROM customers c LEFT JOIN free_accounts f ON f.customer=c.id;

CREATE TABLE admin_plan_changes (
  id TEXT PRIMARY KEY,
  customer TEXT NOT NULL REFERENCES customers(id),
  actor TEXT NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL CHECK(kind IN ('subscription','trial','free')),
  previous_plan TEXT NOT NULL CHECK(previous_plan IN ('finance','budget','bundle')),
  next_plan TEXT NOT NULL CHECK(next_plan IN ('finance','budget','bundle','none')),
  budget_end INTEGER NOT NULL,
  finance_end INTEGER NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  status TEXT NOT NULL CHECK(status IN ('pending','applied','unverified')),
  CHECK(kind<>'subscription' OR next_plan<>'none')
);
CREATE INDEX admin_plan_history ON admin_plan_changes(customer,created);

-- The guarded audit insert and local edits commit together. Stripe terms
-- remain entirely under the billing reconciler's control.
CREATE TRIGGER apply_admin_plan AFTER INSERT ON admin_plan_changes
BEGIN
  UPDATE customers SET billing_revision=billing_revision+1,
    budget_trial_until=NEW.budget_end, finance_trial_until=NEW.finance_end
    WHERE id=NEW.customer;
  UPDATE free_accounts SET plan=NEW.next_plan
    WHERE customer=NEW.customer AND NEW.kind='free' AND NEW.next_plan<>'none';
  DELETE FROM free_accounts
    WHERE customer=NEW.customer AND NEW.kind='free' AND NEW.next_plan='none';
END;
