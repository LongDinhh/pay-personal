# Hướng dẫn tích hợp Pay Personal

Trên trang quản trị chọn **Báo đơn tự động → Hướng dẫn tích hợp** và tìm theo tên nền tảng. Mỗi bài dưới đây nêu quyền cần có, cách kiểm tra và giới hạn trước khi dùng. Xem thêm [bảng phạm vi tích hợp](../platform-integrations.md) để phân biệt plugin, kết nối trực tiếp, công cụ chỉ đọc và tính năng chưa có.

Khách chỉ có một điện thoại? Mở [Trang thanh toán VietQR](./public-checkout.md) để xem cách tải ảnh, dùng QR, kiểm tra tiền nhận và quay lại đơn trên shop.

## Chọn cách xác nhận đơn

| Cửa hàng | Cần cài gì? | Khi nào đơn cập nhật? |
|---|---|---|
| [WooCommerce](./woocommerce.md) | ZIP Pay Personal + mẫu v1 + HMAC | WooCommerce nhận webhook có chữ ký, kiểm tra rồi ghi nhận khoản thu. |
| [LearnPress](./learnpress.md) | Plugin WordPress + khóa API `PAYLP1` | WP-Cron kiểm tra định kỳ. Xác nhận cả quyền học của đúng tài khoản. |
| [NukeViet Shops](./nukeviet.md) | Cổng Wallet + VND + khóa API `PAYNV1` | Thành viên quay lại thẻ cửa hàng, bấm **Kiểm tra thanh toán**. |
| [Botble Shofy](./botble.md) | Plugin + khóa API + lịch chạy Artisan | Lệnh `pay-personal:reconcile` kiểm tra đơn. Chưa xác minh trên shop có giấy phép. |
| [EzyPlatform](./ezyplatform.md) | Ecommerce + EzyPayment, dịch vụ SEPAY | EzyPayment nhận webhook tương thích SePay. Không có plugin Pay Personal riêng. |

**Trước khi bật:** dùng shop thử riêng, một nguồn báo tiền, dữ liệu giả và không chuyển tiền thật. Trang QR, ảnh biên lai hay HTTP 200 không đủ để xác nhận đơn. Đối chiếu đúng đơn, đúng khoản thu và kiểm tra không ghi trùng. Nếu chưa có nguồn giao dịch giả lập cô lập, dừng ở bước tạo đơn chờ.

## Cửa hàng và hóa đơn khác

| Hướng dẫn | Công việc |
|---|---|
| [LadiPage Ecom Store](./ladipage.md) | Gửi khoản vào đúng mã một lần, kiểm tra kết quả ở cửa hàng. |
| [Haravan](./haravan.md) | Đọc đơn, tạo liên kết thu tiền và đối chiếu thủ công. |
| [Sapo Web](./sapo.md) | Kiểm tra đơn chuyển khoản, không tự ghi tiền vào shop. |
| [Shopify](./shopify.md) | Đọc đơn qua Admin GraphQL và đối chiếu thủ công. |
| [Callio](./callio.md) | Đọc đơn VND được chỉ định và đối chiếu thủ công. |
| [HostBill](./hostbill.md) | Đọc hóa đơn và kiểm tra khoản thu, không tự cấp dịch vụ. |

## Chia sẻ giao dịch

| Hướng dẫn | Công việc |
|---|---|
| [Telegram](./telegram.md) | Gửi tin thu chi, phân biệt nhận tin với cấp quyền ra lệnh. |
| [Lark Custom Bot](./lark.md) | Lọc giao dịch theo tài khoản, gửi tin tóm tắt vào nhóm. |
| [Google Sheets](./google-sheets.md) | Thử bảng riêng bằng Apps Script, chuẩn bị đầu nhận có xác thực. |
| [Ứng dụng di động](./mobile.md) | Cài PWA và quản lý thông báo trên Android, iPhone và iPad. |

## Dành cho lập trình viên

| Hướng dẫn | Công việc |
|---|---|
| [Webhook gửi ra](./webhook.md) | Chọn định dạng, xác thực và theo dõi kết quả gửi. |
| [Laravel](./laravel.md) | Dùng bộ nhận thông báo qua Composer cục bộ. |
| [PHP và MySQL](./php-mysql.md) | Kiểm tra chữ ký và lưu thông báo không trùng, không tự cập nhật đơn. |
