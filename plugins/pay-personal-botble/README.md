# Pay Personal cho Botble Shofy 0.1.0

**Bản thử nghiệm, mặc định tắt.** Đã kiểm tra hợp đồng bằng PHP với HTTP, cơ sở dữ liệu và hook giả lập. Chưa chạy trên Botble/Shofy có bản quyền. Chưa xác minh thao tác cài đặt, Blade, di trú dữ liệu, khóa dòng hay cập nhật đơn trên hệ thống thật. Không dùng với khách, tài khoản nhận tiền hoặc khóa thật.

Shop chuyển người mua tới trang VietQR của **Pay Personal**. Máy chủ shop kiểm tra trạng thái qua [Open API](../../src/worker/open-api.ts). Không cần SePay, không có đường dẫn công khai để đánh dấu đã trả, không thao tác thẻ, không thu hộ, không tự hoàn tiền. Trang đích chỉ hiển thị thông tin thanh toán; người mua trở về shop để xem trạng thái đơn.

## Điều kiện

- [Botble Shofy có Payment và Ecommerce](https://docs.botble.com/shofy/developer-payment-gateway.html), PHP 64-bit tương thích với bản cài, cơ sở dữ liệu giao dịch có khóa dòng, một shop, đồng tiền ứng dụng VND. Chỉ nhận **một đơn đang chờ, khách đã đăng nhập, không có phí thanh toán**. Không hỗ trợ khách vãng lai, đơn nhiều người bán, tiền tệ quy đổi hoặc thanh toán hỗn hợp.
- Xác minh phiên bản cài có `PaymentStatusEnum::COMPLETED`, hook `PAYMENT_ACTION_PAYMENT_PROCESSED` và `PaymentFeeHelper` như tài liệu Shofy. Cần có dữ liệu checkout với `order_id`, `amount`, `currency`, `customer_id`, `customer_type` là `Botble\Ecommerce\Models\Customer` và `checkout_token`. Plugin yêu cầu đơn có trường `token` khớp mã checkout, `status=pending`, `payment_id` trống, `user_id` trùng khách hàng và tổng VND nguyên dương. Nếu phiên bản có cách lưu khác, dừng để đối chiếu thay vì bỏ kiểm tra.
- Pay Personal thử nghiệm với một tài khoản nhận tiền đã lưu, nguồn giao dịch đã xác minh, đồng hồ máy chủ đúng giờ. Cấp khóa Open API riêng, chỉ có `links:write` và `links:read`, giới hạn đúng ngân hàng và tiền tố mã của shop. Chọn tiền tố riêng 2–8 chữ cái in hoa, ví dụ `PAYBT`, khai báo cùng tiền tố trong bộ nhận diện mã đơn. Phần sau là 12 chữ số.

## Cài trên shop thử

1. Sao lưu shop thử. Chép thư mục này vào `platform/plugins/pay-personal-botble` (bỏ thư mục `tests`). Kiểm tra bản Botble và các trường nêu trên trước khi bật.
2. Cấu hình máy chủ shop. Đây là giá trị minh họa. Để khóa trong kho bí mật của môi trường thử; không đưa vào Git, trình duyệt hoặc lệnh ghi lịch sử. Tên miền HTTPS chữ thường không kèm đường dẫn hay dấu gạch chéo cuối.

```dotenv
PP_BOTBLE_ENABLED=false
PP_BOTBLE_ORIGIN=https://checkout.example.test
PP_BOTBLE_API_KEY=
PP_BOTBLE_BANK=MB
PP_BOTBLE_ACCOUNT="0012345678"
PP_BOTBLE_PREFIX=PAYBT
```

3. Trong thư mục gốc Botble, chạy `php artisan cms:plugin:activate pay-personal-botble`. Xác nhận bảng liên kết `pp_botble_links` đã tạo. Nếu chưa, kiểm tra migration của riêng plugin bằng `php artisan migrate --path=platform/plugins/pay-personal-botble/database/migrations --pretend` rồi chạy lại không có `--pretend` khi đã kiểm tra. Bảng chỉ lưu ánh xạ đơn với link và trạng thái đối chiếu; Botble vẫn quản lý bản ghi thanh toán.
4. Đặt `PP_BOTBLE_ENABLED=true` trên máy chủ thử, làm mới bộ nhớ đệm cấu hình theo quy trình của shop rồi bật **Pay Personal** tại Payment methods. Chọn tài khoản khách hàng thử và tạo một đơn VND. Checkout phải chuyển tới đúng máy chủ đã cấu hình, dạng `/pay/<slug>`. Không chuyển tiền thật.
5. Kiểm tra một đơn bằng `php artisan pay-personal:reconcile 42` (thay 42 bằng ID nội bộ). Để đối chiếu định kỳ, cấu hình lịch máy chủ chạy `php artisan pay-personal:reconcile` mỗi phút từ thư mục gốc shop, không chạy chồng. Lệnh xem tối đa 10 liên kết đang chờ mỗi lần, ưu tiên mục lâu chưa kiểm tra. Không có lệnh này thì plugin không tự cập nhật đơn.

## Xử lý khi cần kiểm tra

- `creating`: đã đặt chỗ mã trước khi tạo link. Nếu khởi tạo bị gián đoạn, tìm mã tại Pay Personal và đối chiếu thủ công. Không tạo lại khi chưa biết kết quả.
- `waiting`: đã gắn link với đơn. Kiểm tra lại bằng GET theo slug đã lưu. Trạng thái thanh toán trên trình duyệt không phải bằng chứng.
- `review`: đã quan sát khoản thiếu, dư, quá hạn, bị hủy hoặc kết quả chưa đủ căn cứ. Không tự xác nhận những mục này. Kiểm tra lịch sử tại cả hai hệ thống. API cung cấp tổng đã nhận, không chứng minh chỉ có một lần chuyển.
- `processing`: đã giữ quyền xử lý. Nếu lệnh bị gián đoạn, so khớp mã `ppb-<mã đơn Pay Personal>` trong Botble với link và đơn trước khi thực hiện bất cứ thao tác nào khác. Không tự chạy lại hook vì tiện ích khác có thể đã gửi email hoặc xử lý đơn.
- `done`: đã kiểm tra đủ tiền, thời điểm, mã giao dịch, tài khoản, ngân hàng và đơn. Sau khi gọi hook, đối chiếu lại bản ghi thanh toán và liên kết với đơn. Khi đổi cấu hình, hủy đơn hoặc có sai lệch, rà soát thủ công. Không xóa ánh xạ; vô hiệu hóa hoặc gỡ plugin không tự xóa lịch sử.

## Kiểm thử

Chạy `php -n tests/fixtures.php` từ thư mục plugin, không cần kết nối mạng. Bộ thử thay thế lớp của Botble/Laravel, chỉ chạy qua CLI. Bao gồm tạo và dùng lại link, nhận đủ tiền, kiểm tra lại đơn thay đổi, sai khách, phí, thiếu tiền, hết hạn, phản hồi không nhất quán, lỗi tạm thời và không lặp hook. Bài thử không thay thế kiểm thử đồng thời trên cơ sở dữ liệu thật.

Khi có shop thử: kiểm tra đăng ký phương thức, lưu cấu hình, hiển thị checkout, quyền truy cập của khách và trạng thái đơn sau khi chạy lệnh. Chạy hai tiến trình đồng thời cho một đơn mẫu, kiểm tra chỉ một bản ghi thanh toán được tạo. Thử cả đơn đã hủy, sai mã, sai số tiền và Open API không phản hồi. Dùng dữ liệu giả ở môi trường cô lập; không sửa trực tiếp dữ liệu thật để tạo kết quả thử.

Nguồn: [cấu trúc plugin Botble](https://docs.botble.com/cms/plugin-development/structure.html), [luồng checkout và hợp đồng thanh toán Shofy](https://docs.botble.com/shofy/developer-payment-gateway.html), [kiểu dữ liệu link Pay Personal](../../src/shared/open-api.ts).
