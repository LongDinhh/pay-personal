import { ChevronDown } from 'lucide-react';
import type { PublicPaymentCheckout } from '../../../shared/types';
import { formatVND } from '../../../shared/vietqr';

type Props = { checkout: PublicPaymentCheckout };

export function OrderDetails({ checkout }: Props) {
  if (!checkout.items?.length) return null;
  const itemsSubtotal = checkout.items.reduce((s, it) => s + it.qty * it.price, 0);
  return (
    <details className="pp-disclosure">
      <summary>Chi tiết đơn hàng ({checkout.items.length} mục) <ChevronDown size={17} aria-hidden="true" /></summary>
      <table className="checkout-items-table">
        <thead>
          <tr>
            <th>Sản phẩm / Dịch vụ</th>
            <th style={{ textAlign: 'center', width: 48 }}>SL</th>
            <th style={{ textAlign: 'right' }}>Thành tiền</th>
          </tr>
        </thead>
        <tbody>
          {checkout.items.map((it, idx) => (
            <tr key={`${it.name}-${idx}`}>
              <td>
                <div>{it.name}</div>
                <div className="checkout-item-unit mono">{formatVND(it.price)}</div>
              </td>
              <td className="mono" style={{ textAlign: 'center' }}>{it.qty}</td>
              <td className="mono" style={{ textAlign: 'right', fontWeight: 600 }}>
                {formatVND(it.qty * it.price)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {(checkout.discount > 0 || itemsSubtotal !== checkout.expected_amount) && (
        <div className="checkout-items-summary">
          <div>
            <span>Tạm tính:</span>
            <span className="mono">{formatVND(itemsSubtotal)}</span>
          </div>
          {checkout.discount > 0 && (
            <div>
              <span>Giảm giá:</span>
              <span className="mono">-{formatVND(checkout.discount)}</span>
            </div>
          )}
        </div>
      )}
      <div style={{ marginTop: 8, fontSize: '12px', color: 'var(--ink-muted)', lineHeight: 1.45 }}>
        {checkout.checkout_tax_note?.trim() ||
          'Tổng tiền thanh toán do cửa hàng cung cấp; vui lòng liên hệ cửa hàng để xác nhận thuế VAT, hoá đơn điện tử hoặc phí vận chuyển (nếu có).'}
      </div>
      <p>Tổng đơn: <strong>{formatVND(checkout.expected_amount)}</strong></p>
    </details>
  );
}

export function ShopFooter({ checkout }: Props) {
  return (
    <footer
      style={{
        borderTop: '1px solid var(--border-subtle)',
        padding: '12px 20px 16px',
        fontSize: '12px',
        color: 'var(--ink-muted)',
        lineHeight: 1.55,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        textAlign: 'center',
      }}
    >
      <div>
        <strong>{checkout.app_title}</strong>
        {checkout.shop_tax_id ? ` · MST: ${checkout.shop_tax_id}` : ''}
        {checkout.shop_address ? ` · ${checkout.shop_address}` : ''}
        {checkout.shop_phone ? ` · ĐT: ${checkout.shop_phone}` : ''}
        {checkout.shop_email ? ` · Email: ${checkout.shop_email}` : ''}
      </div>
      {checkout.shop_refund_policy?.trim() && (
        <div>Chính sách đổi trả / hoàn tiền: {checkout.shop_refund_policy.trim()}</div>
      )}
      <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <a
          href="/chinh-sach-bao-mat"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--brand-ink)', fontWeight: 600, textDecoration: 'underline' }}
        >
          Chính sách bảo vệ dữ liệu &amp; Khiếu nại
        </a>
        <span>Biên lai không thay thế hóa đơn điện tử.</span>
      </div>
    </footer>
  );
}
