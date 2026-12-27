-- Additive. Legacy deployments never insert a shard or invoke shard_claim.
-- A cell identifies one prepared, isolated set of tables in a shared D1.
CREATE TABLE storage_shards(
 id TEXT PRIMARY KEY CHECK(length(id)=16 AND id NOT GLOB '*[^0-9a-f]*'),
 product TEXT NOT NULL CHECK(product IN ('budget','finance','invoicer')),
 status TEXT NOT NULL CHECK(status IN ('building','ready','closed')),
 capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 5000),
 UNIQUE(id,product)
);
CREATE TRIGGER bound_shard_creation BEFORE INSERT ON storage_shards
WHEN (SELECT count(*) FROM storage_shards WHERE product=NEW.product)>=20
 OR (SELECT coalesce(sum(capacity),0) FROM storage_shards WHERE product=NEW.product)+NEW.capacity>5000
BEGIN SELECT RAISE(ABORT,'Shard expansion limit'); END;
CREATE TRIGGER fixed_shard_size BEFORE UPDATE OF id,product,capacity ON storage_shards
BEGIN SELECT RAISE(ABORT,'Immutable shard'); END;
CREATE TABLE shard_cells(
 cell TEXT PRIMARY KEY CHECK(length(cell)=16 AND cell NOT GLOB '*[^0-9a-f]*'),
 shard TEXT NOT NULL,product TEXT NOT NULL,
 workspace TEXT REFERENCES workspaces(id),
 resource TEXT UNIQUE, fingerprint TEXT UNIQUE, wrapped_key TEXT,
 CHECK((product='budget' AND wrapped_key IS NULL) OR
   (product<>'budget' AND resource IS NOT NULL AND fingerprint IS NOT NULL AND wrapped_key IS NOT NULL)),
 FOREIGN KEY(shard,product) REFERENCES storage_shards(id,product),
 UNIQUE(workspace,product)
);
CREATE INDEX shard_free ON shard_cells(product,workspace,shard,cell);
CREATE INDEX shard_size ON shard_cells(shard);
CREATE TRIGGER shard_check_size BEFORE INSERT ON shard_cells
WHEN (SELECT count(*) FROM shard_cells WHERE shard=NEW.shard)>=(SELECT capacity FROM storage_shards WHERE id=NEW.shard)
BEGIN SELECT RAISE(ABORT,'Shard full'); END;
CREATE TRIGGER shard_fixed_cell BEFORE UPDATE OF workspace ON shard_cells
WHEN OLD.workspace IS NOT NULL AND EXISTS(SELECT 1 FROM workspaces WHERE id=OLD.workspace AND owner IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Cannot reassign customer storage'); END;
CREATE TRIGGER shard_no_recycle BEFORE DELETE ON shard_cells WHEN OLD.workspace IS NOT NULL
BEGIN SELECT RAISE(ABORT,'Cannot recycle customer storage'); END;
CREATE VIEW shard_free_cells AS
 SELECT c.cell,c.product,c.shard FROM shard_cells c JOIN storage_shards s ON s.id=c.shard
 WHERE s.status='ready' AND c.workspace IS NULL;
CREATE VIEW shard_headroom AS
 SELECT p.product, (SELECT count(*) FROM shard_free_cells f WHERE f.product=p.product) AS available,
 (SELECT count(*) FROM shard_cells c WHERE c.product=p.product AND workspace IS NOT NULL) AS assigned,
 (SELECT coalesce(sum(capacity),0) FROM storage_shards s WHERE s.product=p.product) AS provisioned
 FROM (SELECT 'budget' product UNION ALL SELECT 'finance' UNION ALL SELECT 'invoicer') p;

-- Assign all missing products in one CONTROL statement. No product writes,
-- secret access or customer-visible IDs are needed to hold a place.
CREATE VIEW shard_claim AS SELECT NULL customer,NULL workspace,NULL plan,NULL hold WHERE 0;
CREATE TRIGGER claim_products INSTEAD OF INSERT ON shard_claim BEGIN
 SELECT RAISE(ABORT,'Invalid shard claim') WHERE NEW.plan NOT IN ('budget','finance','bundle')
  OR NEW.hold NOT IN (0,1) OR NOT EXISTS(SELECT 1 FROM customers WHERE id=NEW.customer)
  OR EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
  OR EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=NEW.customer)
  OR EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer)
  OR EXISTS(SELECT 1 FROM workspaces WHERE id=NEW.workspace AND owner IS NOT NEW.customer
     AND NOT EXISTS(SELECT 1 FROM checkout_holds WHERE workspace=NEW.workspace AND customer=NEW.customer))
  OR EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.customer AND id<>NEW.workspace);
 INSERT INTO workspaces(id,origin) SELECT NEW.workspace,'@'||NEW.workspace
  WHERE NOT EXISTS(SELECT 1 FROM workspaces WHERE id=NEW.workspace);
 INSERT INTO checkout_holds(customer,workspace)
  SELECT NEW.customer,NEW.workspace WHERE NEW.hold=1 AND NOT EXISTS(
   SELECT 1 FROM workspaces WHERE id=NEW.workspace AND owner=NEW.customer)
   AND NOT EXISTS(SELECT 1 FROM checkout_holds WHERE customer=NEW.customer AND workspace=NEW.workspace);
 UPDATE shard_cells SET workspace=NEW.workspace WHERE cell IN (
   SELECT min(f.cell) FROM shard_free_cells f
   WHERE (NEW.plan='bundle' OR (f.product='budget')=(NEW.plan='budget'))
    AND NOT EXISTS(SELECT 1 FROM shard_cells a WHERE a.workspace=NEW.workspace AND a.product=f.product)
   GROUP BY f.product
 );
 SELECT RAISE(ABORT,'Plan capacity unavailable') WHERE
  (SELECT count(*) FROM shard_cells WHERE workspace=NEW.workspace AND
   (NEW.plan='bundle' OR (product='budget')=(NEW.plan='budget'))) <>
   CASE NEW.plan WHEN 'budget' THEN 1 WHEN 'finance' THEN 2 ELSE 3 END;
 INSERT INTO budget_households(id,binding,state)
 SELECT NEW.workspace,'BUDGET_DB_'||replace(NEW.workspace,'-','_'),'ready'
 WHERE NEW.plan<>'finance' AND NOT EXISTS(SELECT 1 FROM budget_households WHERE id=NEW.workspace);
 UPDATE workspaces SET owner=NEW.customer WHERE NEW.hold=0 AND id=NEW.workspace AND owner IS NULL;
 INSERT INTO shard_activate(workspace) SELECT NEW.workspace WHERE EXISTS(
  SELECT 1 FROM workspaces WHERE id=NEW.workspace AND owner=NEW.customer);
