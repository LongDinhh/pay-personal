# Pay Personal • PHP/MySQL và Laravel

Nhận thông báo giao dịch từ **Pay Personal** vào bảng `pay_personal_inbox`.
Đây là thư viện Composer cục bộ và hai điểm nhận mẫu dùng chung PHP 8.2+ (64-bit).
Không gọi SePay, không tự giao hàng, cộng ví hay đánh dấu đơn đã trả.

## 1. Chuẩn bị nơi nhận

- Tạo bảng bằng [schema.sql](schema.sql) trong MySQL 8 (InnoDB). Dùng kết nối không có tiền tố bảng và bật autocommit. Tài khoản chạy webhook chỉ cần `INSERT`, `SELECT` trên bảng này.
- Tạo bốn biến môi trường trên **máy nhận** (với Laravel, đặt trong cấu hình môi trường của ứng dụng):

| Biến | Ý nghĩa |
| --- | --- |
| `PAY_PERSONAL_SOURCE` | Tên cố định của nguồn dữ liệu, ví dụ `shop-hn`; tối đa 64 ký tự ASCII chữ, số hoặc `._-`. Không đổi khi xoay khóa. |
| `PAY_PERSONAL_SECRET` | Khóa HMAC riêng ngẫu nhiên, ít nhất 32 ký tự, không để khoảng trắng hai đầu. |
| `PAY_PERSONAL_BANK` | Mã ngân hàng đúng như `bank_code`, ví dụ `ACB`. |
| `PAY_PERSONAL_ACCOUNT` | Số tài khoản đầy đủ dạng chuỗi, 6–19 chữ số, giữ cả số 0 đầu. Không chấp nhận tài khoản che số. |

Mỗi điểm nhận dùng một nguồn, ngân hàng và tài khoản cố định. Dùng khóa, cơ sở dữ liệu và URL khác nhau cho thử nghiệm và thật. Không đưa khóa vào mã nguồn, URL, ảnh chụp hay nhật ký.

### A. PHP thuần

Cần PDO MySQL. Chỉ công khai thư mục [public/](public/) qua HTTPS. Cấu hình thêm `PAY_PERSONAL_DSN` (ví dụ `mysql:host=127.0.0.1;dbname=shop;charset=utf8mb4`), `PAY_PERSONAL_DB_USER` và `PAY_PERSONAL_DB_PASSWORD` dưới dạng biến môi trường thực của PHP-FPM hoặc web server. Không cần Composer hay tệp `.env` trong web root. URL nhận là `/webhook.php`.

### B. Laravel

Gói chưa phát hành trên Packagist. Sao chép thư mục này vào `packages/pay-personal-webhook` bên trong ứng dụng Laravel (ngoài thư mục public). Từ thư mục gốc ứng dụng:

```sh
composer config repositories.pay-personal path packages/pay-personal-webhook
composer require pay-personal/webhook-inbox:@dev
```

Sao chép [laravel/pay-personal.php](laravel/pay-personal.php) vào `config/pay-personal.php`. Chọn MySQL làm kết nối mặc định. Sau khi thay đổi biến môi trường, làm mới cache cấu hình nếu ứng dụng dùng cache. Thêm vào nhóm API không dùng session trong `routes/api.php`:

```php
use Illuminate\Support\Facades\Route;
use PayPersonal\Webhook\LaravelController;

Route::post('/pay-personal/webhook', LaravelController::class);
```

Nếu đã import `Route`, không khai báo lại. Kiểm tra `php artisan route:list --path=pay-personal`; đường dẫn mặc định là `/api/pay-personal/webhook`. Nếu ứng dụng chưa bật định tuyến API, đăng ký tệp này trong `bootstrap/app.php` theo [hướng dẫn Laravel](https://laravel.com/docs/13.x/routing#api-routes). Không tắt bảo vệ CSRF cho cả ứng dụng. Không đặt route trong giao dịch SQL bao ngoài.

## 2. Cấu hình Pay Personal

Mở Webhooks, chọn tạo mới, dùng URL HTTPS trỏ tới **một** điểm nhận trên.

1. Chọn **POST**, định dạng **Dữ liệu gọn cho hệ thống tự động** (`standard`), không chọn mẫu WordPress hay JSON tùy chỉnh.
2. Chọn xác thực **HMAC** và cấu hình cùng khóa. Giới hạn ngân hàng và số tài khoản đúng nơi nhận. Chọn tiền vào, tiền ra hoặc cả hai.
3. Dùng **Gửi thử**: kết quả mong đợi là HTTP 200, `{"success":true,"result":"test_only"}`. Nút này kiểm tra đường truyền và chữ ký, **không** kiểm tra MySQL hoặc ghi giao dịch.
4. Trên môi trường thử độc lập, phát một giao dịch mô phỏng qua hàng đợi có ID giao dương và kiểm tra đã ghi đúng một dòng. Gửi lại cùng nội dung không tạo thêm dòng.

## 3. Hợp đồng và vận hành

- Worker ký `X-SePay-Timestamp` (Unix giây), dấu chấm rồi **nguyên byte phần thân** bằng HMAC-SHA256, gửi `X-SePay-Signature: sha256=<hex>`. Tên header tương thích được giữ nguyên. Không xác thực bằng cách serialize JSON lại. Sai lệch đồng hồ tối đa 5 phút; giới hạn 64 KiB. Đặt giới hạn tương ứng trên máy chủ.
- Khóa duy nhất là `(source_key, transaction_id)`. Không dùng mã đơn, số tiền, thời gian hay ID lần giao để chống trùng. Ghi mới và phát lại y hệt trả 200. Cùng ID nhưng nội dung khác trả 409 để đối soát thủ công; lỗi lưu trả 503. Mỗi lần gửi lại có chữ ký mới. Dữ liệu đã lưu không bị ghi đè.
- Đây là **hộp nhận thông báo**. Dữ liệu chuẩn không phân biệt chắc chắn giao dịch mô phỏng và giao dịch từ ngân hàng. Header `X-Delivery-Id` không nằm trong chữ ký; giá trị 0 được dùng để bỏ qua nút thử chứ không chứng minh nguồn tiền. Muốn quyết toán đơn phải kiểm tra chứng từ và các điều kiện thanh toán riêng. Không dùng bảng này làm căn cứ duy nhất.
- Không lưu raw body, số dư, người gửi hoặc diễn giải. Trước khi xóa biên nhận, cân nhắc nguy cơ ghi lại giao dịch khi gửi lại thủ công.

## 4. Kiểm thử độc lập

Chạy `php tests/inbox.php` với PHP 8.2+ và PDO SQLite. Bài kiểm tra dùng SQLite trong RAM, không kết nối shop hay ngân hàng. Đây không thay thế kiểm thử MySQL, cấu hình web server và môi trường Laravel của cửa hàng.
