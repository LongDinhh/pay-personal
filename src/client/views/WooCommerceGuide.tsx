/// <reference types="vite/client" />
import { useState } from 'react';
import { BookOpen, ChevronDown, Download } from 'lucide-react';
import template from '../../../plugins/pay-personal-woocommerce/adapter/ppwc-v1.template?raw';
import pluginUrl from '../../../plugins/releases/pay-personal-woocommerce-v0.2.2.zip?url';
import { CopyButton } from '../components/Toast';
import { WooWebhookAddress } from './WooWebhookAddress';
import './woo-guide-address.css';

const pluginFile = 'pay-personal-woocommerce-v0.2.2.zip';

export function WooCommerceGuide() {
  const [plugin, setPlugin] = useState<'personal' | 'sepay'>('personal');
  return (
    <details className="raw-details woo-guide">
      <summary>
        <BookOpen size={16} aria-hidden="true" />
        <span>Hướng dẫn cài plugin WooCommerce</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="raw-details-body">
        <div role="group" aria-label="Chọn plugin WooCommerce" className="woo-options">
          <button className="btn btn-sm" type="button" aria-pressed={plugin === 'personal'} onClick={() => setPlugin('personal')}>
            Pay Personal
          </button>
          <button className="btn btn-sm" type="button" aria-pressed={plugin === 'sepay'} onClick={() => setPlugin('sepay')}>
            SePay Gateway
          </button>
        </div>
        {plugin === 'personal' ? (
          <>
            <p><strong>Pay Personal 0.2.2 chỉ dùng trên cửa hàng thử nghiệm.</strong> Sao lưu trước khi cài. Dùng PHP 8.1 trở lên, bật WooCommerce và chọn tiền tệ VND.</p>
            <a className="btn btn-primary woo-download" href={pluginUrl} download={pluginFile}>
              <Download size={16} aria-hidden="true" />
              Tải plugin WooCommerce
            </a>
            <ol>
              <li>Trong WordPress, vào <strong>Plugin → Cài plugin → Tải plugin lên</strong>. Chọn tệp <code>{pluginFile}</code> vừa tải, giữ nguyên định dạng ZIP. Bấm <strong>Cài đặt ngay → Kích hoạt</strong>.</li>
              <li>Vào <strong>WooCommerce → Cài đặt → Thanh toán → Pay Personal</strong>. Chọn ngân hàng, nhập đủ số tài khoản thử, tên chủ tài khoản và hạn chuyển khoản. Giữ nguyên số 0 đầu.</li>
              <li>Trong Pay Personal, mở <strong>Báo đơn tự động → Thêm địa chỉ nhận đơn</strong>. Đặt tên, chọn <strong>Chỉ khi có Tiền vào (+)</strong>. Nhập địa chỉ gốc bên dưới để lấy URL nhận webhook.
                <WooWebhookAddress />
              </li>
              <li>Chọn <strong>Mẫu tin nhắn tự viết (Discord / Slack)</strong> và <strong>Chữ ký bảo mật</strong>. Dán mẫu v1 vào ô <strong>Mẫu tin nhắn gửi đi</strong>. Chép mã chữ ký ngẫu nhiên riêng cho shop (ít nhất 32 ký tự, không có khoảng trắng) vào <strong>Khóa ký webhook</strong> trong WooCommerce.
                <div className="woo-options">
                  <CopyButton value={template.trim()} label="mẫu webhook WooCommerce" text="Chép mẫu v1" size="sm" />
                </div>
                <pre className="code-block">{template.trim()}</pre>
              </li>
              <li>Mở <strong>Tuỳ chọn lọc nâng cao</strong>, chọn đúng một ngân hàng và nhập đủ số tài khoản như ở bước 2. Đặt số tiền tối thiểu bằng 0, để trống tiền tố và tắt yêu cầu mã đơn. Bấm <strong>Tạo kết nối</strong>, sau đó bật và lưu cổng ở WooCommerce.</li>
              <li>Đặt một đơn thử. Kiểm tra QR, số tiền và mã PP gồm 16 chữ số sau tiền tố. Xem <strong>Lịch sử gửi đi</strong> và ghi chú đơn hàng khi thử với dữ liệu ngân hàng có cấu trúc từ nguồn đã xác thực.</li>
            </ol>
            <p><strong>Đối soát khi báo hết thời gian:</strong> xem trạng thái đơn và ghi chú WooCommerce trước khi gửi lại. WooCommerce có thể đã cập nhật đơn dù Pay Personal chưa nhận được phản hồi. Không yêu cầu khách chuyển lần nữa.</p>
            <p>Nút thử webhook chỉ kiểm tra kết nối. Tin nhắn iPhone dạng văn bản và tin trong hộp thư đối chiếu không tự xác nhận đơn WooCommerce.</p>
          </>
        ) : (
          <>
            <p><strong>SePay Gateway dùng tài khoản SePay.</strong> Kiểm tra khả năng tương thích với phiên bản WordPress và WooCommerce của shop trước khi cài.</p>
            <ol>
              <li>Bật WooCommerce. Đăng nhập <a href="https://my.sepay.vn/" target="_blank" rel="noopener noreferrer">SePay</a> và liên kết tài khoản ngân hàng nhận tiền.</li>
              <li>Trong WordPress, vào <strong>Plugin → Cài plugin</strong>, tìm <a href="https://wordpress.org/plugins/sepay-gateway/" target="_blank" rel="noopener noreferrer">SePay Gateway</a> của <strong>sepayteam</strong>. Bấm <strong>Cài đặt ngay → Kích hoạt</strong>.</li>
              <li>Vào <strong>WooCommerce → Cài đặt → Thanh toán → SePay → Kết nối tài khoản</strong>. Đăng nhập SePay, xem các quyền được yêu cầu rồi chọn <strong>Cho phép</strong> nếu đồng ý.</li>
              <li>Chọn tài khoản nhận và tài khoản ảo (VA) nếu ngân hàng yêu cầu. Bấm <strong>Hoàn tất thiết lập</strong>, bật phương thức thanh toán và lưu.</li>
              <li>Kiểm tra webhook trong SePay. Đặt đơn thử, đối chiếu QR, số tiền, nội dung chuyển khoản và ghi chú của đơn trong WooCommerce.</li>
            </ol>
            <p>SePay tự tạo webhook khi kết nối tài khoản. Tránh gửi trùng bằng cách chỉ dùng một nguồn báo đơn. Mẫu <strong>Web WordPress / SePay</strong> ở đây dành cho website cần Pay Personal gửi dữ liệu theo định dạng SePay.</p>
            <a href="https://docs.sepay.vn/woocommerce.html" target="_blank" rel="noopener noreferrer">Xem hướng dẫn có ảnh của SePay ↗</a>
          </>
        )}
      </div>
    </details>
  );
}
