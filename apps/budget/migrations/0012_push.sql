-- Device preferences stay in the private household, apart from email consent.
CREATE TABLE budget_push (
 device TEXT PRIMARY KEY, person TEXT NOT NULL, route TEXT NOT NULL UNIQUE,
 topics TEXT NOT NULL, quiet_start INTEGER, quiet_end INTEGER,
 version TEXT NOT NULL
);
CREATE TABLE budget_push_events (
 device TEXT NOT NULL REFERENCES budget_push(device) ON DELETE CASCADE,
 event TEXT NOT NULL, topic TEXT NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()),
 lease TEXT, retry INTEGER NOT NULL DEFAULT 0, sent INTEGER,
 PRIMARY KEY(device,event)
);
CREATE INDEX budget_push_pending ON budget_push_events(device,topic,retry) WHERE sent IS NULL;
