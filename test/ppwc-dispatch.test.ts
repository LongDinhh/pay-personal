import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { createWebhook, getSettings } from '../src/worker/db';
import { ingestWebhookJson } from '../src/worker/pipeline';
import { buildWebhookPayload, dispatchWebhooksForTransaction, executeDeliveryById, sendTestWebhook } from '../src/worker/dispatcher';
import type { Env } from '../src/worker/env';

const template = '{"ppwc_version":1,"id":{{id}},"source":"{{source}}","transaction_type":"{{transaction_type}}","bank_code":"{{bank_code}}","account_number":"{{account_number}}","reference_code":"{{bank_reference}}","transaction_date":"{{bank_timestamp}}","amount":{{amount}},"order_id":"{{bank_order_id}}","description":"{{description}}"}';
const input = {
  bank_code: 'ACB', account_number: '0012345678', amount: 150000, transaction_type: 'credit',
  description: 'Thanh toán "PP0000000042123456"\n{{source}}', order_id: 'PP0000000042123456',
  reference_code: 'BANK-123456', transaction_date: '2026-12-13T08:43:00+07:00',
};
const secret = 'local-synthetic-fixture'.repeat(2);

async function setup() {
  const db = createMemoryD1();
  const env: Env = { DB: db, SESSION_SECRET: secret, INGEST_SECRET: secret, ADMIN_PASSWORD: secret };
  const rule = await createWebhook(db, {
    name: 'test', url: 'https://example.invalid/wp-json/pay-personal/v1/webhook',
    payload_format: 'custom', custom_template: template, auth_type: 'hmac', secret_key: secret,
    filter_account: input.account_number, filter_banks: [input.bank_code],
  });
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
  async function ingest(body: Record<string, unknown>, origin?: 'manual' | 'simulation') {
    return ingestWebhookJson({ db, env, staffIngress: true, body, rawBody: JSON.stringify(body), origin });
  }
  return { db, env, rule, fetchMock, ingest };
}

afterEach(() => vi.restoreAllMocks());

describe('Pay Personal → WooCommerce: evidence and retries', () => {
  it('preserves the explicit bank fields and original bytes; retries refresh the signature', async () => {
    const { ingest, fetchMock, db, env } = await setup();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1797130000000);
    const tx = (await ingest(input)).transaction!;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const first = fetchMock.mock.calls[0][1]!;
    expect(JSON.parse(String(first.body))).toEqual({ ppwc_version: 1, source: 'webhook', id: tx.id, ...input });
    clock.mockReturnValue(1797130007000);
    await executeDeliveryById(db, tx.deliveries![0].id);
    const retry = fetchMock.mock.calls[1][1]!;
    expect(retry.body).toEqual(first.body);
    for (const request of [first, retry]) {
      const h = new Headers(request.headers);
      const inputBytes = h.get('X-SePay-Timestamp') + '.' + request.body;
      expect(h.get('X-SePay-Signature')).toBe('sha256=' + createHmac('sha256', secret).update(inputBytes).digest('hex'));
    }
    expect(new Headers(first.headers).get('X-SePay-Timestamp')).not.toBe(new Headers(retry.headers).get('X-SePay-Timestamp'));
    // A modified row cannot be freshly signed as an original bank receipt.
    await dispatchWebhooksForTransaction(db, { ...tx, amount: 500000 }, await getSettings(db, env));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not convert a missing reference into a synthetic FT reference', async () => {
    const { ingest, fetchMock, rule } = await setup();
    const tx = (await ingest({ ...input, reference_code: null })).transaction!;
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]!.body)).reference_code).toBe('');
    expect(buildWebhookPayload({ ...rule, custom_template: '{{reference_code}}' }, tx)).toBe('FT' + tx.id);
    expect(JSON.parse(buildWebhookPayload({ ...rule, payload_format: 'standard' }, tx))).not.toHaveProperty('source');
    expect(JSON.parse(buildWebhookPayload({ ...rule, payload_format: 'sepay' }, tx))).not.toHaveProperty('source');
  });

  it.each(['manual', 'simulation'] as const)('does not route %s entries to PPWC', async origin => {
    const { ingest, fetchMock } = await setup();
    await ingest(input, origin);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not route a substring account match to Woo', async () => {
    const { ingest, fetchMock } = await setup();
    await ingest({ ...input, account_number: '9' + input.account_number });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never signs a test as an original transfer', async () => {
    const { rule, fetchMock } = await setup();
    await sendTestWebhook(rule, { ...input, transaction_type: 'credit' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]!.body))).toMatchObject({ source: 'simulation', reference_code: '' });
  });

  it.each([{ source: 'manual' }, { transaction_id: 'FAKE42' }, { currency: 'USD' },
    { amount: 150000.49 }, { transaction_date: '' }, { transfer_type: 'out' }])('does not attest %j', async bad => {
    const { ingest, fetchMock } = await setup();
    await ingest({ ...input, ...bad });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]!.body))).toMatchObject({ source: 'unverified', reference_code: '' });
  });
});
