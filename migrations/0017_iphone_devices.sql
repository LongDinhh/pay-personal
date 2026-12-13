-- Device secrets are never stored in clear; changing/removing a bank account
-- invalidates the binding. Phone observations never participate in the ledger.
CREATE TABLE IF NOT EXISTS iphone_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE CHECK(length(key_hash)=64),
  bank_account_id INTEGER REFERENCES bank_accounts(id) ON DELETE SET NULL,
  bank_code TEXT NOT NULL,
  account_number TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS iphone_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES iphone_devices(id),
  event_hash TEXT NOT NULL CHECK(length(event_hash)=64),
  payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64),
  receipt_hash TEXT UNIQUE,
  duplicate_of INTEGER REFERENCES iphone_observations(id),
  amount INTEGER NOT NULL CHECK(amount>0),
  reference_tail TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL,
  UNIQUE(device_id,event_hash)
);

CREATE INDEX IF NOT EXISTS idx_iphone_review ON iphone_observations(duplicate_of,id);
