# LearnPress: thu học phí một lần bằng VietQR

**Pay Personal for LearnPress 0.2.0 · Bản thử.** Học viên mở trang thanh toán Pay Personal. WordPress kiểm tra khoản thu bằng WP-Cron để LearnPress hoàn tất đơn. Không cần WooCommerce hay webhook.

## Bắt đầu nhanh

1. **Cài cổng:** tạo khóa API riêng có tiền tố `PAYLP1`, khai báo bốn hằng trên máy chủ rồi kích hoạt plugin trong WordPress.
2. **Bật lịch:** đặt WP-Cron chạy đều, kiểm tra cấu hình và bật cổng ở **LearnPress → Cài đặt → Thanh toán → Pay Personal**.
3. **Thử một khóa học:** học viên đăng nhập, chọn **Chuyển khoản VietQR** rồi **Tạo đơn và mở VietQR**. Sau khi thử, quay lại **Hồ sơ → Đơn hàng (My Orders)**. Kiểm tra cả đơn và quyền vào khóa học.

## 1. Chuẩn bị website học thử

- Tạo bản sao riêng của website và cơ sở dữ liệu. Dùng khóa học, học viên, hộp thư và tài khoản nhận tiền giả lập. Không dùng thông tin thật hoặc chuyển tiền đến mã thử.
- Cần quyền cài plugin, quản trị LearnPress, thiết lập máy chủ WordPress và lịch chạy. Bên Pay Personal cần quyền quản lý tài khoản nhận, khóa API và xem Link thu tiền.
- Bật LearnPress 4.x. Trong **LearnPress → Cài đặt**, đặt tiền tệ VND, kiểm tra trang thanh toán và tạo khóa học trả phí một lần. Tổng đơn phải là số nguyên dương, tối đa 10.000.000.000 ₫, chưa có mã giao dịch. Gói thuê bao không được hỗ trợ.
- Dùng PHP 8.1+ 64-bit và MySQL/MariaDB có `GET_LOCK` và `RELEASE_LOCK` trên cùng kết nối ghi. Máy chủ phải gọi được HTTPS đến Pay Personal và có đồng hồ đúng giờ. WP-Cron phải hoạt động để tự cấp quyền sau thanh toán.

## 2. Tạo khóa riêng cho website

1. Trên Pay Personal thử nghiệm, vào **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**. Kiểm tra mã ngân hàng và số tài khoản nhận thử đã lưu; giữ nguyên số 0 đầu.
2. Vào **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu chưa có khóa, chọn **Tạo API Key đầu tiên**. Đặt tên gợi nhớ website và môi trường.
3. Tại **Quyền truy cập**, chỉ chọn `links:read` và `links:write`. Bỏ các quyền mặc định khác. Chọn đúng ngân hàng trong **Ngân hàng được phép** và nhập `PAYLP1` vào **Tiền tố mã đơn**. Nếu có bộ nhận diện mã riêng, mã gồm tiền tố này và 18 ký tự thuộc 0–9, A–F.
4. Để trống danh sách Origin trình duyệt, tắt dữ liệu nhạy cảm. Bấm **Tạo API Key** rồi lưu giá trị hiện một lần vào kho bí mật của máy chủ. Không gửi khóa cho học viên, dán vào trang khóa học hoặc lưu trong Git.

## 3. Cấu hình WordPress và bật cổng

1. Cấp biến môi trường `PPLP_API_KEY` cho tiến trình PHP. Trong `wp-config.php`, trước đoạn nạp WordPress, khai báo bốn hằng sau. Thay tên miền, mã ngân hàng và số tài khoản minh họa bằng dữ liệu thử của bạn.

```php
define( 'PPLP_ORIGIN', 'https://pay.example.test' );
define( 'PPLP_API_KEY', getenv( 'PPLP_API_KEY' ) );
define( 'PPLP_BANK', 'MB' );
define( 'PPLP_ACCOUNT', '0012345678' );
```

