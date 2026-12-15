import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, ShieldCheck } from 'lucide-react';
import type { PublicPaymentCheckout } from '../../shared/types';
import { formatVND } from '../../shared/vietqr';
import { amountToVietnameseWords } from '../../shared/vn-speech';
import { CopyField } from './checkout/CopyField';
import { OrderDetails, ShopFooter } from './checkout/OrderDetails';
import { ReceiptButton } from './checkout/Receipt';
import { Transfer } from './checkout/Transfer';
import { checkoutState, manualReviewOnly, shopAdvice } from './checkout/state';
import { useCheckout } from './checkout/useCheckout';
import './checkout/checkout.css';

const errors = {
  offline: 'Chưa kết nối được với Pay Personal. Kiểm tra kết nối rồi thử lại.',
  missing: 'Không tìm thấy liên kết. Hãy kiểm tra đường dẫn với người bán.',
  changed: 'Thông tin đơn không khớp. Hãy liên hệ người bán để đối chiếu.',
};

const closed = {
  expired: 'Liên kết đã hết hạn',
  cancelled: 'Liên kết đã bị hủy',
  review: 'Cần đối chiếu với người bán',
  timeout: 'Đã hết thời gian chuyển khoản',
};

function Received({ order }: { order: PublicPaymentCheckout }) {
  const state = checkoutState(order);
  const exact = state === 'paid';
  return (
    <>
      <section className={exact ? 'kiosk-paid-banner' : 'pp-warning'}>
        {exact ? <CheckCircle2 size={40} aria-hidden="true" /> : <AlertTriangle size={30} aria-hidden="true" />}
        <h2>{state === 'overpaid' ? 'Đã nhận dư tiền' :
          state === 'late' ? 'Đã nhận tiền sau hạn' : order.expected_amount ? 'Đã nhận đủ tiền' : 'Đã nhận tiền'}</h2>
        <strong className="pp-amount">{formatVND(order.paid_amount)}</strong>
        <small>{amountToVietnameseWords(order.paid_amount)}</small>
        {state === 'overpaid' && <p>Đơn {formatVND(order.expected_amount)} · Dư {formatVND(order.paid_amount - order.expected_amount)}</p>}
        <p>{exact ? shopAdvice(order.order_code) : 'Liên hệ người bán để đối chiếu mã đơn và giao dịch.'} <b>Không chuyển thêm tiền.</b></p>
        <ReceiptButton checkout={order} />
      </section>
      <CopyField label="Mã đơn" value={order.order_code} />
      <p>Biên lai ghi nhận số tiền trên Pay Personal, không xác nhận việc giao hàng hoặc cấp quyền truy cập.</p>
    </>
  );
}

function Partial({ order }: { order: PublicPaymentCheckout }) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <>
      <section className="pp-warning">
        <h2>Đã nhận một phần: {formatVND(order.paid_amount)}</h2>
        <p>Tổng đơn {formatVND(order.expected_amount)} · Còn thiếu <b>{formatVND(order.remaining_amount)}</b>.</p>
        <p>Không dùng lại mã QR cũ. Liên hệ người bán trước khi chuyển thêm.</p>
        {!manualReviewOnly(order.order_code) && !confirmed &&
          <button type="button" className="btn" onClick={() => setConfirmed(true)}>Đã hỏi người bán, xem QR phần thiếu</button>}
      </section>
      {confirmed ? <Transfer order={order} /> : <CopyField label="Mã đơn" value={order.order_code} />}
    </>
  );
}

function CheckoutPage({ slug }: { slug: string }) {
  const { checkout, state, active, error, checking, timer, checkedAt, retry } = useCheckout(slug);
  const paused = active && timer === '';
  const current = paused ? 'timeout' : state;
  const payable = !error && current === 'pending';
  useEffect(() => {
    document.title = checkout ? `${checkout.title} — ${checkout.app_title}` : 'Thanh toán chuyển khoản — Pay Personal';
  }, [checkout?.title, checkout?.app_title]);

  const refresh = (
    <button type="button" className="btn" disabled={checking} onClick={retry}>
      <RefreshCw size={15} aria-hidden="true" />
      {checking ? 'Đang kiểm tra…' : error ? 'Thử lại' : 'Kiểm tra lại'}
    </button>
  );
  const received = current === 'paid' || current === 'overpaid' || current === 'late';

  return (
    <main className="public-shell pp-checkout">
      <div className={'public-card' + (payable ? ' pp-open' : '')}>
        <header className="public-head">
          <ShieldCheck size={21} aria-hidden="true" />
          <strong>{checkout?.app_title || 'Pay Personal'}</strong>
          {!error && timer && (
            <span className="pp-clock" role="timer" aria-label={'Thời gian còn lại: ' + timer}>
              <Clock size={14} aria-hidden="true" /> Còn <b>{timer}</b>
            </span>
          )}
        </header>
        <div className="public-body">
          <div className="pp-heading">
            <h1>{checkout?.title || 'Thanh toán chuyển khoản'}</h1>
            {checkout?.customer_name && <span>Khách hàng: {checkout.customer_name}</span>}
          </div>
          <div aria-live="polite" aria-atomic="true">
            {error ? (
              <section className="pp-warning">
                <AlertTriangle size={25} aria-hidden="true" />
                <h2>Chưa thể kiểm tra thanh toán</h2>
                <p>{errors[error]} Nếu tài khoản đã bị trừ tiền, không chuyển lại.</p>
                {refresh}
              </section>
            ) : !checkout || !current ? (
              <p role="status">Đang kiểm tra đơn hàng…</p>
            ) : received ? (
              <Received order={checkout} />
            ) : current === 'underpaid' ? (
              <Partial key={checkout.remaining_amount} order={checkout} />
            ) : current === 'pending' ? (
              <div className="pp-wait">
                <span>Chờ chuyển khoản</span>
                {refresh}
              </div>
            ) : (
              <>
                <section className="pp-warning">
                  <AlertTriangle size={25} aria-hidden="true" />
                  <h2>{closed[current]}</h2>
                  <p>Không chuyển thêm tiền. Nếu đã chuyển, hãy gửi mã đơn và biên lai ngân hàng cho người bán để đối chiếu.</p>
                  {refresh}
                </section>
                <CopyField label="Mã đơn" value={checkout.order_code} />
              </>
            )}
          </div>
          {checkout && !error && (
            <>
              {payable && <Transfer order={checkout} />}
              {active && !paused && (
                <div className="pp-status">
                  <p role="status">{checkedAt && `Đã kiểm tra lúc ${checkedAt}. `}Trang tự cập nhật. Đã trừ tiền? Đừng chuyển lại.</p>
                  {!payable && refresh}
                </div>
              )}
              <OrderDetails checkout={checkout} />
            </>
          )}
        </div>
        {checkout && <ShopFooter checkout={checkout} />}
      </div>
    </main>
  );
}

export function PublicCheckoutView({ slug }: { slug: string }) {
  // Never carry over a QR, confirmation or manual retry to another order.
  return <CheckoutPage key={slug} slug={slug} />;
}
