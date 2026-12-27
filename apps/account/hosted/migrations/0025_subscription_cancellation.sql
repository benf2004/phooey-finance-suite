-- Stripe reconciliation owns the scheduled cutoff. Access still uses
-- paid_until, trial_ends_at and the independent product grants.
ALTER TABLE customers ADD COLUMN cancel_at INTEGER NOT NULL DEFAULT 0;

-- Cancellation retains the plan and subscription ID for billing history.
ALTER TABLE admin_plan_changes ADD COLUMN cancellation TEXT
  CHECK(cancellation IS NULL OR (kind='subscription' AND next_plan=previous_plan
    AND cancellation IN ('immediate','period_end')));
ALTER TABLE admin_plan_changes ADD COLUMN cancellation_at INTEGER;
