# Trang thanh toán VietQR của Pay Personal

Dành cho người mua và chủ shop dùng liên kết dạng `/pay/<mã liên kết>`. Đây là trang của **Pay Personal**, tách biệt với trang đơn hàng của shop. **Đã nhận đủ tiền** chỉ có nghĩa Pay Personal đã ghi nhận đủ số tiền. Hãy kiểm tra đơn, quyền học hoặc giao hàng tại nơi đặt hàng.

## Người mua: chuyển khoản một lần

1. Mở liên kết từ chính nơi đặt hàng. Kiểm tra tên miền, tên cửa hàng, đơn, số tiền và thời gian còn lại. Nếu khác với đơn đã đặt hoặc ngân hàng đã trừ tiền, **không chuyển lại**.
2. Chọn **một** cách bên dưới. Trong ứng dụng ngân hàng, đối chiếu tên chủ tài khoản, số tài khoản, số tiền và toàn bộ nội dung trước khi xác nhận. Nếu tên không khớp, dừng lại và hỏi người bán.
3. Sau khi chuyển, quay lại trang Pay Personal. Trang tự kiểm tra khi mở lại thẻ. Bấm **Kiểm tra lại** nếu cần. Nút này chỉ đọc trạng thái, không tạo giao dịch hoặc xác nhận hộ shop.
4. Khi thấy **Đã nhận đủ tiền**, có thể bấm **Tải biên lai** để lưu ảnh PNG hoặc sao chép mã đơn. Biên lai không thay thế hóa đơn điện tử.

### Chỉ có một điện thoại

Bấm **Tải ảnh QR**. Nếu tệp nằm trong thư mục Tải xuống, mở ảnh rồi chọn lưu vào Ảnh nếu ứng dụng ngân hàng chỉ đọc thư viện. Mở ứng dụng ngân hàng → **Quét QR → Chọn ảnh**. Tên nút tùy ngân hàng. Nếu không đọc được ảnh, chuyển sang nhập thủ công trước khi xác nhận, không thanh toán lần thứ hai.

Mục **Mở ứng dụng ngân hàng** cho phép tìm theo tên hoặc mã. Chỉ khi bấm vào ngân hàng thì trang mới thử mở ứng dụng. Nếu không mở được, tự mở ứng dụng từ màn hình điện thoại; không cần cài thêm tiện ích.

### Mã hiển thị trên máy tính hoặc một máy khác

Mở chức năng quét QR trong ứng dụng ngân hàng trên điện thoại. Quét mã trên màn hình, không dùng ảnh cũ. Nếu đơn không ấn định số tiền, nhập số đã thống nhất với người bán.

### Nhập thủ công

Bấm biểu tượng sao chép bên cạnh **Số tài khoản**, **Số tiền** và **Nội dung chuyển khoản**, rồi dán từng trường vào đúng ô của ngân hàng. Số tiền được chép dưới dạng chữ số, ví dụ 120.000₫ thành `120000`. Giữ nguyên số 0 đầu tài khoản và mã đơn, không thêm lời nhắn. Nếu trình duyệt chặn sao chép, chọn ô vừa hiện rồi dùng lệnh Sao chép của máy.

**Chia sẻ** hoặc **Chép link** chỉ dành cho người trả hộ. Người nhận có thể thấy thông tin thanh toán và trạng thái đơn. Không đăng công khai hoặc nhờ nhiều người chuyển cùng lúc.

## Khi đã chuyển tiền

- **LearnPress:** quay lại trang khóa học bằng tài khoản đã mua, mở mục **Đơn hàng**. Đợi vài phút để website đối chiếu trước khi kiểm tra quyền học. Nếu chưa có quyền, gửi mã đơn và biên lai cho đơn vị đào tạo.
- **NukeViet Shops / Wallet:** quay lại thẻ cửa hàng, bấm **Kiểm tra thanh toán** để hệ thống cập nhật đơn. Nút **Kiểm tra lại** trên Pay Personal không thực hiện bước này.
- **Botble và các shop khác:** mở trang đơn hàng tại nơi mua. Nếu trạng thái chưa đổi, liên hệ shop để kiểm tra; không đặt đơn mới chỉ vì trạng thái cập nhật chậm.

| Màn hình | Việc cần làm |
| --- | --- |
| Chờ chuyển khoản nhưng đã bị trừ tiền | Kiểm tra lịch sử ngân hàng. Đợi trang tự cập nhật hoặc bấm **Kiểm tra lại**. Nếu vẫn chờ, gửi mã đơn và mã giao dịch cho shop qua kênh riêng. |
| Đã nhận một phần | Không quét ảnh cũ. Ví dụ tổng 120.000₫, đã nhận 40.000₫ thì còn thiếu 80.000₫. Chỉ khi người bán đã đối chiếu và đồng ý mới mở **QR phần thiếu** nếu có. Một số cổng yêu cầu xử lý thủ công và không có nút này. |
| Đã nhận dư tiền hoặc sau hạn | Lưu biên lai, liên hệ shop. Trang không tự hoàn tiền hoặc mở lại đơn. |
| Hết thời gian, hết hạn hoặc đã hủy | Dừng chuyển. Nếu đã chuyển thì đối chiếu với shop trước khi dùng bất kỳ liên kết khác. |
| Không tìm thấy, thông tin không khớp hoặc mất mạng | Kiểm tra kết nối, giờ thiết bị và liên kết gốc. Bấm **Thử lại**. Nếu chưa xác định được trạng thái, đừng dùng ảnh QR đã lưu. |

## Chủ shop: triển khai và kiểm tra

1. Cập nhật **giao diện Pay Personal** đang phục vụ đường dẫn `/pay/`. Chỉ thay plugin trên website sẽ không thay đổi trang này. Giữ đúng tên miền HTTPS của Pay Personal và nguồn nhận tiền đã được xác minh. Không đưa khóa API vào liên kết.
2. Dùng shop thử, tài khoản nhận thử và dữ liệu mô phỏng. Tạo đơn VND mới, mở liên kết do plugin cấp. Thử màn hình hẹp, tải ảnh, sao chép từng trường, rồi rời thẻ và quay lại. Đối chiếu mã đơn, tài khoản và số tiền trên cả hai hệ thống.
3. Kiểm tra trường hợp trả đủ, thiếu, dư, quá hạn và hủy. Với khoản đủ, xác nhận riêng trạng thái của **Pay Personal** và **đơn phía shop**. Với khoản bất thường, kiểm tra mã đơn, từng giao dịch, tổng nhận, người nhận, thời điểm và trạng thái trước khi xử lý. Không xác nhận giao hàng chỉ từ ảnh biên lai.
4. Nếu Pay Personal đã ghi nhận nhưng đơn chưa cập nhật, kiểm tra kết nối và quyền đọc liên kết từ máy chủ shop. Xem lịch đối chiếu của LearnPress/Botble hoặc bước xác nhận tại Wallet. Các bộ kết nối chỉ đọc đơn không tự đổi trạng thái shop. Không yêu cầu khách gửi mật khẩu, OTP hay khóa API.
