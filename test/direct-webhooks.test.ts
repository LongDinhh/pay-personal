import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryD1 } from './helpers/d1-sqlite';
import type { Env } from '../src/worker/env';
import worker from '../src/worker/index';

const base = 'https://shop.example';
const token = 'synthetic-lark-token';
const secret = 'test-only-config-secret-key';
const bank = {
  bank_code: 'ACB', account_number: '0012345678', amount: 150000, transaction_type: 'credit',
  description: 'Chuyen khoan LDP1301 FT12345', order_id: 'LDP1301',
  reference_code: 'BANK-123456', transaction_date: '2026-12-13T08:43:00+07:00',
};
const lark = {
  name: 'Nhóm test', url: 'https://open.larksuite.com/open-apis/bot/v2/hook/' + token,
  payload_format: 'lark', auth_type: 'none', filter_banks: ['ACB'], filter_account: bank.account_number,
};
const shop = 'https://store.example/callback/only-for-fixtures';
const ladi = { ...lark, url: undefined,
  name: 'Ecom', payload_format: 'ladipage', code_prefixes: ['LDP'], filter_type: 'credit', only_with_code: true };
let env: Env;
let cookie: string;
const mockFetch = () => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ code: 0 }));
let post: ReturnType<typeof mockFetch>;

async function call(path: string, data?: object, method = data ? 'POST' : 'GET') {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: base };
  if (path === '/api/ingest/webhook') headers['X-Api-Key'] = env.INGEST_SECRET!;
  else if (cookie) headers.Cookie = cookie;
  return worker.fetch(new Request(base + path, { method, headers, body: data && JSON.stringify(data) }), env);
}

async function create(input: object) {
  const res = await call('/api/webhooks', input);
  expect(res.status).toBe(201);
  const text = await res.text();
  for (const value of [token, secret, 'only-for-fixtures']) expect(text).not.toContain(value);
  const rule = JSON.parse(text).data;
  if (rule.payload_format === 'lark' || rule.payload_format === 'ladipage') {
    expect(rule.is_active).toBe(false);
    const activate = await call('/api/webhooks/' + rule.id, { is_active: true }, 'PUT');
    expect(activate.status).toBe(200);
    expect(await activate.text()).not.toContain('only-for-fixtures');
  }
  return rule.id as number;
}

async function ingest(patch: object = {}) {
  const res = await call('/api/ingest/webhook', { ...bank, ...patch });
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toContain(token);
  expect(text).not.toContain('only-for-fixtures');
  return JSON.parse(text);
}

beforeEach(async () => {
  cookie = '';
  env = { DB: createMemoryD1(), LADIPAGE_WEBHOOK_URL: shop, ADMIN_PASSWORD: 'admin-for-test', SESSION_SECRET: 'test-only-session',
    INGEST_SECRET: 'pp_live_local_only_fixture' };
  post = mockFetch();
  const login = await call('/api/auth/login', { password: env.ADMIN_PASSWORD });
  cookie = login.headers.get('set-cookie')!.split(';')[0];
});
afterEach(() => { vi.restoreAllMocks(); });

