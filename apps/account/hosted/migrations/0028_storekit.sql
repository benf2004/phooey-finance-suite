-- A self-service trial has one immutable deadline. Admin grants and Stripe
-- trials retain their own terms, including during an early paid conversion.
CREATE TABLE product_trials (
  customer TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK(plan IN ('budget','finance','bundle')),
  started INTEGER NOT NULL,
  deadline INTEGER NOT NULL CHECK(deadline>started)
);
CREATE TABLE apple_customers (
  customer TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  pending_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE apple_terms (
  original TEXT PRIMARY KEY,
  environment TEXT NOT NULL CHECK(environment IN ('Sandbox','Production')),
  customer TEXT NOT NULL REFERENCES apple_customers(customer) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK(plan IN ('budget','bundle')),
  expires INTEGER NOT NULL,
  renew INTEGER NOT NULL,
  signed_at INTEGER NOT NULL,
  checked INTEGER NOT NULL
);
CREATE INDEX apple_owner ON apple_terms(customer,expires);
CREATE INDEX apple_recheck ON apple_terms(checked);
DROP VIEW hosted_accounts;
CREATE VIEW hosted_accounts AS
  SELECT c.*, EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) AS is_admin,
    f.plan AS free_plan, COALESCE(f.plan='bundle',0) AS complimentary,
    t.plan AS trial_plan, COALESCE(t.deadline,0) AS trial_until,
    a.plan AS apple_plan, COALESCE(a.expires,0) AS apple_until, a.renew AS apple_renew,
    MAX(finance_trial_until, CASE WHEN t.plan IN ('bundle','finance') THEN t.deadline ELSE 0 END,
         CASE WHEN a.plan='bundle' THEN a.expires ELSE 0 END,
         CASE WHEN f.plan='finance' THEN 253402300799
         WHEN c.plan IN ('finance','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS finance_until,
    MAX(budget_trial_until, CASE WHEN t.plan IN ('bundle','budget') THEN t.deadline ELSE 0 END,
         COALESCE(a.expires,0),
         CASE WHEN f.plan='budget' THEN 253402300799
         WHEN c.plan IN ('budget','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END) AS budget_until
  FROM customers c LEFT JOIN free_accounts f ON f.customer=c.id
  LEFT JOIN product_trials t ON t.customer=c.id
  LEFT JOIN apple_terms a ON a.original=(SELECT x.original FROM apple_terms x
    WHERE x.customer=c.id ORDER BY x.expires DESC,x.signed_at DESC LIMIT 1);

-- A verified personal sign-in can close only its own identity/household.
-- Keep the pair suspended so the sponsor cannot inherit the personal ledger.
ALTER TABLE suite_closures ADD COLUMN personal_only INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER separate_budget_no_legacy_closure;
CREATE TRIGGER separate_budget_no_legacy_closure BEFORE INSERT ON suite_closures
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=NEW.customer OR personal=NEW.customer)
 AND NOT (NEW.personal_only=1 AND NEW.workspace IS NULL AND NEW.admin_actor IS NULL
 AND EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer AND state='active')
 AND (NEW.household IS NULL OR EXISTS(SELECT 1 FROM budget_households WHERE id=NEW.household AND owner=NEW.customer)))
BEGIN SELECT RAISE(ABORT,'Separate sign-in closure requires a separate review'); END;
CREATE TRIGGER close_product_access AFTER INSERT ON suite_closures
BEGIN
 DELETE FROM product_trials WHERE customer=NEW.customer;
 DELETE FROM apple_terms WHERE customer=NEW.customer;
 DELETE FROM apple_customers WHERE customer=NEW.customer;
 UPDATE suite_budget_logins SET state='suspended' WHERE personal=NEW.customer AND NEW.personal_only=1;
END;
