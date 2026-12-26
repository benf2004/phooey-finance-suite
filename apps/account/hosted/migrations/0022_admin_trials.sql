-- Keep manual access independent of Stripe reconciliation and stacked gifts.
ALTER TABLE customers ADD COLUMN budget_trial_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN finance_trial_until INTEGER NOT NULL DEFAULT 0;

CREATE TABLE admin_trial_grants (
  id INTEGER PRIMARY KEY,
  customer TEXT NOT NULL REFERENCES customers(id),
  granted_by TEXT NOT NULL REFERENCES customers(id),
  workspace TEXT NOT NULL REFERENCES workspaces(id),
  plan TEXT NOT NULL CHECK(plan IN ('budget','finance','bundle')),
  granted_at INTEGER NOT NULL DEFAULT (unixepoch()),
  days INTEGER NOT NULL CHECK(typeof(days)='integer' AND days BETWEEN 1 AND 3650)
);

-- Bind the grant to the exact slot that passed the readiness probe. Fail the
-- entire batch (including any pending signup) if ownership or eligibility changed.
CREATE TRIGGER apply_admin_trial BEFORE INSERT ON admin_trial_grants
BEGIN
  SELECT RAISE(ABORT,'Trial account unavailable')
  WHERE NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.granted_by)
     OR NOT EXISTS(SELECT 1 FROM hosted_accounts WHERE id=NEW.customer AND NOT is_admin AND NOT complimentary)
     OR EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
     OR EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer)
     OR EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=NEW.customer);

  UPDATE workspaces SET owner=NEW.customer WHERE id=NEW.workspace AND owner IS NULL
    AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.customer);
  SELECT RAISE(ABORT,'Trial workspace unavailable')
  WHERE NOT EXISTS(SELECT 1 FROM workspaces w JOIN routable_workspaces r ON r.workspace=w.id
                   WHERE w.id=NEW.workspace AND w.owner=NEW.customer)
     OR (NEW.plan<>'finance' AND NOT EXISTS(
       SELECT 1 FROM budget_households h JOIN budget_entitlements e ON e.household=h.id
       WHERE h.id=NEW.workspace AND h.binding='BUDGET_DB_'||replace(h.id,'-','_')
       AND ((h.state='ready' AND h.owner IS NULL) OR (h.state='active' AND h.owner=e.storage_owner))));

  UPDATE customers SET
    budget_trial_until=CASE WHEN NEW.plan='finance' THEN budget_trial_until
      ELSE MAX(budget_trial_until,NEW.granted_at+NEW.days*86400) END,
    finance_trial_until=CASE WHEN NEW.plan='budget' THEN finance_trial_until
      ELSE MAX(finance_trial_until,NEW.granted_at+NEW.days*86400) END
  WHERE id=NEW.customer;
END;

CREATE TRIGGER revoke_admin_trials AFTER INSERT ON suite_closures
BEGIN
  UPDATE customers SET budget_trial_until=0,finance_trial_until=0 WHERE id=NEW.customer;
END;

DROP VIEW hosted_accounts;
CREATE VIEW hosted_accounts AS
  SELECT c.*, EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) AS is_admin,
    EXISTS(SELECT 1 FROM free_accounts f WHERE f.customer=c.id) AS complimentary,
    MAX(finance_trial_until, CASE WHEN plan IN ('finance','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS finance_until,
    MAX(budget_trial_until, CASE WHEN plan IN ('budget','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS budget_until
  FROM customers c;
