CREATE TABLE merchant_scan(singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursor TEXT, version INTEGER NOT NULL);
CREATE TABLE merchant_dirty(entry TEXT PRIMARY KEY, token TEXT NOT NULL);
CREATE TRIGGER merchant_insert AFTER INSERT ON transactions WHEN EXISTS(SELECT 1 FROM merchant_scan)
BEGIN
  INSERT INTO merchant_dirty VALUES(new.id,hex(randomblob(16))) ON CONFLICT(entry) DO UPDATE SET token=excluded.token;
END;
CREATE TRIGGER merchant_edit AFTER UPDATE OF merchant,description,pending,type,deleted ON transactions
WHEN EXISTS(SELECT 1 FROM merchant_scan)
BEGIN
  INSERT INTO merchant_dirty VALUES(new.id,hex(randomblob(16))) ON CONFLICT(entry) DO UPDATE SET token=excluded.token;
END;
CREATE TRIGGER merchant_delete AFTER DELETE ON transactions BEGIN
  DELETE FROM merchant_dirty WHERE entry=old.id;
END;
CREATE TRIGGER merchant_payee AFTER UPDATE ON settings WHEN new.key='finance-payees' BEGIN
  UPDATE merchant_scan SET version=version+1,cursor='' WHERE singleton=1;
END;
CREATE TRIGGER merchant_saved AFTER INSERT ON settings WHEN new.key='finance-payees' BEGIN
  UPDATE merchant_scan SET version=version+1,cursor='' WHERE singleton=1;
END;
