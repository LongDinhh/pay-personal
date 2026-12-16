export const tables = {
  settings: 'key,value,updated_at',
  bank_accounts:
    'id,bank_code,bank_bin,bank_name,account_number,account_holder,default_prefix,is_default,created_at',
  bank_account_aliases: 'account_id,position,bank_code,alias_key,alias',
  transactions:
    'id,order_id,reference_code,amount,bank_code,bank_name,account_number,sender_name,transaction_type,transaction_date,description,balance_after,source,webhook_status,exclude_from_report,created_at',
  transaction_tags: 'id,name,color,created_at',
  transaction_tag_links: 'transaction_id,tag_id,created_at',
  debts:
    'id,direction,counterparty_name,counterparty_phone,title,principal_amount,paid_amount,interest_rate,status,started_at,due_date,settled_at,linked_transaction_id,auto_transaction,request_id,note,created_at,updated_at',
  debt_payments: 'id,debt_id,amount,paid_at,note,linked_transaction_id,auto_transaction,request_id,created_at',
  payment_links:
    'id,slug,order_code,title,customer_name,expected_amount,paid_amount,discount,items_json,status,bank_code,bank_bin,bank_name,account_number,account_holder,matched_tx_id,expires_at,paid_at,created_at,updated_at',
  payment_allocations: 'transaction_id,payment_link_id,amount,created_at',
  internal_transfer_groups: 'id,name,window_minutes,auto_match,auto_since,created_at',
  internal_transfer_members: 'account_id,group_id,identity',
  internal_transfer_pairs: 'id,group_id,debit_id,credit_id,status,evidence,reason,prior_debit,prior_credit,created_at,updated_at',
};
export const order = Object.keys(tables) as (keyof typeof tables)[];
export type Row = Record<string, string | number | null>;
export type Snapshot = Record<keyof typeof tables, Row[]>;

export const resetLabels = {
  tags: 'Thẻ và liên kết thẻ',
  debts: 'Khoản vay, thanh toán và bút toán tự sinh',
  links: 'Link thu tiền và đơn hàng',
  transactions: 'Giao dịch và liên kết thẻ',
};
export type ResetGroup = keyof typeof resetLabels;
export const tableNames: Record<keyof Snapshot, string> = {
  settings: 'Cấu hình hiển thị',
  bank_accounts: 'Tài khoản',
  bank_account_aliases: 'Bí danh',
  transactions: 'Giao dịch',
  transaction_tags: 'Thẻ',
  transaction_tag_links: 'Liên kết thẻ',
  debts: 'Khoản vay nợ',
  debt_payments: 'Lần thanh toán',
  payment_links: 'Link thu tiền',
  payment_allocations: 'Khoản thu theo đơn',
  internal_transfer_groups: 'Nhóm tài khoản',
  internal_transfer_members: 'Tài khoản trong nhóm',
  internal_transfer_pairs: 'Các cặp chuyển nội bộ',
};
export type FullBackupPayload = {
  format: 'pay-personal-backup';
  version: 1;
  exported_at: string;
  tables: Snapshot;
  checksum: string;
};

export const MAX_BACKUP_BYTES = 1_500_000;

export function totals(rows: Row[]) {
  return rows.reduce<{ credit: number; debit: number }>(
    (sum, row) => {
      if (row.transaction_type === 'credit') sum.credit += Number(row.amount);
      else sum.debit += Number(row.amount);
      return sum;
    },
    { credit: 0, debit: 0 },
  );
}

export function accountTotals(rows: Row[]) {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.bank_code, row.account_number]);
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  return Array.from(grouped.values(), (group) => ({
    bank: group[0].bank_code,
    account: group[0].account_number,
    count: group.length,
    ...totals(group),
  }));
}

export function resetSelection(before: Snapshot, groups: ResetGroup[]): Snapshot {
  if (!groups.length || groups.some((g) => !Object.hasOwn(resetLabels, g))) throw Error('Hãy chọn nhóm dữ liệu.');
  const result = { ...before };
  if (groups.includes('tags')) {
    result.transaction_tags = [];
    result.transaction_tag_links = [];
  }
  if (groups.includes('links')) {
    result.payment_allocations = [];
    result.payment_links = [];
  }
  if (groups.includes('debts')) {
    const generated = new Set(
      [...before.debts, ...before.debt_payments]
        .filter((row) => row.auto_transaction === 1)
        .map((row) => row.linked_transaction_id),
    );
    result.transactions = before.transactions.filter((tx) => tx.source !== 'debt' || !generated.has(tx.id));
    result.transaction_tag_links = result.transaction_tag_links.filter(
      (link) => !generated.has(link.transaction_id),
    );
    result.debts = [];
    result.debt_payments = [];
  }
  if (groups.includes('transactions')) {
    if ([...result.debts, ...result.debt_payments].some((d) => d.linked_transaction_id != null)) {
      throw Error('Có giao dịch gắn khoản vay. Chọn thêm nhóm vay nợ hoặc bỏ chọn giao dịch.');
    }
    result.transactions = [];
    result.transaction_tag_links = [];
  }
  const ids = new Set(result.transactions.map((tx) => tx.id));
  const removedPairs = result.internal_transfer_pairs.filter(p=>!ids.has(p.debit_id)||!ids.has(p.credit_id));
  if (removedPairs.length) {
    const prior = new Map<Row['id'],Row['exclude_from_report']>();
    for (const p of removedPairs) if (p.status === 'matched') {
      prior.set(p.debit_id,p.prior_debit);
      prior.set(p.credit_id,p.prior_credit);
    }
    result.transactions = result.transactions.map(tx=>prior.has(tx.id)
      ? {...tx,exclude_from_report:prior.get(tx.id)!} : tx);
    result.internal_transfer_pairs = result.internal_transfer_pairs.filter(p=>ids.has(p.debit_id)&&ids.has(p.credit_id));
  }
  if (result.payment_links.some((link) => link.matched_tx_id != null && !ids.has(link.matched_tx_id)) ||
      result.payment_allocations.some((a) => !ids.has(a.transaction_id))) {
    throw Error('Có giao dịch gắn đơn hàng. Chọn thêm nhóm link thu tiền hoặc giữ lại giao dịch.');
  }
  return result;
}
