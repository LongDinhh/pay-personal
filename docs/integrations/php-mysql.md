# PHP và MySQL: nhận giao dịch Pay Personal

**Trạng thái:** Bộ nhận PHP dùng được độc lập, không cần framework hay Composer. Đã thử với PHP 8.4, HTTP cục bộ và PDO SQLite. Phần tạo bảng MySQL 8 cần được kiểm tra trên máy thử của bạn trước khi triển khai.

Mục tiêu là ghi một biên nhận cho mỗi giao dịch vào `pay_personal_inbox`. Chữ ký xác nhận thông báo đến từ bên giữ khóa Pay Personal. JSON chuẩn có thể bao gồm giao dịch mô phỏng, nên không dùng riêng biên nhận để cộng tiền, giao hàng hoặc đổi trạng thái đơn.

## 1. Kiểm tra thư mục và yêu cầu

Từ thư mục gốc mã nguồn Pay Personal, tìm `integrations/php/`. Giữ nguyên cấu trúc sau khi chuyển sang máy chủ nhận:

- `public/webhook.php` là điểm vào HTTP duy nhất cần công khai.
- `src/Inbox.php` kiểm tra chữ ký, dữ liệu và ghi biên nhận. Tệp này nằm ngoài web root.
- `schema.sql` tạo bảng MySQL. `tests/inbox.php` kiểm thử độc lập bằng SQLite trong RAM.
- Dùng PHP 8.2 trở lên, 64-bit, có `hash`, `PDO`, `pdo_mysql`. Bật `pdo_sqlite` nếu chạy kiểm thử. PHP CLI và PHP-FPM có thể dùng hai tệp cấu hình khác nhau.

Kiểm tra tại thư mục gốc dự án:

```sh
php -v
php -m
php -l integrations/php/public/webhook.php
php -l integrations/php/src/Inbox.php
php integrations/php/tests/inbox.php
```

Kết quả kiểm thử mong đợi: `19 checks passed.` Bài này không yêu cầu khóa thật, không kết nối ngân hàng và không tạo bảng trên MySQL.

## 2. Tạo bảng trong cơ sở dữ liệu thử

Dùng MySQL 8, InnoDB và một cơ sở dữ liệu thử riêng đã tạo. Mở chương trình `mysql` từ thư mục gốc Pay Personal. Ví dụ dưới dùng tên giả `shop_test` và tài khoản tạo bảng `shop_migrator`. Tùy chọn `-p` yêu cầu nhập mật khẩu riêng, không ghi mật khẩu trên dòng lệnh.

```sh
mysql -h 127.0.0.1 -u shop_migrator -p shop_test
```

Trong dấu nhắc MySQL, kiểm tra đúng cơ sở dữ liệu. Chỉ chạy `SOURCE` một lần khi bảng chưa tồn tại.

```sql
SELECT DATABASE();
SHOW TABLES LIKE 'pay_personal_inbox';
SOURCE integrations/php/schema.sql
SHOW CREATE TABLE pay_personal_inbox;
```

Khóa chính phải là `(source_key, transaction_id)`. Bảng lưu chiều, tiền VND, mã đơn nếu có, dấu vân tay SHA-256 của thân gốc và thời điểm nhận. Không lưu toàn bộ nội dung, số dư hay tên người gửi. Tài khoản chạy webhook chỉ cần `SELECT` và `INSERT` trên bảng này, không cần quyền tạo hoặc xóa bảng. Bật autocommit để không xác nhận trước khi ghi xong.

## 3. Cấu hình máy nhận

Đặt các biến môi trường sau cho chính tiến trình PHP phục vụ yêu cầu. Đoạn mẫu **không chứa khóa hay mật khẩu**. Điền hai giá trị trống bằng công cụ quản lý bí mật của máy chủ. PHP thuần dùng `getenv()`, không tự đọc tệp `.env`.

