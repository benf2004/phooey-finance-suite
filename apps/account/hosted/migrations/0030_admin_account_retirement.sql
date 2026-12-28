-- Keep the old directory view for rolling upgrades and grant eligibility.
-- New administrative closures must enter billing, even for an empty profile.
ALTER TABLE suite_closures ADD COLUMN admin_review INTEGER NOT NULL DEFAULT 0;
CREATE TABLE closure_billing_history(
 customer TEXT PRIMARY KEY REFERENCES customers(id),
 stripe_customer TEXT, subscription TEXT, checkout TEXT,
 apple_terms TEXT NOT NULL, apple_pending_until INTEGER, gift_until INTEGER NOT NULL
);
-- Completed and issued gifts stay redeemable under their original payment
-- and digest. This queue retains the receipt for unissued paid gifts.
CREATE TABLE closure_gift_receipts(
 gift TEXT PRIMARY KEY REFERENCES suite_gifts(id),
 customer TEXT NOT NULL REFERENCES customers(id)
);

-- A shared ledger belongs to its remaining members as a group. A reserved
-- non-login owner avoids granting a viewer owner privileges or transferring
-- anyone's private Finance workspace. No member needs a spare personal slot.
CREATE TABLE budget_custody(
 household TEXT PRIMARY KEY REFERENCES budget_households(id),
 source TEXT NOT NULL REFERENCES customers(id),
 principal TEXT NOT NULL UNIQUE,
 until_time INTEGER NOT NULL,
 shared INTEGER NOT NULL CHECK(shared IN (0,1)),
 cleanup INTEGER NOT NULL DEFAULT 0,
 retiring TEXT REFERENCES customers(id)
);
DROP VIEW budget_entitlements;
CREATE VIEW budget_entitlements AS
 SELECT w.id household,w.owner sponsor,COALESCE(l.personal,w.owner) storage_owner,
   CASE WHEN l.sponsor IS NULL THEN w.owner WHEN l.state='active' THEN l.personal END principal,
   c.budget_until paid_until,c.complimentary,c.is_admin
 FROM workspaces w JOIN hosted_accounts c ON c.id=w.owner
 LEFT JOIN suite_budget_logins l ON l.sponsor=w.owner
 WHERE NOT EXISTS(SELECT 1 FROM budget_custody k WHERE k.household=w.id)
 UNION ALL
 SELECT k.household,k.source,k.principal,k.principal,k.until_time,0,0
 FROM budget_custody k JOIN budget_households h ON h.id=k.household
 WHERE h.owner=k.principal AND h.state='active';

-- Retire a member-managed ledger only after the last member leaves. The
-- existing Budget worker verifies its storage marker before erasure.
CREATE TRIGGER last_custody_member AFTER DELETE ON budget_members
WHEN EXISTS(SELECT 1 FROM budget_custody k WHERE k.household=OLD.household AND shared=1)
 AND NOT EXISTS(SELECT 1 FROM budget_members WHERE household=OLD.household)
BEGIN
 UPDATE budget_custody SET retiring=OLD.person WHERE household=OLD.household
   AND EXISTS(SELECT 1 FROM suite_closures WHERE customer=OLD.person AND admin_review=1);
 UPDATE budget_households SET state='deleting' WHERE id=OLD.household AND state='active';
END;
CREATE TRIGGER retire_custody AFTER UPDATE OF state ON budget_households
WHEN NEW.state='retired'
BEGIN DELETE FROM budget_custody WHERE household=NEW.id; END;
CREATE TRIGGER closed_custody_roster BEFORE INSERT ON budget_members
WHEN EXISTS(SELECT 1 FROM budget_custody WHERE household=NEW.household AND shared=1)
BEGIN SELECT RAISE(ABORT,'Household membership closed'); END;
CREATE TRIGGER closed_custody_invite BEFORE INSERT ON budget_invites
WHEN EXISTS(SELECT 1 FROM budget_custody WHERE household=NEW.household AND shared=1)
BEGIN SELECT RAISE(ABORT,'Household membership closed'); END;

