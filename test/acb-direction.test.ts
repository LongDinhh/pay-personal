import { describe, expect, it } from 'vitest';
import { parseBankNotification } from '../src/worker/parser';
import { shouldInvokeAiFallback } from '../src/worker/ai-classifier';

describe('ACB direction belongs to the bank amount', () => {
  it.each([
    ['-', 'THANH TOAN THE CREDIT', 'debit'],
    ['-', 'GHI CO DH1234', 'debit'],
    ['-', 'Ghi có +900,000 VND', 'debit'],
    ['+', 'GHI NO DH1234', 'credit'],
    ['+', 'DEBIT -500,000', 'credit'],
  ])('keeps %s when GD contains %s', (sign, memo, direction) => {
    const text = `TK 10203040(VND) ${sign} 2,000 luc 22:19 01/12/2026. So du 74,611. GD: ${memo}`;
    const result = parseBankNotification({ sender: '', text });
    expect(result).toMatchObject({
      bank_code: 'ACB', account_number: '10203040', amount: 2000, transaction_type: direction,
      transaction_date: '2026-12-01T22:19:00+07:00', balance_after: 74611, description: memo,
    });
    expect(shouldInvokeAiFallback(result, '', text)).toBe(false);
  });

  it.each(['( VND )', '(\u00a0vnd\u00a0)', ' ( VND)'])('detects %s without ACB prefix', currency => {
    const text = `TK 01020304${currency} - 2,000.00 lúc 22:19:31 01/12/2026. Số dư 74,611. GD: CREDIT DH1234`;
    expect(parseBankNotification({ sender: '', text: text.normalize('NFD') })).toMatchObject({
      bank_code: 'ACB', account_number: '01020304', amount: 2000, transaction_type: 'debit',
      transaction_date: '2026-12-01T22:19:31+07:00', balance_after: 74611, order_id: 'DH1234',
    });
  });

  it('uses the bank label for unsigned email amounts even if the memo mentions CREDIT', () => {
    const text = 'ACB trân trọng thông báo tài khoản 10203040. Giao dịch mới nhất: Ghi nợ 2,000 VND. Nội dung giao dịch: CREDIT DH1234';
    expect(parseBankNotification({ sender: '', text })).toMatchObject({ amount: 2000, transaction_type: 'debit' });
  });
});
