import { describe, expect, it, vi } from 'vitest';
import type { WebhookRule } from '../src/shared/types';
import { classifyWithWorkersAi, shouldInvokeAiFallback } from '../src/worker/ai-classifier';
import { buildSepayPayload, matchWebhookRule } from '../src/worker/dispatcher';
import { parseBankNotification } from '../src/worker/parser';

const sender = 'iOS Shortcut';
const subject = '';

function receipt(amount: string, invoice: string, normalization: 'NFC' | 'NFD') {
  const message = `Agribank thông báo\r\nQuý khách đã thanh toán thành công số tiền ${amount} VND cho CUA HANG THU, số hóa đơn ${invoice}. Số điện thoại hỗ trợ: 1900000000.`;
  const form = new URLSearchParams({ title: 'Iphone', message: message.normalize(normalization) });
  return new URLSearchParams(form.toString()).get('message')!;
}

function fixture(text: string, fields: Record<string, unknown>) {
  const fallback = parseBankNotification({ sender, subject, text });
  const run = vi.fn(async () => ({ response: JSON.stringify({ is_transaction: true, ...fields }) }));
  const classify = () => classifyWithWorkersAi({ sender, subject, text, fallback, ai: { run } as unknown as Ai });
  return { fallback, run, classify };
}

describe('Agribank merchant payments', () => {
  for (const [raw, amount, invoice] of [
    ['421,400', 421400, '261213000000000'],
    ['179,200', 179200, 'SPOS00000000'],
  ] as const) {
    it.each(['NFC', 'NFD'] as const)(`keeps invoice ${invoice} as a debit (%s)`, async (form) => {
      const text = receipt(raw, invoice, form);
      const { fallback, run, classify } = fixture(text, { amount, transaction_type: 'credit' });
      expect(fallback).toMatchObject({ is_transaction: true, bank_code: 'VBA', amount, transaction_type: 'debit' });
      expect(shouldInvokeAiFallback(fallback, subject, text)).toBe(false);
      const output = await classify();
      expect(run).not.toHaveBeenCalled();
      expect(output).toMatchObject({ usedAi: false, providerUsed: 'none', result: fallback });
    });
  }

  it('keeps an outgoing payment out of credit-only webhooks even with an order code', async () => {
    const { classify } = fixture(receipt('179,200', 'SPOS00000000', 'NFC'), { amount: 179200, transaction_type: 'credit' });
    const { result } = await classify();
    const date = '2026-12-13T06:00:00Z';
    const tx = {
      ...result, id: 1, order_id: 'DH123', transaction_date: date, source: 'webhook',
      webhook_status: 'pending', raw_data: null, created_at: date,
    };
    const rule: WebhookRule = {
      id: 1, name: 'Credit only', url: 'https://woo.example.invalid/', http_method: 'POST',
      payload_format: 'sepay', auth_type: 'none', secret_key: null, api_key: null,
      extra_headers: null, custom_template: null, filter_type: 'credit', filter_banks: [],
      filter_account: null, code_prefixes: [], only_with_code: true, min_amount: 0,
      require_sepay_ack: true, is_active: true, created_at: date, updated_at: date,
    };
    expect(matchWebhookRule(rule, tx).matches).toBe(false);
    expect(matchWebhookRule(rule, { ...tx, transaction_type: 'credit' }).matches).toBe(true);
    expect(buildSepayPayload(tx).transferType).toBe('out');
  });
});

describe('AI transaction direction', () => {
  it.each([undefined, null, 'UNKNOWN'])('does not create a credit for direction %s', async (direction) => {
    const { fallback, classify } = fixture('Thông báo kiểm thử không có giao dịch.', {
      amount: 300000, transaction_type: direction,
    });
    expect(fallback.is_transaction).toBe(false);
    expect(await classify()).toMatchObject({ usedAi: false, result: fallback });
  });

  it('preserves a non-Agribank debit when the model omits direction', async () => {
    const text = receipt('179,200', 'SPOS00000000', 'NFC').replace('Agribank', 'ACB');
    const { fallback, run, classify } = fixture(text, { amount: 179200 });
    expect(fallback.transaction_type).toBe('debit');
    expect(await classify()).toMatchObject({ usedAi: false, result: fallback });
    expect(run).toHaveBeenCalledOnce();
  });

  it('accepts an explicit credit on an unrelated notification', async () => {
    const { classify } = fixture('Mẫu thông báo ghi có cần AI nhận dạng.', { amount: 300000, transaction_type: 'credit' });
    expect(await classify()).toMatchObject({
      usedAi: true, result: { is_transaction: true, transaction_type: 'credit', amount: 300000 },
    });
  });
});
