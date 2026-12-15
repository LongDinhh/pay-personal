# WooCommerce: nhận chuyển khoản và cập nhật đơn qua webhook

**Pay Personal for WooCommerce 0.2.2 · Bản thử.** WooCommerce tạo mã và VietQR ngay trên đơn. Khi có khoản thu phù hợp, Pay Personal gửi webhook đã ký để cập nhật đơn. Không cần Link thu tiền hay khóa Open API.

## Bắt đầu nhanh

1. **Cài cổng:** WooCommerce dùng VND. Cài tệp ZIP Pay Personal bên dưới, nhập tài khoản nhận và khóa ký. Chưa bật cổng.
2. **Kết nối:** dùng đúng mẫu v1 và chữ ký HMAC. Mẫu WordPress / SePay không dành cho plugin này.
3. **Xác nhận:** bật cổng và đặt một đơn thử. Mở đơn trong WooCommerce, đối chiếu ghi chú và trạng thái. Không chỉ nhìn dấu báo gửi thành công.

## 1. Chuẩn bị cửa hàng thử

- Sao lưu tệp và cơ sở dữ liệu. Dùng bản sao riêng, sản phẩm mẫu, hộp thư thử và dữ liệu ngân hàng giả lập. Không dùng thông tin khách, khóa hay giao dịch thật. Không chuyển tiền đến QR thử.
- Cần WordPress 6.5+, WooCommerce 8.2+ đang hoạt động, PHP 8.1+ và MySQL/MariaDB có `GET_LOCK()` trên cùng kết nối ghi chính. Kiểm tra đồng hồ hai máy chủ, HTTPS, Action Scheduler và WP-Cron.
- Người cài cần quyền tải lên và kích hoạt plugin WordPress. Người quản lý cổng và hàng chờ cần quyền `manage_woocommerce`. Bên Pay Personal cần quyền cấu hình nơi nhận báo đơn và xem lịch sử gửi.
- Trong WooCommerce → Cài đặt → Chung, đặt tiền tệ VND. Trong Pay Personal → Cài đặt cửa hàng → Tài khoản NH & Cửa hàng, đối chiếu ngân hàng, số tài khoản thử và chủ tài khoản. Chọn tài khoản riêng cho shop vì quy tắc bên dưới có thể chuyển cả giao dịch không khớp đơn sang Woo.

## 2. Cài đúng gói và cấu hình tài khoản nhận

1. Ở Pay Personal, vào **Báo đơn tự động → Nơi nhận báo đơn → Hướng dẫn cài plugin WooCommerce**. Chọn **Pay Personal**, bấm **Tải plugin WooCommerce**. Tệp cần dùng là `pay-personal-woocommerce-v0.2.2.zip`. Trong mã nguồn, gói này nằm ở `plugins/releases/`.
2. Ở WordPress, mở **Plugin → Cài plugin → Tải plugin lên**. Chọn nguyên tệp ZIP, bấm **Cài đặt ngay → Kích hoạt**. Kiểm tra tên và phiên bản trong danh sách plugin. Cổng vẫn tắt sau khi cài.
3. Mở **WooCommerce → Cài đặt → Thanh toán → Pay Personal**. Đặt tên khách sẽ thấy, chọn ngân hàng theo mã và BIN, nhập số tài khoản đầy đủ từ 6 đến 19 chữ số, giữ số 0 đầu. Điền tên chủ tài khoản và hạn chuyển khoản từ 1 đến 1.440 phút, mặc định 30 phút.
4. Tạo khóa ký HMAC riêng cho website thử, ít nhất 32 ký tự không có khoảng trắng. Ưu tiên cấp qua hằng `PPWC_WEBHOOK_SECRET` trong cấu hình máy chủ WordPress. Nếu không dùng hằng, nhập vào **Khóa ký webhook** của cổng chính. Hằng được ưu tiên; ô nhập trống khi mở lại không có nghĩa là khóa đã mất. Lưu cấu hình, chưa bật cổng.

## 3. Nối Pay Personal với WooCommerce

