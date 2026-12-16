// Keep the additive statements in sync with migration 0018.
export const INTERNAL_TRANSFER_DDL = [
  `CREATE TABLE IF NOT EXISTS internal_transfer_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  window_minutes INTEGER NOT NULL DEFAULT 5 CHECK(window_minutes BETWEEN 1 AND 60),
  auto_match INTEGER NOT NULL DEFAULT 0 CHECK(auto_match IN (0,1)),
  auto_since TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS internal_transfer_members (
  account_id INTEGER PRIMARY KEY REFERENCES bank_accounts(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES internal_transfer_groups(id) ON DELETE CASCADE,
  identity TEXT NOT NULL UNIQUE
)`,
  `CREATE INDEX IF NOT EXISTS it_members_group ON internal_transfer_members(group_id)`,
  `CREATE TABLE IF NOT EXISTS internal_transfer_attested (
  transaction_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  identity TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS internal_transfer_pairs (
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
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS it_active_debit ON internal_transfer_pairs(debit_id) WHERE status='matched'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS it_active_credit ON internal_transfer_pairs(credit_id) WHERE status='matched'`,
  `CREATE INDEX IF NOT EXISTS it_pair_credit ON internal_transfer_pairs(credit_id)`,
  `CREATE INDEX IF NOT EXISTS it_pair_status ON internal_transfer_pairs(status,id DESC)`,
  `CREATE TABLE IF NOT EXISTS internal_transfer_revision (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL
)`,
  `INSERT OR IGNORE INTO internal_transfer_revision VALUES(1,0)`,
];

const bump = 'UPDATE internal_transfer_revision SET revision=revision+1 WHERE id=1;';
export const INTERNAL_TRANSFER_GUARDS = [
  ...[
    ['transactions','INSERT','tx_i'], ['transactions','DELETE','tx_d'],
    ['transactions','UPDATE OF amount,bank_code,account_number,transaction_type,transaction_date,description,reference_code,sender_name,source','tx_u'],
    ['bank_accounts','INSERT','acct_i'], ['bank_accounts','DELETE','acct_d'],
    ['bank_accounts','UPDATE OF bank_code,account_number,account_holder','acct_u'],
    ['internal_transfer_groups','INSERT','group_i'], ['internal_transfer_groups','UPDATE','group_u'],
    ['internal_transfer_members','INSERT','member_i'], ['internal_transfer_members','DELETE','member_d'],
    ['internal_transfer_attested','INSERT','proof_i'],
    ['internal_transfer_pairs',"UPDATE OF status",'pair_u'],
  ].map(([table, action, suffix]) =>
    `CREATE TRIGGER IF NOT EXISTS it_rev_${suffix} AFTER ${action} ON ${table}
      ${table==='transactions' || table==='bank_accounts' ? 'WHEN EXISTS(SELECT 1 FROM internal_transfer_groups)' : ''}
      BEGIN ${bump} END`),
  `CREATE TRIGGER IF NOT EXISTS it_proof_invalidate
   AFTER UPDATE OF bank_code,account_number,source,amount,transaction_type,transaction_date,description,reference_code ON transactions
   WHEN OLD.bank_code IS NOT NEW.bank_code OR OLD.account_number IS NOT NEW.account_number OR OLD.source IS NOT NEW.source
     OR OLD.amount IS NOT NEW.amount OR OLD.transaction_type IS NOT NEW.transaction_type
     OR OLD.transaction_date IS NOT NEW.transaction_date OR OLD.description IS NOT NEW.description
     OR OLD.reference_code IS NOT NEW.reference_code
   BEGIN DELETE FROM internal_transfer_attested WHERE transaction_id=OLD.id; END`,
  `CREATE TRIGGER IF NOT EXISTS it_pair_insert_pending
   BEFORE INSERT ON internal_transfer_pairs WHEN NEW.status='matched'
   BEGIN SELECT RAISE(ABORT,'internal_transfer_conflict'); END`,
  `CREATE TRIGGER IF NOT EXISTS it_pair_before_delete
   BEFORE DELETE ON internal_transfer_pairs WHEN OLD.status='matched'
   BEGIN UPDATE internal_transfer_pairs SET status='rejected' WHERE id=OLD.id; END`,
  `CREATE TRIGGER IF NOT EXISTS it_pair_match_guard
   BEFORE UPDATE OF status ON internal_transfer_pairs
   WHEN NEW.status='matched' AND OLD.status<>'matched'
   BEGIN
     SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM transactions d, transactions c
       WHERE d.id=NEW.debit_id AND c.id=NEW.credit_id
         AND d.transaction_type='debit' AND c.transaction_type='credit'
         AND d.amount=c.amount AND d.amount>0)
       OR EXISTS(SELECT 1 FROM internal_transfer_pairs p WHERE p.status='matched'
         AND (p.debit_id IN(NEW.debit_id,NEW.credit_id) OR p.credit_id IN(NEW.debit_id,NEW.credit_id)))
       THEN RAISE(ABORT,'internal_transfer_conflict') END;
   END`,
  `CREATE TRIGGER IF NOT EXISTS it_pair_hide
   AFTER UPDATE OF status ON internal_transfer_pairs
   WHEN NEW.status='matched' AND OLD.status<>'matched'
   BEGIN UPDATE transactions SET exclude_from_report=1 WHERE id IN(NEW.debit_id,NEW.credit_id); END`,
  `CREATE TRIGGER IF NOT EXISTS it_pair_restore
   AFTER UPDATE OF status ON internal_transfer_pairs
   WHEN OLD.status='matched' AND NEW.status<>'matched'
   BEGIN
     UPDATE transactions SET exclude_from_report=OLD.prior_debit WHERE id=OLD.debit_id;
     UPDATE transactions SET exclude_from_report=OLD.prior_credit WHERE id=OLD.credit_id;
   END`,
  `CREATE TRIGGER IF NOT EXISTS it_tx_guard
   BEFORE UPDATE ON transactions
   WHEN (NEW.exclude_from_report<>1 OR OLD.amount IS NOT NEW.amount OR OLD.bank_code IS NOT NEW.bank_code
      OR OLD.account_number IS NOT NEW.account_number OR OLD.transaction_type IS NOT NEW.transaction_type
      OR OLD.transaction_date IS NOT NEW.transaction_date OR OLD.source IS NOT NEW.source)
    AND EXISTS(SELECT 1 FROM internal_transfer_pairs p WHERE p.status='matched'
      AND (p.debit_id=OLD.id OR p.credit_id=OLD.id))
   BEGIN SELECT RAISE(ABORT,'internal_transfer_conflict'); END`,
  `CREATE TRIGGER IF NOT EXISTS it_before_remove_tx
   BEFORE DELETE ON transactions
   BEGIN
     UPDATE internal_transfer_pairs SET status='rejected',reason='transaction_deleted'
       WHERE status='matched' AND (debit_id=OLD.id OR credit_id=OLD.id);
   END`,
];
