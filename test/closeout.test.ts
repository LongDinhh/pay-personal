import { beforeEach, expect, it } from 'vitest';
import { parseCsvRows } from '../src/shared/csv';
import type { CloseoutReport } from '../src/shared/closeout';
import type { Env } from '../src/worker/env';
import worker from '../src/worker/index';
import { createMemoryD1 } from './helpers/d1-sqlite';

const range = { account_id: '1', from: '2026-12-12T22:00', to: '2026-12-13T02:00' };
let env: Env;
let cookie: string;

function request(params = {}, csv = false, headers: Record<string, string> = { cookie }) {
  const query = new URLSearchParams({ ...range, ...params });
  return worker.fetch(new Request(`https://pay.test/api/closeout${csv ? '/export.csv' : ''}?${query}`, { headers }), env);
}
async function report(params = {}) {
  const result = await request(params);
  expect(result.status).toBe(200);
  return await result.json() as CloseoutReport;
}

beforeEach(async () => {
  env = { DB: createMemoryD1(), ADMIN_PASSWORD: 'fixture-admin', SESSION_SECRET: 'fixture-session' } as Env;
  const login = await worker.fetch(new Request('https://pay.test/api/auth/login', {
    method: 'POST', body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    headers: { 'Content-Type': 'application/json' },
  }), env);
  expect(login.status).toBe(200);
  cookie = login.headers.get('set-cookie')!.split(';')[0];
  await env.DB.exec(`
    INSERT INTO bank_accounts (id,bank_code,bank_bin,bank_name,account_number,account_holder) VALUES
      (1,'VCB','970436','VCB','00123456789','QUAY A'),
      (2,'VCB','970436','VCB','00993456789','QUAY B');
    INSERT INTO transactions
      (id, bank_code, account_number, bank_name, transaction_type, transaction_date, amount, source,
       exclude_from_report, order_id, reference_code, description, webhook_status) VALUES
      (1,'VCB','00123456789','VCB','credit','2026-12-12T15:00:00Z',100000,'webhook',0,'DH01','0001','Trà, "đá"','failed'),
      (2,'VCB','00123456789','VCB','credit','2026-12-13T00:00:00+07:00',50000,'email',0,'DH01','0002','=1+1','no_endpoint'),
      (3,'VCB','00123456789','VCB','debit','2026-12-12T18:59:59.999Z',75000,'webhook',0,NULL,'0003','Chi','pending'),
      (4,'VCB','00123456789','VCB','credit','2026-12-13T02:00:00+07:00',9,'webhook',0,NULL,NULL,'end','pending'),
      (5,'VCB','00123456789','VCB','credit','2026-12-12T21:59:59.999+07:00',9,'email',0,NULL,NULL,'before','pending'),
      (6,'VCB','00993456789','VCB','credit','2026-12-12T16:00:00Z',333,'email',0,NULL,NULL,'B','pending'),
      (7,'VCB','***6789','VCB','credit','2026-12-12T16:00:00Z',9,'email',0,NULL,NULL,'masked','pending'),
      (8,'ACB','00123456789','ACB','credit','2026-12-12T16:00:00Z',9,'email',0,NULL,NULL,'other bank','pending'),
      (9,'VCB','00123456789','VCB','credit','2026-12-12T16:00:00Z',9,'manual',0,NULL,NULL,'manual','pending'),
      (10,'VCB','00123456789','VCB','debit','2026-12-12T16:00:00Z',9,'debt',0,NULL,NULL,'debt','pending'),
      (11,'VCB','00123456789','VCB','credit','2026-12-12T16:00:00Z',9,'import',0,NULL,NULL,'import','pending'),
      (12,'VCB','00123456789','VCB','credit','2026-12-12T16:00:00Z',9,'webhook',1,NULL,NULL,'hidden','pending'),
      (13,'VCB','00123456789','VCB','credit','2026-12-12T16:00:00Z',9,'simulation',0,NULL,NULL,'simulated','pending');
  `);
});

it('scopes by full account and VN [from,to), counting each installment and the complete scope, not a page', async () => {
  const a = await report({ limit: '1', page: '2' });
  expect(a).toMatchObject({
    account: { id: 1, bank_code: 'VCB', account_number: '00123456789' },
    from: '2026-12-12T15:00:00.000Z', to: '2026-12-12T19:00:00.000Z',
    total: 3, received: 150000, received_count: 2, spent: 75000, spent_count: 1,
    rows: [{ id: 2, order_id: 'DH01', source: 'email', occurred_at: '2026-12-12T17:00:00.000Z' }],
  });
  expect((await report()).rows.map(r => r.id)).toEqual([3, 2, 1]);
  expect(await report({ account_id: '2' })).toMatchObject({ total: 1, received: 333, spent: 0 });
  expect(await report({ from: range.to, to: '2026-12-13T03:00' })).toMatchObject({ total: 1, received: 9 });
  expect(await report({ from: '2026-12-13T03:00', to: '2026-12-13T04:00' })).toMatchObject({
    total: 0, received_count: 0, spent_count: 0, received: 0, spent: 0, rows: [],
  });
});

it('exports the whole filtered shift, not only a page, and preserves references and safe cell text', async () => {
  const res = await request({ limit: '1', page: '2' }, true);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/csv');
  expect(res.headers.get('cache-control')).toContain('no-store');
  const raw = await res.text();
  expect(raw).toContain(`"'=1+1"`); // parseCsvRows intentionally removes the neutralizing apostrophe.
  const [, ...csv] = parseCsvRows(raw);
  expect(csv.map(row => row[0])).toEqual(['3', '2', '1']);
  expect(csv[1]).toEqual(['2', '2026-12-13 00:00:00.000', 'VCB', '00123456789', '50000', '0', 'email', 'DH01', '0002', '=1+1']);
  expect(csv[2][9]).toBe('Trà, "đá"');
  expect(csv.reduce((sum, r) => sum + Number(r[4]) - Number(r[5]), 0)).toBe(75000);
});

it('rejects unauthorized reads, invalid account IDs, invalid local dates, and reversed or unbounded requests', async () => {
  for (const csv of [true, false]) {
    expect((await request({}, csv, {})).status).toBe(401);
    expect((await request({ account_id: '9' }, csv)).status).toBe(404);
    for (const input of [{ account_id: '' }, { account_id: '1.1' }, { from: '2026-02-30T12:00' },
      { from: '2026-12-12T23:00Z' }, { from: range.to }, { to: '' }, { limit: '101' }, { page: '0' }]) {
      expect((await request(input, csv)).status).toBe(400);
    }
  }
});

it('exports exactly 5,000 rows and explicitly refuses a larger CSV while the full totals remain available', async () => {
  await env.DB.exec(`
    WITH RECURSIVE counter(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM counter WHERE i < 4997)
    INSERT INTO transactions (bank_code, account_number, bank_name, transaction_type, transaction_date, amount, source)
    SELECT 'VCB','00123456789','VCB','credit','2026-12-12T17:00:00Z',1,'email' FROM counter;
  `);
  const csv = await request({}, true);
  expect(csv.status).toBe(200);
  expect(parseCsvRows(await csv.text())).toHaveLength(5001);
  await env.DB.prepare('UPDATE transactions SET exclude_from_report=0 WHERE id=12').run();
  const tooLarge = await request({}, true);
  expect(tooLarge.status).toBe(413);
  expect(await tooLarge.text()).toContain('5.000');
  expect(await report({ page: '201' })).toMatchObject({ total: 5001, received: 155006, rows: [{ id: 1 }] });
}, 30000);
