# Pay Personal cho Botble Shofy 0.1.0

**Bản thử nghiệm, mặc định tắt.** Chỉ dùng trên bản sao Shofy có giấy phép, đã cô lập dữ liệu, email, tồn kho và giao hàng. Không dùng với khách, tài khoản nhận tiền hoặc khóa thật. Đã kiểm tra mẫu Blade độc lập và luồng PHP với dịch vụ giả. Chưa cài lên Shofy, chưa xác minh tương thích với giao diện gốc của shop, di trú dữ liệu, khóa dòng hay cập nhật đơn thật.

Shop chuyển người mua tới trang VietQR của **Pay Personal**. Máy chủ shop kiểm tra trạng thái qua [Open API](../../src/worker/open-api.ts). **Không cấu hình webhook.** Không cần SePay, không có đường dẫn công khai để đánh dấu đã trả, không thao tác thẻ, không thu hộ, không tự hoàn tiền. Người mua trở về shop để xem trạng thái đơn. Trở về từ trang QR không xác nhận thanh toán.

- **Quản trị viên:** mở **Settings → Payment → Payment methods → Pay Personal**, kiểm tra 5 mục và mở **Thử một đơn và đặt lịch đối soát**.
- **Khách thử:** chọn **Pay Personal · Chuyển khoản VietQR**. Xem trước tên miền, kiểm tra mã ở trang tiếp theo rồi quay lại đơn. Mở **Mã hết hạn hoặc đơn vẫn chờ?** nếu cần trợ giúp.
- **Người vận hành:** xem [hướng dẫn đầy đủ trong kho mã](../../docs/integrations/botble.md) hoặc làm theo các bước dưới đây.

## Điều kiện

