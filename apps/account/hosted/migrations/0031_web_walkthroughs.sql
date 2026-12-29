-- Per login, outside the ledger and household. A missing marker means manual
-- access only. Never infer first use from the absence of financial records.
CREATE TABLE web_walkthroughs (
  person TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product TEXT NOT NULL, status TEXT NOT NULL, step TEXT,
  revision INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(person,product)
);
-- Eligibility does not grant access. Each web app checks its own permissions
-- before it can claim its marker, even when one plan includes several apps.
CREATE TRIGGER new_user_walkthroughs AFTER INSERT ON customers
BEGIN
  INSERT INTO web_walkthroughs(person,product,status) VALUES
    (NEW.id,'finance','new'),(NEW.id,'invoicer','new'),(NEW.id,'budget','new');
END;
-- A pre-existing login (e.g. a Budget guest) may be assigned its first
-- Finance workspace later. Slots retain their owner even after retirement.
CREATE TRIGGER first_workspace_walkthroughs AFTER UPDATE OF owner ON workspaces
 WHEN OLD.owner IS NULL AND NEW.owner IS NOT NULL
BEGIN
  INSERT INTO web_walkthroughs(person,product,status) VALUES
    (NEW.owner,'finance','new'),(NEW.owner,'invoicer','new')
    ON CONFLICT(person,product) DO NOTHING;
END;
-- Preserve established Budget membership even when an additional household
-- invites the same person later. New invitees may already use Finance.
INSERT INTO web_walkthroughs(person,product,status)
 SELECT id,'budget','manual' FROM customers
 WHERE id IN (SELECT person FROM budget_members
              UNION SELECT owner FROM budget_households
              UNION SELECT principal FROM budget_entitlements WHERE paid_until>0 OR complimentary OR is_admin
              UNION SELECT person FROM budget_access_log);
CREATE TRIGGER first_household_walkthrough AFTER UPDATE OF owner ON budget_households
 WHEN OLD.owner IS NULL AND NEW.state='active' AND EXISTS (SELECT 1 FROM customers WHERE id=NEW.owner)
BEGIN
  INSERT INTO web_walkthroughs(person,product,status)
    VALUES(NEW.owner,'budget','new') ON CONFLICT(person,product) DO NOTHING;
END;
CREATE TRIGGER new_member_walkthrough AFTER INSERT ON budget_members
 WHEN EXISTS (SELECT 1 FROM customers WHERE id=NEW.person)
BEGIN
  INSERT INTO web_walkthroughs(person,product,status)
    VALUES(NEW.person,'budget','new') ON CONFLICT(person,product) DO NOTHING;
END;
CREATE TRIGGER close_walkthroughs AFTER INSERT ON suite_closures
BEGIN
  DELETE FROM web_walkthroughs WHERE person=NEW.customer;
END;
