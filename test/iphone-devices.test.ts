import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { IPHONE_SCHEMA } from '../src/worker/iphone-schema';
import { createWebhook } from '../src/worker/db';
import { sha256Hex } from '../src/worker/crypto';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';

const base = 'https://shop.example';
const devices = '/api/admin/iphone-devices', ingress = '/api/ingest/iphone';
const legacy = '/api/ingest/webhook', header = 'X-PP-Device-Key';
const message = 'ACB trân trọng thông báo tài khoản 10203040 của Quý khách đã thay đổi số dư: Số dư mới là: 15,250,000.00 VND. Giao dịch mới nhất:Ghi có +250,000.00 VND. Nội dung giao dịch: PHIEU PP0000000042123456 GD 6259TESTREF00001 261126-14:20:10.';
const message2 = message.replace('6259TESTREF00001', '6259TESTREF00002');
let env: Env;
let cookie: string;

function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return worker.fetch(new Request(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { origin: base, 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
}
const payload = (event_id = 'phone-event-1', text = message) => ({ event_id, message: text });
const send = (key: string, event_id?: string, text?: string) => call(ingress, payload(event_id, text), { [header]: key });
async function create(name = 'Quầy 1', bank_account_id = 1) {
  const res = await call(devices, { name, bank_account_id }, { cookie });
  expect(res.status).toBe(201);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  return await res.json() as { id: number; key: string };
}
async function inbox() {
  const res = await call(devices, undefined, { cookie });
  expect(res.status).toBe(200);
  return await res.json() as { devices: Record<string, unknown>[]; observations: Record<string, unknown>[] };
}
async function expectStatus(response: Promise<Response>, status: string) {
  const result = await response;
  expect(result.status).toBe(202);
  expect(await result.json()).toEqual({ status });
}

beforeEach(async () => {
  env = { DB: createMemoryD1(), ADMIN_PASSWORD: 'test-admin-synthetic',
    SESSION_SECRET: 'test-session-local-only', INGEST_SECRET: 'test-global-ingest-only' };
  const login = await call('/api/auth/login', { password: env.ADMIN_PASSWORD });
  cookie = login.headers.get('set-cookie')!.split(';')[0];
  for (const [bank, number] of [['ACB', '10203040'], ['ACB', '55203040'], ['VCB', '10203040']]) {
    await env.DB.prepare(`INSERT INTO bank_accounts (bank_code,bank_bin,bank_name,account_number,account_holder)
      VALUES (?, '970416', ?, ?, 'TEST')`).bind(bank, bank, number).run();
  }
});
afterEach(() => vi.restoreAllMocks());

describe('iPhone: unverified, write-only per-device inbox', () => {
  it('keeps migration aligned and safe to apply twice', async () => {
    const sql = readFileSync(new URL('../migrations/0017_iphone_devices.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(sql.replace(/^--.*$/gm, '').split(';').map(s => s.trim()).filter(Boolean)).toEqual(IPHONE_SCHEMA);
    await env.DB.exec(sql);
    await env.DB.exec(sql);
    expect((await inbox()).devices).toEqual([]);
  });

  it('requires admin + same-origin; returns random keys once, stores only hashes', async () => {
    const body = { name: 'Test', bank_account_id: 1 };
    expect((await call(devices, body)).status).toBe(401);
    expect((await call(devices, body, { cookie, origin: 'https://other.invalid' })).status).toBe(401);
    expect((await call(devices, { ...body, name: '' }, { cookie })).status).toBe(400);
    expect((await call(devices, { ...body, bank_account_id: 42 }, { cookie })).status).toBe(422);
    const a = await create(), b = await create('Quầy 2');
    expect(a.key).toMatch(/^ppi_[0-9a-f]{64}$/);
    expect(b.key).not.toBe(a.key);
    const db = await env.DB.prepare('SELECT * FROM iphone_devices WHERE id=?').bind(a.id).first();
    expect(JSON.stringify(db)).not.toContain(a.key);
    expect(db?.key_hash).toBe(await sha256Hex(a.key));
    const result = await inbox();
    expect(result.devices).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/ppi_|key_hash|10203040|account_number/);
    expect(JSON.stringify(result)).not.toContain(await sha256Hex(a.key));
    expect((await call(devices + '/' + a.id + '/revoke', {}, { cookie, origin: 'https://other.invalid' })).status).toBe(401);
  });

  it('never accepts a global/admin key here or phone credentials on legacy ingest, admin or dashboard', async () => {
    const { key } = await create();
    expect((await send(env.INGEST_SECRET!)).status).toBe(401);
    expect((await call(ingress, payload(), { cookie, 'X-Api-Key': env.INGEST_SECRET! })).status).toBe(401);
    expect((await call(legacy, payload(), { 'X-Api-Key': key })).status).toBe(401);
    expect((await call(legacy, payload(), { [header]: key })).status).toBe(401);
    for (const path of [devices, '/api/dashboard', '/api/settings']) {
      expect((await call(path, undefined, { [header]: key, Authorization: 'Bearer ' + key })).status).toBe(401);
    }
    expect((await call(devices + '/1/revoke', {}, { [header]: key })).status).toBe(401);
    expect((await call(ingress, undefined, { [header]: key })).status).toBe(405);
    expect((await call(ingress + '?key=never-here', payload(), { [header]: key })).status).toBe(400);
  });

  it('isolates a revoked phone and its IP throttle from another phone and ordinary bank ingest', async () => {
    const a = await create(), b = await create('Quầy 2');
    expect((await call(devices + '/' + a.id + '/revoke', {}, { cookie })).status).toBe(200);
    for (let i = 0; i < 8; i++) expect((await send(a.key)).status).toBe(401);
    expect((await send(a.key)).status).toBe(429);
    await expectStatus(send(b.key), 'review');
    expect((await call(legacy, payload(), { 'X-Api-Key': env.INGEST_SECRET! })).status).toBe(200);
    expect((await inbox()).devices.find(d => d.id === a.id)?.revoked_at).toBeTruthy();
  });

  it('binds one full account at the selected bank; no masks, aliases, debits, batches or field injection', async () => {
    const { key } = await create();
    const sameDigits = await create('Other', 3);
    expect((await send(sameDigits.key)).status).toBe(422);
    for (const text of [message.replace('10203040', '55203040'), message.replace('10203040', 'xxxx3040'),
      message.replace('10203040', '102030400'), message.replace('Ghi có +', 'Ghi nợ -'),
      'Agribank: 20:59 26/11/2026 Tài khoản 123456789: +20,000VND.\n(TPBank): 26/11/26;21:00TK: 10203040PS:+20.000VND']) {
      expect((await send(key, 'event-12345', text)).status).toBe(422);
    }
    expect((await call(ingress, { ...payload(), amount: 100, source: 'webhook' }, { [header]: key })).status).toBe(400);
    expect((await send(key, 'short')).status).toBe(400);
    expect((await send(key, 'event-123', 'A'.repeat(4097))).status).toBe(400);
    expect((await send(key, 'event-123', 'A'.repeat(25000))).status).toBe(413);
    expect((await call(ingress, payload(), { [header]: key, 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await inbox()).observations).toHaveLength(0);
  });

  it('revokes access when the configured account changes or is removed', async () => {
    const { key } = await create();
    await env.DB.prepare("UPDATE bank_accounts SET account_number='99112233' WHERE id=1").run();
    expect((await send(key)).status).toBe(401);
    await env.DB.prepare('DELETE FROM bank_accounts WHERE id=1').run();
    await env.DB.prepare("INSERT INTO bank_accounts(id,bank_code,bank_bin,bank_name,account_number,account_holder) VALUES (1,'ACB','970416','ACB','10203040','TEST')").run();
    expect((await send(key)).status).toBe(401);
  });

  it('coalesces a real bank reference across phones; retries cannot reuse a device event for changed facts', async () => {
    const a = await create(), b = await create('Second');
    await expectStatus(send(a.key), 'review');
    await expectStatus(send(a.key), 'duplicate');
    await expectStatus(send(b.key, 'event-222'), 'duplicate');
    expect((await send(b.key, 'event-222', message2)).status).toBe(409);
    expect((await send(a.key, 'event-333', message.replace('+250,000', '+300,000'))).status).toBe(409);
    const list = await inbox();
    expect(list.observations).toHaveLength(1);
    expect(list.observations[0]).toMatchObject({ amount: 250000, reference_tail: '0001', account_last4: '3040' });
    expect(list.devices.every(d => d.last_seen_at)).toBe(true);
    const rows = await env.DB.prepare('SELECT * FROM iphone_observations').all();
    expect(JSON.stringify(rows.results)).not.toMatch(/6259TESTREF|PP0000000042123456|PHIEU|phone-event/);
    expect(JSON.stringify(list)).not.toMatch(/6259TESTREF|PP0000000042123456|PHIEU|phone-event|_hash|10203040/);
  });

  it('preserves distinct references, distinct accounts and equal no-reference notices', async () => {
    const a = await create(), b = await create('Second'), c = await create('Other', 2);
    await expectStatus(send(a.key), 'review');
    await expectStatus(send(b.key, undefined, message2), 'review');
    await expectStatus(send(c.key, undefined, message.replace('10203040', '55203040')), 'review');
    const noRef = 'ACB: TK 10203040 +250.000 VND ND: PP0000000042123456';
    await expectStatus(send(a.key, 'fresh-111', noRef), 'review');
    await expectStatus(send(b.key, 'fresh-111', noRef), 'review');
    await expectStatus(send(a.key, 'fresh-222', noRef), 'review');
    await expectStatus(send(a.key, 'fresh-222', noRef), 'duplicate');
    expect((await inbox()).observations).toHaveLength(6);
  });

  it('does not write ledger, staff proof, outbound, or payment links for any phone notification', async () => {
    const { key } = await create();
    await createWebhook(env.DB, { url: 'https://example.invalid/no', name: 'test', is_active: true });
    const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not send'));
    await expectStatus(send(key), 'review');
    for (const table of ['transactions', 'inbound_events', 'payment_allocations', 'staff_credit_proofs', 'webhook_deliveries']) {
      expect(await env.DB.prepare('SELECT count(*) AS n FROM ' + table).first('n')).toBe(0);
    }
    expect(outbound).not.toHaveBeenCalled();
  });

  it('caps valid attempts per phone without rejecting a 100-event sample', async () => {
    const a = await create(), b = await create('Second');
    for (let i = 0; i < 120; i++) await expectStatus(send(a.key, 'phone-attempt-' + i), i ? 'duplicate' : 'review');
    expect((await send(a.key)).status).toBe(429);
    await expectStatus(send(b.key), 'duplicate');
    expect((await inbox()).observations).toHaveLength(1);
  });

  it('only encodes static help in the local QR, never the API key or a dynamic app page', () => {
    const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const ui = read('src/client/views/IphoneDevices.tsx');
    expect(ui).toContain("window.location.origin + '/iphone-setup/'");
    expect(ui).toContain('QRCode.toDataURL(help,');
    expect(ui).not.toMatch(/ingest_api_key|sessionStorage|localStorage|location\.href/);
    const help = read('public/iphone-setup/index.html');
    const sample = 'https://www.icloud.com/shortcuts/f3495ec4ce6a4e509ebf2fed636c88d7';
    expect(help).toContain('href="' + sample + '"');
    expect(ui).toContain('href="' + sample + '"');
    expect(help.replace(sample, '')).not.toMatch(/<script|<form|<link|ppi_|pp_live_|https?:\/\//i);
    expect(help).toContain("img-src 'self'");
    expect(help).toContain('/api/ingest/webhook');
    expect(help).not.toMatch(/event_id|X-PP-Device-Key/);
    expect(ui).toContain("guide + 'device.html'");
    const deviceHelp = read('public/iphone-setup/device.html');
    expect(deviceHelp).toContain('/api/ingest/iphone');
    expect(deviceHelp).not.toMatch(/<script|<img|<form|<link|ppi_|pp_live_|https?:\/\//i);
    expect([...help.matchAll(/<img [^>]*src="([^"]+)"/gi)].map(match => match[1])).toEqual([
      '../anh-thong-bao-iphone.png', '../hd-cau-hinh-nhan-thong-bao-iphone.png',
    ]);
    expect(read('public/sw.js')).toContain("pathname.startsWith('/iphone-setup')");
  });
});

it('groups complete ACB push replays without using amount alone or inventing a bank reference', async () => {
  const a = await create(), b = await create('Other phone'), c = await create('Other account', 2);
  const sms = 'TK 10203040(VND) + 2,000 luc 22:19 01/12/2026. So du 74,611. GD: GHI NO DH1234';
  await expectStatus(send(a.key, 'acb-sms-01', sms), 'review');
  await expectStatus(send(a.key, 'acb-sms-02', sms), 'duplicate');
  await expectStatus(send(b.key, 'acb-sms-03', sms.replace('(VND)', '( VND )')), 'duplicate');
  expect((await send(b.key, 'acb-sms-03', sms.replace('74,611', '76,611'))).status).toBe(409);
  await expectStatus(send(a.key, 'acb-sms-04', sms.replace('74,611', '76,611')), 'review');
  await expectStatus(send(a.key, 'acb-sms-05', sms.replace('22:19', '22:20')), 'review');
  await expectStatus(send(a.key, 'acb-sms-06', sms.replace('DH1234', 'DH1235')), 'review');
  await expectStatus(send(c.key, 'acb-sms-07', sms.replace('10203040', '55203040')), 'review');
  const debit = sms.replace('+', '-').replace('GHI NO', 'CREDIT');
  expect((await send(a.key, 'acb-sms-08', debit)).status).toBe(422);
  const weak = sms.replace(' So du 74,611.', '');
  await expectStatus(send(a.key, 'acb-sms-09', weak), 'review');
  await expectStatus(send(b.key, 'acb-sms-10', weak), 'review');
  const seconds = sms.replace('luc 22:19', 'lúc 22:19:31').replace('So du', 'Số dư');
  await expectStatus(send(a.key, 'acb-sms-11', seconds), 'review');
  await expectStatus(send(b.key, 'acb-sms-12', seconds.normalize('NFD')), 'duplicate');
  const list = await inbox();
  expect(list.observations).toHaveLength(8);
  expect(list.observations.every(row => !row.reference_tail)).toBe(true);
  expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first('n')).toBe(0);
});
