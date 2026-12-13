# Hướng dẫn tích hợp Pay Personal

Trên trang quản trị chọn **Báo đơn tự động → Hướng dẫn tích hợp** và tìm theo tên nền tảng. Mỗi bài dưới đây nêu quyền cần có, cách kiểm tra và giới hạn trước khi dùng. Xem thêm [bảng phạm vi tích hợp](../platform-integrations.md) để phân biệt plugin, kết nối trực tiếp, công cụ chỉ đọc và tính năng chưa có.

## Cửa hàng và hóa đơn

| Hướng dẫn | Công việc |
|---|---|
| [WooCommerce](./woocommerce.md) | Cài cổng VietQR và kiểm tra webhook cập nhật đơn. |
| [LadiPage Ecom Store](./ladipage.md) | Gửi khoản vào đúng mã một lần, kiểm tra kết quả ở cửa hàng. |
| [LearnPress](./learnpress.md) | Thử thanh toán một lần và kiểm tra quyền vào khóa học. |
| [Haravan](./haravan.md) | Đọc đơn, tạo liên kết thu tiền và đối chiếu thủ công. |
| [Sapo Web](./sapo.md) | Kiểm tra đơn chuyển khoản, không tự ghi tiền vào shop. |
| [Shopify](./shopify.md) | Đọc đơn qua Admin GraphQL và đối chiếu thủ công. |
| [Botble Shofy](./botble.md) | Thử trang thu tiền và chạy đối soát bằng Artisan. |
| [NukeViet Shops](./nukeviet.md) | Kiểm tra thanh toán đơn đã đăng nhập qua Wallet, không nạp ví. |
| [EzyPlatform](./ezyplatform.md) | Chuẩn bị môi trường Ecommerce và SDK; chưa có plugin. |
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
