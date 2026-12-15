import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { resetSelection } from '../src/shared/ledger-backup';
import { sha256Hex } from '../src/worker/crypto';
import {
  cancelPaymentLink, createPaymentLink, getPublicPaymentLinkBySlug,
  reconcilePaymentLinkForTransaction, updateTransaction,
} from '../src/worker/db';
import { applySnapshot, backup, planChange, snapshot, validateBackup } from '../src/worker/ledger-backup';
import { PAYMENT_ALLOCATION_DDL, paymentAllocationSchema } from '../src/worker/payment-allocation-schema';
import { ingestWebhookJson, parseWebhookPayload, previewDuplicateTransaction } from '../src/worker/pipeline';
import { createMemoryD1 } from './helpers/d1-sqlite';

const account = '0012345678';
const other = '0099345678';
const order = 'PAY1234';
const base = { bank_code: 'VCB', account_number: account, order_id: order, amount: 50000 };
const link = (db: D1Database, code = order, expected = 100000) =>
  createPaymentLink(db, { title: 'Demo', order_code: code, expected_amount: expected,
    bank_code: 'VCB', account_number: account, account_holder: 'DEMO' });
const send = (db: D1Database, fields: Record<string, unknown>, origin?: 'manual' | 'simulation') => {
  const body = { ...base, ...fields };
  return ingestWebhookJson({ db, env: { DB: db }, rawBody: JSON.stringify(body), body, origin });
};
const view = (db: D1Database, slug: string) => getPublicPaymentLinkBySlug(db, slug, 'Demo');

