# Botble Shofy: tạo mã VietQR và đối soát bằng Artisan

**Pay Personal VietQR 0.1.0 · Chỉ dành cho shop thử.** Khách mở trang Pay Personal. Máy chủ Botble chạy lệnh Artisan để xác nhận khoản thu. Đã kiểm tra độc lập mã xử lý và giao diện mẫu, chưa xác minh cài đặt, thanh toán hay cập nhật đơn trên Shofy có bản quyền.

## Bắt đầu nhanh

1. **Cài cổng:** chuẩn bị bản Shofy thử có giấy phép, bật Payment và Ecommerce, thiết lập khóa API có tiền tố riêng. Cài plugin và kiểm tra bảng liên kết.
2. **Bật phương thức:** kiểm tra năm dòng cấu hình ở **Settings → Payment → Payment methods → Pay Personal**. Lưu, mở lại để kiểm tra.
3. **Thử một đơn:** khách đăng nhập tạo đơn VND. Chạy lệnh đối soát theo ID đơn nội bộ. Kiểm tra bản ghi thanh toán rồi mới đặt lịch chạy định kỳ. Không có webhook tự cập nhật.

## 1. Kiểm tra điều kiện trước khi cài

- Dùng bản sao có giấy phép của shop Shofy. Sao lưu tệp và cơ sở dữ liệu, cô lập email, tồn kho và giao hàng khỏi cửa hàng thật. Chỉ dùng khách hàng, tài khoản nhận và đơn giả lập. Không chuyển tiền đến mã thử.
- Tệp `plugin.json` yêu cầu Botble Core từ 7.3.0, hai plugin **Payment** và **Ecommerce** đang bật. Cần PHP 64-bit tương thích với bản Botble, cơ sở dữ liệu có giao dịch và khóa dòng, kết nối HTTPS từ máy chủ và đồng hồ chính xác. Mốc phiên bản tối thiểu không bảo đảm bản tùy chỉnh tương thích.
- Cần quyền quản lý plugin, cấu hình phương thức thanh toán, xem đơn và thanh toán. Người vận hành máy chủ cần quyền chép mã, đặt biến môi trường, chạy Artisan, tạo bảng và đặt lịch. Phía Pay Personal cần quyền quản lý khóa API, xem tài khoản nhận và Link thu tiền.
- Chỉ nhận **một đơn VND của khách đã đăng nhập**, đúng một cửa hàng, không thêm phí thanh toán. Tổng đơn là số nguyên dương tối đa 10.000.000.000 ₫. Không hỗ trợ khách vãng lai, đơn nhiều nhà bán, đổi tiền hoặc thanh toán kết hợp.

### Dành cho người bảo trì bản Shofy tùy chỉnh

Kiểm tra bản cài có `PaymentFeeHelper`, `PaymentStatusEnum::COMPLETED` và `PAYMENT_ACTION_PAYMENT_PROCESSED`. Dữ liệu thanh toán phải có đúng một `order_id`, `amount`, `currency`, `customer_id`, `customer_type` là `Botble\Ecommerce\Models\Customer` và `checkout_token`. Đơn phải còn `pending`, chưa gắn thanh toán, `user_id` trùng người mua và `token` khớp mã phiên thanh toán. Nếu cách lưu khác, dừng để kiểm tra tương thích thay vì bỏ điều kiện.

## 2. Cấp quyền ở Pay Personal

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, ghi lại mã ngân hàng và số tài khoản thử đã lưu, gồm cả số 0 đầu.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới** hoặc **Tạo API Key đầu tiên**. Đặt tên riêng cho shop thử. Trong **Quyền truy cập**, chỉ giữ `links:read` và `links:write`. Không cần quyền đọc giao dịch tổng thể hay luồng thời gian thực.
3. Chọn đúng ngân hàng tại **Ngân hàng được phép**. Đặt **Tiền tố mã đơn** riêng cho shop, từ 2 đến 8 chữ cái in hoa, ví dụ `PAYBT`. Bộ nhận diện mã đơn nếu có phải chấp nhận tiền tố đó theo sau bởi 12 chữ số.
4. Để trống Origin trình duyệt, tắt dữ liệu nhạy cảm. Bấm **Tạo API Key** và chuyển giá trị chỉ hiển thị một lần vào kho bí mật của máy chủ. Không nhập khóa ở giao diện thanh toán Botble.

