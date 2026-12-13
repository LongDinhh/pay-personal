import { describe, expect, it } from 'vitest';
import { observeCounterPayment } from '../src/shared/counter-payment';
import type { TransactionRecord } from '../src/shared/types';

const receiver = { bank_code: 'VCB', account_number: '00123456789' };
const tx: TransactionRecord = {
  ...receiver, id: 71, amount: 150000, order_id: 'DH1024', reference_code: 'R71',
  transaction_type: 'credit', bank_name: 'VCB', description: null, source: 'webhook',
  sender_name: null, transaction_date: '2026-12-13T00:00:00.000Z', balance_after: null,
  webhook_status: 'failed', raw_data: null, created_at: '2026-12-13T00:00:01.000Z',
};
const observe = (patch: Partial<TransactionRecord>, amount = 150000, code = 'DH1024') =>
  observeCounterPayment(null, { ...tx, ...patch }, receiver, amount, code);

describe('counter payment notification, not a settlement decision', () => {
  it('matches an exact order or the entire memo, independent of outbound webhook delivery', () => {
    expect(observe({})).toEqual(tx);
    expect(observe({ source: 'email', order_id: null, description: ' dh1024 ' })).toMatchObject({ id: 71 });
    expect(observe({ order_id: 'DH-1024' }, 150000, 'DH-1024')).toMatchObject({ id: 71 });
  });

  it.each(['manual', 'debt', 'cash', 'simulation', 'import', 'unknown', ''])('ignores source %s', (source) => {
    expect(observe({ source })).toBeNull();
  });

  it('does not infer the recipient, amount or order', () => {
    expect(observeCounterPayment(null, tx, null, 150000, 'DH1024')).toBeNull();
    for (const account_number of [null, '', '6789', '***6789', '99123456789', '123456789']) {
      expect(observe({ account_number })).toBeNull();
    }
    for (const bank_code of ['ACB', '', 'OTHER', 'CASH']) expect(observe({ bank_code })).toBeNull();
    expect(observe({ transaction_type: 'debit' })).toBeNull();
    for (const amount of [0, -1, NaN, 1.5]) expect(observe({}, amount)).toBeNull();
    for (const description of ['', 'DH10240', 'XDH1024', 'DH-1024', 'DH1024 DH1025', 'TT DH1024']) {
      expect(observe({ order_id: null, description })).toBeNull();
    }
    for (const code of ['', 'THANH TOAN', 'BAN 01', '123', 'DH']) {
      expect(observe({ order_id: code }, 150000, code)).toBeNull();
    }
    expect(observe({ order_id: 'DH1025', description: 'DH1024' })).toBe('review');
    expect(observe({ description: 'DH1025' })).toBe('review');
  });

  it('leaves split, excess or multiple transfers for manual review; retries are idempotent', () => {
    const first = observe({ amount: 100000 });
    expect(first).toBe('review');
    expect(observeCounterPayment(first, { ...tx, id: 72, amount: 50000 }, receiver, 150000, 'DH1024')).toBe('review');
    expect(observeCounterPayment(first, { ...tx, id: 73 }, receiver, 150000, 'DH1024')).toBe('review');
    expect(observe({ amount: 160000 })).toBe('review');
    expect(observeCounterPayment(tx, tx, receiver, 150000, 'DH1024')).toBe(tx);
    expect(observeCounterPayment(tx, { ...tx, id: 72 }, receiver, 150000, 'DH1024')).toBe('review');
  });
});
