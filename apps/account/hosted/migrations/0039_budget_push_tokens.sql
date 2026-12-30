-- A native login owns one Apple token across its households. Revoking that
-- login also revokes delivery, independently of the short-lived access cookie.
CREATE TABLE budget_push_tokens (
 device TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE CHECK(device LIKE 'budget-ios:%'),
 environment TEXT NOT NULL CHECK(environment IN ('development','production')),
 -- A rejected token is erased. A later APNs rotation can restore delivery.
 token TEXT, zone TEXT NOT NULL, version TEXT NOT NULL,
 UNIQUE(environment,token)
);
