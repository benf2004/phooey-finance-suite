-- Only for installations with 0028_storekit.sql, before migration 0029.
-- Any Apple association can receive a later purchase or renewal. Keep those
-- accounts out of admin deletion, including during an in-flight purchase.
CREATE VIEW admin_provider_access AS
 SELECT a.id, a.trial_plan,a.trial_until,a.apple_plan,a.apple_until,
   EXISTS(SELECT 1 FROM apple_customers ac WHERE ac.customer=a.id) AS protected
 FROM hosted_accounts a;
