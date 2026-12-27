-- Track shared web sign-ins as well as scoped personal sign-ins. The gateway
-- checks the configured Budget and Account origins when minting the session.
-- Existing shared sessions have no reliable parent, so don't infer one from
-- a matching expiry (two browsers can sign in during the same second).
DROP TRIGGER validate_budget_session_origin;
CREATE TRIGGER validate_budget_session_origin BEFORE INSERT ON suite_budget_session_origins
WHEN NOT EXISTS(
 SELECT 1 FROM sessions child JOIN sessions parent ON child.customer=parent.customer
 LEFT JOIN suite_budget_logins l ON l.personal=child.customer
 WHERE child.digest=NEW.digest AND parent.digest=NEW.portal_digest
 AND child.expires=parent.expires AND parent.expires>unixepoch()
 AND (
   (l.personal IS NOT NULL AND l.state='active'
    AND child.audience=l.budget_audience AND parent.audience=l.portal_audience)
   OR (l.personal IS NULL AND child.audience<>parent.audience
    AND instr(child.audience,'#')=0 AND instr(parent.audience,'#')=0
    AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=child.customer))
 ))
BEGIN SELECT RAISE(ABORT,'Invalid Budget session origin'); END;