```dotenv
PAY_PERSONAL_SOURCE=shop-hn-test
PAY_PERSONAL_SECRET=
PAY_PERSONAL_BANK=ACB
PAY_PERSONAL_ACCOUNT=0012345678
PAY_PERSONAL_DSN="mysql:host=127.0.0.1;dbname=shop_test;charset=utf8mb4"
PAY_PERSONAL_DB_USER=shop_inbox
PAY_PERSONAL_DB_PASSWORD=
```

- `PAY_PERSONAL_SOURCE` là tên nguồn ổn định, từ 1 đến 64 ký tự gồm chữ ASCII, số, chấm, gạch dưới hoặc gạch ngang. Không đổi khi xoay khóa. Dùng nguồn khác cho từng hệ thống gửi độc lập.
- `PAY_PERSONAL_SECRET` là chuỗi HMAC riêng ngẫu nhiên ít nhất 32 ký tự ASCII, không có khoảng trắng hai đầu. Dùng cùng chuỗi ở Pay Personal.
- `PAY_PERSONAL_BANK` phải khớp chính xác `bank_code`. `PAY_PERSONAL_ACCOUNT` gồm 6–19 chữ số, không che số và giữ cả số 0 đầu. Mỗi cấu hình chỉ nhận một ngân hàng và một tài khoản.
- Với PHP-FPM, kiểm tra biến đã được truyền đến từng worker. Không in cấu hình ra web để kiểm tra. Không dùng tài khoản MySQL quản trị làm tài khoản ứng dụng.

## 4. Thử HTTP cục bộ, không dùng tiền thật

Ở môi trường thử riêng, dùng đúng các giá trị mẫu ACB và `0012345678` trên. Cấu hình biến môi trường trên trong phiên PowerShell, gồm DSN, người dùng và mật khẩu thử. Đoạn sau tạo khóa ngẫu nhiên chỉ dùng trong phiên thử và mở máy chủ nội bộ. Yêu cầu PowerShell 7, PHP CLI và Node.js 22+.

```powershell
$env:PAY_PERSONAL_SECRET = php -r 'echo bin2hex(random_bytes(32));'
$php = (Get-Command php).Source
$webRoot = (Resolve-Path 'integrations/php/public').Path
$server = Start-Process -FilePath $php -ArgumentList '-S','127.0.0.1:8099' -WorkingDirectory $webRoot -PassThru -WindowStyle Hidden
```

Chạy tiếp trong cùng cửa sổ PowerShell. Chỉ dùng cổng 8099 nếu còn trống và tiến trình vừa tạo đang chạy. Dữ liệu giả sẽ ghi một dòng vào MySQL thử. Không chạy với bảng thật.

```powershell
if ($server.HasExited) { throw 'Máy chủ PHP không chạy' }
@'
const http = require('node:http');
const { createHmac } = require('node:crypto');
async function send(delivery, amount) {
  const body = JSON.stringify({
    id: 24, order_id: 'DH123', reference_code: null, amount,
    bank_code: 'ACB', bank_name: 'ACB', account_number: '0012345678',
    sender_name: null, transaction_type: 'credit',
    transaction_date: '2026-03-15T01:02:03.000Z',
    description: 'Thanh toan DH123', balance_after: null
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', process.env.PAY_PERSONAL_SECRET)
    .update(ts + '.' + body).digest('hex');
  await new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port: 8099, path: '/webhook.php', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SePay-Timestamp': ts,
        'X-SePay-Signature': 'sha256=' + sig, 'X-Delivery-Id': String(delivery) }
    }, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => { console.log(res.statusCode, text); resolve(); });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Timeout')));
    req.end(body);
  });
}
(async () => {
  await send(0, 75000);
  await send(7, 75000);
  await send(9, 75000);
  await send(10, 75001);
})().catch(() => { console.error('HTTP test failed'); process.exitCode = 1; });
'@ | node -
```

Với bảng thử chưa có ID 24 của nguồn này: lần đầu `200 test_only`, tiếp theo `200 received`, `200 duplicate` và `409 conflicting_receipt`. Yêu cầu cuối cố ý thay số tiền cùng ID để kiểm tra không ghi đè. Chạy lại trên cùng bảng thì lượt ghi mới cũng trả `duplicate`.

