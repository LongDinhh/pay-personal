import { internalAccountIdentity } from '../shared/internal-transfers';
import {
  MAX_BACKUP_BYTES,
  order,
  resetSelection,
  tables,
  type FullBackupPayload,
  type Row,
  type Snapshot,
} from '../shared/ledger-backup';
import { ensureDebtSchema } from './debt-schema';
import { sha256Hex } from './crypto';
import { ensureSchema, invalidateBankAccountsCache, invalidateSettingsCache } from './db';

// Deliberately excludes domain locks, credentials, sessions and operational state.
const transferable = [
  'ui_preferences',
  'shop_name',
  'qr_subtitle',
  'receipt_style',
  'receipt_footer',
  'report_exclude_rules',
];
const jsonSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
type Table = keyof Snapshot;
const where = (table: Table) => (table === 'settings' ? ` WHERE key IN ('${transferable.join("','")}')` : '');

function valid(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export async function snapshot(db: D1Database): Promise<Snapshot> {
  await ensureSchema(db);
  await ensureDebtSchema(db);
  const sizes = await db.batch<{ bytes: number }>(
    order.map((table) => {
      const size = tables[table]
        .split(',')
        .map((col) => `coalesce(length(CAST(${col} AS BLOB)),0)`)
        .join('+');
      return db.prepare(`SELECT sum(${size}+32) bytes FROM ${table}${where(table)}`);
    }),
  );
  valid(
    sizes.reduce((n, s) => n + Number(s.results[0].bytes), 0) <= MAX_BACKUP_BYTES,
    'Sổ quá lớn để xử lý trong một lần.',
  );
  const result = await db.batch<Row>(
    order.map((table) => db.prepare(`SELECT ${tables[table]} FROM ${table}${where(table)} ORDER BY 1,2`)),
  );
  const data = Object.fromEntries(order.map((table, i) => [table, result[i].results])) as Snapshot;
  valid(jsonSize(data) <= MAX_BACKUP_BYTES, 'Dữ liệu vượt giới hạn 1,5 MB. Chưa có thay đổi.');
  return data;
}

export async function backup(db: D1Database): Promise<FullBackupPayload> {
  const data = await snapshot(db);
  const file: FullBackupPayload = {
    format: 'pay-personal-backup',
    version: 1,
    exported_at: new Date().toISOString(),
    tables: data,
    checksum: await sha256Hex(JSON.stringify(data)),
  };
  // A pre-change download must itself be accepted by the restore path.
  await validateBackup(file);
  return file;
}

export async function validateBackup(file: FullBackupPayload): Promise<Snapshot> {
  valid(
    file?.format === 'pay-personal-backup' &&
      file.version === 1 &&
      file.tables &&
      Number.isFinite(Date.parse(file.exported_at)),
    'Định dạng hoặc phiên bản bản sao không được hỗ trợ.',
  );
  valid(
    jsonSize(file.tables) <= MAX_BACKUP_BYTES && file.checksum === (await sha256Hex(JSON.stringify(file.tables))),
    'Bản sao quá lớn hoặc sai mã kiểm tra.',
  );
  // Verify the original checksum first. Old v1 exports contain totals, not a transfer ledger.
  const extra = ['payment_allocations','internal_transfer_groups','internal_transfer_members','internal_transfer_pairs'] as const;
  const data = {...file.tables};
  for (const table of extra) if (!Object.hasOwn(data,table)) data[table]=[];
  valid(Object.keys(data).length === order.length && Object.keys(file.tables).every((t) => Object.hasOwn(tables, t)), 'Thiếu hoặc thừa nhóm dữ liệu.');
  for (const table of order) {
    const rows = data[table],
      columns = tables[table].split(',');
    valid(Array.isArray(rows), `Thiếu nhóm ${table}.`);
    const keys = new Set<string>();
    for (const row of rows) {
      valid(
        row &&
          typeof row === 'object' &&
          Object.keys(row).length === columns.length &&
          columns.every(
            (c) =>
              Object.hasOwn(row, c) &&
              (row[c] === null ||
                typeof row[c] === 'string' ||
                (typeof row[c] === 'number' && Number.isFinite(row[c]))),
          ),
        `Dòng không hợp lệ trong ${table}.`,
      );
      if ('id' in row && table!=='internal_transfer_groups') valid(Number.isSafeInteger(row.id) && Number(row.id) > 0, 'ID không hợp lệ.');
      const key = JSON.stringify(
        'id' in row ? row.id : table === 'settings' ? row.key : [row[columns[0]], row[columns[1]]],
      );
      valid(!keys.has(key), `Trùng bản ghi trong ${table}.`);
      keys.add(key);
    }
  }
  valid(
    data.settings.every((r) => transferable.includes(String(r.key)) && typeof r.value === 'string'),
    'Cấu hình không được phép chuyển.',
  );
  for (const r of data.settings) {
    if (['ui_preferences', 'receipt_style', 'report_exclude_rules'].includes(String(r.key))) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(r.value));
      } catch {
        throw Error('Cấu hình trong tệp bị lỗi.');
      }
      valid(parsed && typeof parsed === 'object', 'Cấu hình trong tệp không hợp lệ.');
    }
  }
  const txs = new Map(data.transactions.map((tx) => [tx.id, tx]));
  const accounts = new Set(data.bank_accounts.map((a) => a.id));
  const tags = new Set(data.transaction_tags.map((t) => t.id));
  valid(
    data.bank_account_aliases.every((a) => accounts.has(a.account_id)) &&
      data.transaction_tag_links.every((l) => txs.has(l.transaction_id) && tags.has(l.tag_id)) &&
      data.payment_links.every((l) => l.matched_tx_id === null || txs.has(l.matched_tx_id)),
    'Liên kết không tồn tại.',
  );
  const groupIds=new Set(data.internal_transfer_groups.map(g=>g.id));
  valid(data.internal_transfer_groups.every(g=>typeof g.id==='string' && /^[a-f0-9-]{36}$/.test(g.id)
    && typeof g.name==='string' && g.name.length>0 && g.name.length<=80
    && Number.isInteger(g.window_minutes) && Number(g.window_minutes)>=1 && Number(g.window_minutes)<=60
    && (g.auto_match===0||g.auto_match===1)
    && (g.auto_since===null || Number.isFinite(Date.parse(String(g.auto_since))))),'Nhóm chuyển nội bộ không hợp lệ.');
  const memberIds=new Set<Row['id']>(), identities=new Set<Row['identity']>();
  for(const m of data.internal_transfer_members) {
    valid(accounts.has(m.account_id) && groupIds.has(m.group_id) && !memberIds.has(m.account_id)
      && typeof m.identity==='string' && /^[A-Z0-9_-]+:[0-9]{7,30}$/.test(m.identity) && !identities.has(m.identity),
      'Tài khoản trong nhóm không hợp lệ.');
    memberIds.add(m.account_id); identities.add(m.identity);
  }
  const pairKeys=new Set<string>(), activeIds=new Set<Row['id']>();
  for(const p of data.internal_transfer_pairs) {
    const d=txs.get(p.debit_id), c=txs.get(p.credit_id), key=`${p.debit_id}:${p.credit_id}`;
    valid(d && c && d.id!==c.id && groupIds.has(p.group_id) && !pairKeys.has(key)
      && ['pending','matched','rejected'].includes(String(p.status))
      && ['counterparty_account','shared_reference','insufficient'].includes(String(p.evidence)),
      'Cặp chuyển nội bộ không hợp lệ.');
    pairKeys.add(key);
    if(p.status==='matched') {
      const dIdentity=internalAccountIdentity(String(d.bank_code),String(d.account_number));
      const cIdentity=internalAccountIdentity(String(c.bank_code),String(c.account_number));
      valid(!activeIds.has(d.id) && !activeIds.has(c.id)
        && d.transaction_type==='debit' && c.transaction_type==='credit' && d.amount===c.amount && Number(d.amount)>0
        && !!dIdentity && !!cIdentity && dIdentity!==cIdentity && d.exclude_from_report===1 && c.exclude_from_report===1
        && [0,1].includes(Number(p.prior_debit)) && p.prior_debit!==null
        && [0,1].includes(Number(p.prior_credit)) && p.prior_credit!==null,'Cặp đã ghép không hợp lệ.');
      activeIds.add(d.id);activeIds.add(c.id);
    }
  }
  for (const tx of data.transactions) {
    valid(
      Number.isSafeInteger(tx.amount) &&
        Number(tx.amount) >= 0 &&
        ['credit', 'debit'].includes(String(tx.transaction_type)) &&
        Number.isFinite(Date.parse(String(tx.transaction_date))),
      'Số tiền, loại hoặc ngày giao dịch không hợp lệ.',
    );
  }
  const links = new Map(data.payment_links.map((l) => [l.id, l]));
  const allocated = new Map<Row['id'], number>();
  const assigned = new Set<Row['id']>();
  for (const a of data.payment_allocations) {
    const tx = txs.get(a.transaction_id);
    const link = links.get(a.payment_link_id);
    const sum = (allocated.get(a.payment_link_id) || 0) + Number(a.amount);
    valid(
      tx && link && !assigned.has(a.transaction_id) && tx.transaction_type === 'credit' &&
      !['manual', 'debt', 'cash', 'import', 'simulation'].includes(String(tx.source).toLowerCase()) &&
      tx.bank_code === link.bank_code && tx.account_number === link.account_number &&
      String(tx.order_id).toUpperCase() === link.order_code &&
      tx.amount === a.amount && Number(a.amount) > 0 && sum <= Number(link.paid_amount),
      'Phân bổ thanh toán không khớp giao dịch hoặc đơn hàng.',
    );
    assigned.add(a.transaction_id);
    allocated.set(a.payment_link_id, sum);
  }
  const paid = new Map(data.debts.map((d) => [d.id, 0]));
  for (const record of [...data.debts, ...data.debt_payments]) {
    const linked = record.linked_transaction_id;
    valid(
      (record.auto_transaction === 0 || record.auto_transaction === 1) &&
        (linked == null || txs.has(linked)) &&
        (!record.auto_transaction || txs.get(linked)?.source === 'debt'),
      'Liên kết vay nợ không hợp lệ.',
    );
    if ('debt_id' in record) {
      valid(paid.has(record.debt_id), 'Thiếu khoản vay.');
      paid.set(record.debt_id, paid.get(record.debt_id)! + Number(record.amount));
    }
  }
  valid(
    data.debts.every((d) => paid.get(d.id) === d.paid_amount),
    'Số đã thanh toán không khớp.',
  );
  return data;
}

