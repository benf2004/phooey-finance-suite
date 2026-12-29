-- A member-managed household has no owner to keep the ledger after the
-- final member leaves. Use the same predicate for both exit reviews.
CREATE VIEW budget_last_members AS
 SELECT m.household, m.person
 FROM budget_members m JOIN budget_custody k ON k.household=m.household
 WHERE k.shared=1 AND NOT EXISTS (
   SELECT 1 FROM budget_members other
   WHERE other.household=m.household AND other.person<>m.person
 );

-- Account closure deletes memberships inside its INSERT trigger. Record
-- the dependency for self-service closures as well as administrator reviews.
DROP TRIGGER last_custody_member;
CREATE TRIGGER last_custody_member AFTER DELETE ON budget_members
WHEN EXISTS(SELECT 1 FROM budget_custody WHERE household=OLD.household AND shared=1)
 AND NOT EXISTS(SELECT 1 FROM budget_members WHERE household=OLD.household)
BEGIN
 UPDATE budget_custody SET retiring=OLD.person WHERE household=OLD.household
   AND EXISTS(SELECT 1 FROM suite_closures WHERE customer=OLD.person);
 UPDATE budget_households SET state='deleting' WHERE id=OLD.household AND state='active';
END;
