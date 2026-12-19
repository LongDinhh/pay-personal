// Keep in sync with migrations/0019_credit_card_activity.sql.
export const CREDIT_CARD_DDL = [
  `CREATE TABLE IF NOT EXISTS personal_credit_cards (
  id TEXT PRIMARY KEY NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_feeds (
  card_id TEXT PRIMARY KEY REFERENCES personal_credit_cards(id) ON DELETE RESTRICT,
  bank_code TEXT NOT NULL, app_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1))
)`,
  `CREATE TABLE IF NOT EXISTS credit_card_activity (
  id INTEGER PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES personal_credit_cards(id) ON DELETE RESTRICT,
  notice_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('purchase','refund','repayment')),
  original_minor INTEGER NOT NULL CHECK (original_minor > 0),
  currency TEXT NOT NULL,
  amount_vnd INTEGER CHECK (amount_vnd > 0),
  available_vnd INTEGER CHECK (available_vnd >= 0),
  occurred_at TEXT NOT NULL,
  merchant TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','dismissed')),
  booked_date TEXT,
  booked_amount_vnd INTEGER CHECK (booked_amount_vnd > 0),
  cash_tx_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  prior_visibility INTEGER CHECK (prior_visibility IN (0,1)),
  CHECK ((cash_tx_id IS NULL AND prior_visibility IS NULL) OR
    (cash_tx_id IS NOT NULL AND prior_visibility IS NOT NULL AND kind='repayment' AND status='confirmed')),
  CHECK (status <> 'confirmed' OR (booked_date IS NOT NULL AND booked_amount_vnd IS NOT NULL AND
    (kind <> 'repayment' OR cash_tx_id IS NOT NULL)))
)`,
  `CREATE INDEX IF NOT EXISTS idx_card_activity_month ON credit_card_activity(status,booked_date)`,
  `CREATE INDEX IF NOT EXISTS idx_card_activity_observed ON credit_card_activity(card_id,occurred_at DESC,id DESC)`,
  `CREATE TABLE IF NOT EXISTS credit_card_review (
  id INTEGER PRIMARY KEY,
  notice_key TEXT NOT NULL UNIQUE, last4 TEXT NOT NULL, reason TEXT NOT NULL, received_at TEXT NOT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0 CHECK(dismissed IN (0,1))
)`,
  `CREATE TRIGGER IF NOT EXISTS card_activity_hide_repayment
AFTER UPDATE OF cash_tx_id ON credit_card_activity
WHEN NEW.cash_tx_id IS NOT NULL AND OLD.cash_tx_id IS NULL
BEGIN
  UPDATE transactions SET exclude_from_report=1 WHERE id=NEW.cash_tx_id;
END`,
  `CREATE TRIGGER IF NOT EXISTS card_activity_restore_repayment
AFTER UPDATE OF cash_tx_id ON credit_card_activity
WHEN NEW.cash_tx_id IS NULL AND OLD.cash_tx_id IS NOT NULL
BEGIN
  UPDATE transactions SET exclude_from_report=OLD.prior_visibility WHERE id=OLD.cash_tx_id;
END`,
  `CREATE TRIGGER IF NOT EXISTS card_activity_protect_cash
BEFORE UPDATE OF amount,transaction_type,transaction_date,exclude_from_report ON transactions
WHEN EXISTS (SELECT 1 FROM credit_card_activity WHERE cash_tx_id=OLD.id)
  AND (NEW.amount IS NOT OLD.amount OR NEW.transaction_type IS NOT OLD.transaction_type OR
       NEW.transaction_date IS NOT OLD.transaction_date OR NEW.exclude_from_report IS NOT 1)
BEGIN SELECT RAISE(ABORT,'Linked credit card repayment: unlink first'); END`,
  `CREATE TRIGGER IF NOT EXISTS card_activity_guard_transfer_insert
BEFORE INSERT ON internal_transfer_pairs
WHEN NEW.status='matched' AND EXISTS (
  SELECT 1 FROM credit_card_activity WHERE cash_tx_id IN (NEW.debit_id, NEW.credit_id)
)
BEGIN SELECT RAISE(ABORT,'Credit card repayment is already linked'); END`,
  `CREATE TRIGGER IF NOT EXISTS card_activity_guard_transfer_update
BEFORE UPDATE ON internal_transfer_pairs
WHEN NEW.status='matched' AND EXISTS (
  SELECT 1 FROM credit_card_activity WHERE cash_tx_id IN (NEW.debit_id, NEW.credit_id)
)
BEGIN SELECT RAISE(ABORT,'Credit card repayment is already linked'); END`,
];