## 3. Cài trên máy chủ thử

1. Chép thư mục `plugins/pay-personal-botble` từ bộ mã vào `platform/plugins/pay-personal-botble` trong thư mục gốc Botble. Bỏ `tests/` khi chép. Kiểm tra `plugin.json` nằm ngay trong thư mục đích.
2. Đặt biến môi trường cho cả PHP chạy web và PHP chạy Artisan. Đây là mẫu, không có khóa dùng được. Cấp riêng giá trị `PP_BOTBLE_API_KEY` từ kho bí mật, không đưa khóa vào Git hay lịch sử lệnh.

```dotenv
PP_BOTBLE_ENABLED=false
PP_BOTBLE_ORIGIN=https://pay.example.test
PP_BOTBLE_API_KEY=
PP_BOTBLE_BANK=MB
PP_BOTBLE_ACCOUNT="0012345678"
PP_BOTBLE_PREFIX=PAYBT
```

3. Thay tên miền bằng địa chỉ HTTPS chữ thường của Pay Personal thử, không đường dẫn hay dấu gạch chéo cuối. Dùng mã ngân hàng viết hoa, số tài khoản dạng chuỗi từ 4 đến 32 chữ số và cùng tiền tố với khóa vừa cấp.
4. Từ thư mục gốc Botble, kích hoạt plugin:

```sh
php artisan cms:plugin:activate pay-personal-botble
```

5. Kiểm tra có bảng `pp_botble_links` dùng để gắn mã Pay Personal với đơn Botble. Nếu thiếu, xem trước thay đổi của riêng plugin bằng lệnh sau. Chỉ khi đúng cơ sở dữ liệu thử và thay đổi đã được kiểm tra, chạy lại lệnh bỏ phần `--pretend`.

```sh
php artisan migrate --path=platform/plugins/pay-personal-botble/database/migrations --pretend
```

6. Đặt `PP_BOTBLE_ENABLED=true`, làm mới bộ nhớ đệm cấu hình theo quy trình của shop. Vào **Settings → Payment → Payment methods → Pay Personal**, bật phương thức và lưu. Đặt phí cố định và phí theo phần trăm bằng 0 nếu bản cài có các ô này. Kiểm tra tiền tệ của ứng dụng là VND.

Xem thêm [cách dùng QR và kiểm tra trạng thái trên điện thoại](./public-checkout.md).

## Kiểm tra an toàn

- Mở lại phương thức, kiểm tra **Tích hợp thanh toán**, **Bảng liên kết đơn**, **Tiền tệ VND**, **Cấu hình máy chủ**, **Bật tại cửa hàng**. Nếu thấy **Cần kiểm tra**, sửa mục tương ứng. Trạng thái **Đạt** không chứng minh API, tài khoản hoặc lịch đã hoạt động.
- Ở bước chọn cổng, đối chiếu tên miền đích và hạn 30 phút. Nếu đã chuyển, không yêu cầu khách thanh toán lại khi chưa thấy kết quả.
- Lệnh Artisan có thể ghi nhận thanh toán. Dùng đúng ID của đơn trên shop thử, kiểm tra trước khi chạy. Đối chiếu đúng một thanh toán trên đơn thay vì chỉ nhìn dòng kết quả.

## 4. Đặt đơn và kiểm tra từ máy chủ

1. Đăng nhập bằng tài khoản khách thử. Đặt một đơn 150.000 ₫ và chọn **Pay Personal · Chuyển khoản VietQR**. Kiểm tra chuyển đến đúng tên miền, đường dẫn dạng `/pay/{slug}`, tài khoản, số tiền và mã đơn. Liên kết có hạn 30 phút.
2. Dò mã trong **Link thu tiền** của Pay Personal. Về trang quản trị Botble và ghi lại ID nội bộ của đơn, không dùng mã Pay Personal hay số đơn đã định dạng. Khi chưa có giao dịch, bản ghi liên kết phải ở `waiting`.
3. Từ thư mục gốc shop, chạy lệnh sau với ID đơn thử thay cho 42. Lệnh **có thể cập nhật thanh toán**, không phải lệnh xem trước. Nó chỉ chọn đơn đang `waiting`.

