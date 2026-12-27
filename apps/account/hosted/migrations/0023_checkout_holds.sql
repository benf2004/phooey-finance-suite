-- An unpublished checkout can hold empty storage, but cannot access it.
-- A published Stripe session holds its slot until confirmed expiry or activation.
-- Never clear or recycle an actual workspace owner, including legacy reservations.
CREATE TABLE checkout_holds (
  customer TEXT PRIMARY KEY REFERENCES customers(id),
  workspace TEXT NOT NULL UNIQUE REFERENCES workspaces(id),
  started INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE VIEW available_workspaces AS
 SELECT w.id,w.origin FROM workspaces w JOIN routable_workspaces r ON r.workspace=w.id
 WHERE w.owner IS NULL AND NOT EXISTS(SELECT 1 FROM checkout_holds h WHERE h.workspace=w.id)
 AND NOT EXISTS(SELECT 1 FROM suite_closures c WHERE c.workspace=w.id);

CREATE TRIGGER protect_checkout_hold BEFORE UPDATE OF owner ON workspaces
WHEN NEW.owner IS NOT NULL AND EXISTS(
 SELECT 1 FROM checkout_holds WHERE workspace=NEW.id AND customer<>NEW.owner)
BEGIN SELECT RAISE(ABORT,'Workspace held for checkout'); END;

CREATE TRIGGER consume_checkout_hold AFTER UPDATE OF owner ON workspaces
WHEN NEW.owner IS NOT NULL
BEGIN DELETE FROM checkout_holds WHERE customer=NEW.owner; END;

-- The provider reconciliation and the ownership change commit together.
CREATE TRIGGER activate_checkout_hold AFTER UPDATE OF paid_until ON customers
WHEN NEW.paid_until>unixepoch() AND EXISTS(SELECT 1 FROM checkout_holds WHERE customer=NEW.id)
BEGIN
 UPDATE workspaces SET owner=NEW.id WHERE owner IS NULL
   AND id=(SELECT workspace FROM checkout_holds WHERE customer=NEW.id)
   AND id IN (SELECT workspace FROM routable_workspaces);
 SELECT RAISE(ABORT,'Checkout workspace unavailable')
   WHERE NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.id);
END;

CREATE TRIGGER close_checkout_hold AFTER UPDATE OF stage ON suite_closures
WHEN NEW.stage='complete'
BEGIN DELETE FROM checkout_holds WHERE customer=NEW.customer; END;

-- The original complimentary-account allocator predates staged workspaces.
DROP TRIGGER reserve_free_workspace;
CREATE TRIGGER reserve_free_workspace AFTER INSERT ON free_accounts
BEGIN
  UPDATE workspaces SET owner=NEW.customer
    WHERE id=COALESCE((SELECT workspace FROM checkout_holds WHERE customer=NEW.customer),
      (SELECT id FROM available_workspaces ORDER BY id LIMIT 1))
    AND owner IS NULL AND id IN (SELECT workspace FROM routable_workspaces)
    AND NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.customer);
  SELECT RAISE(ABORT,'No available hosted workspace')
    WHERE NOT EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.customer);
END;
