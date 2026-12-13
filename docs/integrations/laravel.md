# Laravel: nhận webhook Pay Personal bằng Composer

**Trạng thái:** Có thư viện cục bộ `pay-personal/webhook-inbox` và controller Laravel. Đã thử định tuyến, controller và PDO với Laravel 13.46 và SQLite. Chưa phát hành gói trên Packagist, chưa xác minh trên MySQL của cửa hàng.

Kết quả là một dòng thông báo trong `pay_personal_inbox`. Controller không thay đổi trạng thái đơn Laravel, không giao hàng và không cộng số dư ví. Xác thực chữ ký của Pay Personal không chứng minh riêng một giao dịch là tiền thật.

## 1. Yêu cầu và lựa chọn thư mục

- Một bản thử độc lập của ứng dụng Laravel, Composer 2, PHP 64-bit từ 8.2 hoặc cao hơn theo yêu cầu của phiên bản Laravel. Kiểm tra `PDO`, `hash`, `pdo_mysql` và `pdo_sqlite` nếu chạy bài thử SQLite.
- Kết nối mặc định dùng MySQL 8 InnoDB, bảng không có tiền tố. Tách tài khoản tạo bảng khỏi tài khoản phục vụ webhook.
- Bản mã nguồn Pay Personal có `integrations/php/composer.json`, `src/Inbox.php`, `src/LaravelController.php`, `laravel/pay-personal.php` và `schema.sql` trong cùng gói. Không cần cài SePay.
- Chạy các bước trong thư mục gốc **ứng dụng Laravel nhận tin**, nơi có `artisan`. Không chạy `composer require` trong thư mục gốc Pay Personal.

```sh
php -v
php -m
composer --version
php artisan --version
```

## 2. Cài gói từ mã nguồn

Sao chép **toàn bộ** `integrations/php` từ Pay Personal vào `packages/pay-personal-webhook` bên trong ứng dụng Laravel. Giữ thư mục này ngoài `public/`, không đưa `public/webhook.php` của ví dụ PHP thuần vào thư mục web của Laravel. Không ghi đè thư mục đã tồn tại nếu chưa kiểm tra thay đổi.

Khi `packages/pay-personal-webhook/composer.json` đã có, chạy:

```sh
composer config repositories.pay-personal path packages/pay-personal-webhook
composer require "pay-personal/webhook-inbox:@dev"
composer show pay-personal/webhook-inbox
php packages/pay-personal-webhook/tests/inbox.php
```

Lệnh cuối cần PDO SQLite và phải in `19 checks passed.` Composer dùng nguồn cục bộ, không tìm gói Pay Personal trên Packagist. Khi triển khai ứng dụng, giữ đúng đường dẫn gói và tệp khóa Composer đã kiểm tra. Không để bản chạy thật trỏ tới thư mục tạm của máy phát triển.

## 3. Tạo bảng và cấu hình

Gói không tự đăng ký migration. Chọn **một** cách tạo bảng: dùng SQL kèm gói hoặc chuyển SQL đó sang migration nội bộ. Không chạy cả hai. Nếu đã tạo bằng hướng dẫn PHP/MySQL trong cùng cơ sở dữ liệu, kiểm tra lại cấu trúc trước khi dùng.

Ví dụ với cơ sở dữ liệu thử `shop_test`, chạy từ thư mục có `artisan`:

```sh
mysql -h 127.0.0.1 -u shop_migrator -p shop_test
```

Trong MySQL, kiểm tra đúng cơ sở dữ liệu, chỉ chạy `SOURCE` khi bảng chưa tồn tại:

```sql
SELECT DATABASE();
SHOW TABLES LIKE 'pay_personal_inbox';
SOURCE packages/pay-personal-webhook/schema.sql
SHOW CREATE TABLE pay_personal_inbox;
```

Khóa chính phải là `(source_key, transaction_id)`. Controller dùng `DB::connection()->getPdo()` trên kết nối mặc định. Cần quyền `INSERT` và `SELECT` cho bảng, autocommit và chế độ báo lỗi PDO bằng ngoại lệ. Không dùng middleware bọc route này trong một giao dịch SQL khác.

Sao chép `packages/pay-personal-webhook/laravel/pay-personal.php` vào `config/pay-personal.php`. Điền bốn biến trong môi trường Laravel, không cho vào kho mã. Mẫu dưới để trống khóa, phải điền trước khi sử dụng.