```sh
php artisan pay-personal:reconcile 42
```

4. Khi chưa nhận tiền, kết quả mong đợi là `#42: waiting`. Nếu có bộ dữ liệu thử cô lập đã đối soát đủ tiền đúng hạn, kiểm tra kết quả `done`. Xác minh trong Botble có đúng một bản ghi thanh toán hoàn tất, kênh `pay_personal_botble`, số tiền bằng tổng đơn và mã tham chiếu bắt đầu bằng `ppb-` nối với mã Pay Personal. Đơn phải gắn đúng bản ghi đó. Hoàn tất thanh toán không đồng nghĩa giao hàng xong.
5. Chạy lại lệnh cho cùng ID không được tạo thêm thanh toán. Khi không còn dòng `waiting`, lệnh có thể không in kết quả. Nếu chưa có bộ dữ liệu thử, dừng ở kiểm tra `waiting`, không chỉnh cơ sở dữ liệu để làm đơn trông như đã trả.

## 5. Đặt lịch và đọc kết quả

Đặt lịch máy chủ chạy lệnh dưới đây mỗi phút, từ thư mục gốc shop, không cho hai lượt chạy chồng. Mỗi lượt kiểm tra tối đa 10 dòng đang chờ, ưu tiên dòng lâu chưa kiểm tra. **Không có lịch hoặc không chạy lệnh thì đơn sẽ không tự cập nhật.** Quay lại website từ trang QR không xác nhận thanh toán.

```sh
php artisan pay-personal:reconcile
```

- **Không thấy cổng hoặc lệnh:** kiểm tra Payment và Ecommerce đã hoạt động, trạng thái phương thức, biến bật, VND, cấu hình web và CLI sau khi làm mới bộ nhớ đệm.
- **creating:** đã giữ mã trước khi yêu cầu tạo liên kết. Nếu bị ngắt, tìm mã trong Pay Personal và đối chiếu trước khi tạo đơn khác. Không tự xóa dòng để tạo lại.
- **waiting:** kiểm tra lịch, quyền đọc, tiền tố, ngân hàng và kết nối HTTPS. Máy chủ đọc lại theo slug đã lưu. Không yêu cầu khách chuyển lần hai.
- **review:** có sai lệch như khoản thiếu, dư, hết hạn hoặc liên kết đã hủy. Dòng này không tự được kiểm tra lại. So sánh số tiền, tài khoản nhận, thời gian và lịch sử hai phía.
- **processing kéo dài:** kiểm tra mã `ppb-` và bản ghi thanh toán của đơn trước khi can thiệp. Không gọi lại hook vì tác vụ gửi email hay xử lý đơn có thể đã chạy.
- **done:** đã kiểm tra lại thanh toán và liên kết với đơn. Không kết luận chỉ từ thông báo trên trình duyệt.

## 6. Tắt cổng, đổi khóa và gỡ

1. Khi đổi khóa, giữ nguyên địa chỉ, ngân hàng, tài khoản và tiền tố. Cấp khóa mới cùng quyền, cập nhật cả web và CLI, nạp lại cấu hình, thử đọc một đơn mẫu rồi **Thu hồi & Xóa** khóa cũ. Nếu nghi lộ, thu hồi ngay.
2. Trước khi dừng, ngăn tạo đơn mới ở shop thử nhưng giữ phương thức và lịch còn hoạt động để xử lý đơn chờ. Tắt phương thức hoặc biến bật sẽ làm lệnh đối soát ngừng hoạt động.
3. Sau khi rà soát hết các dòng chưa hoàn tất, dừng lịch, tắt phương thức, đặt `PP_BOTBLE_ENABLED=false` và làm mới cấu hình. Sao lưu dữ liệu trước khi gỡ plugin. Plugin giữ bảng liên kết để lưu lịch sử, không tự hoàn tiền hay hủy liên kết bên Pay Personal.

## Tài liệu chính thức

- [Shofy: quản lý phương thức thanh toán](https://docs.botble.com/shofy/usage-payment-gateways.html)
- [Shofy: luồng xử lý cổng thanh toán](https://docs.botble.com/shofy/developer-payment-gateway.html)
