import { describe, expect, it } from 'vitest';
import {
  adaptInputSource,
  DEFAULT_UNIVERSAL_PARSER_CONFIG,
  normalizeNotificationInput,
  parseFlexibleAmount,
  parseFlexibleDateTime,
  runUniversalParserEngine,
  sanitizeUniversalParserRuleInput,
  universalToLegacyParsed,
} from '../src/shared/universal-parser';
import { parseBankEmail, parseBankNotification, parseNumericVnd } from '../src/worker/parser';

function cakeNotice(time: string, balance?: string) {
  return parseBankEmail({
    from: 'fixture@example.test',
    subject: '[CAKE] Giao dịch mẫu',
    html: `<table>
      <tr><td>Số tiền</td><td>-50.000 VND</td></tr>
      <tr><td>Ngày giờ giao dịch</td><td>${time}</td></tr>
      ${balance === undefined ? '' : `<tr><td>Số dư mới</td><td>${balance}</td></tr>`}
    </table>`,
  });
}

describe('Vietnam transaction time normalization', () => {
  it.each([
    ['2024-02-29T17:30:15Z', '2024-03-01T00:30:15+07:00'],
    ['2025-01-01T01:05:30.250+09:00', '2024-12-31T23:05:30.250+07:00'],
    ['2026-12-31T16:00-0500', '2027-01-01T04:00:00+07:00'],
    ['2026-12-03 09:15:00', '2026-12-03T09:15:00+07:00'],
    ['29/02/24;8:05', '2024-02-29T08:05:00+07:00'],
    ['8:05:09 29/02/2024', '2024-02-29T08:05:09+07:00'],
  ])('keeps the instant and uses Vietnam time for %s', (raw, expected) => {
    expect(parseFlexibleDateTime(raw)).toBe(expected);
    expect(cakeNotice(raw).transaction_date).toBe(expected);
  });

  it.each([
    '29/02/2025 09:15', '31/04/2026 09:15', '2026-02-29T09:15Z',
    '25:00 03/12/2026', '03/12/2026 09:60', '2026-12-03T09:15:65+07:00',
    '2026-12-03T09:15:00+25:00',
  ])('does not roll an invalid date or time forward: %s', (raw) => {
    expect(parseFlexibleDateTime(raw)).toBeNull();
    expect(cakeNotice(raw).transaction_date).toBeNull();
  });

  it('keeps date-only card notices separate from rule and memo dates', () => {
    expect(cakeNotice('29/02/2024').transaction_date).toBe('2024-02-29T00:00:00+07:00');
    expect(cakeNotice('ND: 29/02/2024').transaction_date).toBeNull();
    expect(parseFlexibleDateTime('29/02/2024')).toBeNull();
    expect(parseFlexibleDateTime('290224-08:01:02')).toBe('2024-02-29T08:01:02+07:00');
    expect(parseFlexibleDateTime('290225-08:01:02')).toBeNull();
  });

  it('treats Telegram dates as Unix seconds and ignores unavailable timestamps', () => {
    const tg = (date: number) => adaptInputSource({ message: { text: 'Mẫu', date } });
    expect(tg(1_704_067_200).occurredAtHint).toBe('2024-01-01T00:00:00.000Z');
    expect(tg(Number.MAX_SAFE_INTEGER).occurredAtHint).toBeNull();
  });
});

describe('Bank and rule parsers distinguish a zero balance from an unknown balance', () => {
  it.each(['0', '0 VND', '0,00 đ', '0.00 ₫'])('keeps an explicit Cake balance of %s', (balance) => {
    expect(cakeNotice('03/12/2026 09:15', balance)).toMatchObject({
      amount: 50000, transaction_type: 'debit', balance_after: 0,
    });
  });

  it.each([undefined, 'N/A', '0,50 VND'])('does not silently turn %s into zero VND', (balance) => {
    expect(cakeNotice('03/12/2026 09:15', balance).balance_after).toBeNull();
  });

  it.each([
    ['ACB', 'ACB: TK 10000001(VND) -50,000 luc 09:15 03/12/2026. So du 0. GD: MAU'],
    ['TIMO', 'Tài khoản 10000001 vừa giảm 50.000 VND. Số dư hiện tại: 0 VND'],
    ['VCB', 'TK VCB 10000001 -50,000 VND. SD: 0 VND. ND: MAU'],
  ])('preserves a debit to zero in a %s notification', (sender, text) => {
    expect(parseBankNotification({ sender, text })).toMatchObject({
      is_transaction: true, amount: 50000, transaction_type: 'debit', balance_after: 0,
    });
  });

  it('keeps grouped balances and does not round a sub-VND amount into zero', () => {
    const balance = (value: string) => parseBankNotification({
      sender: 'VCB', text: `TK VCB 10000001 -50,000 VND. SD: ${value} VND. ND: MAU`,
    }).balance_after;
    expect(balance('1,250.00')).toBe(1250);
    expect(balance('0,50')).toBeNull();
  });

  it('retains a valid ACB header clock when the memo is not a valid compact date', () => {
    const parsed = parseBankNotification({
      sender: 'ACB',
      text: 'ACB: TK 10000001(VND) -50,000 luc 2024-02-29T17:30:15.250Z. So du 0. GD: MAU 310424-12:00:00',
    });
    expect(parsed.transaction_date).toBe('2024-03-01T00:30:15.250+07:00');
  });

  it('retains zero through a required rule field and the storage adapter, but not as a payment', () => {
    const rule = sanitizeUniversalParserRuleInput({
      name: 'Mẫu giao dịch',
      mode: 'template',
      template_pattern: 'GD: {amount} VND. SD: {balance} VND. Luc: {occurredAt}',
      required_fields: ['amount', 'balance', 'occurredAt'],
    }, null, 'owner').rule!;
    const result = runUniversalParserEngine({
      payload: 'GD: -50000 VND. SD: 0 VND. Luc: 2024-02-29T18:15:00Z',
      source: 'sms', ownerId: 'owner',
      config: { ...DEFAULT_UNIVERSAL_PARSER_CONFIG, rules: [rule], builtin_fallback_enabled: false },
    });
    expect(result.validation.valid).toBe(true);
    expect(result.normalized).toMatchObject({
      amount: 50000, direction: 'OUT', balance: 0, occurredAt: '2024-03-01T01:15:00+07:00',
    });
    expect(universalToLegacyParsed(result).balance_after).toBe(0);
    expect(parseFlexibleAmount('0 VND').amount).toBeNull();
  });

  it('does not round an out-of-range integer into another payment', () => {
    expect(parseNumericVnd('9,007,199,254,740,993 VND').amount).toBe(0);
    expect(parseFlexibleAmount('9,007,199,254,740,993 VND').amount).toBeNull();
  });

  it('keeps raw iOS text and reports only the changes made while cleaning it', () => {
    const raw = 'Chi\u00a0–50.000 VND';
    const env = adaptInputSource({ platform: 'ios', text: raw });
    expect(env.rawMessage).toBe(raw);
    expect(env.strippedIosNoise).toBe(true);
    expect(env.normalizedText).toBe('Chi -50.000 VND');
    expect(normalizeNotificationInput(raw)).toBe(env.normalizedText);
    expect(adaptInputSource(env.normalizedText, 'sms').strippedIosNoise).toBe(false);
  });
});