```sql
SELECT source_key, transaction_id, direction, amount_vnd, order_code
FROM pay_personal_inbox
WHERE source_key = 'shop-hn-test' AND transaction_id = 24;
```

Mong đợi đúng một dòng `credit`, 75.000 VND, `DH123`. Kết thúc máy chủ thử và bỏ khóa thử khỏi phiên:

```powershell
if (-not $server.HasExited) { $server.Kill() }
Remove-Item Env:PAY_PERSONAL_SECRET
```

## 5. Kết nối máy chủ HTTPS với Pay Personal

Cấu hình máy chủ web chỉ công khai thư mục `public/` của bộ nhận. Đường dẫn kết thúc bằng `/webhook.php`. Không công khai thư mục chứa SQL, cấu hình hay mã kiểm thử. Không dùng máy chủ thử tích hợp của PHP làm máy chủ thật.

1. Tại Pay Personal thử, vào **Báo đơn tự động → Thêm địa chỉ nhận đơn → n8n / Make / Hệ thống tự động**. Dán URL HTTPS không chuyển hướng.
2. Chọn **Dữ liệu gọn cho hệ thống tự động** (`standard`), phương thức POST. Đổi mặc định Bearer sang **Chữ ký bảo mật (tự kiểm tra toàn vẹn)** và đặt cùng khóa với tiến trình PHP đang nhận.
3. Chọn chiều giao dịch, giới hạn ngân hàng và tài khoản trong **Tuỳ chọn lọc nâng cao**. Sau khi chọn **Tạo kết nối**, webhook chuẩn có thể hoạt động ngay.
4. Chọn **Gửi thử**. Mong đợi `{"success":true,"result":"test_only"}`. Chữ ký dùng hai header tên cũ `X-SePay-Timestamp` và `X-SePay-Signature` của Pay Personal, không cần đăng ký dịch vụ SePay. Máy nhận tính HMAC-SHA256 trên dấu thời gian Unix, dấu chấm và byte gốc của phần thân.
5. Theo dõi **Lịch sử gửi đi** và đối chiếu với bảng. Worker có thể gửi một giao dịch nhiều lần. Hai lượt cùng ID nguồn và cùng thân gốc phải chỉ tạo một dòng.

## 6. Sự cố và hoàn tác

- **405:** API nhận POST, mở trực tiếp trên trình duyệt là GET. **401:** kiểm tra khóa, định dạng chữ ký và đồng hồ lệch không quá 300 giây. Không để proxy biến đổi JSON.
- **400/413:** thiếu ID lượt gửi, JSON lỗi hoặc vượt 65.536 byte. **422:** sai định dạng, số tiền không phải số nguyên dương, sai ngân hàng hoặc tài khoản.
- **503 configuration:** kiểm tra biến môi trường, PHP 64-bit, autocommit và không có giao dịch SQL bao ngoài. **503 storage:** kiểm tra `pdo_mysql`, DSN, quyền và bảng. Chỉ xem nhật ký đã che dữ liệu.
- **200 nhưng không có dòng mới:** `test_only` không chạm MySQL; `duplicate` dùng bản cũ. **409:** giữ nguyên bản cũ và đối soát thủ công.
- Khi dừng, tắt kết nối trong Pay Personal, kiểm tra hàng đợi cũ, ngừng điểm nhận và thu hồi khóa riêng. Giữ bảng biên nhận để tránh ghi trùng nếu bật lại. Không xóa bảng chung khi tháo tích hợp.

Tài liệu: [Máy chủ thử PHP](https://www.php.net/manual/en/features.commandline.webserver.php), [PDO và câu lệnh tham số](https://www.php.net/manual/en/pdo.prepare.php), [Chạy tệp SQL trong MySQL](https://dev.mysql.com/doc/refman/8.4/en/mysql-batch-commands.html).