END;

-- Install the Finance + Invoicer pair only after ownership commits. No
-- business resources or scheduled jobs are needed for a Budget-only trial.
CREATE VIEW shard_activate AS SELECT NULL workspace WHERE 0;
CREATE TRIGGER activate_business INSTEAD OF INSERT ON shard_activate
WHEN EXISTS(SELECT 1 FROM shard_cells WHERE workspace=NEW.workspace AND product='finance')
 AND EXISTS(SELECT 1 FROM product_routes WHERE workspace=NEW.workspace AND generation=0 AND product='finance')
BEGIN
 INSERT INTO product_switch(phase,workspace,origin,generation)
 SELECT 'drain',id,origin,1 FROM workspaces WHERE id=NEW.workspace AND owner IS NOT NULL;
 INSERT INTO product_switch(phase,workspace,origin,generation,finance_mode,invoice_mode,finance_target,invoice_target,ledger,invoices,finance_hash,invoice_hash)
 SELECT 'activate',w.id,w.origin,1,'shared','shared','phooey-group-finance-shards','phooey-group-invoicer-shards',
 f.resource,i.resource,f.fingerprint,i.fingerprint
 FROM workspaces w JOIN shard_cells f ON f.workspace=w.id AND f.product='finance'
 JOIN shard_cells i ON i.workspace=w.id AND i.product='invoicer'
 WHERE w.id=NEW.workspace AND w.owner IS NOT NULL;
END;
CREATE TRIGGER activate_shard_owner AFTER UPDATE OF owner ON workspaces
WHEN NEW.owner IS NOT NULL AND EXISTS(SELECT 1 FROM shard_cells WHERE workspace=NEW.id)
BEGIN INSERT INTO shard_activate(workspace) VALUES(NEW.id); END;
-- Only empty, unpublished-to-product namespaces may return to the pool.
CREATE TRIGGER release_shard_hold AFTER DELETE ON checkout_holds
WHEN EXISTS(SELECT 1 FROM workspaces WHERE id=OLD.workspace AND owner IS NULL)
 AND EXISTS(SELECT 1 FROM shard_cells WHERE workspace=OLD.workspace)
BEGIN
 SELECT RAISE(ABORT,'Unsafe hold release') WHERE EXISTS(
   SELECT 1 FROM budget_households WHERE id=OLD.workspace AND (owner IS NOT NULL OR state<>'ready'));
 DELETE FROM budget_households WHERE id=OLD.workspace AND owner IS NULL AND state='ready';
 UPDATE shard_cells SET workspace=NULL WHERE workspace=OLD.workspace;
 DELETE FROM product_routes WHERE workspace=OLD.workspace AND generation=0;
 DELETE FROM workspaces WHERE id=OLD.workspace AND owner IS NULL;
END;
CREATE UNIQUE INDEX one_shard_build ON storage_shards(product) WHERE status='building';
CREATE TABLE shard_alerts (
 product TEXT NOT NULL,kind TEXT NOT NULL,level TEXT NOT NULL,sent INTEGER NOT NULL,
 PRIMARY KEY(product,kind)
);
CREATE TABLE shard_probes(shard TEXT PRIMARY KEY REFERENCES storage_shards(id),checked INTEGER NOT NULL);
CREATE TRIGGER immutable_shard_binding BEFORE UPDATE OF cell,shard,product,resource,fingerprint,wrapped_key ON shard_cells
BEGIN SELECT RAISE(ABORT,'Immutable shard binding'); END;
CREATE TRIGGER immutable_shard_owner BEFORE UPDATE OF owner ON workspaces
WHEN OLD.owner IS NOT NULL AND OLD.owner IS NOT NEW.owner AND EXISTS(
 SELECT 1 FROM shard_cells WHERE workspace=OLD.id)
BEGIN SELECT RAISE(ABORT,'Cannot transfer a shard workspace'); END;

CREATE TABLE shard_notifications(
 id TEXT PRIMARY KEY, product TEXT NOT NULL, kind TEXT NOT NULL, level TEXT NOT NULL
);
CREATE TRIGGER shard_alert_transition AFTER INSERT ON shard_notifications BEGIN
 INSERT INTO shard_alerts VALUES(NEW.product,NEW.kind,NEW.level,unixepoch())
 ON CONFLICT(product,kind) DO UPDATE SET level=excluded.level,sent=excluded.sent;
END;
