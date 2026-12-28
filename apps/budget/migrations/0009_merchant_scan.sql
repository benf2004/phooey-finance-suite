CREATE TABLE merchant_scan(singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursor TEXT, version INTEGER NOT NULL);
CREATE TABLE merchant_dirty(entry TEXT PRIMARY KEY, token TEXT NOT NULL);
CREATE TRIGGER merchant_insert AFTER INSERT ON budget_records
WHEN new.collection IN ('transactions','payees') AND new.ledger=(SELECT active_ledger FROM budget_generation) AND EXISTS(SELECT 1 FROM merchant_scan)
BEGIN
  INSERT INTO merchant_dirty SELECT new.record_id,hex(randomblob(16)) WHERE new.collection='transactions' ON CONFLICT(entry) DO UPDATE SET token=excluded.token;
  UPDATE merchant_scan SET version=version+1,cursor='' WHERE new.collection='payees';
END;
CREATE TRIGGER merchant_edit AFTER UPDATE OF body ON budget_records
WHEN new.collection IN ('transactions','payees') AND new.ledger=(SELECT active_ledger FROM budget_generation) AND EXISTS(SELECT 1 FROM merchant_scan)
BEGIN
  INSERT INTO merchant_dirty SELECT new.record_id,hex(randomblob(16)) WHERE new.collection='transactions' ON CONFLICT(entry) DO UPDATE SET token=excluded.token;
  UPDATE merchant_scan SET version=version+1,cursor='' WHERE new.collection='payees';
END;
CREATE TRIGGER merchant_delete AFTER DELETE ON budget_records
WHEN old.collection='transactions' AND old.ledger=(SELECT active_ledger FROM budget_generation)
BEGIN
  DELETE FROM merchant_dirty WHERE entry=old.record_id;
END;
CREATE TRIGGER merchant_generation AFTER UPDATE OF generation,active_ledger ON budget_generation BEGIN
  DELETE FROM merchant_dirty;
  UPDATE merchant_scan SET version=version+1,cursor='';
END;