1. Trước khi mở biểu mẫu, ở **Hướng dẫn cài plugin WooCommerce → Pay Personal**, bấm **Chép mẫu v1**. Giữ riêng mẫu chưa điền trong trình soạn thảo văn bản cục bộ, không chép khóa vào đó. Sau đó vào **Báo đơn tự động → Thêm địa chỉ nhận đơn**, đặt tên dễ phân biệt như “Woo thử nghiệm”. Chọn **Chỉ khi có Tiền vào (+)**.
2. Ở phần hướng dẫn WooCommerce, điền ô **Địa chỉ gốc của WordPress** với HTTPS rồi bấm **Sao chép URL webhook**. Nếu cài ở thư mục con, nhập cả thư mục, ví dụ `https://shop.example.test/cua-hang`. Không dán đường dẫn quản trị `wp-admin`, tham số hoặc khóa. Công cụ chỉ ghép địa chỉ, chưa gửi thử. Đích phải nhận POST trực tiếp, không chuyển hướng, không qua trang đăng nhập hoặc bộ nhớ đệm. Với WordPress ở thư mục gốc, URL có dạng sau:

```text
https://shop.example.test/wp-json/pay-personal/v1/webhook
```

3. Chọn **Mẫu tin nhắn tự viết (Discord / Slack)** và **Chữ ký bảo mật**. Dán cùng khóa HMAC vào **Mã chữ ký bảo mật**. Không chọn mẫu WordPress / SePay, không dùng mật khẩu quản trị hoặc khóa Open API.
4. Dán nguyên mẫu v1 đã lưu ở bước 1 vào **Mẫu tin nhắn gửi đi**. Nếu dùng mã nguồn, chép nguyên nội dung `plugins/pay-personal-woocommerce/adapter/ppwc-v1.template`. Giữ nguyên biến và kiểu dữ liệu. Không dán bản tin mẫu đã điền giá trị hoặc khóa vào ô này.
5. Mở **Tuỳ chọn lọc nâng cao**, chọn đúng một ngân hàng và nhập toàn bộ số tài khoản của cổng. Đặt mức tối thiểu bằng 0, bỏ yêu cầu mã đơn và để trống tiền tố để nhận cả khoản cần rà soát. Bấm **Tạo kết nối**.
6. Quay lại WooCommerce, chọn **Bật chuyển khoản qua Pay Personal** và lưu. Nếu cần nhiều tài khoản, vào **WooCommerce → Cổng Pay Personal → Thêm và cấu hình**. Mỗi tài khoản dùng một cổng và một quy tắc riêng. Cả website dùng chung khóa ký của cổng chính.

## Kiểm tra an toàn

- **Trước khi thử:** cô lập email và giao hàng. Kiểm tra địa chỉ nhận, khóa và bộ lọc chỉ dành cho shop thử. Không bật thêm nguồn thông báo thứ hai cho cùng đơn.
- **Phía khách:** số tiền, tài khoản và nội dung phải khớp với đơn. Nếu vừa chuyển mà trang còn chờ, kiểm tra trạng thái đơn trước, không chuyển lần hai.
- **Phía shop:** chỉ coi luồng thử đạt khi đúng đơn cập nhật, ghi chú phản ánh đúng khoản nhận và lặp lại cùng chứng từ không tính thêm tiền.

## 4. Đặt đơn và kiểm tra kết quả

1. Chọn sản phẩm thử có quản lý tồn kho. Ghi lại tồn ban đầu, đặt đơn tổng 150.000 ₫ và chọn chuyển khoản Pay Personal. Thử riêng trang thanh toán cổ điển và Checkout Block nếu shop dùng cả hai.
2. Đơn phải ở trạng thái **Tạm giữ (on-hold)**. Đối chiếu ngân hàng, số tài khoản, 150.000 ₫, thời hạn và mã `PP` theo sau bởi 16 chữ số trên trang đơn. Kiểm tra email giữ đơn trong hộp thư thử. Mã này không phải số đơn Woo.
3. Dùng chức năng thử webhook để kiểm tra kết nối. **Lịch sử gửi đi** cho biết kết quả HTTP; tin thử không được tính tiền. Mục **WooCommerce → Pay Personal → Mô phỏng · Kiểm tra JSON v1** chỉ đọc định dạng, không gửi webhook, không kiểm chữ ký và không cập nhật đơn.
4. Nếu có bộ dữ liệu giao dịch kiểm thử đã được kiểm soát trên hệ thống cô lập, dùng kịch bản đã chuẩn bị sẵn để kiểm tra các kết quả bên dưới. Nếu không có, dừng ở bước kiểm tra kết nối và ghi rõ chưa thử luồng xác nhận đủ tiền. Không sửa đơn, sửa cơ sở dữ liệu hay tự gán nguồn giao dịch để tạo kết quả.
5. Đối chiếu **Lịch sử gửi đi** với ghi chú và trạng thái trong **WooCommerce → Đơn hàng** cùng hàng chờ **WooCommerce → Pay Personal**. Mã HTTP 200 không chứng minh đơn đã thanh toán.

