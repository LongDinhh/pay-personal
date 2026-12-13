# Pay Personal cho LearnPress 0.1.0

Cổng VietQR cho **đơn học một lần bằng VND**. Học viên mở trang thanh toán của Pay Personal. WordPress dùng Open API để kiểm tra đơn từ máy chủ; trình duyệt không được phép xác nhận giao dịch. Không yêu cầu WooCommerce, tài khoản SePay hay URL webhook nhận từ bên ngoài.

**Trạng thái:** bản thử nghiệm dành cho staging. Đã kiểm tra bằng PHP với LearnPress, WP-Cron, cơ sở dữ liệu và HTTP giả lập, chưa chứng nhận trên WordPress/LearnPress thật. Không dùng khóa hoặc giao dịch thật để thử.

## Cài đặt thử

1. Bật LearnPress 4.x, đặt tiền tệ VND. Cần PHP 8.1+ 64-bit, MySQL/MariaDB có `GET_LOCK` và `RELEASE_LOCK` trên cùng kết nối ghi, WP-Cron chạy đều (nên gọi mỗi phút bằng lịch máy chủ), cùng giờ hệ thống chính xác ở hai phía.
2. Trên Pay Personal **thử nghiệm**, tạo khóa riêng cho website này với `links:read` và `links:write`. Chỉ cho phép ngân hàng nhận và tiền tố `PAYLP1`. Nếu có cấu hình bộ nhận diện mã đơn, cho phép `PAYLP1` theo sau bởi 18 ký tự chữ số hoặc A–F. Không dùng khóa tài khoản quản trị.
3. Trên máy chủ WordPress, đặt các hằng số trong `wp-config.php` trước khi nạp WordPress. Thay bằng địa chỉ HTTPS của Pay Personal, mã ngân hàng chuẩn và **chuỗi** số tài khoản thử đã lưu, kể cả số 0 đầu. Chỉ dùng tên miền chữ thường, không có đường dẫn hay dấu `/` cuối. Nạp khóa từ biến môi trường của máy chủ, không lưu vào Git.

   ```php
   define( 'PPLP_ORIGIN', 'https://pay-staging.example.org' );
   define( 'PPLP_API_KEY', getenv( 'PPLP_API_KEY' ) );
   define( 'PPLP_BANK', 'MB' );
   define( 'PPLP_ACCOUNT', '0012345678' );
   ```

4. Chép cả thư mục `pay-personal-learnpress` vào `wp-content/plugins/` hoặc tự nén thư mục này thành ZIP (giữ thư mục gốc, có thể bỏ `tests/`) rồi tải lên WordPress. Kích hoạt plugin và bật **LearnPress → Cài đặt → Thanh toán → Pay Personal**. Mặc định cổng tắt.
5. Tạo đơn khóa học mẫu, chọn Pay Personal và kiểm tra trang VietQR hiển thị đúng mã đơn, tài khoản và số tiền. Dùng dữ liệu thử trên môi trường riêng cho cả hai phía. Kiểm tra đơn LearnPress vẫn chờ khi chưa đủ tiền, hoàn thành đúng một lần sau khi API xác nhận thanh toán hợp lệ, không mở khóa học nếu đơn đã hủy. Trên trang thanh toán, học viên cần tự quay lại website khóa học; không có chuyển hướng về shop tự động.

## Cơ chế và giới hạn

- Lưu mã riêng cho từng đơn trước khi gọi `POST /api/v1/payment-links`. Nếu phản hồi thất lạc, cùng đơn dùng lại mã; khi trùng mã (409), plugin đọc lại liên kết qua `GET /api/v1/payment-links/{order_code}`, không mặc định đã trả tiền.
- QR hiệu lực 30 phút. WP-Cron kiểm tra sau khoảng một phút, tiếp đó khoảng hai phút một lần, rồi giãn lịch sau 30 phút. Đơn vẫn chờ được kiểm tra tối đa 24 giờ từ lần tạo đầu. Tùy lịch hoạt động và hạn mức API, kết quả có thể đến chậm. Không đổi tên miền, ngân hàng, tài khoản hoặc khóa đã cấp quyền khi đang có đơn chờ.
- Chỉ gọi `LP_Order::payment_complete` khi đơn còn chờ, chưa có biên nhận, đúng cổng, site, mã, slug, tài khoản, ngân hàng, số tiền, trạng thái `paid`, số dư nợ bằng 0, có ID giao dịch khớp và thời điểm thanh toán hợp lệ. Open API v1 định giá bằng VND. Khóa theo ID đơn giúp hai lượt xử lý không cấp quyền trùng.
- Thiếu tiền: chưa cấp quyền, chờ tổng tiền khớp chính xác, không hiển thị lại mã QR toàn giá khi đã nhận một phần. Thừa tiền, nộp trễ, hết hạn, hủy, thay đổi cấu hình hoặc xung đột dữ liệu: quản trị viên cần đối soát hai bên bằng mã trong metadata `_pplp_receipt_v1`. Không tự hoàn tiền, mở lại đơn hay thu định kỳ. Không tự hủy link phía Pay Personal khi hủy đơn LearnPress. Đối soát các đơn chờ trước khi tắt plugin. Mốc lỗi kiểm tra gần nhất (nếu có) lưu ở `_pplp_last_check_failed_at`.
- Plugin tin cậy kết quả đối soát từ Pay Personal, không tự xác thực sao kê ngân hàng. Chỉ bật khi các nguồn ghi nhận giao dịch của Pay Personal đáp ứng yêu cầu của cửa hàng. Không dùng chung môi trường thử và thật.

## Kiểm thử cục bộ

Từ thư mục gốc repo:

```sh
php -n plugins/pay-personal-learnpress/tests/gateway-test.php
```

Fixture không gọi mạng. Cần thử thêm trên staging thật: hiển thị cấu hình và checkout, SQL lock, WP-Cron, chuyển trạng thái đơn, cấp quyền khóa học và gửi thư qua hộp thư thử.

Tham chiếu mã nguồn: [đăng ký cổng LearnPress](https://github.com/LearnPress/learnpress/blob/develop/inc/gateways/class-lp-gateways.php), [xử lý đơn](https://github.com/LearnPress/learnpress/blob/develop/inc/order/class-lp-order.php), [Open API Pay Personal](../../src/worker/open-api.ts).
