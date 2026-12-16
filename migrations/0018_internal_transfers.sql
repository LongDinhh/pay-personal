-- Additive only. The Worker installs the guards after the legacy
-- transactions.exclude_from_report bootstrap has run.
CREATE TABLE IF NOT EXISTS internal_transfer_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  window_minutes INTEGER NOT NULL DEFAULT 5 CHECK(window_minutes BETWEEN 1 AND 60),
  auto_match INTEGER NOT NULL DEFAULT 0 CHECK(auto_match IN (0,1)),
  auto_since TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS internal_transfer_members (
  account_id INTEGER PRIMARY KEY REFERENCES bank_accounts(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES internal_transfer_groups(id) ON DELETE CASCADE,
  identity TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS it_members_group ON internal_transfer_members(group_id);
CREATE TABLE IF NOT EXISTS internal_transfer_attested (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  identity TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS internal_transfer_pairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL REFERENCES internal_transfer_groups(id) ON DELETE RESTRICT,
  debit_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  credit_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','matched','rejected')),
  evidence TEXT NOT NULL CHECK(evidence IN ('counterparty_account','shared_reference','insufficient')),
  reason TEXT NOT NULL,
  prior_debit INTEGER CHECK(prior_debit IN (0,1)),
  prior_credit INTEGER CHECK(prior_credit IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(debit_id <> credit_id),
  CHECK(status <> 'matched' OR (prior_debit IS NOT NULL AND prior_credit IS NOT NULL)),
  UNIQUE(debit_id,credit_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS it_active_debit ON internal_transfer_pairs(debit_id) WHERE status='matched';
CREATE UNIQUE INDEX IF NOT EXISTS it_active_credit ON internal_transfer_pairs(credit_id) WHERE status='matched';
CREATE INDEX IF NOT EXISTS it_pair_credit ON internal_transfer_pairs(credit_id);
CREATE INDEX IF NOT EXISTS it_pair_status ON internal_transfer_pairs(status,id DESC);
CREATE TABLE IF NOT EXISTS internal_transfer_revision (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL
);
INSERT OR IGNORE INTO internal_transfer_revision VALUES(1,0);
