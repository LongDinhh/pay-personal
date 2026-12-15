import { useEffect, useMemo, useState } from 'react';
import { Download, Share2 } from 'lucide-react';
import QRCode from 'qrcode';
import type { PublicPaymentCheckout as Checkout } from '../../../shared/types';
import { formatVND, generateVietQRPayload } from '../../../shared/vietqr';
import { amountToVietnameseWords } from '../../../shared/vn-speech';
import { useToast } from '../../components/Toast';
import { BankApps } from './BankApps';
import { CopyField } from './CopyField';

function useQr(order: Checkout, amount: number) {
  const [image, setImage] = useState<{ payload: string; url: string }>();
  const payload = useMemo(() => {
    try {
      if (order.order_code.length > 50) return ''; // VietQR memo would be truncated.
      return generateVietQRPayload({
        bin: order.bank_bin, accountNumber: order.account_number, amount, addInfo: order.order_code,
      });
    } catch { return ''; }
  }, [amount, order.account_number, order.bank_bin, order.order_code]);
  useEffect(() => {
    if (!payload) return;
    let cancelled = false;
    void QRCode.toDataURL(payload, {
      margin: 4, width: 512, color: { dark: '#0b1426', light: '#ffffff' },
    }).then(url => {
      if (!cancelled) setImage({ payload, url });
    }).catch(() => {
      if (!cancelled) setImage({ payload, url: '' });
    });
    return () => { cancelled = true; };
  }, [payload]);
  // Never show the previous amount's QR while encoding a new balance.
  return !payload ? '' : image?.payload === payload ? image.url : null;
}

export function Transfer({ order }: { order: Checkout }) {
  const { notify } = useToast();
  const [sharing, setSharing] = useState(false);
  const amount = order.remaining_amount;
  const qr = useQr(order, amount);
  const fileName = 'vietqr-' + order.order_code.toLowerCase() + '.png';

  async function share() {
    if (!qr) return;
    setSharing(true);
    try {
      if (navigator.share) {
        const file = new File([await (await fetch(qr)).blob()], fileName, { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({ files: [file], title: 'VietQR ' + order.order_code });
        } else {
          await navigator.share({ url: location.origin + location.pathname, title: 'VietQR ' + order.order_code });
        }
      } else {
        await navigator.clipboard.writeText(location.origin + location.pathname);
        notify('Đã sao chép liên kết. Chỉ gửi cho người thanh toán.');
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        notify('Không thể chia sẻ tự động. Hãy tải ảnh QR để gửi.', 'error');
      }
    } finally { setSharing(false); }
  }

  return (
    <div className="pp-transfer">
      <section className="pp-scan" aria-label="Chuyển khoản bằng mã QR">
        <p>{order.status === 'underpaid' ? 'Số tiền còn thiếu' : 'Số tiền cần chuyển'}</p>
        <strong className="pp-amount">{amount ? formatVND(amount) : 'Tự nhập số tiền'}</strong>
        {amount > 0 && <small>{amountToVietnameseWords(amount)}</small>}
        {qr === '' ? (
          <p role="alert">Không tạo được mã QR. Kiểm tra thông tin chuyển khoản với người bán.</p>
        ) : (
          <>
            <div className="kiosk-qr-box">
              {qr ? <img src={qr} alt={'VietQR cho ' + order.order_code} width={224} height={224} />
                : <span role="status">Đang tạo mã…</span>}
            </div>
            <div className="pp-actions">
              <a className="btn btn-primary" href={qr || undefined} aria-disabled={!qr} download={fileName}>
                <Download size={17} aria-hidden="true" /> Tải ảnh QR
              </a>
              <button type="button" className="btn" disabled={!qr || sharing} onClick={share}>
                <Share2 size={16} aria-hidden="true" /> {sharing ? 'Đang mở…' : typeof navigator.share === 'function' ? 'Chia sẻ' : 'Chép link'}
              </button>
            </div>
            <p className="pp-tip">Dùng một điện thoại? Lưu ảnh, mở ứng dụng ngân hàng rồi chọn <b>Quét QR → Chọn ảnh</b>.</p>
          </>
        )}
      </section>
      <section className="pp-bank" aria-label="Chuyển khoản thủ công">
        <div className="pp-recipient">
          <span>Người nhận · {order.bank_name}</span>
          <strong>{order.account_holder || 'Đối chiếu tên với người bán'}</strong>
        </div>
        <CopyField label="Số tài khoản" value={order.account_number} />
        {amount > 0 && <CopyField label="Số tiền" value={String(amount)} display={formatVND(amount)} />}
        <CopyField label="Nội dung chuyển khoản" value={order.order_code} />
        <p>Giữ nguyên nội dung. Kiểm tra tên người nhận và số tiền trước khi xác nhận.</p>
        <BankApps bank={order.bank_code} />
      </section>
    </div>
  );
}
