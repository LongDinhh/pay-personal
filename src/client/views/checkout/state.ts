import type { PublicPaymentCheckout as Checkout } from '../../../shared/types';

export function countdown(expiresAt: string | null, now: number) {
  if (expiresAt === null) return null;
  const seconds = Math.ceil((Date.parse(expiresAt) - now) / 1000);
  // The local clock can pause transfers but never approve or cancel an order.
  if (!(seconds > 0)) return '';
  const fields = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) fields.unshift(Math.floor(seconds / 3600));
  return fields.map(n => String(n).padStart(2, '0')).join(':');
}

export function sameOrder(slug: string, prev: Checkout | null, next: Checkout) {
  return next?.slug === slug.toLowerCase() &&
    typeof next.order_code === 'string' && /^[A-Z0-9_-]+$/.test(next.order_code) &&
    (!prev || (prev.order_code === next.order_code &&
      prev.expected_amount === next.expected_amount && prev.bank_code === next.bank_code &&
      prev.bank_bin === next.bank_bin && prev.account_number === next.account_number &&
      prev.account_holder === next.account_holder && prev.expires_at === next.expires_at));
}

export function checkoutState(order: Checkout): Checkout['status'] | 'late' | 'review' {
  const { status, expected_amount: total, remaining_amount: rest, paid_amount: received } = order;
  if (status === 'expired' || status === 'cancelled') return status;
  if (![total, rest, received].every(n => Number.isSafeInteger(n) && n >= 0) ||
      rest !== Math.max(0, total - received)) return 'review';
  if (status === 'paid' || status === 'overpaid') {
    if (!received || !order.paid_at || !Number.isFinite(Date.parse(order.paid_at))) return 'review';
    if (status === 'overpaid') return total && received > total ? 'overpaid' : 'review';
    if (total && received !== total) return 'review';
    if (order.expires_at && !(Date.parse(order.paid_at) <= Date.parse(order.expires_at))) return 'late';
    return 'paid';
  }
  if (!order.account_number || !order.bank_code || order.paid_at) return 'review';
  if (status === 'pending' && !received) return status;
  if (status === 'underpaid' && received && rest) return status;
  return 'review';
}

// Prefixes only select help text or suppress a repeat payment. They are NOT
// evidence of payment, a return URL, or authority to change a shop order.
export function shopAdvice(code: string) {
  if (/^PAYLP1[A-F0-9]{18}$/.test(code)) {
    return 'Quay lại trang khóa học, mở mục Đơn hàng để kiểm tra quyền học sau vài phút.';
  }
  if (/^PAYNV1[A-F0-9]{18}$/.test(code)) {
    return 'Quay lại thẻ cửa hàng, bấm “Kiểm tra thanh toán” để cập nhật đơn.';
  }
  return 'Quay lại nơi đặt hàng để kiểm tra trạng thái đơn. Cửa hàng có thể cần thêm thời gian để đối soát.';
}

export function manualReviewOnly(code: string) {
  // NukeViet, Commerce connectors, Botble (configurable letter prefix).
  return /^(?:PAY(?:NV|[HSTBC])1[A-F0-9]{18}|[A-Z]{2,8}[1-9]\d{11})$/.test(code);
}
