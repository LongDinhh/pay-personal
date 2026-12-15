# Pay Personal cho LearnPress 0.2.0

Cổng **chuyển khoản VietQR** cho khóa học thanh toán một lần bằng VND. Học viên đặt đơn trong LearnPress, chuyển khoản trên trang Pay Personal rồi kiểm tra quyền học trong hồ sơ. Không cần WooCommerce, tài khoản SePay hay URL webhook nhận tiền tại WordPress.

**Hai mốc khác nhau:** Pay xác nhận đã nhận tiền. LearnPress chỉ cấp quyền sau khi máy chủ WordPress kiểm tra giao dịch hợp lệ. Không chuyển thêm nếu ngân hàng đã trừ tiền mà khóa học chưa mở.

## Học viên: từ đặt đơn đến vào học

1. Đăng nhập đúng tài khoản, mở khóa học, bấm mua. Kiểm tra tên khóa và học phí. Nếu cần, mở **Thêm ghi chú (không bắt buộc)**.
2. Chọn **Chuyển khoản VietQR**. Nếu website mặc định chọn tiền mặt, hãy đổi sang VietQR. Bấm **Tạo đơn và mở VietQR** một lần. Giao diện dùng mẫu tùy chỉnh có thể vẫn ghi **Đặt hàng / Place order**.
3. Trên Pay Personal, kiểm tra tên người nhận, ngân hàng, tài khoản, số tiền và nội dung. Mã có hạn 30 phút từ lúc tạo, không phải từ lúc mở lại. Trên cùng điện thoại, lưu ảnh QR rồi chọn ảnh trong chức năng quét mã của ứng dụng ngân hàng. Không sửa số tiền hoặc mã chuyển khoản. Không chia sẻ link hay ảnh QR.
4. Khi Pay báo nhận tiền, quay lại website bán khóa học. Mở **Hồ sơ → Đơn hàng (My Orders) → số đơn → Kiểm tra thanh toán**. Pay không tự chuyển hướng về website. Chỉ chủ đơn cá nhân đã đăng nhập có bảng kiểm tra; không dùng tài khoản khác hoặc link biên nhận của người khác.
5. Khi xuất hiện **Vào khóa học: …**, bấm để mở đúng khóa. Nếu LearnPress hiện **Ghi danh / Enroll**, chọn để bắt đầu.

| Bạn thấy gì? | Cách xử lý |
|---|---|
| Chưa chuyển, đã đóng trang QR | Mở đơn cũ → **Kiểm tra thanh toán** → **Mở lại VietQR (tab mới)** nếu còn hạn và chưa ghi nhận tiền. Không đặt thêm đơn. |
| Ngân hàng đã trừ tiền, Pay chưa thấy | Không chuyển lại. Giữ biên lai, chờ vài phút rồi kiểm tra. Nếu vẫn thiếu, liên hệ nơi bán với số đơn và biên lai qua kênh riêng. |
| Pay đã nhận đủ tiền, LearnPress còn chờ | Chờ lịch đối soát, rồi kiểm tra lại đơn. Nút kiểm tra chỉ đọc, không cấp quyền. |
| Thiếu, thừa, quá hạn, hủy hoặc cần kiểm tra | Dừng chuyển. Nhờ nơi bán đối chiếu. Không quét mã toàn giá lần nữa, không tự tạo đơn thay thế. |
| Đơn hoàn thành nhưng chưa có nút vào học | Tải lại, kiểm tra đúng tài khoản. Nếu vẫn chưa có quyền, gửi số đơn cho nơi bán. Không trả lại lần nữa. |
| Phiên hết hạn hoặc bấm quá nhanh | Đăng nhập lại, vào đơn từ hồ sơ. Đợi ít nhất 15 giây giữa hai lần kiểm tra. |

## Quản trị: cài trên môi trường thử

**Chuẩn bị:** WordPress và LearnPress đang hoạt động; PHP 8.1+ 64-bit; MySQL/MariaDB hỗ trợ `GET_LOCK` và `RELEASE_LOCK` trên cùng kết nối ghi; HTTPS; đồng hồ hai máy chủ chính xác. Dùng dữ liệu, tài khoản nhận và khóa API riêng cho thử nghiệm. Không chuyển tiền thật để thử.

### 1. Tạo cấu hình Pay Personal