- [Botble Shofy có Payment và Ecommerce](https://docs.botble.com/shofy/developer-payment-gateway.html), Core từ 7.3.0 theo `plugin.json`, PHP 64-bit tương thích với bản cài, cơ sở dữ liệu giao dịch có khóa dòng, một shop, đồng tiền ứng dụng VND. Chỉ nhận **một đơn đang chờ, khách đã đăng nhập, không có phí thanh toán**. Không hỗ trợ khách vãng lai, đơn nhiều người bán, tiền tệ quy đổi hoặc thanh toán hỗn hợp.
- Xác minh phiên bản cài có `PaymentStatusEnum::COMPLETED`, hook `PAYMENT_ACTION_PAYMENT_PROCESSED` và `PaymentFeeHelper` như tài liệu Shofy. Cần có dữ liệu checkout với `order_id`, `amount`, `currency`, `customer_id`, `customer_type` là `Botble\Ecommerce\Models\Customer` và `checkout_token`. Plugin yêu cầu đơn có trường `token` khớp mã checkout, `status=pending`, `payment_id` trống, `user_id` trùng khách hàng và tổng VND nguyên dương. Nếu phiên bản có cách lưu khác, dừng để đối chiếu thay vì bỏ kiểm tra.
- Pay Personal thử nghiệm với một tài khoản nhận tiền đã lưu, nguồn giao dịch đã xác minh, đồng hồ máy chủ đúng giờ. Cấp khóa Open API riêng, chỉ có `links:write` và `links:read`, giới hạn đúng ngân hàng và tiền tố mã của shop. Chọn tiền tố riêng 2–8 chữ cái in hoa, ví dụ `PAYBT`, khai báo cùng tiền tố trong bộ nhận diện mã đơn. Phần sau là 12 chữ số.

## Cài trên shop thử

1. Sao lưu shop thử. Chép thư mục này vào `platform/plugins/pay-personal-botble` (bỏ thư mục `tests`). Kiểm tra bản Botble và các trường nêu trên trước khi bật.
2. Trong Pay Personal thử, vào **Báo đơn tự động → API Mở & Realtime** để tạo khóa có giới hạn nêu trên. Cấp cấu hình cho cả PHP web và Artisan. Mẫu bên dưới không có khóa dùng được. Đặt khóa trong kho bí mật của môi trường thử, không đưa vào Git, trình duyệt hoặc lệnh ghi lịch sử. Tên miền HTTPS chữ thường không kèm đường dẫn hay dấu gạch chéo cuối. Giữ nguyên số 0 đầu tài khoản.

```dotenv
PP_BOTBLE_ENABLED=false
PP_BOTBLE_ORIGIN=https://checkout.example.test
PP_BOTBLE_API_KEY=
PP_BOTBLE_BANK=MB
PP_BOTBLE_ACCOUNT="0012345678"
PP_BOTBLE_PREFIX=PAYBT
```

3. Trong thư mục gốc Botble, kích hoạt plugin:

```sh
php artisan cms:plugin:activate pay-personal-botble
```

4. Kiểm tra bảng liên kết `pp_botble_links`. Nếu chưa có, xem trước migration của riêng plugin. Chỉ khi đã kiểm tra thay đổi và đúng cơ sở dữ liệu thử mới chạy lại bỏ `--pretend`. Botble vẫn quản lý bản ghi thanh toán.

```sh
php artisan migrate --path=platform/plugins/pay-personal-botble/database/migrations --pretend
```

5. Đặt `PP_BOTBLE_ENABLED=true` trên máy chủ thử, làm mới cấu hình web và CLI theo quy trình của shop. Mở mục **Pay Personal** trong Payment methods. Chỉ bật khi 4 mục đầu đều **Đạt**, lưu và tải lại để xem trạng thái mục cuối. Đặt cả phí cố định lẫn phần trăm bằng 0 nếu bản cài có các ô này.

| Mục kiểm tra tại shop | Nếu báo “Cần kiểm tra” |
|---|---|
| Tích hợp thanh toán | So lại phiên bản, trạng thái hai plugin phụ thuộc, hằng và hàm tính phí ở trên. |
| Bảng liên kết đơn | Kiểm tra quyền đọc và sự tồn tại của bảng trước khi chạy migration. |
| Tiền tệ VND | Dùng shop thử có đồng tiền ứng dụng VND. |
| Cấu hình máy chủ | Kiểm tra biến bật, tên miền, định dạng khóa, ngân hàng, tài khoản 4–32 chữ số và tiền tố. Không dán giá trị vào giao diện. |
| Bật tại cửa hàng | Bật phương thức rồi lưu và mở lại trang quản trị. |

Năm mục này chỉ đọc cấu hình tại shop. **Đạt không có nghĩa là đã kết nối**: chưa kiểm tra quyền khóa, tài khoản nhận tại Pay Personal, lịch chạy, cấu trúc từng cột hoặc khả năng ghi nhận thanh toán.

**Nâng cấp từ bản giao diện cũ:** không có thay đổi bảng hay quyền khóa. Sao lưu mã, cấu hình và dữ liệu. Cập nhật đồng bộ `src/` và `resources/views/`, kiểm tra bản ghi đè giao diện nếu shop đã tùy chỉnh, làm mới bộ nhớ đệm Blade theo quy trình của shop. Không cần chạy lại migration nếu bảng đúng và đã tồn tại.

## Thử một đơn và đặt lịch đối soát

1. Đăng nhập bằng khách thử, tạo một đơn 150.000 ₫. Chọn phương thức và đọc tên miền trước khi đặt. Đối chiếu đường dẫn `/pay/<slug>`, tài khoản, số tiền và mã đơn. Hạn liên kết là **30 phút từ lúc tạo**. Dừng nếu khác dự kiến. Không chuyển tiền thật.
2. Mở **Link thu tiền** trong Pay Personal. So mã với đơn và lấy ID nội bộ từ Botble. Tại thư mục gốc shop, thay 42 bằng ID đó. **Lệnh có thể ghi nhận thanh toán**, không phải lệnh chỉ xem.

```sh
php artisan pay-personal:reconcile 42
```

3. Chưa có giao dịch: mong đợi `#42: waiting`. Chỉ khi môi trường cô lập có dữ liệu thử khớp đầy đủ mới mong đợi `done` và một thanh toán `completed` đúng tổng đơn, kênh `pay_personal_botble`, mã `ppb-<mã đơn Pay Personal>`. Chạy lại không được tạo thêm thanh toán. Lệnh chỉ chọn dòng `waiting`, nên có thể không in gì; không coi im lặng là đã trả. Không chỉnh dữ liệu để giả kết quả.
4. Đặt lịch máy chủ chạy lệnh dưới đây **mỗi phút** từ thư mục gốc shop, không chạy chồng. Theo dõi nhật ký, mã thoát và số đơn tồn. Mỗi lượt kiểm tra **tối đa 10** liên kết đang chờ, ưu tiên mục lâu chưa kiểm tra. Nếu không chạy lệnh, shop không tự cập nhật đơn. Không cam kết cập nhật trong một phút.

```sh
php artisan pay-personal:reconcile
```

## Xử lý khi cần kiểm tra

- `creating`: đã đặt chỗ mã trước khi tạo link. Nếu khởi tạo bị gián đoạn, tìm mã tại Pay Personal và đối chiếu thủ công. Không tạo lại khi chưa biết kết quả.
- `waiting`: đã gắn link với đơn. Kiểm tra lại bằng GET theo slug đã lưu. Trạng thái thanh toán trên trình duyệt không phải bằng chứng.
- `review`: đã quan sát khoản thiếu, dư, quá hạn, bị hủy hoặc kết quả chưa đủ căn cứ. Không tự xác nhận những mục này. Kiểm tra lịch sử tại cả hai hệ thống. API cung cấp tổng đã nhận, không chứng minh chỉ có một lần chuyển.
- `processing`: đã giữ quyền xử lý. Nếu lệnh bị gián đoạn, so khớp mã `ppb-<mã đơn Pay Personal>` trong Botble với link và đơn trước khi thực hiện bất cứ thao tác nào khác. Không tự chạy lại hook vì tiện ích khác có thể đã gửi email hoặc xử lý đơn.
- `done`: đã kiểm tra đủ tiền, thời điểm, mã giao dịch, tài khoản, ngân hàng và đơn. Sau khi gọi hook, đối chiếu lại bản ghi thanh toán và liên kết với đơn. Khi đổi cấu hình, hủy đơn hoặc có sai lệch, rà soát thủ công. Không xóa ánh xạ; vô hiệu hóa hoặc gỡ plugin không tự xóa lịch sử.

Nếu khách báo đã chuyển, xin mã đơn để đối chiếu. Không yêu cầu chuyển lại, gửi khóa, mật khẩu hoặc OTP. Trạng thái thanh toán hoàn tất không phải xác nhận giao hàng.

## Đổi khóa, dừng và gỡ

1. Nếu nghi lộ khóa, **thu hồi ngay** tại Pay Personal. Khi đổi khóa định kỳ, tạo khóa cùng quyền, giữ nguyên tên miền, ngân hàng, tài khoản và tiền tố. Thay khóa trên web và CLI, nạp lại cấu hình, thử trên đơn mẫu rồi chọn **Thu hồi & Xóa** khóa cũ.
2. Để dừng bình thường, ngăn đơn mới tại shop thử và rà soát mọi dòng chưa xong khi phương thức và lịch vẫn hoạt động. Tắt cổng sớm sẽ làm lệnh đối soát ngừng chạy.
3. Dừng lịch, tắt phương thức, đặt `PP_BOTBLE_ENABLED=false`, làm mới cấu hình rồi thu hồi khóa dành riêng cho shop. Sao lưu trước khi gỡ. Không xóa bảng liên kết. Gỡ plugin không hủy liên kết ở Pay Personal, không tự hoàn tiền.

## Kiểm thử

Từ thư mục mã nguồn plugin, chạy riêng hai lệnh sau. Không cần kết nối mạng:

```sh
php -n tests/fixtures.php
php -n tests/ui.php
```

Bộ đầu thay thế lớp Botble/Laravel để thử tạo và dùng lại link, nhận đủ tiền, đơn thay đổi, sai khách, phí, thiếu tiền, hết hạn, phản hồi không nhất quán, lỗi tạm thời và không lặp hook. Bộ sau kiểm tra biểu mẫu giả lập, trạng thái khi thiếu cấu hình, lỗi cơ sở dữ liệu, dữ liệu riêng không đưa vào mẫu và cấu trúc Blade tĩnh. Đây không phải bài thử tích hợp Shofy.

Khi có shop thử: kiểm tra lưu cấu hình, quyền truy cập, chọn và đổi phương thức bằng bàn phím và cảm ứng, mở trợ giúp, tên miền dài ở 320 px và trạng thái đơn sau khi chạy lệnh. Trong thử nghiệm riêng, chạy hai tiến trình đồng thời cho một đơn mẫu và kiểm tra chỉ một thanh toán được tạo. Thử cả đơn đã hủy, sai mã, sai số tiền và Open API không phản hồi. Dùng dữ liệu giả ở môi trường cô lập, không sửa trực tiếp dữ liệu thật.

Nguồn: [cấu trúc plugin Botble](https://docs.botble.com/cms/plugin-development/structure.html), [luồng checkout và hợp đồng thanh toán Shofy](https://docs.botble.com/shofy/developer-payment-gateway.html), [kiểu dữ liệu link Pay Personal](../../src/shared/open-api.ts).
