/* Sort before initial setup so only a genuinely fresh installation starts
   automatically. Wrangler applies missing filenames on upgrades, where the
   existing sessions table distinguishes even an empty, previously used app. */
CREATE TABLE web_walkthroughs (
  person TEXT NOT NULL, product TEXT NOT NULL, status TEXT NOT NULL,
  step TEXT, revision INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(person,product)
);
INSERT INTO web_walkthroughs(person,product,status)
 SELECT 'admin','invoicer','new'
 WHERE NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sessions');