1. Lưu một tài khoản ngân hàng thử. Ghi lại mã ngân hàng và số tài khoản, giữ cả số 0 ở đầu.
2. Tạo khóa Open API riêng cho website, cấp `links:read` và `links:write`. Giới hạn đúng ngân hàng và tiền tố đơn `PAYLP1`. Nếu dùng bộ nhận diện mã, cho phép `PAYLP1` theo sau bởi 18 ký tự từ 0–9 và A–F. Không dùng mật khẩu quản trị.
3. Cấp biến môi trường `PPLP_API_KEY` cho cả PHP chạy website và tiến trình chạy WP-Cron. Không dán khóa vào giao diện, Git, URL, ảnh hoặc nhật ký. Trong `wp-config.php`, trước khi WordPress nạp `wp-settings.php`, đặt các hằng số sau bằng **thông tin thử của bạn**:

   ```php
   define( 'PPLP_ORIGIN', 'https://pay-staging.example.org' );
   define( 'PPLP_API_KEY', getenv( 'PPLP_API_KEY' ) );
   define( 'PPLP_BANK', 'MB' );
   define( 'PPLP_ACCOUNT', '0012345678' );
   ```

   Tên miền Pay dùng HTTPS, chữ thường, không có cổng, đường dẫn hay dấu `/` cuối. Kiểm tra DNS, chứng chỉ TLS và quyền kết nối HTTPS đi từ máy chủ WordPress. Không tắt xác minh TLS.

### 2. Cài đặt trong WordPress

1. Bật LearnPress, chọn tiền tệ **VND**. Nên đặt số chữ số thập phân bằng 0, phân tách hàng nghìn bằng dấu chấm, chọn đúng múi giờ website. Hoàn tất cài trang Checkout và Profile của LearnPress, bật mục Đơn hàng cho học viên.
2. Chép thư mục `pay-personal-learnpress` vào `wp-content/plugins/`, hoặc nén cả thư mục gốc rồi tải qua **Plugin → Cài mới → Tải plugin lên**. ZIP phải có `pay-personal-learnpress/pay-personal-learnpress.php` cùng `assets/` và `includes/`; có thể bỏ `tests/`. Kích hoạt plugin.
3. Vào **LearnPress → Cài đặt (Settings) → Thanh toán (Payments) → Pay Personal**. Đọc hướng dẫn tại chỗ. “Đã có cấu hình máy chủ” chỉ xác nhận định dạng, chưa xác nhận kết nối hoặc quyền API. Cổng mặc định tắt. Chọn **Bật Pay Personal** và **Lưu / Save settings**. Plugin không tự đổi thứ tự hay chọn thay cổng mặc định của cửa hàng.
4. Không lưu đệm trang Checkout, Profile, đơn hàng hoặc biên nhận qua CDN/cache dùng chung. Không chia sẻ URL chứa khóa đơn. Các nhãn WordPress, LearnPress hoặc giao diện ngoài plugin dùng ngôn ngữ của trang. Muốn giao diện tiếng Việt, bật tiếng Việt và cập nhật bản dịch của các thành phần đó.

### 3. Đảm bảo lịch cấp quyền hoạt động

Dùng lịch máy chủ chạy WP-Cron mỗi phút, nhất là khi ít người truy cập hoặc `DISABLE_WP_CRON` bật. Ví dụ nếu dùng WP-CLI, thiết lập tác vụ dưới tài khoản website với đúng đường dẫn:

```cron
* * * * * /usr/local/bin/wp --path=/duong-dan/wordpress cron event run --due-now
```

Lệnh chạy **mọi** sự kiện WordPress đến hạn, không chỉ thanh toán. Sau khi tạo đơn thử, dùng `wp cron event list --fields=hook,next_run_gmt` để tìm `pplp_check_payment`. Nếu Pay nhận tiền nhưng đơn vẫn chờ, kiểm tra lịch, biến môi trường của tiến trình cron, giờ máy chủ, hạn mức Open API và quyền khóa.

## Kiểm tra trước khi triển khai

