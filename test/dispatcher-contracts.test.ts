import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebhook, getSettings, getTransactionDetail } from '../src/worker/db';
import {
  dispatchWebhooksForTransaction, executeDeliveryById, retryTransactionDeliveries,
  sendTelegramMessage, sendTestWebhook,
} from '../src/worker/dispatcher';
import { createMemoryD1 } from './helpers/d1-sqlite';

afterEach(() => { vi.restoreAllMocks(); });

async function setup() {
  const db = createMemoryD1();
  const settings = await getSettings(db, { DB: db });
  const rule = await createWebhook(db, {
    name: 'Receipt', url: 'https://shop.example/receipt', payload_format: 'sepay',
    auth_type: 'none', require_sepay_ack: true,
  });
  const row = await db.prepare(`INSERT INTO transactions
    (bank_code, bank_name, amount, transaction_type, transaction_date, webhook_status)
    VALUES ('ACB', 'ACB', 50000, 'credit', '2026-12-12T08:00:00Z', 'pending')`).run();
  const tx = (await getTransactionDetail(db, Number(row.meta.last_row_id)))!;
  const post = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: true }));
  return { db, settings, rule, tx, post };
}

describe('Outbound receipts', () => {
  it('parses a complete SePay receipt before shortening diagnostics for both delivery and preview', async () => {
    const { db, settings, rule, tx, post } = await setup();
    const receipt = { note: 'A'.repeat(1800), success: true };
    post.mockImplementation(async () => Response.json(receipt, { status: 201 }));
    const [id] = await dispatchWebhooksForTransaction(db, tx, settings);
    const stored = (await getTransactionDetail(db, tx.id))!;
    expect(stored.webhook_status).toBe('success');
    expect(stored.deliveries![0]).toMatchObject({ id, response_code: 201, status: 'success' });
    expect(stored.deliveries![0].response_body).toHaveLength(1000);
    const preview = await sendTestWebhook(rule);
    expect(preview.ok).toBe(true);
    expect(preview.response_body).toHaveLength(1500);
  });

  it('uses the same required ACK in test sends, without changing plain 2xx rules', async () => {
    const { rule, post } = await setup();
    post.mockImplementationOnce(async () => Response.json({ received: true }));
    expect((await sendTestWebhook(rule)).ok).toBe(false);
    post.mockImplementation(async () => Response.json({ success: true }, { status: 202 }));
    expect((await sendTestWebhook(rule)).ok).toBe(false);
    expect((await sendTestWebhook({ ...rule, require_sepay_ack: false })).ok).toBe(true);
  });

  it('accepts a complete 32 KiB ACK, but cancels an oversized stream at a chunk boundary', async () => {
    const { rule, post } = await setup();
    const body = JSON.stringify({ success: true }).padEnd(32 * 1024);
    post.mockImplementationOnce(async () => new Response(body));
    expect((await sendTestWebhook(rule)).ok).toBe(true);
    const cancel = vi.fn();
    post.mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.enqueue(new TextEncoder().encode('\n'));
      },
      cancel,
    })));
    expect((await sendTestWebhook(rule)).ok).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('confirms Telegram delivery only on an explicit positive response', async () => {
    const post = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }));
    const send = () => sendTelegramMessage('123456:synthetic_fixture_only', '1234', 'Test');
    expect((await send()).ok).toBe(true);
    post.mockImplementationOnce(async () => new Response(null, { status: 204 }));
    expect((await send()).ok).toBe(false);
    post.mockImplementationOnce(async () => Response.json({ ok: false, description: 'Unavailable' }));
    expect(await send()).toMatchObject({ ok: false, description: 'Unavailable' });
  });

  it('aggregates once per transaction batch and still reloads the standalone delivery', async () => {
    const { db, settings, tx, post } = await setup();
    await createWebhook(db, {
      name: 'Archive', url: 'https://archive.example/receipt', payload_format: 'standard', auth_type: 'none',
    });
    const prepare = vi.spyOn(db, 'prepare');
    const checkCalls = () => {
      const count = (pattern: RegExp) => prepare.mock.calls.filter(([sql]) => pattern.test(sql)).length;
      expect({
        aggregateReads: count(/^SELECT status FROM webhook_deliveries/),
        aggregateWrites: count(/^UPDATE transactions SET webhook_status/),
        deliveryReads: count(/^SELECT \* FROM webhook_deliveries WHERE id =/),
      }).toEqual({ aggregateReads: 1, aggregateWrites: 1, deliveryReads: 2 });
    };
    post.mockImplementation(async () => new Response(null, { status: 503 }));
    const ids = await dispatchWebhooksForTransaction(db, tx, settings);
    expect(ids).toHaveLength(2);
    checkCalls();
    const pending = (await getTransactionDetail(db, tx.id))!;
    expect(pending.webhook_status).toBe('pending');
    expect(pending.deliveries?.map(d => d.attempt_number)).toEqual([1, 1]);

    prepare.mockClear();
    post.mockImplementation(async () => Response.json({ success: true }));
    await retryTransactionDeliveries(db, pending, settings);
    checkCalls();
    expect((await getTransactionDetail(db, tx.id))!.webhook_status).toBe('success');
    expect(post).toHaveBeenCalledTimes(4);

    prepare.mockClear();
    const updated = await executeDeliveryById(db, ids[0]);
    expect(updated).toMatchObject({ id: ids[0], status: 'success', attempt_number: 2 });
    checkCalls();
    expect(post).toHaveBeenCalledTimes(5);
  });
});