2. Dùng tên miền HTTPS chữ thường, không thêm đường dẫn, cổng hoặc dấu gạch chéo cuối. Mã ngân hàng viết hoa. Số tài khoản là chuỗi từ 4 đến 30 chữ số, không phải số nguyên. Kiểm tra máy chủ chạy WP-Cron cũng đọc được cùng cấu hình.
3. Chép thư mục `plugins/pay-personal-learnpress` vào `wp-content/plugins/`. Sau khi chép, tệp chính phải là `wp-content/plugins/pay-personal-learnpress/pay-personal-learnpress.php`. Có thể tự nén thư mục plugin, giữ thư mục gốc và bỏ `tests/`, rồi dùng **Plugin → Cài plugin → Tải plugin lên**.
4. Kích hoạt **Pay Personal for LearnPress** trong WordPress. Mở **LearnPress → Cài đặt → Thanh toán → Pay Personal**, chọn **Bật Pay Personal** và lưu. Nếu hiện “Chưa đủ cấu hình”, sửa bốn hằng trước khi tiếp tục.
5. Trên site thử ít lượt truy cập, nhờ quản trị máy chủ kích hoạt WP-Cron mỗi phút theo quy trình của hosting. Nếu đã có lịch riêng, kiểm tra lịch đó thay vì tạo thêm. Tác vụ của plugin là `pplp_check_payment`, chỉ xuất hiện sau khi đơn đã gắn liên kết.

Xem thêm [cách dùng QR và kiểm tra trạng thái trên điện thoại](./public-checkout.md).

## Kiểm tra an toàn

- Mở trang quản trị cổng. Dòng **Đã có cấu hình máy chủ** chỉ cho biết các giá trị hợp lệ về hình thức, không xác minh kết nối, quyền khóa hay lần chạy lịch gần nhất.
- Dùng học viên chưa có quyền học. Đơn chưa thanh toán không được mở nội dung trả phí. Đơn hoàn tất phải mở đúng khóa cho đúng người, không cấp lặp.
- **Pay đã nhận đủ tiền** chưa có nghĩa là học viên đã được cấp quyền. Không yêu cầu chuyển thêm trong lúc chờ WP-Cron.

## 4. Tạo đơn mẫu và kiểm tra quyền học

1. Dùng tài khoản học viên thử chưa có quyền học. Mở khóa học giá 150.000 ₫, vào thanh toán và chọn **Chuyển khoản VietQR** rồi bấm **Tạo đơn và mở VietQR**. Kiểm tra LearnPress tạo một đơn chờ thanh toán.
2. Trên trang Pay Personal, đối chiếu tên miền, tài khoản nhận, số tiền và mã bắt đầu bằng `PAYLP1`. Liên kết có hiệu lực 30 phút. Trong **Link thu tiền** của Pay Personal, tìm đúng mã vừa hiển thị, không tự tạo liên kết thứ hai.
3. Quay lại website học bằng tay. Trong **Hồ sơ → Đơn hàng (My Orders)**, mở đơn vừa tạo rồi bấm **Kiểm tra thanh toán**. Khi chưa có tiền và QR còn hạn, chủ đơn đăng nhập có thể chọn **Mở lại VietQR (tab mới)**. Không chuyển nếu đã thanh toán. Khi chưa có tiền, đơn vẫn chờ và học viên không được mở nội dung trả phí. Không dùng trang hoàn tất hay ảnh QR để kết luận đã thanh toán.
4. Nếu có bộ dữ liệu thử khép kín với các tình huống đã đối soát, kiểm tra trường hợp nhận đủ đúng hạn. Lần kiểm tra đầu được lên lịch sau khoảng một phút, các lần tiếp theo cách khoảng hai phút. Sau 30 phút, lịch giãn thành mười phút cho đơn còn cần kiểm tra, tối đa 24 giờ tính từ lần tạo đầu. Đây là lịch dự kiến, không phải cam kết thời gian cập nhật.
5. Vào **LearnPress → Đơn hàng**. Khi API báo `paid`, số nhận đúng tổng, còn thiếu 0, giao dịch khớp và thời gian hợp lệ, plugin gọi `LP_Order::payment_complete`. Xác nhận đơn **Hoàn thành**, đúng học viên có quyền học, không có lần cấp trùng. Kiểm tra email trong hộp thư thử nếu đã bật thông báo. Nếu không có nguồn thử phù hợp, chỉ ghi nhận đã kiểm tra bước tạo đơn và QR.