1. Tạo một học viên, một khóa học thử 129.000 ₫. Tạo đơn từ nút mua thực. Kiểm tra đúng tài khoản nhận, số tiền và mã trên Pay; đơn LearnPress phải còn chờ. Mở cùng đơn trong hồ sơ, kiểm tra và mở lại mã cũ. Xác minh không phát sinh link thứ hai.
2. Trên Pay thử nghiệm, dùng nguồn giao dịch thử được phép để ghi nhận một giao dịch vào khớp tài khoản, số tiền và mã trong hạn. Trước khi cron chạy, nút kiểm tra có thể báo **Pay đã nhận đủ tiền** nhưng chưa cấp quyền.
3. Chờ cron, xác minh đơn hoàn thành, giao dịch được ghi một lần và học viên vào được đúng khóa. Kiểm tra lại sau lần chạy kế tiếp. Không tự sửa trạng thái đơn để thay thế bước này.
4. Dùng đơn riêng cho sai mã, thiếu tiền, thừa tiền, thanh toán trễ và đơn đã hủy. Không trường hợp nào được tự mở khóa sai. Đăng xuất hoặc đăng nhập học viên thứ hai: không được thấy nút kiểm tra hoặc mở QR trên biên nhận người khác.
5. Nếu không thấy cổng: kiểm tra kích hoạt, tổng tiền VND nguyên dương, cài đặt cổng, URL và khóa. Nếu không thấy bảng kiểm tra: kiểm tra đăng nhập, quyền sở hữu, phiên bản LearnPress, mẫu giao diện và các hook trong mã nguồn. Website tự thay mẫu checkout, mẫu hồ sơ hoặc ẩn tab đơn hàng có thể không hiển thị đủ tiện ích.

## Kỹ thuật và giới hạn

- Mỗi đơn lưu mã riêng trước `POST /api/v1/payment-links`. Nếu mất phản hồi và gặp 409, đọc lại bằng `GET /api/v1/payment-links/{order_code}`. Không suy luận đã thanh toán từ 409. Mở lại chỉ GET sau xác minh chủ đơn, mã chống giả mạo gắn với đơn, cấu hình và trạng thái. Không nhận URL quay lại tùy ý.
- Lần đối soát đầu dự kiến sau 60 giây, sau đó mỗi 120 giây; sau 30 phút giãn thành 10 phút. Dừng sau tối đa 24 giờ từ lần tạo. Đây là lịch dự kiến, không phải cam kết thời gian xác nhận.
- Chỉ tiến trình đối soát gọi `payment_complete` khi giao dịch khớp đúng đơn còn chờ, site, cổng, mã, liên kết, ngân hàng, tài khoản, số tiền, trạng thái `paid`, dư nợ 0, ID giao dịch và thời điểm hợp lệ. Không cấp quyền bằng trạng thái trong trình duyệt.
- Thiếu tiền: chờ tổng tiền khớp chính xác; không hiện lại QR toàn giá. Thừa tiền, trễ, hủy, hết hạn, thay đổi cấu hình: đối chiếu hai bên bằng mã trong metadata `_pplp_receipt_v1`. Mốc lỗi kiểm tra gần nhất nếu có ở `_pplp_last_check_failed_at`. Không gửi toàn bộ metadata cho khách.
- Không tự hoàn tiền, tự hủy liên kết khi hủy đơn LearnPress, thu định kỳ hoặc đối chiếu sao kê ngân hàng độc lập. Không thay tên miền, ngân hàng, tài khoản hay tắt plugin khi còn đơn chưa đối soát. Chỉ dùng nguồn giao dịch Pay đáng tin cậy.

Từ gốc repo, chạy bộ kiểm thử ngoại tuyến (không gọi mạng):

```sh
php -n plugins/pay-personal-learnpress/tests/gateway-test.php
```

Đã thử luồng mua và kiểm tra trạng thái cục bộ với WordPress 7.2, LearnPress 4.5.1, PHP 8.4, MariaDB và Pay Worker/D1 cục bộ, giao dịch mô phỏng. Không phải thử nghiệm ngân hàng thật, iPhone vật lý, email thật hoặc mọi giao diện WordPress.

Tham chiếu mã: [đăng ký cổng LearnPress](https://github.com/LearnPress/learnpress/blob/develop/inc/gateways/class-lp-gateways.php), [xử lý đơn](https://github.com/LearnPress/learnpress/blob/develop/inc/order/class-lp-order.php), [Open API Pay Personal](../../src/worker/open-api.ts).
