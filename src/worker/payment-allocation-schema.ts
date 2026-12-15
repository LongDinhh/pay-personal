// Existing D1 deployments bootstrap these statements; tested against 0015_payment_allocations.sql.
export const PAYMENT_ALLOCATION_STATE_INIT_SQL = `INSERT OR IGNORE INTO payment_allocation_state (id, before_tx_id)
SELECT 1, COALESCE(MAX(id), 0) FROM transactions`;

export const PAYMENT_ALLOCATION_DDL = [
  `CREATE TABLE IF NOT EXISTS payment_allocation_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  before_tx_id INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_tx_bank_type_reference
ON transactions(bank_code, transaction_type, UPPER(TRIM(COALESCE(reference_code, ''))))`,
  `CREATE TABLE IF NOT EXISTS payment_allocations (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  payment_link_id INTEGER NOT NULL REFERENCES payment_links(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_allocations_link ON payment_allocations(payment_link_id)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_links_matched_tx ON payment_links(matched_tx_id) WHERE matched_tx_id IS NOT NULL`,
  `CREATE TRIGGER IF NOT EXISTS payment_allocation_add AFTER INSERT ON payment_allocations BEGIN
  UPDATE payment_links SET paid_amount = paid_amount + NEW.amount, matched_tx_id = NEW.transaction_id
  WHERE id = NEW.payment_link_id;
END`,
  `CREATE TRIGGER IF NOT EXISTS payment_allocation_adjust AFTER UPDATE OF amount ON payment_allocations BEGIN
  UPDATE payment_links SET paid_amount = MAX(0, paid_amount - OLD.amount + NEW.amount)
  WHERE id = NEW.payment_link_id;
END`,
  `CREATE TRIGGER IF NOT EXISTS payment_allocation_remove AFTER DELETE ON payment_allocations BEGIN
  UPDATE payment_links SET paid_amount = MAX(0, paid_amount - OLD.amount),
    matched_tx_id = CASE WHEN matched_tx_id = OLD.transaction_id THEN
      (SELECT transaction_id FROM payment_allocations WHERE payment_link_id = OLD.payment_link_id
       ORDER BY created_at DESC, transaction_id DESC LIMIT 1)
      ELSE matched_tx_id END
  WHERE id = OLD.payment_link_id;
END`,
  `CREATE TRIGGER IF NOT EXISTS payment_legacy_unlink AFTER DELETE ON transactions BEGIN
  UPDATE payment_links SET matched_tx_id = NULL WHERE matched_tx_id = OLD.id;
END`,
  `CREATE TRIGGER IF NOT EXISTS payment_allocation_totals AFTER UPDATE OF paid_amount ON payment_links
WHEN NEW.paid_amount <> OLD.paid_amount BEGIN
  UPDATE payment_links SET
    status = CASE
      WHEN NEW.status = 'cancelled' THEN 'cancelled'
      WHEN NEW.paid_amount <= 0 THEN
        CASE WHEN NEW.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'expired' ELSE 'pending' END
      WHEN NEW.expected_amount <= 0 OR NEW.paid_amount = NEW.expected_amount THEN 'paid'
      WHEN NEW.paid_amount < NEW.expected_amount THEN 'underpaid'
      ELSE 'overpaid' END,
    paid_at = CASE WHEN NEW.paid_amount > 0 AND NEW.paid_amount >= NEW.expected_amount
      THEN COALESCE(NEW.paid_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE NULL END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE id = NEW.id;
END`,
];

export const paymentAllocationSchema = [
  PAYMENT_ALLOCATION_DDL[0],
  PAYMENT_ALLOCATION_STATE_INIT_SQL,
  ...PAYMENT_ALLOCATION_DDL.slice(1),
];
