-- Reuse suite closure for private workspaces. Never initiate provider billing
-- from admin deletion. Keep the assignment guards installed by 0017.
CREATE INDEX budget_invites_by_household ON budget_invites(household,expires);
CREATE INDEX free_accounts_by_grantor ON free_accounts(granted_by);
CREATE INDEX gifts_by_recipient ON suite_gifts(recipient);
CREATE INDEX retired_subjects_by_owner ON retired_budget_login_subjects(personal);

-- Installations with StoreKit install admin-storekit.sql first. If missed,
-- fail closed until the provider view is configured. Other installations
-- have no Apple tables and need no extra provider migration.
CREATE VIEW IF NOT EXISTS admin_provider_access AS
 SELECT id,NULL AS trial_plan,0 AS trial_until,NULL AS apple_plan,0 AS apple_until,
   EXISTS(SELECT 1 FROM sqlite_schema WHERE name='apple_customers') AS protected
 FROM customers;

DROP TRIGGER guard_admin_account_deletion;
DROP VIEW admin_deletion_eligibility;
CREATE VIEW admin_deletion_eligibility AS
 SELECT c.id,w.id AS workspace,h.id AS household,
   p.trial_plan,p.trial_until,p.apple_plan,p.apple_until,
   json_array(c.budget_trial_until,c.finance_trial_until,p.trial_plan,p.trial_until,
     (SELECT plan FROM free_accounts WHERE customer=c.id)) AS access_terms,
   (SELECT json_group_array(household) FROM
     (SELECT household FROM budget_members WHERE person=c.id ORDER BY household)) AS memberships,
   CASE
   WHEN EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=c.id) THEN 'closing'
   WHEN EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) THEN 'administrator'
   WHEN EXISTS(SELECT 1 FROM suite_budget_logins l WHERE l.sponsor=c.id OR l.personal=c.id)
     OR EXISTS(SELECT 1 FROM suite_budget_invites i WHERE i.sponsor=c.id)
     OR EXISTS(SELECT 1 FROM suite_budget_email_changes ch WHERE ch.personal=c.id)
     OR EXISTS(SELECT 1 FROM retired_budget_login_subjects r WHERE r.personal=c.id) THEN 'separate'
   WHEN p.protected THEN 'apple'
   WHEN c.stripe_customer IS NOT NULL OR c.subscription IS NOT NULL
     OR c.checkout_id IS NOT NULL OR c.checkout_attempt IS NOT NULL
     OR c.paid_until<>0 OR c.trial_ends_at<>0 OR c.gift_until<>0
     OR EXISTS(SELECT 1 FROM checkout_holds WHERE customer=c.id)
     OR EXISTS(SELECT 1 FROM suite_gifts g WHERE g.buyer=c.id OR g.recipient=c.id)
     OR EXISTS(SELECT 1 FROM admin_plan_changes WHERE customer=c.id AND status<>'applied') THEN 'billing'
   WHEN EXISTS(SELECT 1 FROM free_accounts f WHERE f.granted_by=c.id) THEN 'granted'
   WHEN w.id IS NOT NULL AND (w.id NOT GLOB '[a-z]*' OR length(w.id)>24
     OR w.id GLOB '*[^a-z0-9-]*' OR w.id='budget'
     OR NOT EXISTS(SELECT 1 FROM routable_workspaces WHERE workspace=w.id)) THEN 'workspace'
   WHEN (h.id IS NOT NULL AND (h.id IS NOT w.id OR h.state<>'active'
          OR h.binding<>'BUDGET_DB_'||replace(h.id,'-','_')))
     OR EXISTS(SELECT 1 FROM budget_households b WHERE b.id=w.id AND b.owner IS NOT c.id
          AND (b.owner IS NOT NULL OR b.state NOT IN ('ready','retired'))) THEN 'budget'
   WHEN EXISTS(SELECT 1 FROM budget_members WHERE household=w.id AND person<>c.id)
     OR EXISTS(SELECT 1 FROM budget_invites WHERE household=w.id AND expires>unixepoch())
     OR EXISTS(SELECT 1 FROM budget_grants WHERE household=w.id AND person<>c.id) THEN 'shared'
   ELSE NULL END AS blocker
 FROM customers c JOIN admin_provider_access p ON p.id=c.id
 LEFT JOIN workspaces w ON w.owner=c.id
 LEFT JOIN budget_households h ON h.owner=c.id;

CREATE TRIGGER guard_admin_account_deletion BEFORE INSERT ON suite_closures
WHEN NEW.admin_actor IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'Administrative deletion requires a different administrator')
 WHERE NEW.admin_actor=NEW.customer
 OR NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.admin_actor);
 SELECT RAISE(ABORT,'Administrative deletion requires the reviewed assignment')
 WHERE NOT EXISTS(SELECT 1 FROM admin_deletion_eligibility e
   WHERE e.id=NEW.customer AND e.blocker IS NULL AND NEW.workspace IS e.workspace
   AND NEW.household IS e.household
   AND NEW.stage=CASE WHEN e.workspace IS NULL THEN 'identity' ELSE 'workspace' END);
END;

-- A previously opened invite or consent screen must not recreate access
-- while the Budget worker retires the household.
CREATE TRIGGER deny_closing_household_member BEFORE INSERT ON budget_members
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE household=NEW.household AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_closing_household_invite BEFORE INSERT ON budget_invites
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE household=NEW.household AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_closing_household_grant BEFORE INSERT ON budget_grants
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE household=NEW.household AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
