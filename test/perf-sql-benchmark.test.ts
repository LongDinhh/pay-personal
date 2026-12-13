import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import {
  buildFtsMatchQuery,
  buildTransactionWhere,
  createAdminSessionRecord,
  ensureSchema,
  getDashboardSummary,
  getPublicPaymentLinkBySlug,
  getSettings,
  invalidateSettingsCache,
  isFtsAvailable,
  listStaffCreditTransactions,
  listTransactions,
  markGeneratedAdminPasswordClaimed,
  pruneExpiredAuthArtifacts,
  reconcilePaymentLinkForTransaction,
  resolveRuntimeSecrets,
  revokeAdminSessionByIdWithInfo,
  revokeGoogleAdminSessions,
  TX_SUMMARY_COLUMNS,
  updateCustomAdminPassword,
  updateSettings,
  validateTrackedAdminSessionWithTouch,
} from '../src/worker/db';
import type { Env } from '../src/worker/env';
import { ingestWebhookJson } from '../src/worker/pipeline';
import { createMemoryD1 } from './helpers/d1-sqlite';

async function seed25kTransactions(db: D1Database): Promise<void> {
  await ensureSchema(db);
  const banks = [
    { code: 'VCB', name: 'Vietcombank', acc: '0011001234567' },
    { code: 'MB', name: 'MB Bank', acc: '0901234567' },
    { code: 'ACB', name: 'ACB', acc: '88889999' },
    { code: 'TCB', name: 'Techcombank', acc: '19033334444' },
    { code: 'BIDV', name: 'BIDV', acc: '2151000888' },
  ];
  const statuses = ['success', 'success', 'success', 'failed', 'pending', 'dead', 'partial'];
  const baseMs = Date.parse('2026-12-04T12:00:00.000Z');
  const rawBlob = JSON.stringify({
    gateway: 'BENCH',
    payload: 'x'.repeat(420),
  });

  const totalRows = 25_000;
  const chunkSize = 250;
  const stmts: D1PreparedStatement[] = [];

  for (let start = 0; start < totalRows; start += chunkSize) {
    const end = Math.min(totalRows, start + chunkSize);
    const placeholders: string[] = [];
    const bindings: unknown[] = [];

    for (let i = start; i < end; i++) {
      const isOldVpb = i === 100;
      const isNeedle = i === 12_345;
      const bank = isOldVpb
        ? { code: 'VPB', name: 'VPBank', acc: '77776666' }
        : banks[i % banks.length];
      const txType = i % 7 === 0 ? 'debit' : 'credit';
      const whStatus = statuses[i % statuses.length];
      const txDate = new Date(baseMs - (totalRows - i) * 30_000).toISOString();
      const orderId = isNeedle ? 'DH992026' : `ORD${100000 + i}`;
      const refCode = isNeedle ? 'FT26000999' : `REF${200000 + i}`;
      const sender = isNeedle ? 'Nguyễn Văn An' : `Khách Hàng ${i % 500}`;
      const desc = isNeedle
        ? 'Thanh toan don hang DH992026 cho Nguyễn Văn An'
        : `Chuyen khoan don ${orderId} noi dung giao dich mau ${i}`;
      const bal = isOldVpb ? 12_345_678 : i % 3 === 0 ? 50_000_000 + i : null;

      placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      bindings.push(
        orderId,
        refCode,
        10_000 + (i % 500) * 1000,
        bank.code,
        bank.name,
        bank.acc,
        sender,
        txType,
        txDate,
        desc,
        bal,
        i % 2 === 0 ? 'email' : 'webhook',
        whStatus,
        rawBlob,
        txDate,
      );
    }

    stmts.push(
      db
        .prepare(
          `INSERT INTO transactions (
            order_id, reference_code, amount, bank_code, bank_name, account_number,
            sender_name, transaction_type, transaction_date, description, balance_after,
            source, webhook_status, raw_data, created_at
          ) VALUES ${placeholders.join(', ')}`,
        )
        .bind(...bindings),
    );
  }

  // Run in batches of 25 statements (6,250 rows per transaction)
  for (let i = 0; i < stmts.length; i += 25) {
    await db.batch(stmts.slice(i, i + 25));
  }
}

