/* Self-hosted progress follows the login. The hosted service uses CONTROL. */
CREATE TABLE web_walkthroughs (
  person TEXT NOT NULL, product TEXT NOT NULL, status TEXT NOT NULL,
  step TEXT, revision INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(person,product)
);
INSERT INTO web_walkthroughs(person,product,status)
 SELECT 'owner','budget','new' WHERE NOT EXISTS (SELECT 1 FROM budget_identity);
CREATE TRIGGER new_local_walkthrough AFTER INSERT ON budget_members
 WHEN NEW.credential IS NOT NULL
 BEGIN
   INSERT OR IGNORE INTO web_walkthroughs(person,product,status) VALUES(NEW.person,'budget','new');
 END;
CREATE TRIGGER forget_local_walkthrough AFTER DELETE ON budget_members
 WHEN OLD.credential IS NOT NULL
 BEGIN
   DELETE FROM web_walkthroughs WHERE person=OLD.person AND product='budget';
 END;
