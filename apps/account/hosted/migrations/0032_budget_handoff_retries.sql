-- Give pending handoffs a durable order even if the Worker stops mid-batch.
ALTER TABLE budget_custody ADD COLUMN cleanup_attempted INTEGER NOT NULL DEFAULT 0;
CREATE INDEX pending_budget_handoffs ON budget_custody(cleanup_attempted,household)
 WHERE shared=1 AND cleanup=1;
