/* Keep bank text intact. NULL resolves through the original directory, empty
   means the bank name was unrecognized when the transaction arrived. */
ALTER TABLE transactions ADD COLUMN payee_label TEXT;
ALTER TABLE transactions ADD COLUMN payee_manual INTEGER NOT NULL DEFAULT 0;

/* No foreign keys point to rules. Keep IDs, enabled flags and tie ordering. */
CREATE TABLE rules_next (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 100,
 enabled INTEGER NOT NULL DEFAULT 1, pattern TEXT NOT NULL,
 match_field TEXT NOT NULL DEFAULT 'description', account_id TEXT REFERENCES accounts(id),
 min_amount INTEGER, max_amount INTEGER, direction TEXT NOT NULL DEFAULT 'any',
 category_id TEXT REFERENCES categories(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 set_payee TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
 CHECK(category_id IS NOT NULL OR set_payee!='' OR tags!='[]')
);
INSERT INTO rules_next(id,name,priority,enabled,pattern,match_field,account_id,min_amount,max_amount,direction,category_id,created_at)
 SELECT id,name,priority,enabled,pattern,match_field,account_id,min_amount,max_amount,direction,category_id,created_at FROM rules;
DROP TABLE rules;
ALTER TABLE rules_next RENAME TO rules;