-- These fields are re-read by the INSERT itself. No provider tokens or
-- invite secrets need to be copied into a challenge.
CREATE VIEW admin_deletion_review AS
 SELECT c.id,c.email,c.security_version,c.billing_revision,w.id workspace,
 h.id household,h.state home_state,h.binding,
 (w.id IS NULL OR (w.id IN (SELECT workspace FROM routable_workspaces)
    AND w.id GLOB '[a-z]*' AND w.id NOT GLOB '*[^a-z0-9-]*' AND w.id<>'budget' AND length(w.id)<=24))
 AND (h.id IS NULL OR ((h.state='active' OR (h.state='deleting' AND NOT EXISTS(SELECT 1 FROM budget_members WHERE household=h.id)))
    AND h.binding='BUDGET_DB_'||replace(h.id,'-','_')
    AND EXISTS(SELECT 1 FROM workspaces WHERE id=h.id AND owner=COALESCE(l.sponsor,c.id)))) AS ready,
 (SELECT count(*) FROM budget_members WHERE household=h.id AND person<>c.id) members,
 (SELECT count(*) FROM budget_members WHERE person=c.id AND household IS NOT h.id) guests,
 (SELECT count(*) FROM budget_invites WHERE household=h.id) invites,
 (SELECT count(*) FROM budget_members m JOIN budget_custody k ON k.household=m.household
   WHERE m.person=c.id AND k.shared=1 AND NOT EXISTS(
    SELECT 1 FROM budget_members WHERE household=m.household AND person<>m.person)) last_groups,
 (SELECT count(*) FROM suite_gifts WHERE buyer=c.id OR recipient=c.id) gifts,
 (SELECT count(*) FROM suite_gifts WHERE buyer=c.id AND digest IS NULL AND state IN ('paid','pending')) unissued,
 (SELECT count(*) FROM free_accounts WHERE granted_by=c.id AND customer<>c.id) granted,
 c.stripe_customer,c.subscription,c.checkout_id,c.trial_ends_at,c.paid_until,c.gift_until,
 a.pending_until,EXISTS(SELECT 1 FROM apple_terms WHERE customer=c.id AND renew=1) renewing,
 l.personal,l.sponsor,l.state pair_state,
 e.blocker,e.memberships,
 json_array(e.access_terms,c.stripe_customer,c.subscription,c.checkout_id,c.checkout_attempt,
  c.checkout_plan,c.trial_ends_at,c.paid_until,c.cancel_at,c.gift_until,c.gift_from,c.plan,c.pending_free,
  (SELECT workspace FROM checkout_holds WHERE customer=c.id),
  (SELECT json_group_array(json_array(id,status)) FROM admin_plan_changes WHERE customer=c.id AND status<>'applied'),
  a.pending_until,(SELECT json_group_array(json_array(original,expires,renew,signed_at)) FROM apple_terms WHERE customer=c.id),
  (SELECT json_group_array(json_array(id,state,checkout,digest IS NULL,buyer,recipient)) FROM suite_gifts WHERE buyer=c.id OR recipient=c.id),
  (SELECT json_group_array(customer) FROM free_accounts WHERE granted_by=c.id),
  l.personal,l.sponsor,l.state,(SELECT expires FROM suite_budget_invites WHERE sponsor=c.id),
  (SELECT expires FROM suite_budget_email_changes WHERE personal=c.id),
  (SELECT json_group_array(json_array(product,state,generation)) FROM product_routes WHERE workspace=w.id),
  (SELECT json_array(owner,state,binding) FROM budget_households WHERE id=w.id),
  h.binding,h.state,(SELECT json_group_array(json_array(person,role)) FROM budget_members WHERE household=h.id),
  (SELECT json_group_array(json_array(recipient,role,expires)) FROM budget_invites WHERE household=h.id),
  (SELECT json_group_array(json_array(id,person)) FROM budget_grants WHERE household=h.id OR person=c.id),
  (SELECT json_group_array(json_array(m.household,k.source,k.shared,(SELECT count(*) FROM budget_members WHERE household=m.household)))
   FROM budget_members m JOIN budget_custody k ON k.household=m.household WHERE m.person=c.id)
 ) terms
 FROM customers c JOIN admin_deletion_eligibility e ON e.id=c.id
 LEFT JOIN workspaces w ON w.owner=c.id LEFT JOIN budget_households h ON h.owner=c.id
 LEFT JOIN apple_customers a ON a.customer=c.id
 LEFT JOIN suite_budget_logins l ON l.sponsor=c.id OR l.personal=c.id;

DROP TRIGGER separate_budget_no_legacy_closure;
CREATE TRIGGER separate_budget_no_legacy_closure BEFORE INSERT ON suite_closures
WHEN NEW.admin_actor IS NULL AND EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=NEW.customer OR personal=NEW.customer)
 AND NOT (NEW.personal_only=1 AND NEW.workspace IS NULL
 AND EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer AND state='active')
 AND (NEW.household IS NULL OR EXISTS(SELECT 1 FROM budget_households WHERE id=NEW.household AND owner=NEW.customer)))
BEGIN SELECT RAISE(ABORT,'Separate sign-in closure requires a separate review'); END;

