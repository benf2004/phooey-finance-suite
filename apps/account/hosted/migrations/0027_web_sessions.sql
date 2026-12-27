-- The shared Account sign-in is the parent of each host-only web session.
-- Never infer a parent from a matching expiry. Two browsers can sign in at
-- the same time. Separate Budget identities retain their own scoped links.
CREATE TABLE suite_web_session_origins (
  digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
  portal_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
  CHECK(digest<>portal_digest)
);
CREATE INDEX suite_web_origin ON suite_web_session_origins(portal_digest);

CREATE TRIGGER validate_web_session_origin BEFORE INSERT ON suite_web_session_origins
WHEN NOT EXISTS(
  SELECT 1 FROM sessions child JOIN sessions parent ON child.customer=parent.customer
  WHERE child.digest=NEW.digest AND parent.digest=NEW.portal_digest
    AND child.expires=parent.expires AND parent.expires>unixepoch()
    AND child.audience<>parent.audience
    AND instr(child.audience,'#')=0 AND instr(parent.audience,'#')=0
    AND NOT EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=child.customer)
    AND NOT EXISTS(SELECT 1 FROM suite_web_session_origins WHERE digest=parent.digest)
)
BEGIN SELECT RAISE(ABORT,'Invalid browser session origin'); END;

CREATE TRIGGER expire_web_session_children BEFORE DELETE ON sessions
BEGIN
  DELETE FROM sessions WHERE digest IN (
    SELECT digest FROM suite_web_session_origins WHERE portal_digest=OLD.digest
  );
END;