```dotenv
PAY_PERSONAL_SOURCE=shop-hn-test
PAY_PERSONAL_SECRET=
PAY_PERSONAL_BANK=ACB
PAY_PERSONAL_ACCOUNT="0012345678"
```

- `SOURCE` là định danh ổn định của một hệ thống gửi. Dùng 1–64 ký tự chữ ASCII, số, gạch ngang, gạch dưới hoặc chấm. Tách nguồn giữa cửa hàng và môi trường. Đổi khóa không được đổi tên nguồn.
- `SECRET` là chuỗi ngẫu nhiên riêng từ 32 ký tự ASCII, không thêm dấu cách hai đầu. Không đặt khóa trong URL hoặc biến frontend.
- Đặt đúng mã ngân hàng và số tài khoản 6–19 chữ số. Giữ số 0 đầu, không dùng chuỗi che số. Laravel dùng cấu hình cơ sở dữ liệu sẵn có, không cần biến `PAY_PERSONAL_DSN` của ví dụ PHP thuần.

Nếu ứng dụng cache cấu hình, làm mới sau khi sửa. Chỉ chạy trên môi trường bạn đang cấu hình:

```sh
php artisan config:clear
```

## 4. Khai báo route nhận POST

Thêm vào `routes/api.php` trên ứng dụng nhận. Nếu đã có dòng import `Route`, không khai báo lại.

```php
use Illuminate\Support\Facades\Route;
use PayPersonal\Webhook\LaravelController;

Route::post('/pay-personal/webhook', LaravelController::class);
```

Nếu ứng dụng chưa nạp tệp API, tạo `routes/api.php` có dòng mở PHP và thêm tham số sau vào lời gọi `withRouting(...)` hiện tại trong `bootstrap/app.php`:

```php
api: __DIR__.'/../routes/api.php',
```

Không thay toàn bộ cấu hình định tuyến. Dùng nhóm API không phụ thuộc phiên đăng nhập web; không tắt CSRF toàn ứng dụng. Xác minh bằng:

```sh
php artisan route:list --path=pay-personal
```

Kỳ vọng một route POST trỏ tới `PayPersonal\Webhook\LaravelController`. Mặc định đường dẫn là `/api/pay-personal/webhook`. Nếu ứng dụng có tiền tố riêng, dùng đúng URI hiển thị. Không thêm `/api` hai lần.

## 5. Chạy kiểm thử HTTP nội bộ không gọi mạng

Trong ứng dụng Laravel thử có sẵn PHPUnit, tạo tệp mới `tests/Feature/PayPersonalInboxTest.php` bằng nội dung dưới. Dùng cấu hình kiểm thử riêng. Bài thử tạo kết nối SQLite trong RAM, không sử dụng bảng MySQL thật và không gửi ra ngân hàng.

```php
<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

final class PayPersonalInboxTest extends TestCase
{
    public function test_receipt_is_saved_once(): void
    {
        $secret = bin2hex(random_bytes(32));
        config([
            'database.default' => 'pp_test',
            'database.connections.pp_test' => [
                'driver' => 'sqlite', 'database' => ':memory:',
            ],
            'pay-personal.source' => 'shop-hn-test',
            'pay-personal.secret' => $secret,
            'pay-personal.bank' => 'ACB',
            'pay-personal.account' => '0012345678',
        ]);
        DB::connection('pp_test')->getPdo()->exec(
            'CREATE TABLE pay_personal_inbox (
                source_key TEXT, transaction_id INTEGER, direction TEXT,
                amount_vnd INTEGER, order_code TEXT, payload_sha256 TEXT,
                PRIMARY KEY (source_key, transaction_id)
            )'
        );

        $cases = [
            [0, 75000, 200, 'test_only'],
            [7, 75000, 200, 'received'],
            [9, 75000, 200, 'duplicate'],
            [11, 75001, 409, 'conflicting_receipt'],
        ];
        foreach ($cases as [$delivery, $amount, $status, $result]) {
            $body = json_encode([
                'id' => 24, 'order_id' => 'DH123', 'amount' => $amount,
                'transaction_type' => 'credit', 'bank_code' => 'ACB',
                'account_number' => '0012345678',
            ], JSON_THROW_ON_ERROR);
            $ts = (string) time();
            $headers = [
                'CONTENT_TYPE' => 'application/json',
                'HTTP_X_SEPAY_TIMESTAMP' => $ts,
                'HTTP_X_SEPAY_SIGNATURE' => 'sha256=' .
                    hash_hmac('sha256', $ts . '.' . $body, $secret),
                'HTTP_X_DELIVERY_ID' => (string) $delivery,
            ];
            $this->call('POST', '/api/pay-personal/webhook',
                [], [], [], $headers, $body)
                ->assertStatus($status)
                ->assertJson(['result' => $result, 'success' => $status === 200]);
        }
        $rows = DB::connection('pp_test')->table('pay_personal_inbox');
        $this->assertSame(1, $rows->count());
        $this->assertSame(75000, (int) $rows->value('amount_vnd'));
    }
}
```