DROP TRIGGER guard_admin_account_deletion;
CREATE TRIGGER guard_admin_account_deletion BEFORE INSERT ON suite_closures
WHEN NEW.admin_actor IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'Administrative deletion requires a different administrator')
 WHERE NEW.admin_actor=NEW.customer OR EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.customer)
 OR NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.admin_actor);
 SELECT RAISE(ABORT,'Administrative deletion requires the reviewed assignment')
 WHERE NEW.admin_review<>1 OR NEW.stage<>'billing' OR NOT EXISTS(
  SELECT 1 FROM admin_deletion_review r WHERE r.id=NEW.customer
   AND NEW.workspace IS r.workspace AND NEW.personal_only=(r.personal IS r.id)
   AND NEW.household IS CASE WHEN r.members=0 THEN r.household END
   AND r.ready=1
 );
-- Capture terms before the existing AFTER triggers revoke all access.
 INSERT INTO closure_billing_history
 SELECT id,stripe_customer,subscription,checkout_id,
   (SELECT json_group_array(json_object('original',original,'environment',environment,'expires',expires,'renew',renew))
    FROM apple_terms WHERE customer=NEW.customer),
   (SELECT pending_until FROM apple_customers WHERE customer=NEW.customer),gift_until
 FROM customers WHERE id=NEW.customer;
 INSERT INTO closure_gift_receipts SELECT id,buyer FROM suite_gifts
  WHERE buyer=NEW.customer AND state IN ('paid','pending') AND digest IS NULL;

-- Preserve separately authenticated Budget owners when their sponsor closes.
-- A suspended login must never be reactivated by a closure.
 INSERT INTO budget_custody(household,source,principal,until_time,shared)
 SELECT h.id,NEW.customer,h.owner,CASE WHEN l.state='active' THEN
   CASE WHEN e.complimentary OR e.is_admin THEN 253402300799 ELSE e.paid_until END ELSE 0 END,0
 FROM suite_budget_logins l JOIN budget_households h ON h.owner=l.personal AND h.id=NEW.workspace
 JOIN budget_entitlements e ON e.household=h.id
 WHERE l.sponsor=NEW.customer AND h.state='active'
   AND NOT EXISTS(SELECT 1 FROM budget_custody WHERE household=h.id);

-- Transfer only shared Budget storage. The original workspace remains
-- permanently bound to its old business owner for quarantine.
 INSERT INTO budget_custody(household,source,principal,until_time,shared,cleanup)
 SELECT h.id,NEW.customer,'custody:'||h.id,
   CASE WHEN e.principal IS NOT h.owner THEN 0
        WHEN e.complimentary OR e.is_admin THEN 253402300799 ELSE e.paid_until END,1,1
 FROM budget_households h JOIN budget_entitlements e ON e.household=h.id
 WHERE h.owner=NEW.customer AND h.state='active' AND NEW.household IS NULL
 ON CONFLICT(household) DO UPDATE SET principal=excluded.principal,shared=1,source=excluded.source,cleanup=1;
 DELETE FROM budget_invites WHERE household IN
   (SELECT household FROM budget_custody WHERE shared=1 AND source=NEW.customer);
 UPDATE budget_households SET owner='custody:'||id,next_sync=0 WHERE owner=NEW.customer AND id IN
   (SELECT household FROM budget_custody WHERE shared=1 AND source=NEW.customer);
 SELECT RAISE(ABORT,'Budget handoff incomplete') WHERE NEW.household IS NULL
   AND EXISTS(SELECT 1 FROM budget_households WHERE owner=NEW.customer);
 DELETE FROM suite_budget_invites WHERE sponsor=NEW.customer;
 DELETE FROM suite_budget_email_changes WHERE personal=NEW.customer;
END;

CREATE TRIGGER no_closed_trial BEFORE INSERT ON product_trials
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER no_closed_apple BEFORE INSERT ON apple_customers
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER no_closed_stripe BEFORE UPDATE OF stripe_customer,checkout_id,subscription ON customers
WHEN ((NEW.stripe_customer IS NOT NULL AND NEW.stripe_customer IS NOT OLD.stripe_customer)
 OR (NEW.checkout_id IS NOT NULL AND NEW.checkout_id IS NOT OLD.checkout_id)
 OR (NEW.subscription IS NOT NULL AND NEW.subscription IS NOT OLD.subscription))
 AND EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.id)
BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;

CREATE TRIGGER protect_admin_self_closure BEFORE INSERT ON suite_closures
WHEN NEW.admin_actor IS NULL AND EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Administrator accounts cannot be deleted'); END;

-- Two principals of a redeemed gift may close concurrently. Clearing a
-- reference is always safe, attaching it to a closing principal never is.
DROP TRIGGER deny_admin_closed_gift_update;
CREATE TRIGGER deny_admin_closed_gift_update BEFORE UPDATE OF buyer,recipient ON suite_gifts
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE
 (NEW.buyer IS NOT OLD.buyer AND customer=NEW.buyer) OR
 (NEW.recipient IS NOT OLD.recipient AND customer=NEW.recipient))
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