describe('Payment allocations', () => {
  it('bootstraps the migration exactly and never advances the historical boundary on a cold start', async () => {
    const normalize = (s: string) => s.replace(/^--.*$/gm, '').replace(/\s+/g, ' ').trim();
    const sql = readFileSync('migrations/0015_payment_allocations.sql', 'utf8');
    expect(normalize(paymentAllocationSchema.map((s) => `${s};`).join('\n'))).toEqual(normalize(sql));
    for (const stmt of PAYMENT_ALLOCATION_DDL) {
      expect(stmt.trim().endsWith(';')).toBe(false);
      expect(/^\s*INSERT\b/i.test(stmt)).toBe(false);
    }
    const db = createMemoryD1();
    await link(db);
    await send(db, { reference_code: 'BANK001' });
    await db.exec(sql);
    expect(await db.prepare('SELECT before_tx_id FROM payment_allocation_state').first('before_tx_id')).toBe(0);
    expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
  });

  it('distinguishes two equal instalments and agrees with preview on cross-event replays', async () => {
    const db = createMemoryD1();
    const bill = await link(db);
    const first = await send(db, { reference_code: 'BANK001' });
    const preview = (ref: string) => previewDuplicateTransaction({
      db, channel: 'email',
      parsed: parseWebhookPayload({ ...base, reference_code: ref }, ['PAY']).parsed,
    });
    expect(await preview('BANK002')).toMatchObject({ would_be_duplicate: false });
    expect(await preview(' bank001 ')).toMatchObject({ reason: 'reference_code' });
    const second = await send(db, { reference_code: 'BANK002' });
    expect(first.status).toBe('processed');
    expect(second.status).toBe('processed');
    expect(await send(db, { reference_code: 'bank001', event_id: 'other-channel-id' }))
      .toMatchObject({ status: 'duplicate', transaction: { id: first.transaction!.id } });
    expect(await view(db, bill.slug)).toMatchObject({ status: 'paid', paid_amount: 100000 });
    expect(await db.prepare('SELECT COUNT(*) n FROM payment_allocations').first('n')).toBe(2);
    expect(await reconcilePaymentLinkForTransaction(db, first.transaction!)).toBeNull();

    // An edit to the first payment must still be applied after the second one.
    await updateTransaction(db, first.transaction!.id, { amount: 40000 });
    expect(await view(db, bill.slug)).toMatchObject({ status: 'underpaid', paid_amount: 90000, paid_at: null });
    const replay = await send(db, { event_id: 'replay-after-edit', reference_code: 'BANK001' });
    expect(replay.status).toBe('duplicate');
    await db.prepare('DELETE FROM transactions WHERE id=?').bind(second.transaction!.id).run();
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 40000 });
    expect(await db.prepare('SELECT matched_tx_id FROM payment_links').first('matched_tx_id')).toBe(first.transaction!.id);
    await db.prepare('DELETE FROM transactions').run();
    expect(await view(db, bill.slug)).toMatchObject({ status: 'pending', paid_amount: 0, paid_at: null });
  });

  it('keeps duplicate hints account-scoped and excludes simulations or manual entries before real credit', async () => {
    const db = createMemoryD1();
    const bill = await link(db, order, 50000);
    const fields = { reference_code: 'SAME9988' };
    await send(db, fields, 'manual');
    await send(db, fields, 'simulation');
    await send(db, { ...fields, account_number: other });
    await send(db, { ...fields, bank_code: 'ACB' });
    await send(db, { ...fields, account_number: null });
    await send(db, { ...fields, transaction_type: 'debit' });
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 0, status: 'pending' });
    expect((await send(db, fields)).status).toBe('processed');
    expect((await send(db, fields)).status).toBe('duplicate');
    expect((await send(db, { event_id: 'missing-ref' })).status).toBe('duplicate');
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 50000, status: 'paid' });
    expect(await db.prepare('SELECT COUNT(*) n FROM payment_allocations').first('n')).toBe(1);
  });

  it('does not guess between two matching masks, competing orders, or unregistered masked numbers', async () => {
    const db = createMemoryD1();
    const bill = await link(db);
    const second = await link(db, 'PAY2468');
    await db.prepare(`INSERT INTO bank_accounts (bank_code,bank_name,bank_bin,account_number,account_holder)
      VALUES ('VCB','VCB','970436',?,'DEMO A'),('VCB','VCB','970436',?,'DEMO B')`).bind(account, other).run();
    await send(db, { account_number: '****5678', reference_code: 'MASK0001' });
    await send(db, { account_number: '****9876', reference_code: 'MASK0002' });
    await send(db, { description: 'PAY1234 PAY2468', reference_code: 'AMBI0001' });
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 0 });
    expect(await view(db, second.slug)).toMatchObject({ paid_amount: 0 });
    await send(db, { account_number: '001***5678', reference_code: 'MASK0003' });
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 50000 });
  });

  it('moves a proven payment atomically, unlinks on credit/account change, and never revives a cancelled link', async () => {
    const db = createMemoryD1();
    const a = await link(db);
    const b = await link(db, 'PAY2468');
    const first = await send(db, { reference_code: 'BANK001', description: order });
    const id = first.transaction!.id;
    await updateTransaction(db, id, { order_id: 'PAY2468' });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 0 });
    expect(await view(db, b.slug)).toMatchObject({ paid_amount: 50000 });
    await updateTransaction(db, id, { amount: 49000 });
    expect(await view(db, b.slug)).toMatchObject({ paid_amount: 49000 });
    await updateTransaction(db, id, { order_id: null });
    await updateTransaction(db, id, { amount: 51000 });
    expect(await view(db, b.slug)).toMatchObject({ paid_amount: 0 });
    await updateTransaction(db, id, { order_id: order, description: order });
    await updateTransaction(db, id, { account_number: other });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 0 });
    await updateTransaction(db, id, { account_number: account });
    await updateTransaction(db, id, { transaction_type: 'debit' });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 0 });
    await updateTransaction(db, id, { transaction_type: 'credit' });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 51000 });
    await cancelPaymentLink(db, a.id);
    await db.prepare('DELETE FROM transactions WHERE id=?').bind(id).run();
    await send(db, { reference_code: 'BANK002' });
    expect(await view(db, a.slug)).toMatchObject({ status: 'cancelled', paid_amount: 0 });
  });

  it('does not allocate an old untracked instalment to a second invoice even when a later pointer exists', async () => {
    const db = createMemoryD1();
    const a = await link(db, order, 200000);
    const b = await link(db, 'PAY2468');
    await db.exec(`INSERT INTO transactions(id,order_id,amount,bank_code,bank_name,account_number,transaction_date)
      VALUES (1,'PAY1234',100000,'VCB','VCB','0012345678','2026-01-01'),
             (2,'PAY1234',50000,'VCB','VCB','0012345678','2026-01-01');
      UPDATE payment_links SET paid_amount=150000,matched_tx_id=2 WHERE order_code='PAY1234';
      UPDATE payment_allocation_state SET before_tx_id = 2;`);
    await updateTransaction(db, 1, { order_id: 'PAY2468' });
    await updateTransaction(db, 2, { amount: 60000 });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 150000 });
    expect(await view(db, b.slug)).toMatchObject({ paid_amount: 0 });
    const newer = await send(db, { reference_code: 'NEW0001' });
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 200000 });
    await db.prepare('DELETE FROM transactions WHERE id=?').bind(newer.transaction!.id).run();
    expect(await view(db, a.slug)).toMatchObject({ paid_amount: 150000 });
  });

  it('aborts stale edits rather than overwriting a concurrent change', async () => {
    const db = createMemoryD1();
    const bill = await link(db);
    const tx = (await send(db, { reference_code: 'BANK001' })).transaction!;
    const batch = db.batch.bind(db);
    const spy = vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      if (statements.length >= 5) {
        spy.mockRestore();
        await updateTransaction(db, tx.id, { amount: 70000 });
      }
      return batch(statements);
    });
    await expect(updateTransaction(db, tx.id, { amount: 30000 })).rejects.toThrow(/đã thay đổi/);
    expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 70000 });
  });

  it('restores proven allocations exactly, preserves unrelated resets and imports older v1 totals only into a clean ledger', async () => {
    const db = createMemoryD1();
    const bill = await link(db);
    const first = await send(db, { reference_code: 'ABC0001' });
    await send(db, { reference_code: 'ABC0002' });
    await db.prepare("INSERT INTO transaction_tags(name) VALUES('Demo')").run();
    const file = await backup(db);
    const original = await validateBackup(file);
    const dest = createMemoryD1();
    await applySnapshot(dest, await snapshot(dest), original);
    expect(await snapshot(dest)).toEqual(original);
    await applySnapshot(dest, original, resetSelection(original, ['tags']));
    expect(await view(dest, bill.slug)).toMatchObject({ paid_amount: 100000 });
    await updateTransaction(dest, first.transaction!.id, { amount: 35000 });
    expect(await view(dest, bill.slug)).toMatchObject({ paid_amount: 85000 });

    const old = structuredClone(file);
    Reflect.deleteProperty(old.tables, 'payment_allocations');
    old.checksum = await sha256Hex(JSON.stringify(old.tables));
    await expect(planChange(dest, 'restore', { file: old })).rejects.toThrow(/thiếu phân bổ/);
    const clean = createMemoryD1();
    const plan = await planChange(clean, 'restore', { file: old });
    await applySnapshot(clean, plan.current.tables, plan.next);
    await updateTransaction(clean, first.transaction!.id, { amount: 30000 });
    expect(await view(clean, bill.slug)).toMatchObject({ paid_amount: 100000 });
    expect((await snapshot(clean)).payment_allocations).toEqual([]);
  });

  it('protects operational grants when a restore would replace account rows, including a concurrent grant', async () => {
    const db = createMemoryD1();
    // On an isolated pre-staff checkout only the two minimal table shapes are needed.
    await db.exec(`CREATE TABLE IF NOT EXISTS staff_users (
        id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, created_at TEXT);
      CREATE TABLE IF NOT EXISTS staff_account_grants (
        user_id INTEGER,account_id INTEGER REFERENCES bank_accounts(id) ON DELETE CASCADE,
        bank_code TEXT,account_number TEXT,granted_at TEXT);
      INSERT INTO staff_users(id,username,password_hash,created_at) VALUES(1,'lan','placeholder',datetime('now'));
      INSERT INTO bank_accounts (bank_code,bank_name,bank_bin,account_number,account_holder)
        VALUES ('VCB','VCB','970436','0012345678','DEMO');`);
    const before = await snapshot(db);
    const changed = structuredClone(before);
    changed.bank_accounts[0].account_holder = 'CHANGE';
    const batch = db.batch.bind(db);
    const spy = vi.spyOn(db, 'batch').mockImplementationOnce(async (stmts) => {
      await db.prepare(`INSERT INTO staff_account_grants(user_id,account_id,bank_code,account_number,granted_at)
        SELECT 1,id,bank_code,account_number,datetime('now') FROM bank_accounts LIMIT 1`).run();
      return batch(stmts);
    });
    await expect(applySnapshot(db, before, changed)).rejects.toThrow();
    spy.mockRestore();
    await expect(applySnapshot(db, before, changed)).rejects.toThrow(/phân quyền/);
    expect(await snapshot(db)).toEqual(before);
    expect(await db.prepare('SELECT COUNT(*) n FROM staff_account_grants').first('n')).toBe(1);
  });

  it('replays concurrent reference deliveries, edits and cascades on disposable D1', async () => {
    const req = createRequire(import.meta.url);
    const { Miniflare } = createRequire(req.resolve('wrangler/package.json'))('miniflare');
    const mf = new Miniflare({
      modules: true,
      script: 'export default {fetch(){return new Response("ok")}}',
      d1Databases: ['DB', 'DEST'],
      compatibilityDate: '2026-04-01',
    });
    try {
      const db: D1Database = await mf.getD1Database('DB');
      const dest: D1Database = await mf.getD1Database('DEST');
      const bill = await link(db);
      const receipts = await Promise.all(['BANK0001', 'BANK0001', 'BANK0002'].map((reference_code, i) =>
        send(db, { reference_code, event_id: 'event-' + i })));
      expect(receipts.filter((r) => r.status === 'processed')).toHaveLength(2);
      expect(await view(db, bill.slug)).toMatchObject({ paid_amount: 100000, status: 'paid' });
      const file = await backup(db);
      await applySnapshot(dest, await snapshot(dest), await validateBackup(file));
      expect(await snapshot(dest)).toEqual(file.tables);
      const firstId = Number(file.tables.payment_allocations[0].transaction_id);
      await updateTransaction(dest, firstId, { amount: 35000 });
      expect(await view(dest, bill.slug)).toMatchObject({ paid_amount: 85000, status: 'underpaid' });
      await dest.prepare('DELETE FROM transactions WHERE id = ?').bind(firstId).run();
      expect(await view(dest, bill.slug)).toMatchObject({ paid_amount: 50000 });
    } finally {
      await mf.dispose();
    }
  }, 60000);
});