### Kết quả cần thấy

- Thiếu tiền: số đã nhận cộng dồn, đơn vẫn giữ. Khi đủ, WooCommerce quyết định **Đang xử lý** hoặc **Hoàn thành**. Một chứng từ lặp không được cộng lần nữa.
- Thừa tiền: ghi nhận khoản dư, không tự hoàn. Sai tài khoản, thiếu hoặc lẫn nhiều mã: rà soát nếu sự kiện đã đến Woo, không tự gán theo số tiền.
- Tạo thêm một đơn thử không trả tiền. Sau khi tác vụ hết hạn chạy, đơn ngân hàng chưa nhận tiền và không bị giữ để rà soát phải được hủy, tồn kho trở lại đúng một lần. Khoản đến muộn không tự mở lại đơn đã hủy.

## 5. Tìm nguyên nhân khi đơn chưa cập nhật

- **Cổng không hiện:** mở lại cài đặt và kiểm tra ô bật, VND, tên chủ tài khoản, độ dài số tài khoản, hạn, khóa ký cổng chính. Đổi cấu hình chỉ ảnh hưởng đơn mới.
- **Không thấy lượt gửi:** kiểm tra bộ lọc tài khoản và nguồn giao dịch. Cần dữ liệu gốc có cấu trúc từ nguồn đã xác thực. Thông báo iPhone tự do, email, ảnh chụp và tin mô phỏng không thay thế chứng từ ngân hàng.
- **Có lượt gửi nhưng lỗi:** 401 thường liên quan đến chữ ký hoặc lệch giờ; kiểm tra cùng khóa và đồng hồ hai máy chủ. Với 400, chép lại mẫu v1. Với 503, kiểm tra cấu hình, kết nối ghi và khả năng khóa đơn. Không gửi lại bằng cách sửa nội dung cũ.
- **Đã hết giờ mà đơn còn giữ:** vào **WooCommerce → Trạng thái → Scheduled Actions**, tìm `ppwc_expire_order`. Kiểm tra cả WP-Cron nếu dùng lịch dự phòng. Đơn đã nhận một phần, đang rà soát hoặc nhận qua ví không tự hủy.

## 6. Tắt cổng, đổi khóa và gỡ plugin

MoMo, Viettel Money và VNPT Money chỉ có hướng dẫn thủ công. Không có VietQR, tự ghi nhận qua webhook hay tự trả kho cho đơn ví. Kiểm tra lịch sử ví gốc trước khi xử lý. Plugin không đồng bộ ngược trạng thái sang Link thu tiền.

1. Bỏ chọn **Bật** ở từng cổng để ngừng đơn mới. Đối chiếu đơn đang giữ, khoản thiếu, khoản dư và tồn kho. Tắt quy tắc gửi khi đã kiểm kê; lượt đã xếp hàng vẫn có thể chạy.
2. Khi đổi khóa theo kế hoạch, chờ hết lượt gửi cũ, cập nhật khóa ở cổng chính và mọi quy tắc của shop trong cùng đợt. Thử lại kết nối trước khi bật. Nếu nghi lộ khóa, ngừng nhận ngay và rà soát sổ trước khi mở lại.
3. Nếu gỡ, sao lưu sổ webhook và dữ liệu đơn trước khi vô hiệu hóa plugin WordPress. Không xóa sổ để thử lại giao dịch.

## Tài liệu chính thức

- [WooCommerce: trạng thái đơn hàng](https://woocommerce.com/document/managing-orders/order-statuses/)
- [WooCommerce: kiểm tra tác vụ theo lịch](https://woocommerce.com/document/understanding-the-woocommerce-system-status-report/scheduled-actions/)
