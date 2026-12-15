# Pay Personal for WooCommerce 0.2.2

Bản kiểm thử staging, mặc định tắt. Không thử với đơn, khách hàng, giao dịch hoặc khóa thật. Không phải bộ tính năng đầy đủ trong kế hoạch.

**Bắt đầu tại [Hướng dẫn theo từng màn hình](docs/huong-dan.md)**: cài và nâng cấp, sao chép cấu hình, thử đơn 189.000 ₫, xử lý lỗi và kiểm tra khi chuyển ứng dụng trên điện thoại.

Bản 0.2.2 mở thẳng thẻ thanh toán sau khi đặt đơn và từ liên kết trong email, nếu liên kết chưa có điểm neo khác. Thẻ hiện số tiền còn thiếu, đồng hồ, VietQR, cách dùng trên cùng điện thoại và nút **Kiểm tra lại** chỉ đọc. Quản trị có ba bước thiết lập, mẫu gửi đi và hướng dẫn đối soát theo lý do. Không đổi giao thức ký hoặc quy tắc ghi tiền.

## Cài trên shop thử nghiệm

1. Sao lưu shop thử nghiệm. Trong WordPress chọn **Plugins → Add Plugin → Upload Plugin** và tải ZIP cài đặt có đuôi `-v0.2.2.zip` (không phải ZIP bàn giao). Bật WooCommerce trước khi kích hoạt plugin. Máy cần PHP 8.1+ và MySQL/MariaDB với khóa theo phiên `GET_LOCK()`, kết nối cơ sở dữ liệu ghi chính. Bản này được kiểm thử tích hợp trên WordPress 7.2, WooCommerce 11.3.2 và MariaDB 11.8.
2. Trong **WooCommerce → Settings → Payments → Pay Personal**, điền ngân hàng và toàn bộ số tài khoản nhận trong fixture Pay Personal, chủ tài khoản, hạn chuyển khoản (1–1440 phút) và khóa HMAC riêng cho staging. Có thể cấp khóa bằng hằng `PPWC_WEBHOOK_SECRET` ở máy chủ thay vì ô cấu hình. Bật cổng sau khi kiểm tra đầy đủ; chỉ dùng tiền tệ VND. Mỗi cổng gắn với đúng một tài khoản nhận. Giữ đồng hồ máy chủ đúng giờ.
3. Hai nhánh Pay Personal đã tích hợp adapter. Xem [hướng dẫn cấu hình](docs/ppwc-wire.md). Gửi webhook từ Pay Personal tới `https://<shop-thu-nghiem>/wp-json/pay-personal/v1/webhook` bằng mẫu v1 và cùng khóa HMAC. Dùng HTTPS. Không tắt xác thực, không dùng khóa hay mật khẩu đã gửi qua chat, không đưa khóa vào payload/log.
4. Tạo đơn giả từ checkout. Kiểm tra QR, email giữ đơn (với hộp thư thử nghiệm), trang thanh toán, chuyển thiếu và giao dịch lặp, sau đó chuyển đủ bằng fixture kiểm thử. Thử một đơn khác hết hạn và xác nhận tồn kho trở lại đúng một lần. Kiểm tra Action Scheduler/WP-Cron được chạy đều; đồng hồ trên trang có thể về 0 trước lúc tác vụ hủy thực thi. Không cấu hình công cụ khác tự hủy các đơn Pay Personal đang giữ.
5. **WooCommerce → Pay Personal** có hàng chờ và ô dán JSON chuẩn hóa để xem kết quả đọc, không ghi giao dịch hoặc thay đổi đơn. Phần này dùng quyền `manage_woocommerce` hiện có, không phải quyền nhân viên tùy chỉnh.

## Nhiều tài khoản nhận tiền

- Vào **WooCommerce → Cổng Pay Personal → Thêm và cấu hình**. Nhập mã cố định như `quay2`, rồi chọn ngân hàng, số tài khoản đầy đủ, chủ tài khoản, hạn, tên hiển thị riêng và bật cổng. Có thể thêm hai tài khoản cùng ngân hàng. Dùng **↑ Lên / ↓ Xuống** để đổi thứ tự; thứ tự dùng chung với WooCommerce. Classic và Checkout Block đều hiển thị từng cổng riêng.
- Logo tùy chọn: vào **Media → Thư viện**, mở ảnh và lấy ID trong đường dẫn quản trị (ví dụ `item=123`). Chỉ nhận ảnh công khai PNG, JPEG hoặc WebP thuộc thư mục uploads cùng website. Không nhập URL. Để trống thì dùng biểu tượng có sẵn.
- Chỉ dùng **một khóa ký riêng cho shop** trong cổng chính `pay_personal` hoặc `PPWC_WEBHOOK_SECRET`. Cổng chính không cần bật để các cổng khác hoạt động. Chọn **Cấu hình** và bỏ chọn **Bật** để ngừng nhận đơn mới. Không xóa mã cổng, khóa hoặc dữ liệu sổ khi còn đơn chờ. Đổi cấu hình không đổi tài khoản, mã và hạn đã lưu trên đơn cũ, kể cả đơn của bản 0.1.0.
- **MoMo, Viettel Money, VNPT Money chỉ có hướng dẫn chuyển thủ công** đến số ví 10 chữ số bắt đầu bằng 0. Không tạo VietQR, không tự ghi tiền từ webhook và không tự hủy đơn ví. Khi hết hạn, hướng dẫn được ẩn nhưng đơn vẫn giữ hàng. Vào **WooCommerce → Đơn hàng**, kiểm tra lịch sử ví gốc rồi xác nhận hoặc hủy thủ công; rà soát đơn đang giữ hằng ngày. Không xác nhận theo ảnh chụp hoặc chỉ dựa vào số tiền.

## Mặc định đối soát

Chỉ ghi tiền khi sự kiện đã ký đạt điều kiện nguồn, đúng tài khoản, đúng mã đơn và có mã giao dịch ngân hàng hợp lệ. Khoản thiếu cộng dồn; WooCommerce quyết định **Đang xử lý** hay **Hoàn thành** khi đã trả đủ. Khoản dư chỉ ghi nhận, không tự hoàn. Sự kiện trùng không cộng thêm. Đơn đã nhận một phần hoặc đang được bảo vệ để đối soát không tự hủy. Không tự mở lại đơn đã hủy khi tiền đến muộn.

Các trường hợp không rõ như MoMo thiếu nội dung, giao dịch nhiều mã, sai tài khoản hoặc đã hủy được đưa vào hàng chờ nếu sự kiện gửi được chấp nhận; không tự khớp theo số tiền, chia hoặc gán tiền từ hàng chờ. Thông báo từ [khóa iPhone](docs/IPHONE.md) chỉ dùng để rà soát trong Pay Personal và không xác nhận đơn WooCommerce. Danh mục 37 mã ngân hàng/BIN dùng để cấu hình, không có nghĩa đã kiểm thử kết nối trực tiếp với 37 ngân hàng.

Nếu cần dừng thử, tắt cổng cho đơn mới và dừng dispatch staging; đối soát các đơn đang giữ và sao lưu sổ webhook trước khi gỡ. Không xóa bảng sổ webhook để chạy lại đơn.