describe('Pay Personal → Lark Custom Bot', () => {
  it('signs only at send time and does not retain the URL, signature or raw provider response in deliveries', async () => {
    const id = await create({ ...lark, auth_type: 'hmac', secret_key: secret });
    const edit = await call('/api/webhooks/' + id, { name: 'Nhóm A' }, 'PUT');
    expect(edit.status).toBe(200);
    post.mockImplementationOnce(async () => Response.json({ code: 19021, StatusCode: 0, msg: token }));
    await ingest({ balance_after: 4567890 });
    expect(post).toHaveBeenCalledTimes(1);
    const [target, init] = post.mock.calls[0];
    expect(target).toBe(lark.url);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(new Headers(init!.headers).get('X-SePay-Signature')).toBeNull();
    const payload = JSON.parse(String(init!.body));
    expect(payload.sign).toBe(createHmac('sha256', payload.timestamp + '\n' + secret).digest('base64'));
    expect(payload.content.text).toContain('Tiền vào');
    for (const text of ['Số dư', bank.description, bank.account_number, bank.order_id]) {
      expect(payload.content.text).not.toContain(text);
    }
    const log = await (await call('/api/deliveries')).text();
    const rules = await (await call('/api/webhooks')).text();
    for (const value of [token, secret, payload.sign]) expect(log + rules + await edit.clone().text()).not.toContain(value);
    const row = JSON.parse(log).data[0];
    expect(row).toMatchObject({ status: 'pending', response_code: 200, error_code: 'INVALID_LARK_ACK' });
    const retry = await call('/api/deliveries/' + row.id + '/retry', {});
    expect(JSON.parse(await retry.text()).data.status).toBe('success');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('respects direction, opt-in balance and exact account including leading zeros', async () => {
    await create({ ...lark, filter_type: 'debit', custom_template: 'summary_balance' });
    await ingest();
    await ingest({ reference_code: 'BANK2', transaction_type: 'debit', account_number: '9' + bank.account_number });
    expect(post).not.toHaveBeenCalled();
    await ingest({ reference_code: 'BANK3', transaction_type: 'debit', balance_after: 0 });
    expect(post).toHaveBeenCalledTimes(1);
    const message = JSON.parse(String(post.mock.calls[0][1]!.body));
    expect(message).not.toHaveProperty('sign');
    expect(message.content.text).toContain('Số dư: 0');
    expect(message.content.text).toContain('Tiền ra');
  });

  it('handles Lark test replies and labels samples without sending any real transaction', async () => {
    const id = await create(lark);
    for (const [response, ok] of [[Response.json({ StatusCode: 0 }), true],
      [Response.json({ code: 19021 }), false], [new Response(''), false],
      [Response.redirect('https://example.invalid'), false]] as const) {
      post.mockImplementationOnce(async () => response);
      const res = await call('/api/webhooks/' + id + '/test', {});
      const result = JSON.parse(await res.text()).data;
      expect(result.ok).toBe(ok);
      expect(result.payload.content.text).toContain('[THỬ]');
    }
    expect(post).toHaveBeenCalledTimes(4);
  });

  it('skips retry after destination or disclosure settings change', async () => {
    const id = await create({ ...lark, custom_template: 'summary_balance' });
    post.mockImplementationOnce(async () => new Response('unavailable', { status: 503 }));
    const receipt = await ingest({ balance_after: 45000 });
    expect((await call('/api/webhooks/' + id, { custom_template: null }, 'PUT')).status).toBe(200);
    await call('/api/deliveries/' + receipt.transaction.deliveries[0].id + '/retry', {});
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps a newly saved bot inactive, even for test sends', async () => {
    const draft = JSON.parse(await (await call('/api/webhooks', { ...lark, is_active: true })).text()).data;
    expect(draft.is_active).toBe(false);
    const test = await call('/api/webhooks/' + draft.id + '/test', {});
    expect(JSON.parse(await test.text()).data.ok).toBe(false);
    await ingest();
    expect(post).not.toHaveBeenCalled();
  });

  it('validates provider configuration before accepting a rule', async () => {
    for (const invalid of [{ ...lark, url: 'https://store.example/test' }, { ...lark, auth_type: 'hmac' },
      { ...lark, filter_banks: [] }, { ...ladi, code_prefixes: [] }, { ...ladi, filter_type: 'both' }]) {
      expect((await call('/api/webhooks', invalid)).status).toBe(400);
    }
    expect(post).not.toHaveBeenCalled();
  });
});

describe('Pay Personal → LadiPage direct bank webhook', () => {
  it('cannot be enabled without a server-side destination and never accepts a client URL', async () => {
    env.LADIPAGE_WEBHOOK_URL = undefined;
    expect((await call('/api/webhooks', { ...ladi, url: shop })).status).toBe(400);
    const draft = JSON.parse(await (await call('/api/webhooks', { ...ladi, is_active: true })).text()).data;
    expect(draft.is_active).toBe(false);
    expect((await call('/api/webhooks/' + draft.id, { is_active: true }, 'PUT')).status).toBe(400);
    await ingest();
    expect(post).not.toHaveBeenCalled();
  });

  it('claims only one matching store rule and records the attempt before making a request', async () => {
    await create(ladi);
    await create({ ...ladi, name: 'Same store and filters' });
    let claimed: unknown;
    post.mockImplementationOnce(async () => {
      claimed = await env.DB.prepare('SELECT status, error_code, attempt_number FROM webhook_deliveries').first();
      return new Response('accepted');
    });
    const { transaction } = await ingest();
    expect(claimed).toEqual({ status: 'dead', error_code: 'REVIEW_REQUIRED', attempt_number: 1 });
    expect(transaction.deliveries).toHaveLength(1);
    expect(transaction.deliveries[0].status).toBe('success');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not forward receipts to a changed shop secret before reactivation', async () => {
    await create(ladi);
    env.LADIPAGE_WEBHOOK_URL = shop + '-other';
    await ingest();
    expect(post).not.toHaveBeenCalled();
  });

  it('does not repost after an ambiguous response, including manual and transaction retries', async () => {
    await create(ladi);
    post.mockImplementationOnce(async () => { throw new Error('network unavailable: ' + shop); });
    const { transaction } = await ingest();
    const delivery = transaction.deliveries[0];
    expect(delivery.status).toBe('dead');
    expect((await call('/api/deliveries/' + delivery.id + '/retry', {})).status).toBe(409);
    await call('/api/transactions/' + transaction.id + '/retry', {});
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('previews without posting; sends only the original content and credit data exactly once', async () => {
    const id = await create(ladi);
    const preview = await call('/api/webhooks/' + id + '/test', {});
    expect(JSON.parse(await preview.text()).data.ok).toBe(false);
    expect(post).not.toHaveBeenCalled();
    const { transaction } = await ingest();
    await ingest();
    expect((await call('/api/deliveries/' + transaction.deliveries[0].id + '/retry', {})).status).toBe(409);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe(shop);
    expect(JSON.parse(String(post.mock.calls[0][1]!.body)))
      .toEqual({ content: bank.description, transferType: 'in', transferAmount: bank.amount });
    expect(await (await call('/api/deliveries')).text()).not.toContain('only-for-fixtures');
  });

  it.each([{ transaction_type: 'debit' }, { account_number: '9' + bank.account_number }, { description: 'Other' },
    { description: 'LDP1301 LDP1302' }, { description: 'LDP1301 ldp1302' }, { order_id: 'LDP5555' }, { reference_code: '' }, { amount: 123.4 },
    { currency: 'USD' }])('does not submit unmatched or unverified payments (%j)', async patch => {
    await create(ladi);
    await ingest(patch);
    expect(post).not.toHaveBeenCalled();
  });

  it('does not treat other JSON integrations as Lark', async () => {
    await create({ name: 'Custom', url: 'https://shop.example/receive', payload_format: 'custom',
      auth_type: 'none', custom_template: '{"id":{{id}}}' });
    post.mockImplementationOnce(async () => Response.json({ code: 1200 }));
    const receipt = await ingest();
    expect(receipt.transaction.deliveries[0].status).toBe('success');
  });
});
