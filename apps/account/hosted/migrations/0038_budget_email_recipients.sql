-- Shared by Budget and the Account service. Invitations may go to addresses
-- without accounts. Do not expire these links or forget an opt-out on deletion.
CREATE TABLE budget_email_recipients (
  recipient TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  generation TEXT,
  unsubscribed_at INTEGER
);
