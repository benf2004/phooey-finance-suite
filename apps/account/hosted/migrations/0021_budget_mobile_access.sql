-- The device registration is a Budget-scoped session with a non-cookie
-- identifier. All existing session revocations also remove its access cookie.
CREATE TABLE budget_mobile_access (
  device TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE
    CHECK(device LIKE 'budget-ios:%'),
  digest TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL
);
