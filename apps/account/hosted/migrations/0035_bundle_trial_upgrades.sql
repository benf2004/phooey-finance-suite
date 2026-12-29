-- Only self-service trials have a product_trials row. Reuse the same live
-- eligibility test at cutover, before provisioning, and at the final write.
CREATE VIEW eligible_bundle_trials AS
 SELECT t.customer,w.id AS workspace,t.plan,t.started,t.deadline,
   a.security_version,a.billing_revision,
   (a.checkout_id IS NOT NULL OR a.checkout_attempt IS NOT NULL
     OR EXISTS(SELECT 1 FROM apple_customers WHERE customer=a.id AND pending_until>unixepoch())
     OR EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=a.id AND state<>'active')
     OR NOT EXISTS(SELECT 1 FROM routable_workspaces WHERE workspace=w.id)) AS busy
 FROM product_trials t
 JOIN hosted_accounts a ON a.id=t.customer
 JOIN workspaces w ON w.owner=a.id
 WHERE t.plan IN ('finance','budget') AND t.started<=unixepoch() AND t.deadline>unixepoch()
   AND a.subscription IS NULL AND a.paid_until=0 AND a.trial_ends_at=0
   AND a.budget_trial_until=0 AND a.finance_trial_until=0 AND a.apple_plan IS NULL
   AND a.gift_until=0 AND NOT a.is_admin AND a.free_plan IS NULL AND NOT a.pending_free
   AND NOT EXISTS(SELECT 1 FROM suite_closures WHERE customer=a.id)
   AND NOT EXISTS(SELECT 1 FROM budget_custody WHERE household=w.id);

-- Snapshot only the trials present at this release. Never grant new access
-- from a stale queue entry or overwrite a later change of owner or term.
CREATE TABLE bundle_trial_upgrades (
 customer TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
 workspace TEXT NOT NULL,
 plan TEXT NOT NULL,
 started INTEGER NOT NULL,
 deadline INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','upgraded','skipped','expired')),
 attempts INTEGER NOT NULL DEFAULT 0,
 retry_after INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX bundle_trial_due ON bundle_trial_upgrades(attempts,deadline)
 WHERE status='pending';
INSERT INTO bundle_trial_upgrades(customer,workspace,plan,started,deadline)
 SELECT customer,workspace,plan,started,deadline FROM eligible_bundle_trials;

-- Record completion atomically, including a user's own expansion while
-- their trial is waiting in the queue.
CREATE TRIGGER record_bundle_expansion AFTER UPDATE OF plan ON product_trials
WHEN NEW.plan='bundle' AND OLD.plan<>'bundle'
BEGIN
 UPDATE bundle_trial_upgrades SET status='upgraded'
 WHERE customer=NEW.customer AND started=NEW.started AND deadline=NEW.deadline
   AND status='pending';
END;
