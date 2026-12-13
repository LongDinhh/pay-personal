import { afterEach, describe, expect, it, vi } from 'vitest';
import { toOpenApiPaymentLinkSnapshot, toOpenApiTransaction } from '../src/shared/open-api';
import type { PaymentLinkRecord, TransactionRecord } from '../src/shared/types';
import type { Env } from '../src/worker/env';
import { RealtimeHub } from '../src/worker/realtime';

const now = '2026-01-02T03:04:05.000Z';
const tx: TransactionRecord = {
  id: 1, order_id: 'DEMO1', reference_code: null, amount: 15000, bank_code: 'TPB',
  bank_name: 'Demo', account_number: null, sender_name: null, transaction_type: 'credit',
  transaction_date: now, description: 'Demo', balance_after: 27000, source: 'test',
  webhook_status: 'pending', raw_data: null, created_at: now,
};
const link: PaymentLinkRecord = {
  id: 1, slug: 'demo', order_code: 'DEMO1', title: 'Demo', customer_name: null,
  expected_amount: 15000, paid_amount: 0, discount: 0, items: [], status: 'pending',
  bank_code: 'TPB', bank_bin: '000000', bank_name: 'Demo', account_number: '0000',
  account_holder: 'Demo', matched_tx_id: null, expires_at: null, paid_at: null,
  created_at: now, updated_at: now,
};

function subscriber(id: number, sensitive: boolean, bank = 'TPB') {
  return {
    id,
    send: vi.fn<(body: string) => void>(),
    close: vi.fn(),
    deserializeAttachment: () => ({
      role: 'apikey', key_id: id, scopes: ['events:stream'], allowed_banks: [bank],
      order_prefixes: ['DEMO'], allow_sensitive: sensitive,
    }),
  };
}

function hubFor(sockets: ReturnType<typeof subscriber>[]) {
  const ctx = {
    blockConcurrencyWhile: (fn: () => Promise<void>) => fn(),
    getTags: () => ['apikey'],
    getWebSockets: (tag?: string) => sockets.filter((ws) =>
      !ws.close.mock.calls.length && (!tag || tag === 'apikey' || tag === 'apikey:' + ws.id)),
  };
  return new RealtimeHub(ctx as unknown as DurableObjectState, {} as Env);
}

async function measure(broadcast: () => Promise<number>) {
  const stringify = vi.spyOn(JSON, 'stringify');
  try {
    const delivered = await broadcast();
    const encodes = stringify.mock.calls.filter(([value]) =>
      value && typeof value === 'object' && 'event_id' in value).length;
    return { delivered, encodes };
  } finally {
    stringify.mockRestore();
  }
}

describe('Open API realtime fan-out', () => {
  afterEach(() => vi.useRealTimers());

  it('reuses identical bytes per balance tier for this transaction only', async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    const sockets = Array.from({ length: 100 }, (_, i) => subscriber(i + 1, i % 2 === 0));
    const hub = hubFor(sockets);
    const first = await measure(() => hub.broadcastTransaction(tx));
    for (const [i, ws] of sockets.entries()) {
      expect(ws.send.mock.calls).toEqual([[JSON.stringify({
        event_id: 0, type: 'transaction.created', test: false, timestamp: now,
        data: toOpenApiTransaction(tx, i % 2 === 0),
      })]]);
    }
    expect(first).toEqual({ delivered: 100, encodes: 2 });
    const next = { ...tx, id: 2, amount: 20000, balance_after: 47000 };
    expect(await measure(() => hub.broadcastTransaction(next))).toEqual({ delivered: 100, encodes: 2 });
    expect(JSON.parse(sockets[0].send.mock.calls[1][0]).data).toMatchObject({ id: 2, balance_after: 47000 });
    expect(JSON.parse(sockets[1].send.mock.calls[1][0]).data).toMatchObject({ id: 2, balance_after: null });
  });

  it('serializes one payment link update for all matching subscribers', async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    const sockets = Array.from({ length: 100 }, (_, i) => subscriber(i + 1, i % 2 === 0));
    const hub = hubFor(sockets);
    const result = await measure(() => hub.broadcastPaymentLinkUpdate(link));
    const bytes = JSON.stringify({
      event_id: 0, type: 'payment_link.updated', test: false, timestamp: now,
      data: toOpenApiPaymentLinkSnapshot(link, now),
    });
    for (const ws of sockets) expect(ws.send.mock.calls).toEqual([[bytes]]);
    expect(result).toEqual({ delivered: 100, encodes: 1 });
  });

  it('filters each subscription and continues after a socket disconnects', async () => {
    const otherBank = subscriber(1, true, 'ACB');
    const retired = subscriber(2, true);
    const closed = subscriber(3, false);
    const active = subscriber(4, false);
    const hub = hubFor([otherBank, retired, closed, active]);
    await hub.disconnectApiKeySockets(retired.id);
    closed.send.mockImplementationOnce(() => { throw new Error('Disconnected'); });
    expect(await measure(() => hub.broadcastTransaction(tx))).toEqual({ delivered: 1, encodes: 1 });
    expect(closed.close).toHaveBeenCalledWith(1011, 'Send failed');
    expect(await measure(() => hub.broadcastPaymentLinkUpdate(link))).toEqual({ delivered: 1, encodes: 1 });
    expect(active.send).toHaveBeenCalledTimes(2);
    expect(retired.send).not.toHaveBeenCalled();
    expect(otherBank.send).not.toHaveBeenCalled();
    await hub.disconnectApiKeySockets(active.id);
    expect(await measure(() => hub.broadcastTransaction(tx))).toEqual({ delivered: 0, encodes: 0 });
    expect(await measure(() => hub.broadcastPaymentLinkUpdate(link))).toEqual({ delivered: 0, encodes: 0 });
  });
});