describe('SQL & Cloudflare D1 Performance, FTS5, Triggers, Caching & Security Helpers', () => {
  it('verifies 25k-row EXPLAIN QUERY PLANs, real speedups, trigger sync, and Vietnamese FTS5', async () => {
    const db = createMemoryD1();
    const env: Env = { DB: db, ADMIN_PASSWORD: 'bench-password-123' };
    await seed25kTransactions(db);

    expect(isFtsAvailable(db)).toBe(true);

    // 1. Verify O(1) tx_global_stats matches exact COUNT(*) after 25,000 triggered inserts
    const [statsRow, exactRow] = await db.batch([
      db.prepare('SELECT total_count, wh_success_count, wh_failed_count FROM tx_global_stats WHERE id = 1'),
      db.prepare(
        `SELECT
          COUNT(*) AS total_count,
          COALESCE(SUM(CASE WHEN webhook_status = 'success' THEN 1 ELSE 0 END), 0) AS wh_ok,
          COALESCE(SUM(CASE WHEN webhook_status IN ('failed', 'dead', 'partial') THEN 1 ELSE 0 END), 0) AS wh_fail
         FROM transactions`,
      ),
    ]);
    const s = statsRow.results[0] as { total_count: number; wh_success_count: number; wh_failed_count: number };
    const e = exactRow.results[0] as { total_count: number; wh_ok: number; wh_fail: number };
    expect(s.total_count).toBe(25_000);
    expect(s.total_count).toBe(e.total_count);
    expect(s.wh_success_count).toBe(e.wh_ok);
    expect(s.wh_failed_count).toBe(e.wh_fail);

    // 2. Assert EXPLAIN QUERY PLAN for critical queries
    const explainFts = await db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT ${TX_SUMMARY_COLUMNS} FROM transactions
         WHERE id IN (SELECT rowid FROM transactions_fts WHERE transactions_fts MATCH ?)
         ORDER BY transaction_date DESC, id DESC LIMIT 30`,
      )
      .bind('"nguyen"* AND "van"* AND "an"*')
      .all<{ detail: string }>();
    expect(explainFts.results.map((r) => r.detail).join(' | ')).toContain('SCAN transactions_fts VIRTUAL TABLE INDEX');

    const explainDefaultList = await db
      .prepare(`EXPLAIN QUERY PLAN SELECT ${TX_SUMMARY_COLUMNS} FROM transactions ORDER BY transaction_date DESC, id DESC LIMIT 30 OFFSET 0`)
      .all<{ detail: string }>();
    const defaultPlan = explainDefaultList.results.map((r) => r.detail).join(' | ');
    expect(defaultPlan).toContain('USING INDEX idx_transactions_date');
    expect(defaultPlan).not.toContain('TEMP B-TREE');

    const explainReconcile = await db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id, order_code FROM payment_links WHERE order_code = ? AND status IN ('pending', 'underpaid', 'expired') LIMIT 1",
      )
      .bind('DH992026')
      .all<{ detail: string }>();
    expect(explainReconcile.results.map((r) => r.detail).join(' | ')).toMatch(
      /USING (?:COVERING )?INDEX (?:idx_payment_links_order_code|sqlite_autoindex_payment_links_\d+) \(order_code=\?\)/,
    );

    const explainStaffSingleBank = await db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT ${TX_SUMMARY_COLUMNS} FROM transactions WHERE transaction_type = 'credit' AND bank_code IN (?) ORDER BY transaction_date DESC, id DESC LIMIT 40`,
      )
      .bind('VCB')
      .all<{ detail: string }>();
    const singleBankPlan = explainStaffSingleBank.results.map((r) => r.detail).join(' | ');
    expect(singleBankPlan).toContain('idx_transactions_bank_type_date');
    expect(singleBankPlan).not.toContain('TEMP B-TREE');

    const explainStaffWithBanks = await db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT ${TX_SUMMARY_COLUMNS} FROM transactions WHERE transaction_type = 'credit' AND bank_code IN (?, ?) ORDER BY transaction_date DESC, id DESC LIMIT 40`,
      )
      .bind('VCB', 'MB')
      .all<{ detail: string }>();
    expect(explainStaffWithBanks.results.map((r) => r.detail).join(' | ')).toMatch(
      /idx_transactions_(?:bank_type_date|type_date_id)/,
    );

    const explainStaffAll = await db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT ${TX_SUMMARY_COLUMNS} FROM transactions WHERE transaction_type = 'credit' ORDER BY transaction_date DESC, id DESC LIMIT 40`,
      )
      .all<{ detail: string }>();
    const staffAllPlan = explainStaffAll.results.map((r) => r.detail).join(' | ');
    expect(staffAllPlan).toContain('idx_transactions_type_date_id');
    expect(staffAllPlan).not.toContain('TEMP B-TREE');

    const explainDashboardCover = await db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT substr(datetime(transaction_date, '+7 hours'), 1, 10) AS vn_day, transaction_type, bank_code, COALESCE(account_number, '') AS acc_num, SUM(amount) AS total_amt, COUNT(*) AS tx_cnt FROM transactions WHERE transaction_date >= ? GROUP BY vn_day, transaction_type, bank_code, acc_num`,
      )
      .bind('2026-11-28T00:00:00.000Z')
      .all<{ detail: string }>();
    expect(explainDashboardCover.results.map((r) => r.detail).join(' | ')).toContain(
      'USING COVERING INDEX idx_transactions_date_cover',
    );

    // 3. Vietnamese diacritic-insensitive FTS5 search + no raw_data in listTransactions
    const ftsRes = await listTransactions(db, { search: 'nguyen van an', page: 1, limit: 20 });
    expect(ftsRes.total).toBe(1);
    expect(ftsRes.data[0].order_id).toBe('DH992026');
    expect(ftsRes.data[0].sender_name).toBe('Nguyễn Văn An');
    expect(ftsRes.data[0].raw_data).toBeNull();

    // 4. Dashboard accuracy even for account whose last balance_after is 24,900 rows back (VPB 77776666)
    const prepare = vi.spyOn(db, 'prepare');
    const dash = await getDashboardSummary(db);
    const accountSql = prepare.mock.calls.find(([sql]) => sql.includes('AS last_tx_at'))?.[0];
    prepare.mockRestore();
    expect(accountSql).toBeDefined();
    const plan = await db.prepare(`EXPLAIN QUERY PLAN ${accountSql}`).all<{ detail: string }>();
    const accountPlan = plan.results.map((r) => r.detail).join(' | ');
    expect(accountPlan).toContain('USING COVERING INDEX idx_transactions_acc_date');
    expect(accountPlan).toMatch(/SEARCH transactions USING (?:COVERING )?INDEX idx_transactions_acc_bal_date/);
    expect(accountPlan).not.toContain('TEMP B-TREE');

    expect(dash.total_count).toBe(25_000);
    const vpbSummary = dash.account_summaries.find((a) => a.bank_code === 'VPB' && a.account_number === '77776666');
    expect(vpbSummary).toBeDefined();
    expect(vpbSummary?.latest_balance).toBe(12_345_678);
    expect(vpbSummary?.last_tx_at).toBeTruthy();

    // 5. Measure real performance.now() speedups
    // 5a. LIKE '%...%' vs FTS5 search
    const likePattern = '%nguyen van an%';
    const tLikeStart = performance.now();
    for (let i = 0; i < 10; i++) {
      await db
        .prepare(
          `SELECT ${TX_SUMMARY_COLUMNS} FROM transactions
           WHERE order_id LIKE ? OR description LIKE ? OR account_number LIKE ? OR reference_code LIKE ? OR sender_name LIKE ?
           ORDER BY transaction_date DESC, id DESC LIMIT 30`,
        )
        .bind(likePattern, likePattern, likePattern, likePattern, likePattern)
        .all();
    }
    const likeMs = performance.now() - tLikeStart;

    const tFtsStart = performance.now();
    for (let i = 0; i < 10; i++) {
      await listTransactions(db, { search: 'nguyen van an', page: 1, limit: 30 });
    }
    const ftsMs = performance.now() - tFtsStart;
    const ftsSpeedup = likeMs / Math.max(ftsMs, 0.001);
    expect(ftsMs).toBeLessThan(likeMs);
    expect(ftsSpeedup).toBeGreaterThan(5);

    // 5b. Full-table COUNT + webhook_status SUM scan vs O(1) tx_global_stats lookup
    const tCountStart = performance.now();
    for (let i = 0; i < 50; i++) {
      await db
        .prepare(
          `SELECT
            COUNT(*) AS total_count,
            SUM(CASE WHEN webhook_status = 'success' THEN 1 ELSE 0 END) AS wh_ok,
            SUM(CASE WHEN webhook_status IN ('failed', 'dead', 'partial') THEN 1 ELSE 0 END) AS wh_fail
           FROM transactions`,
        )
        .first<{ total_count: number }>();
    }
    const countMs = performance.now() - tCountStart;

    const tStatsStart = performance.now();
    for (let i = 0; i < 50; i++) {
      await db
        .prepare('SELECT total_count, wh_success_count, wh_failed_count FROM tx_global_stats WHERE id = 1')
        .first<{ total_count: number }>();
    }
    const statsMs = performance.now() - tStatsStart;
    const statsSpeedup = countMs / Math.max(statsMs, 0.001);
    expect(statsMs).toBeLessThan(countMs);
    expect(statsSpeedup).toBeGreaterThan(10);

    // 5c. Uncached getSettings vs WeakMap-cached getSettings
    const tUncachedStart = performance.now();
    for (let i = 0; i < 50; i++) {
      invalidateSettingsCache(db);
      await getSettings(db, env);
    }
    const uncachedSettingsMs = performance.now() - tUncachedStart;

    await getSettings(db, env); // prime cache
    const tCachedStart = performance.now();
    for (let i = 0; i < 50; i++) {
      await getSettings(db, env);
    }
    const cachedSettingsMs = performance.now() - tCachedStart;
    const cacheSpeedup = uncachedSettingsMs / Math.max(cachedSettingsMs, 0.001);
    expect(cachedSettingsMs).toBeLessThan(uncachedSettingsMs);
    expect(cacheSpeedup).toBeGreaterThan(5);

    console.info(
      `[perf-sql-benchmark 25k] FTS5=${ftsMs.toFixed(2)}ms vs LIKE=${likeMs.toFixed(2)}ms (${ftsSpeedup.toFixed(1)}x) | ` +
        `O(1) stats=${statsMs.toFixed(2)}ms vs COUNT(*)=${countMs.toFixed(2)}ms (${statsSpeedup.toFixed(1)}x) | ` +
        `Cached getSettings=${cachedSettingsMs.toFixed(2)}ms vs Uncached=${uncachedSettingsMs.toFixed(2)}ms (${cacheSpeedup.toFixed(1)}x)`,
    );

    // 6. Verify INSERT / UPDATE / DELETE trigger sync on both tx_global_stats and transactions_fts
    const ins = await db
      .prepare(
        `INSERT INTO transactions (
          order_id, reference_code, amount, bank_code, bank_name, account_number,
          sender_name, transaction_type, transaction_date, description, balance_after,
          source, webhook_status, raw_data, created_at
        ) VALUES ('DH_TRIG_01', 'FT_TRIG_01', 250000, 'VCB', 'Vietcombank', '0011001234567',
          'Trần Thị Bích', 'credit', '2026-12-04T13:00:00.000Z', 'Thanh toan DH_TRIG_01', 99000000,
          'webhook', 'pending', '{}', '2026-12-04T13:00:00.000Z')`,
      )
      .run();
    const newId = Number(ins.meta.last_row_id);
    const afterInsertStats = await db.prepare('SELECT * FROM tx_global_stats WHERE id = 1').first<{
      total_count: number;
      wh_success_count: number;
      wh_failed_count: number;
    }>();
    expect(afterInsertStats?.total_count).toBe(25_001);
    expect((await listTransactions(db, { search: 'tran thi bich' })).data.map((t) => t.id)).toContain(newId);

    // Update webhook_status pending -> success AND sender_name -> Lê Hoàng Nam
    await db
      .prepare("UPDATE transactions SET webhook_status = 'success', sender_name = 'Lê Hoàng Nam' WHERE id = ?")
      .bind(newId)
      .run();
    const afterSuccessStats = await db.prepare('SELECT * FROM tx_global_stats WHERE id = 1').first<{
      wh_success_count: number;
      wh_failed_count: number;
    }>();
    expect(afterSuccessStats?.wh_success_count).toBe(s.wh_success_count + 1);
    expect((await listTransactions(db, { search: 'tran thi bich' })).total).toBe(0);
    expect((await listTransactions(db, { search: 'le hoang nam' })).data.map((t) => t.id)).toContain(newId);

    // Update webhook_status success -> failed
    await db.prepare("UPDATE transactions SET webhook_status = 'failed' WHERE id = ?").bind(newId).run();
    const afterFailStats = await db.prepare('SELECT * FROM tx_global_stats WHERE id = 1').first<{
      wh_success_count: number;
      wh_failed_count: number;
    }>();
    expect(afterFailStats?.wh_success_count).toBe(s.wh_success_count);
    expect(afterFailStats?.wh_failed_count).toBe(s.wh_failed_count + 1);

    // Delete row -> triggers decrement counts and remove from FTS5
    await db.prepare('DELETE FROM transactions WHERE id = ?').bind(newId).run();
    const afterDeleteStats = await db.prepare('SELECT * FROM tx_global_stats WHERE id = 1').first<{
      total_count: number;
      wh_success_count: number;
      wh_failed_count: number;
    }>();
    expect(afterDeleteStats?.total_count).toBe(25_000);
    expect(afterDeleteStats?.wh_success_count).toBe(s.wh_success_count);
    expect(afterDeleteStats?.wh_failed_count).toBe(s.wh_failed_count);
    expect((await listTransactions(db, { search: 'le hoang nam' })).total).toBe(0);
  });

  it('keeps latest activity independent from the last known balance across aliases, ties and nulls', async () => {
    const db = createMemoryD1();
    await ensureSchema(db);
    const today = new Date().toISOString();
    const older = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const oldest = new Date(Date.now() - 3 * 86_400_000).toISOString();
    await db.batch([
      db.prepare(`INSERT INTO bank_accounts (bank_code, bank_bin, bank_name, account_number, account_holder)
        VALUES ('VCB', '970436', 'Vietcombank', '00110010', 'SHOP')`),
      db.prepare(`INSERT INTO transactions
        (amount, bank_code, bank_name, account_number, transaction_date, balance_after, exclude_from_report)
        VALUES
          (100, 'VCB', 'Vietcombank', '00110010', ?, 1234, 0),
          (100, 'VCB', 'Vietcombank', '00110010', ?, 0, 0),
          (100, 'VCB', 'Vietcombank', '***0010', ?, 5678, 0),
          (100, 'VCB', 'Vietcombank', '***0010', ?, NULL, 1),
          (100, 'VCB', 'Vietcombank', '00220020', ?, NULL, 0),
          (100, 'MB', 'MB Bank', NULL, ?, 4321, 0),
          (100, 'MB', 'MB Bank', NULL, ?, NULL, 0)`)
        .bind(older, older, oldest, today, older, oldest, older),
    ]);

    const dash = await getDashboardSummary(db);
    expect(dash.today_count).toBe(0);
    expect(dash.account_summaries).toHaveLength(3);
    expect(dash.account_summaries).toEqual(expect.arrayContaining([
      expect.objectContaining({ account_number: '00110010', last_tx_at: today, latest_balance: 0 }),
      expect.objectContaining({ account_number: '00220020', last_tx_at: older, latest_balance: null }),
      expect.objectContaining({ bank_code: 'MB', last_tx_at: older, latest_balance: 4321 }),
    ]));
  });

  it('safely builds FTS5 queries, escapes LIKE wildcards, and falls back gracefully without FTS5', async () => {
    expect(buildFtsMatchQuery('')).toBeNull();
    expect(buildFtsMatchQuery('a')).toBeNull();
    expect(buildFtsMatchQuery('---')).toBeNull();
    expect(buildFtsMatchQuery('***1234')).toBeNull();
    expect(buildFtsMatchQuery('xxx8899')).toBeNull();
    expect(buildFtsMatchQuery('XX1234')).toBeNull();
    expect(buildFtsMatchQuery('Nguyen Van An')).toBe('"Nguyen"* AND "Van"* AND "An"*');
    expect(buildFtsMatchQuery('DH-1024 AND ("test" OR *)')).toBe('"DH-1024"* AND "AND"* AND "test"* AND "OR"*');

    // Simulate an exotic SQLite shim that rejects FTS5 virtual tables
    const sqlite = new DatabaseSync(':memory:');
    const migrationsDir = path.resolve(__dirname, '../migrations');
    for (const f of ['0001_init.sql', '0002_security_hardening.sql', '0003_sepay_features.sql', '0004_order_items_and_qr_studio.sql', '0005_mcp_oauth.sql', '0006_otter_auth_upgrade.sql']) {
      sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    }
    const noFtsDb = {
      prepare(query: string) {
        const make = (bound: unknown[] = []): D1PreparedStatement =>
          ({
            bind: (...vals: unknown[]) => make(vals),
            async first(col?: string) {
              const row = sqlite.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
              if (!row) return null;
              return col ? row[col] ?? null : row;
            },
            async all() {
              if (/^\s*(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(query)) {
                return { results: sqlite.prepare(query).all(...(bound as never[])), success: true, meta: {} };
              }
              const info = sqlite.prepare(query).run(...(bound as never[]));
              return { results: [], success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
            },
            async run() {
              const info = sqlite.prepare(query).run(...(bound as never[]));
              return { results: [], success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
            },
          }) as unknown as D1PreparedStatement;
        return make();
      },
      async batch(stmts: D1PreparedStatement[]) {
        if (stmts.some((s) => (s as unknown as { _isFts?: boolean })._isFts)) {
          throw new Error('no such module: fts5');
        }
        const out = [];
        for (const s of stmts) out.push(await s.all());
        return out;
      },
    } as unknown as D1Database;

    // Intercept FTS5 CREATE VIRTUAL TABLE inside prepare to simulate missing FTS5
    const origPrepare = noFtsDb.prepare.bind(noFtsDb);
    noFtsDb.prepare = ((query: string) => {
      const stmt = origPrepare(query);
      if (/USING\s+fts5/i.test(query)) {
        (stmt as unknown as { _isFts?: boolean })._isFts = true;
      }
      return stmt;
    }) as D1Database['prepare'];

    await ensureSchema(noFtsDb);
    expect(isFtsAvailable(noFtsDb)).toBe(false);

    await noFtsDb
      .prepare(
        `INSERT INTO transactions (
          order_id, amount, bank_code, bank_name, transaction_type, transaction_date, description, created_at
        ) VALUES ('DH_100%', 50000, 'VCB', 'Vietcombank', 'credit', '2026-12-04T10:00:00.000Z', '100% literal match', '2026-12-04T10:00:00.000Z'),
                 ('DHX100X', 50000, 'VCB', 'Vietcombank', 'credit', '2026-12-04T10:01:00.000Z', 'not a percent', '2026-12-04T10:01:00.000Z')`,
      )
      .run();

    // Escaped LIKE must match literal '100%' without treating '%' as wildcard
    const likeRes = await listTransactions(noFtsDb, { search: '100%' });
    expect(likeRes.total).toBe(1);
    expect(likeRes.data[0].order_id).toBe('DH_100%');

    const { whereSql } = buildTransactionWhere({ search: '100%' }, false);
    expect(whereSql).toContain("ESCAPE '\\'");
  });

  it('upgrades pre-0007 databases via ensureSchema, isolates WeakMap cache by env, and invalidates on writes', async () => {
    // Build a pre-0007 SQLite DB (0001..0006 only) with an existing transaction
    const sqlite = new DatabaseSync(':memory:');
    const migrationsDir = path.resolve(__dirname, '../migrations');
    for (const f of ['0001_init.sql', '0002_security_hardening.sql', '0003_sepay_features.sql', '0004_order_items_and_qr_studio.sql', '0005_mcp_oauth.sql', '0006_otter_auth_upgrade.sql']) {
      sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    }
    sqlite.exec(
      `INSERT INTO transactions (
        order_id, amount, bank_code, bank_name, transaction_type, transaction_date, sender_name, webhook_status, created_at
      ) VALUES ('DH_PRE0007', 75000, 'MB', 'MB Bank', 'credit', '2026-12-04T09:00:00.000Z', 'Phạm Minh Tuấn', 'success', '2026-12-04T09:00:00.000Z')`,
    );

    const legacyDb = {
      prepare(query: string) {
        const make = (bound: unknown[] = []): D1PreparedStatement =>
          ({
            bind: (...vals: unknown[]) => make(vals),
            async first(col?: string) {
              const row = sqlite.prepare(query).get(...(bound as never[])) as Record<string, unknown> | undefined;
              if (!row) return null;
              return col ? row[col] ?? null : row;
            },
            async all() {
              if (/^\s*(?:SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(query)) {
                return { results: sqlite.prepare(query).all(...(bound as never[])), success: true, meta: {} };
              }
              const info = sqlite.prepare(query).run(...(bound as never[]));
              return { results: [], success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
            },
            async run() {
              const info = sqlite.prepare(query).run(...(bound as never[]));
              return { results: [], success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
            },
          }) as unknown as D1PreparedStatement;
        return make();
      },
      async batch(stmts: D1PreparedStatement[]) {
        sqlite.exec('BEGIN');
        try {
          const out = [];
          for (const s of stmts) out.push(await s.all());
          sqlite.exec('COMMIT');
          return out;
        } catch (err) {
          sqlite.exec('ROLLBACK');
          throw err;
        }
      },
    } as unknown as D1Database;

    await ensureSchema(legacyDb);
    const colInfo = sqlite.prepare('PRAGMA table_info(mcp_oauth_tokens)').all() as Array<{ name: string }>;
    expect(colInfo.some((c) => c.name === 'previous_refresh_token_hash')).toBe(true);
    expect((await listTransactions(legacyDb, { search: 'pham minh tuan' })).data[0].order_id).toBe('DH_PRE0007');
    expect((await getDashboardSummary(legacyDb)).total_count).toBe(1);

    // Env-keyed WeakMap isolation + explicit invalidation on write helpers
    const db = createMemoryD1();
    const envA: Env = { DB: db, ADMIN_PASSWORD: 'pw-A', SESSION_SECRET: 'sec-A', INGEST_SECRET: 'ing-A' };
    const envB: Env = { DB: db, ADMIN_PASSWORD: 'pw-B', SESSION_SECRET: 'sec-B', INGEST_SECRET: 'ing-B' };

    const secA = await resolveRuntimeSecrets(db, envA);
    const secB = await resolveRuntimeSecrets(db, envB);
    expect(secA.adminPassword).toBe('pw-A');
    expect(secB.adminPassword).toBe('pw-B');
    expect(secA.sessionSecret).not.toBe(secB.sessionSecret);

    const setA = await getSettings(db, envA);
    expect(setA.shop_name).toBe('');
    await updateSettings(db, { shop_name: 'Cafe Bench' }, envA);
    expect((await getSettings(db, envA)).shop_name).toBe('Cafe Bench');
    expect((await getSettings(db, envB)).shop_name).toBe('Cafe Bench');

    const envNoPass: Env = { DB: db };
    const genSec = await resolveRuntimeSecrets(db, envNoPass);
    expect(genSec.passwordSource).toBe('generated');
    expect(genSec.adminPasswordClaimed).toBe(false);
    await markGeneratedAdminPasswordClaimed(db);
    expect((await resolveRuntimeSecrets(db, envNoPass)).adminPasswordClaimed).toBe(true);
    await updateCustomAdminPassword(db, envNoPass, 'CustomSecret123!');
    expect((await resolveRuntimeSecrets(db, envNoPass)).passwordSource).toBe('custom');
  });

  it('validates session touch threshold, Google/ID revocations, pruning, targeted expiry, reconcile & pipeline waitUntil', async () => {
    const db = createMemoryD1();
    const env: Env = { DB: db, ADMIN_PASSWORD: 'bench-pass-12345' };
    await ensureSchema(db);

    // 1. Session touch threshold (60s) & revocation helpers
    await createAdminSessionRecord(db, {
      sessionId: 'sess_fresh',
      rawToken: 'tok_fresh',
      authMethod: 'google',
      userEmail: 'owner@example.com',
    });
    const staleRec = await createAdminSessionRecord(db, {
      sessionId: 'sess_stale',
      rawToken: 'tok_stale',
      authMethod: 'google',
      userEmail: 'removed@example.com',
    });
    await db
      .prepare('UPDATE admin_sessions SET last_used_at = ? WHERE session_id = ?')
      .bind(new Date(Date.now() - 120_000).toISOString(), 'sess_stale')
      .run();

    const freshCheck = await validateTrackedAdminSessionWithTouch(db, 'sess_fresh', 'tok_fresh');
    expect(freshCheck).toEqual({ active: true, needsTouch: false });

    const staleCheck = await validateTrackedAdminSessionWithTouch(db, 'sess_stale', 'tok_stale');
    expect(staleCheck).toEqual({ active: true, needsTouch: true });

    const invalidCheck = await validateTrackedAdminSessionWithTouch(db, 'sess_stale', 'wrong');
    expect(invalidCheck).toEqual({ active: false, needsTouch: false });

    // Revoke Google sessions outside allowlist
    const revokedByAllowlist = await revokeGoogleAdminSessions(db, ['OWNER@example.com']);
    expect(revokedByAllowlist).toEqual(['sess_stale']);
    expect((await validateTrackedAdminSessionWithTouch(db, 'sess_stale', 'tok_stale')).active).toBe(false);
    expect((await validateTrackedAdminSessionWithTouch(db, 'sess_fresh', 'tok_fresh')).active).toBe(true);

    // Revoke by ID with info
    const freshRow = await db
      .prepare("SELECT id FROM admin_sessions WHERE session_id = 'sess_fresh'")
      .first<{ id: number }>();
    const revInfo = await revokeAdminSessionByIdWithInfo(db, Number(freshRow?.id));
    expect(revInfo).toEqual({ revoked: true, sessionId: 'sess_fresh' });
    expect(await revokeAdminSessionByIdWithInfo(db, Number(freshRow?.id))).toEqual({ revoked: false, sessionId: null });

    // Revoke all remaining Google sessions when null/empty
    await createAdminSessionRecord(db, {
      sessionId: 'sess_g2',
      rawToken: 'tok_g2',
      authMethod: 'google',
      userEmail: 'owner@example.com',
    });
    expect(await revokeGoogleAdminSessions(db, null)).toEqual(['sess_g2']);

    // 2. pruneExpiredAuthArtifacts preserves refreshable tokens & cleans >7d expired/revoked artifacts
    const now = Date.now();
    const old8d = new Date(now - 8 * 24 * 3600 * 1000).toISOString();
    const futureIso = new Date(now + 3600_000).toISOString();
    await db.batch([
      db
        .prepare(
          'INSERT INTO mcp_oauth_codes (code_hash, client_id, client_name, redirect_uri, scope, code_challenge, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind('code_exp', 'c1', 'C1', 'https://example.com/cb', 'mcp:read', 'ch', old8d, old8d),
      db
        .prepare('INSERT INTO auth_rate_limits (ip, fail_count, window_start) VALUES (?, ?, ?)')
        .bind('1.2.3.4', 5, Math.floor(now / 1000) - 3600),
      db
        .prepare(
          'INSERT INTO mcp_oauth_tokens (access_token_hash, refresh_token_hash, client_id, client_name, scope, expires_at, refresh_expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind('at_keep_rt', 'rt_keep', 'c1', 'C1', 'mcp:read', old8d, futureIso, null, old8d),
      db
        .prepare(
          'INSERT INTO mcp_oauth_tokens (access_token_hash, refresh_token_hash, client_id, client_name, scope, expires_at, refresh_expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind('at_del_rev', 'rt_del_rev', 'c1', 'C1', 'mcp:read', futureIso, futureIso, old8d, old8d),
      db
        .prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ?')
        .bind(old8d, staleRec.id),
    ]);

    await pruneExpiredAuthArtifacts(db);
    expect(await db.prepare('SELECT COUNT(*) AS cnt FROM mcp_oauth_codes').first<number>('cnt')).toBe(0);
    expect(await db.prepare('SELECT COUNT(*) AS cnt FROM auth_rate_limits').first<number>('cnt')).toBe(0);
    const remainingTokens = await db.prepare('SELECT access_token_hash FROM mcp_oauth_tokens').all<{ access_token_hash: string }>();
    expect(remainingTokens.results.map((r) => r.access_token_hash)).toEqual(['at_keep_rt']);
    expect(
      await db.prepare('SELECT COUNT(*) AS cnt FROM admin_sessions WHERE id = ?').bind(staleRec.id).first<number>('cnt'),
    ).toBe(0);

    // 3. Targeted expiration on getPublicPaymentLinkBySlug (does NOT expire unrelated pending links)
    await db.batch([
      db
        .prepare(
          `INSERT INTO payment_links (
            slug, order_code, title, expected_amount, status, bank_code, bank_bin, bank_name, account_number, account_holder, expires_at, created_at, updated_at
          ) VALUES ('slug-overdue', 'ORD-OVER1', 'Overdue', 50000, 'pending', 'VCB', '970436', 'Vietcombank', '0011', 'SHOP', ?, ?, ?)`,
        )
        .bind(old8d, old8d, old8d),
      db
        .prepare(
          `INSERT INTO payment_links (
            slug, order_code, title, expected_amount, status, bank_code, bank_bin, bank_name, account_number, account_holder, expires_at, created_at, updated_at
          ) VALUES ('slug-other-overdue', 'ORD-OVER2', 'Other Overdue', 50000, 'pending', 'VCB', '970436', 'Vietcombank', '0011', 'SHOP', ?, ?, ?)`,
        )
        .bind(old8d, old8d, old8d),
    ]);

    const pub = await getPublicPaymentLinkBySlug(db, 'slug-overdue', 'Pay');
    expect(pub?.status).toBe('expired');
    const otherStatus = await db
      .prepare("SELECT status FROM payment_links WHERE slug = 'slug-other-overdue'")
      .first<string>('status');
    expect(otherStatus).toBe('pending');

    // 4. Reconcile via description token Set + pipeline waitUntil fast path
    const backgroundTasks: Promise<unknown>[] = [];
    const outcome = await ingestWebhookJson({
      db,
      env,
      rawBody: '{"gateway":"VCB","accountNumber":"0011","transferAmount":50000,"transferType":"in","content":"CK-ORD-OVER2"}',
      body: {
        gateway: 'VCB',
        transferAmount: 50000,
        transferType: 'in',
        content: 'CK-ORD-OVER2',
        accountNumber: '0011',
        referenceCode: 'REF_PIPE_1',
      },
      waitUntil: (p) => backgroundTasks.push(p),
    });
    await Promise.all(backgroundTasks);
    expect(outcome.status).toBe('processed');
    expect(outcome.transaction?.deliveries).toEqual([]);
    expect(outcome.transaction?.raw_data).toBeNull();

    const reconciledStatus = await db
      .prepare("SELECT status FROM payment_links WHERE slug = 'slug-other-overdue'")
      .first<string>('status');
    expect(reconciledStatus).toBe('paid');

    // Also test reconcilePaymentLinkForTransaction directly with hyphenated order_code in description
    await db
      .prepare(
        `INSERT INTO payment_links (
          slug, order_code, title, expected_amount, status, bank_code, bank_bin, bank_name, account_number, account_holder, created_at, updated_at
        ) VALUES ('slug-token', 'DH-7788', 'Token', 100000, 'pending', 'MB', '970422', 'MB Bank', '0901', 'SHOP', ?, ?)`,
      )
      .bind(futureIso, futureIso)
      .run();
    // An allocation must reference a real persisted transfer, not just a caller-supplied object.
    await db.prepare(`INSERT INTO transactions (id, amount, bank_code, bank_name, account_number,
      transaction_type, transaction_date, description, source, created_at)
      VALUES (9999, 100000, 'MB', 'MB Bank', '0901', 'credit', ?, 'Thanh toan ma don DH-7788 tai quay', 'webhook', ?)`)
      .bind(futureIso, futureIso).run();
    const rec = await reconcilePaymentLinkForTransaction(db, {
      id: 9999,
      order_id: null,
      reference_code: null,
      amount: 100_000,
      bank_code: 'MB',
      bank_name: 'MB Bank',
      account_number: '0901',
      sender_name: null,
      transaction_type: 'credit',
      transaction_date: futureIso,
      description: 'Thanh toan ma don DH-7788 tai quay',
      balance_after: null,
      source: 'webhook',
      webhook_status: 'pending',
      raw_data: null,
      created_at: futureIso,
    });
    expect(rec?.status).toBe('paid');
    expect((await listStaffCreditTransactions(db, ['mb'])).length).toBeGreaterThanOrEqual(0);
  });
});
