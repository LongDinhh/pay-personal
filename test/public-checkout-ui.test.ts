import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PublicCheckoutView } from '../src/client/views/PublicCheckoutView';
import { useCheckout } from '../src/client/views/checkout/useCheckout';
import type { PublicPaymentCheckout } from '../src/shared/types';
import { checkoutState, countdown, manualReviewOnly, sameOrder, shopAdvice } from '../src/client/views/checkout/state';

const now = '2026-12-15T03:00:00.000Z';
const expires = '2026-12-15T03:29:59.100Z';
const pending: PublicPaymentCheckout = {
  slug: 'abc123', status: 'pending', order_code: 'PAYLP1ABCDEF123456ABCDEF', title: 'LearnPress #123',
  app_title: 'Shop thử', customer_name: null, expected_amount: 120000, paid_amount: 0, remaining_amount: 120000,
  discount: 0, items: [], bank_code: 'ACB', bank_bin: '970416', account_holder: 'SHOP TEST',
  account_number: '0000000000', expires_at: expires, paid_at: null,
};
const paid = { ...pending, status: 'paid', paid_amount: 120000, remaining_amount: 0, paid_at: now } as const;

describe('Public checkout: only the server can confirm the amount received', () => {
  it('rounds up positive time, supports hours and fails closed on invalid expiry', () => {
    expect(countdown(null, Date.parse(now))).toBeNull();
    expect(countdown(expires, Date.parse(now))).toBe('30:00');
    expect(countdown(expires, Date.parse(now) + 1000)).toBe('29:59');
    expect(countdown(expires, Date.parse(now) - 3600000)).toBe('01:30:00');
    expect(countdown(expires, Date.parse(expires) - 1)).toBe('00:01');
    expect(countdown(expires, Date.parse(expires))).toBe('');
    expect(countdown('bad', Date.parse(now))).toBe('');
  });

  it('binds refreshes to one original order, recipient, amount and expiry', () => {
    expect(sameOrder('ABC123', null, pending)).toBe(true);
    expect(sameOrder('abc123', pending, paid)).toBe(true);
    for (const key of ['order_code', 'slug', 'account_number', 'account_holder', 'bank_code', 'bank_bin', 'expires_at', 'expected_amount']) {
      expect(sameOrder('abc123', pending, { ...paid, [key]: 'CHANGED' })).toBe(false);
    }
  });

  it('does not infer payment from the amount or advertise a mismatched payment as settled', () => {
    expect(checkoutState(pending)).toBe('pending');
    expect(checkoutState(paid)).toBe('paid');
    expect(checkoutState({ ...paid, expected_amount: 0 })).toBe('paid');
    expect(checkoutState({ ...pending, expected_amount: 0, remaining_amount: 0 })).toBe('pending');
    expect(checkoutState({ ...pending, status: 'underpaid', paid_amount: 40000, remaining_amount: 80000 })).toBe('underpaid');
    expect(checkoutState({ ...paid, status: 'overpaid', paid_amount: 130000 })).toBe('overpaid');
    expect(checkoutState({ ...paid, paid_at: '2026-12-15T04:00:00Z' })).toBe('late');
    expect(checkoutState({ ...pending, status: 'expired' })).toBe('expired');
    expect(checkoutState({ ...paid, status: 'cancelled' })).toBe('cancelled');
    for (const change of [
      { paid_at: null }, { paid_at: 'invalid' }, { remaining_amount: 1 }, { paid_amount: 0 },
      { status: 'pending' }, { status: 'underpaid' }, { status: 'overpaid' }, { paid_amount: 120001 },
      { paid_amount: -1 }, { expected_amount: NaN },
    ] as const) expect(checkoutState({ ...paid, ...change })).toBe('review');
  });

  it('uses precise, non-navigating platform guidance without promising fulfillment', () => {
    expect(shopAdvice(pending.order_code)).toContain('quyền học');
    expect(shopAdvice(pending.order_code + '0')).not.toContain('quyền học');
    const nuke = 'PAYNV1ABCDEF123456ABCDEF';
    expect(shopAdvice(nuke)).toContain('Kiểm tra thanh toán');
    expect(shopAdvice('PAY123')).toContain('trạng thái đơn');
    for (const code of [nuke, 'PAYBT123456789012', 'CUSTOM123456789012', 'PAYH1ABCDEF123456ABCDEF']) {
      expect(manualReviewOnly(code)).toBe(true);
    }
    expect(manualReviewOnly('PAY123')).toBe(false);
    expect(manualReviewOnly(pending.order_code)).toBe(false);
  });
});

vi.mock('../src/client/views/checkout/useCheckout', () => ({ useCheckout: vi.fn() }));

describe('Public checkout controls', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function render(order: PublicPaymentCheckout, opts: Partial<ReturnType<typeof useCheckout>> = {}) {
    vi.stubGlobal('location', { search: '?return_url=https://untrusted.invalid&app=bad://test' });
    const state = checkoutState(order);
    const active = state === 'pending' || state === 'underpaid';
    vi.mocked(useCheckout).mockReturnValue({
      checkout: order, state, active, timer: active ? '29:59' : null, error: null, checking: false,
      checkedAt: '', retry: vi.fn(), ...opts,
    });
    return renderToStaticMarkup(createElement(PublicCheckoutView, { slug: order.slug }));
  }

  it('labels transfer fields, amount and timer; ignores unsupported deep links and redirects', () => {
    const html = render(pending);
    for (const phrase of ['role="timer"', '29:59', '120.000₫', 'Chờ chuyển khoản', 'Kiểm tra lại', 'Tải ảnh QR',
      'Sao chép số tài khoản', 'Sao chép số tiền', 'Sao chép nội dung chuyển khoản']) expect(html).toContain(phrase);
    expect(html).not.toMatch(/bad:\/\/test|untrusted\.invalid|Đã nhận đủ tiền|Tải biên lai/);
  });

  it('does not invite a duplicate transfer on stale, closed, review or settled pages', () => {
    for (const html of [
      render(pending, { error: 'offline' }), render(pending, { error: 'changed' }), render(pending, { timer: '' }),
      render({ ...pending, status: 'cancelled' }), render({ ...pending, status: 'expired' }),
      render({ ...paid, paid_at: null }), render(paid), render({ ...paid, status: 'overpaid', paid_amount: 130000 }),
    ]) expect(html).not.toMatch(/Tải ảnh QR|Sao chép số tiền|Sao chép số tài khoản|Mở ứng dụng ngân hàng/);
    expect(render({ ...paid, paid_at: null })).not.toContain('Tải biên lai');
    expect(render(paid)).toContain('Đã nhận đủ tiền');
    expect(render(paid)).toContain('kiểm tra quyền học');
    expect(render(paid)).toContain('Tải biên lai');
  });

  it('withholds the old QR on partial payment; NukeViet is manual review only', () => {
    const partial = { ...pending, status: 'underpaid', paid_amount: 40000, remaining_amount: 80000 } as const;
    expect(render(partial)).toContain('80.000₫');
    expect(render(partial)).not.toContain('Tải ảnh QR');
    expect(render(partial)).toContain('Đã hỏi người bán');
    expect(render({ ...partial, order_code: 'PAYNV1ABCDEF123456ABCDEF' })).not.toContain('Đã hỏi người bán');
  });
});
