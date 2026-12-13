-- Named cashier pilot. No legacy credentials or historical transactions are imported.
CREATE TABLE IF NOT EXISTS staff_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1 CHECK (must_change IN (0,1)),
  created_at TEXT NOT NULL,
  disabled_at TEXT
);
CREATE TABLE IF NOT EXISTS staff_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_sessions_owner ON staff_sessions(user_id,expires_at);
CREATE TABLE IF NOT EXISTS staff_account_grants (
  user_id INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  bank_code TEXT NOT NULL,
  account_number TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (user_id,account_id)
);
-- Snapshot only on new, accepted bank ingress. Re-check against current ledger and grant on read.
CREATE TABLE IF NOT EXISTS staff_credit_proofs (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL UNIQUE REFERENCES inbound_events(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  bank_code TEXT NOT NULL,
  account_number TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  booked_at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_credit_scope ON staff_credit_proofs(account_id,transaction_id DESC);