6. Đăng nhập lại với tài khoản học viên. Khi thấy **Đơn đã hoàn thành**, kiểm tra nút **Vào khóa học** và thử mở một bài trả phí. Nếu LearnPress còn yêu cầu **Ghi danh (Enroll)**, hoàn tất bước này. Nếu thiếu quyền, giữ mã đơn để đối chiếu.

### Kiểm tra trường hợp khác

- Với khoản thiếu, khóa học chưa mở và plugin không hiện lại QR toàn giá. Việc thử lại cùng đơn dùng mã cũ. Phản hồi tạo trùng 409 chỉ khiến máy chủ đọc lại liên kết, không xác nhận đã trả.
- Khi có khoản dư, hết hạn, nộp trễ hoặc đơn đã hủy, đối chiếu thủ công. Hủy đơn LearnPress không hủy liên kết Pay Personal. Không có tự hoàn tiền hoặc tự mở lại đơn.
- Plugin không thêm điều kiện bắt buộc đăng nhập riêng. Việc cho khách mua và cách gắn người học do LearnPress quản lý. Chỉ chủ đơn đăng nhập mới kiểm tra và mở lại mã từ trang đơn; không dùng tính năng này cho khách vãng lai hoặc đơn nhóm.

## 5. Khắc phục khi đơn còn chờ

- **Không thấy cổng:** kiểm tra LearnPress đã bật, tiền tệ VND, ô bật cổng và bốn hằng. Nếu mở được từ trình duyệt nhưng không tạo được link, xác minh DNS, chứng chỉ HTTPS và quyền truy cập từ máy chủ WordPress. Không tắt kiểm tra chứng chỉ.
- **Đã thấy tiền nhưng chưa mở khóa học:** dò mã trong Link thu tiền và đơn LearnPress. Kiểm tra lịch `pplp_check_payment`, quyền `links:read`, ngân hàng, tiền tố và giờ hệ thống. Kỹ thuật viên có thể xem mã trong metadata `_pplp_receipt_v1` và thời điểm lỗi gần nhất ở `_pplp_last_check_failed_at` nếu có. Không sửa các trường này để chạy lại.
- **Đổi tên miền hoặc tài khoản giữa chừng:** đơn đã gắn với website, mã đơn, tổng tiền và tài khoản ban đầu. Dừng nhận đơn mới và đối chiếu các liên kết cũ. Không yêu cầu học viên trả lại.

## 6. Tắt cổng, đổi khóa hoặc gỡ

1. Bỏ chọn **Bật Pay Personal** để chặn lượt thanh toán mới. Giữ plugin, cấu hình và WP-Cron hoạt động trong lúc đối soát các đơn cũ.
2. Khi đổi khóa định kỳ, tạo khóa mới cùng ngân hàng, tiền tố và hai quyền ban đầu. Thay biến môi trường cho máy chủ web và tiến trình lịch, nạp lại cấu hình và kiểm tra một đơn mẫu. Sau đó dùng **Thu hồi & Xóa** cho khóa cũ. Nếu lộ khóa, thu hồi ngay và rà soát trước khi mở lại.
3. Trước khi vô hiệu hóa plugin, đối chiếu tất cả đơn chờ và liên kết còn hiệu lực. Sao lưu dữ liệu đơn và lịch; gỡ plugin không phải thao tác hủy liên kết hay hoàn tiền.

## Tài liệu chính thức

- [LearnPress: cách đăng ký cổng thanh toán](https://github.com/LearnPress/learnpress/blob/develop/inc/gateways/class-lp-gateways.php)
- [LearnPress: xử lý trạng thái đơn](https://github.com/LearnPress/learnpress/blob/develop/inc/order/class-lp-order.php)
- [WordPress: cách WP-Cron hoạt động](https://developer.wordpress.org/plugins/cron/)
