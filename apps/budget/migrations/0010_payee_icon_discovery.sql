UPDATE merchant_scan SET cursor='', version=version+1
WHERE cursor IS NOT '' AND EXISTS (
  SELECT 1 FROM budget_records
  WHERE collection='payees'
    AND ledger=(SELECT active_ledger FROM budget_generation WHERE singleton=1)
    AND body->>'logo' IS NOT NULL
);