// Only constant, projected column names enter SQL. D1 checks the old snapshot
// inside the same batch as the writes. A failed predicate aborts the batch.
function assertSnapshot(db: D1Database, data: Snapshot) {
  return order.map((table) => {
    const projection = tables[table]
      .split(',')
      .map((c) => `json_extract(value,'$.${c}')`)
      .join(',');
    return db
      .prepare(
        `SELECT CASE WHEN (SELECT COUNT(*) FROM ${table}${where(table)}) = ?
      AND NOT EXISTS (SELECT ${tables[table]} FROM ${table}${where(table)}
      EXCEPT SELECT ${projection} FROM json_each(?)) THEN 1 ELSE json('snapshot_changed') END AS verified`,
      )
      .bind(data[table].length, JSON.stringify(data[table]));
  });
}

function unchangedTransactions(before: Snapshot, next: Snapshot) {
  const oldTx = new Map(before.transactions.map((tx) => [tx.id, tx]));
  return new Set(
    next.transactions
      .filter((tx) => {
        const prev = oldTx.get(tx.id);
        return prev && Object.keys(prev).every((k) => prev[k] === tx[k]);
      })
      .map((tx) => tx.id),
  );
}

// Staff grants/proofs are operational data, never part of a transferable
// ledger. Replacing the account table would silently cascade-delete them.
// Also guard a concurrent 0016 install between planning and the actual batch.
async function guardStaffAccounts(db: D1Database) {
  const names = ['staff_account_grants', 'staff_credit_proofs'];
  const installed = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
    AND name IN ('staff_account_grants','staff_credit_proofs')`).all<{ name: string }>();
  const conditions = names.map((name) => installed.results.some((t) => t.name === name)
    ? `NOT EXISTS (SELECT 1 FROM ${name} LIMIT 1)`
    : `NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='${name}')`);
  const predicate = conditions.join(' AND ');
  valid(await db.prepare(`SELECT ${predicate} AS available`).first('available'),
    'Không thể thay thế tài khoản đang có phân quyền hoặc lịch sử thu ngân. Hãy khôi phục sang D1 trống.');
  return db.prepare(`SELECT CASE WHEN ${predicate} THEN 1 ELSE json('staff_accounts_changed') END AS verified`);
}

export async function applySnapshot(db: D1Database, before: Snapshot, next: Snapshot) {
  const batch = assertSnapshot(db, before);
  const changed = new Set(order.filter((t) => JSON.stringify(before[t]) !== JSON.stringify(next[t])));
  // Restoring a link cascades its allocations. Rebuild both as one unit,
  // but leave them alone for unrelated resets (e.g. tags).
  const keep = unchangedTransactions(before, next);
  if (changed.has('payment_links') || changed.has('payment_allocations') ||
      before.payment_allocations.some((a) => !keep.has(a.transaction_id))) {
    changed.add('payment_links');
    changed.add('payment_allocations');
  }
  if (changed.has('bank_accounts') || changed.has('internal_transfer_groups')) changed.add('internal_transfer_members');
  if (changed.has('internal_transfer_groups') || changed.has('transactions')) changed.add('internal_transfer_pairs');
  if (changed.has('bank_accounts')) {
    batch.push(await guardStaffAccounts(db));
    changed.add('bank_account_aliases');
  }
  if (changed.has('transaction_tags')) changed.add('transaction_tag_links');
  if (changed.has('transactions')) {
    changed.add('transaction_tag_links');
    changed.add('debts');
  }
  if (changed.has('debt_payments')) changed.add('debts');
  if (changed.has('debts')) {
    changed.add('debt_payments');
    // Delete only ledger records here. Generated cash entries are reconciled below.
    batch.push(
      db.prepare('UPDATE debt_payments SET auto_transaction=0'),
      db.prepare('UPDATE debts SET auto_transaction=0'),
    );
  }
  for (const table of [...order].reverse()) {
    if (!changed.has(table)) continue;
    if (table === 'transactions') {
      // Removing linked transactions would cascade webhook history or unlink mail.
      const ids = JSON.stringify(before.transactions.filter((tx) => !keep.has(tx.id)).map((tx) => tx.id));
      batch.push(
        db
          .prepare(
            `SELECT CASE WHEN EXISTS (
        SELECT transaction_id FROM inbound_events WHERE transaction_id IN (SELECT value FROM json_each(?))
        UNION ALL SELECT transaction_id FROM webhook_deliveries WHERE transaction_id IN (SELECT value FROM json_each(?))
      ) THEN json('linked_history') ELSE 1 END AS verified`,
          )
          .bind(ids, ids),
      );
      batch.push(db.prepare('DELETE FROM transactions WHERE id IN (SELECT value FROM json_each(?))').bind(ids));
    } else {
      batch.push(db.prepare(`DELETE FROM ${table}${where(table)}`));
    }
  }
  for (const table of order) {
    if (!changed.has(table) || !next[table].length) continue;
    const columns = tables[table].split(',');
    // Trigger debt_paid reconstructs the balance. Link existing transactions
    // without auto-generating them a second time.
    const values = columns.map((c) => {
      if (table === 'internal_transfer_pairs' && c === 'status') return "CASE WHEN value->>'status'='matched' THEN 'pending' ELSE value->>'status' END";
      if (c === 'auto_transaction' || (table === 'debts' && c === 'paid_amount')) return '0';
      if (table === 'debts' && c === 'status') return "'open'";
      if (table === 'debts' && c === 'settled_at') return 'NULL';
      return `json_extract(value,'$.${c}')`;
    });
    let rows = table === 'transactions' ? next.transactions.filter((tx) => !keep.has(tx.id)) : next[table];
    if (table === 'payment_links') {
      // Start at the unallocated legacy balance; insert triggers restore proven contributions.
      const allocated = new Map<Row['id'], number>();
      for (const a of next.payment_allocations) {
        allocated.set(a.payment_link_id, (allocated.get(a.payment_link_id) || 0) + Number(a.amount));
      }
      rows = rows.map((l) => ({ ...l, paid_amount: Number(l.paid_amount) - (allocated.get(l.id) || 0) }));
    }
    batch.push(
      db
        .prepare(`INSERT INTO ${table} (${tables[table]}) SELECT ${values.join(',')} FROM json_each(?)`)
        .bind(JSON.stringify(rows)),
    );
  }
  if (changed.has('internal_transfer_pairs')) {
    const matched=next.internal_transfer_pairs.filter(p=>p.status==='matched').map(p=>p.id);
    if(matched.length) batch.push(db.prepare(`UPDATE internal_transfer_pairs SET status='matched'
      WHERE id IN(SELECT value FROM json_each(?))`).bind(JSON.stringify(matched)));
    const visibility=next.transactions.map(t=>[t.id,t.exclude_from_report]);
    batch.push(db.prepare(`UPDATE transactions SET exclude_from_report=target.value->>1 FROM json_each(?) target
      WHERE transactions.id=target.value->>0 AND exclude_from_report IS NOT (target.value->>1)`).bind(JSON.stringify(visibility)));
  }
  if (changed.has('transactions')) {
    // Restored transfers may pre-date the allocation ledger. Unknown historic
    // splits are never eligible for fresh auto-allocation via an edit.
    const watermark = next.transactions.reduce((max, tx) =>
      keep.has(tx.id) ? max : Math.max(max, Number(tx.id)), 0);
    if (watermark) batch.push(db.prepare(
      'UPDATE payment_allocation_state SET before_tx_id = MAX(before_tx_id, ?) WHERE id = 1',
    ).bind(watermark));
  }
  if (changed.has('payment_allocations') && next.payment_allocations.length) {
    // Restore historical timestamps and pointer, not the replay order or today's clock.
    batch.push(db.prepare(`UPDATE payment_links SET (status,matched_tx_id,paid_at,updated_at) = (
      SELECT value->>'status',value->>'matched_tx_id',value->>'paid_at',value->>'updated_at'
      FROM json_each(?) WHERE value->>'id' = payment_links.id)`).bind(JSON.stringify(next.payment_links)));
  }
  if (changed.has('debts')) {
    batch.push(
      db
        .prepare(
          `UPDATE debts SET (auto_transaction,status,settled_at,updated_at) = (
      SELECT json_extract(value,'$.auto_transaction'), json_extract(value,'$.status'),
             json_extract(value,'$.settled_at'), json_extract(value,'$.updated_at')
      FROM json_each(?) WHERE json_extract(value,'$.id') = debts.id)`,
        )
        .bind(JSON.stringify(next.debts)),
    );
    batch.push(
      db
        .prepare(
          `UPDATE debt_payments SET auto_transaction=1 WHERE id IN
      (SELECT json_extract(value,'$.id') FROM json_each(?) WHERE json_extract(value,'$.auto_transaction')=1)`,
        )
        .bind(JSON.stringify(next.debt_payments)),
    );
  }
  batch.push(
    db.prepare(`INSERT OR REPLACE INTO tx_global_stats(id,total_count,wh_success_count,wh_failed_count)
    SELECT 1, COUNT(*), COUNT(CASE WHEN webhook_status='success' THEN 1 END),
      COUNT(CASE WHEN webhook_status IN ('failed','dead','partial') THEN 1 END) FROM transactions`),
  );
  batch.push(...assertSnapshot(db, next));
  await db.batch(batch);
  invalidateBankAccountsCache(db);
  invalidateSettingsCache(db);
}

export async function planChange(db: D1Database, action: 'reset' | 'restore', body: Record<string, unknown>) {
  const current = await backup(db);
  let next: Snapshot;
  if (action === 'reset') {
    valid(Array.isArray(body.groups), 'Thiếu nhóm cần đặt lại.');
    next = resetSelection(current.tables, body.groups);
  } else {
    const file = body.file as FullBackupPayload;
    next = await validateBackup(file);
    valid(
      Object.hasOwn(file.tables, 'payment_allocations') || !current.tables.payment_allocations.length,
      'Bản sao cũ thiếu phân bổ thanh toán. Hãy khôi phục sang D1 trống để giữ nguyên các khoản đã đối soát.',
    );
    valid(Object.hasOwn(file.tables,'internal_transfer_pairs') ||
      (!current.tables.internal_transfer_pairs.length && !current.tables.internal_transfer_groups.length),
      'Bản sao cũ thiếu nhóm và cặp chuyển nội bộ. Hãy khôi phục sang D1 trống.');
    if (JSON.stringify(next.bank_accounts) !== JSON.stringify(current.tables.bank_accounts)) await guardStaffAccounts(db);
    // Retain newer preferences when restoring an older file.
    const keys = new Set(next.settings.map((row) => row.key));
    next = {
      ...next,
      settings: [...next.settings, ...current.tables.settings.filter((row) => !keys.has(row.key))],
    };
  }
  const keep = unchangedTransactions(current.tables, next);
  const removing = current.tables.transactions.filter((tx) => !keep.has(tx.id)).map((tx) => tx.id);
  if (removing.length) {
    const blocked = await db
      .prepare(
        `SELECT 1 AS found FROM (
      SELECT transaction_id FROM inbound_events UNION ALL SELECT transaction_id FROM webhook_deliveries
    ) WHERE transaction_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
      )
      .bind(JSON.stringify(removing))
      .first();
    valid(
      !blocked,
      'Thao tác sẽ làm mất liên kết lịch sử nhận tin hoặc webhook. Hãy giữ các giao dịch này hoặc khôi phục sang D1 trống.',
    );
  }
  const digest = await sha256Hex(JSON.stringify([action, current.checksum, next]));
  return { current, next, digest };
}
