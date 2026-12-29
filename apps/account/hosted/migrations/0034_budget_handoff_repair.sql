-- Older handoffs could finish with linked accounts and staged files still
-- pending. Revisit only retained group ledgers, including expired terms.
UPDATE budget_custody SET cleanup=1
WHERE shared=1 AND cleanup=0 AND EXISTS (
 SELECT 1 FROM budget_households h
 WHERE h.id=budget_custody.household AND h.owner=budget_custody.principal
   AND h.state='active'
);