Nếu URI khác mặc định, sửa đường dẫn trong `$this->call`. Không dùng trait bọc kiểm thử này trong transaction. Chạy:

```sh
php artisan test --filter=PayPersonalInboxTest
```

Mong đợi cả bốn phản hồi đúng như `cases` và đúng một dòng 75.000 VND. Đây là dữ liệu tối thiểu để kiểm tra controller. Webhook chuẩn thực tế còn có ngày, mô tả và một số trường khác.

## 6. Ghép với Pay Personal

1. Mở **Báo đơn tự động → Thêm địa chỉ nhận đơn → n8n / Make / Hệ thống tự động**. Dùng URL HTTPS đúng route vừa kiểm tra.
2. Chọn **Dữ liệu gọn cho hệ thống tự động** (`standard`), POST. Đổi mặc định Bearer sang **Chữ ký bảo mật (tự kiểm tra toàn vẹn)** và đặt cùng khóa `PAY_PERSONAL_SECRET`.
3. Chọn chiều tiền cần nhận, giới hạn ngân hàng và tài khoản. Tạo kết nối thử. Mẫu chuẩn có thể hoạt động ngay.
4. Chọn **Gửi thử**. Máy chủ trả `200 test_only` sau khi kiểm tra chữ ký, không ghi dữ liệu. Dùng môi trường mô phỏng riêng để kiểm tra cả hàng đợi và MySQL, sau đó xem **Lịch sử gửi đi**.

Worker giữ tên header cũ `X-SePay-Timestamp` và `X-SePay-Signature` để tương thích, không phụ thuộc SePay. Controller lấy nguyên byte bằng `$request->getContent()`, kiểm tra chữ ký HMAC trên thời gian Unix, dấu chấm và phần thân. `X-Delivery-Id` không được ký và không thay thế ID giao dịch. Cùng ID và nội dung gửi lại trả `200 duplicate`. Không tự chạy tác vụ giao hàng cho mỗi lượt HTTP 200.

## 7. Lỗi thường gặp và hoàn tác

- **404/405:** kiểm tra URI và phương thức POST bằng `route:list`. **419 hoặc chuyển tới đăng nhập:** kiểm tra nhóm middleware API, không vô hiệu hóa CSRF toàn cục.
- **401:** kiểm tra cache cấu hình, khóa, thời gian máy chủ lệch tối đa 300 giây và byte gốc. **413:** vượt 64 KiB. **422:** sai định dạng, tài khoản, ngân hàng, số tiền hoặc chiều giao dịch.
- **409:** cùng khóa chính nhưng thân JSON khác. Đối chiếu thủ công; không xóa bản đầu. **503:** kiểm tra tên cấu hình, PDO, bảng, quyền và middleware giao dịch.
- Để tháo kết nối, tắt quy tắc bên Pay Personal, kiểm tra lượt chờ, gỡ đúng route và cấu hình dành riêng cho nó. Chỉ bỏ gói Composer khi không có mã khác sử dụng. Thu hồi khóa và giữ biên nhận để đối soát khi cần.

Tài liệu: [Composer path repository](https://getcomposer.org/doc/05-repositories.md#path), [định tuyến API Laravel](https://laravel.com/docs/13.x/routing#api-routes), [cấu hình Laravel](https://laravel.com/docs/13.x/configuration), [kết nối cơ sở dữ liệu](https://laravel.com/docs/13.x/database), [HTTP tests](https://laravel.com/docs/13.x/http-tests).
