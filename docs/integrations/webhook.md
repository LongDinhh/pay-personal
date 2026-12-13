# Webhook gửi giao dịch từ Pay Personal

**Trạng thái:** Worker có sẵn chức năng gửi. Hướng dẫn này dùng JSON chuẩn và chữ ký HMAC để hệ thống của bạn **nhận thông báo**. Không cần tài khoản, API hoặc máy chủ SePay.

Khi Pay Personal ghi nhận một giao dịch phù hợp với bộ lọc, Worker tạo lượt gửi trong hàng đợi rồi chuyển JSON tới máy chủ của bạn. Bên nhận kiểm tra chữ ký, lưu biên nhận và phản hồi. Việc nhận thông báo **không tự xác nhận đơn hàng**: JSON chuẩn không chứng minh đây là giao dịch ngân hàng thật hay phân biệt đầy đủ nguồn mô phỏng.

## 1. Chuẩn bị bên nhận

- Dùng URL HTTPS do bạn quản lý, nhận POST trực tiếp, không chuyển hướng, không yêu cầu đăng nhập bằng trình duyệt. Địa chỉ máy cá nhân như `localhost` không phải địa chỉ nhận cho Worker triển khai công khai.
- Tách URL, khóa HMAC, cơ sở dữ liệu và nơi xử lý tiếp theo giữa môi trường thử và thật. Không đưa khóa vào URL, mã frontend hay log.
- Quy định một tên nguồn ổn định cho mỗi hệ thống gửi, ví dụ `shop-hn-test`. Gắn nguồn với khóa, mã ngân hàng và số tài khoản đầy đủ ở **máy chủ nhận**; không tin tên shop do khách tự nhập. Giữ nguyên tên nguồn khi đổi khóa.
- Có sẵn bộ nhận mẫu ở `integrations/php/public/webhook.php` và `integrations/php/src/LaravelController.php`. Nếu dùng một trong hai, hoàn thành mục PHP/MySQL hoặc Laravel trước.

## 2. Tạo kết nối đúng định dạng

1. Trong Pay Personal thử nghiệm, mở **Báo đơn tự động → Thêm địa chỉ nhận đơn**. Nếu danh sách trống, có thể dùng **Tạo kết nối đầu tiên**.
2. Chọn **n8n / Make / Hệ thống tự động**, đặt tên dễ nhận biết và dán URL HTTPS của bên nhận. Mặc định Worker dùng `POST`.
3. Đặt **Kiểu tin nhắn gửi đi → Dữ liệu gọn cho hệ thống tự động** (`standard`). Không dùng mẫu WordPress / SePay 12 trường hoặc JSON tùy chỉnh cho bộ nhận này.
4. Đổi **Khoá bảo mật đính kèm** từ Bearer sang **Chữ ký bảo mật (tự kiểm tra toàn vẹn)**. Dùng cùng chuỗi bí mật ngẫu nhiên ít nhất 32 ký tự ASCII ở hai bên. Không giải mã chuỗi hex thành byte, không thêm dấu cách hoặc xuống dòng.
5. Chọn **Chỉ khi có Tiền vào (+)** nếu chỉ cần thông báo thu. Mẫu tự động có thể chọn cả hai chiều; kiểm tra lại trước khi lưu.
6. Mở **Tuỳ chọn lọc nâng cao**. Giới hạn ngân hàng, số tài khoản và tiền tố đơn cần nhận. Ví dụ tiền tố `DH`, ngưỡng 50.000 đồng. Chỉ bật bỏ qua khoản không có mã nếu chấp nhận rằng một số khoản sẽ không gửi. Bộ lọc chuẩn có thể khớp một phần hoặc tài khoản che số: luôn kiểm tra đủ tài khoản tại nơi nhận.
7. Xem lại đích rồi chọn **Tạo kết nối**. Kết nối JSON chuẩn mới có thể hoạt động ngay. Chỉ cấu hình trên môi trường có dữ liệu giả trước.

## 3. Đọc JSON chuẩn

Đây là dữ liệu minh họa. Giá trị `null` là hợp lệ ở trường tùy chọn. Không đổi số tài khoản sang số nguyên.

```json
{
  "id": 24,
  "order_id": "DH123",
  "reference_code": null,
  "amount": 75000,
  "bank_code": "ACB",
  "bank_name": "ACB",
  "account_number": "0012345678",
  "sender_name": null,
  "transaction_type": "credit",
  "transaction_date": "2026-03-15T01:02:03.000Z",
  "description": "Thanh toán DH123",
  "balance_after": null
}
```

- `id` là ID giao dịch tại nguồn, khác ID lần gửi. `order_id` là mã được đối chiếu hoặc trích từ nội dung, có thể trống. Một đơn có thể được trả qua nhiều giao dịch.
- `amount` là số nguyên VND. Xem `transaction_type` để phân biệt `credit` (vào) và `debit` (ra), không lấy dấu số tiền làm chỉ báo.
- Mẫu chuẩn có thể chứa tên người gửi, số dư và nội dung chuyển tiền. Chỉ gửi tới hệ thống đã được phép nhận các trường này. Không đưa nguyên nội dung vào thông báo lỗi.

## 4. Kiểm tra chữ ký trên dữ liệu gốc

Worker dùng tên header tương thích lịch sử: `X-SePay-Timestamp` là Unix giây, `X-SePay-Signature` là `sha256=` kèm HMAC-SHA256 dạng hex chữ thường của **timestamp, một dấu chấm và toàn bộ byte thân HTTP**. Đây là chữ ký do chính Pay Personal tạo. `X-Signature` ký riêng phần thân, không thay thế cặp header có dấu thời gian.

Ví dụ Node.js, nhận `rawBody` kiểu Buffer trước trình phân tích JSON. Hàm này chỉ kiểm tra chữ ký; phần lưu biên nhận ở bước sau vẫn bắt buộc.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyPayPersonal(rawBody, headers, secret) {
  const ts = headers['x-sepay-timestamp'];
  const signature = headers['x-sepay-signature'];
  if (!Buffer.isBuffer(rawBody) || rawBody.length > 65536) return false;
  if (typeof secret !== 'string' || secret.length < 32 || secret.trim() !== secret) return false;
  if (typeof ts !== 'string' || !/^[1-9]\d{9}$/.test(ts)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) return false;
  if (typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret)
    .update(ts + '.', 'utf8').update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}
```

Dùng tên header chữ thường với `req.headers` của Node.js. Không dùng JSON đã phân tích rồi mã hóa lại: chỉ thay khoảng trắng cũng làm chữ ký khác. Cửa sổ 300 giây và giới hạn 64 KiB là chính sách của ví dụ và bộ nhận PHP, không phải giới hạn mặc định của mọi máy chủ.

## 5. Lưu một lần, chấp nhận gửi lại

1. Kiểm tra chữ ký, thời gian và kích thước. `X-Delivery-Id` và `X-Delivery-Attempt` phục vụ theo dõi, không nằm trong chữ ký. ID gửi `0` là tín hiệu của nút thử, không phải căn cứ xác nhận đã nhận tiền.
2. Với lượt gửi thông thường, kiểm tra định dạng JSON, ID, ngân hàng, tài khoản, chiều và số tiền. Kết hợp tên nguồn tin cậy với `id` làm khóa duy nhất ở cơ sở dữ liệu. Không dùng riêng mã đơn, số tiền hoặc ID lượt gửi.
3. Lưu bền vững trước khi trả thành công. Nếu cùng khóa và cùng SHA-256 thân gốc, trả thành công nhưng không ghi lại. Nếu cùng khóa mà khác nội dung, giữ bản gốc và chuyển đối soát, ví dụ HTTP 409.
4. Với `standard`, Worker coi **mọi HTTP 2xx** là thành công. Không trả 200 với nội dung báo lỗi. Bộ nhận mẫu trả HTTP 200 và `{"success":true,"result":"received"}`. Nếu chưa lưu được, trả 503. Chế độ bắt buộc JSON `success` của mẫu 12 trường không áp dụng ở đây.

Hãy thiết kế cho tình huống giao nhiều lần. Worker có tối đa 8 lần thử trong một chu kỳ, gồm lần đầu và các khoảng chờ dự kiến 5, 15, 45, 120, 300, 480, 780 giây. Thời điểm thực tế tùy hàng đợi. Hết lượt vẫn có thể chưa giao được. Tác vụ như giao hàng cần cơ chế chống lặp và đối chiếu chứng từ riêng.

## 6. Kiểm thử và xử lý lỗi

- Chọn **Gửi thử**, nhập tiền vào 75.000 VND, mã `DH123`, rồi **Bắn gói tin thử ngay**. Với bộ nhận PHP hoặc Laravel, mong đợi HTTP 200 và `test_only`, không có dòng mới. Nút này không kiểm tra SQL và không chứng minh bộ lọc hoạt động.
- Tiếp theo cho một giao dịch giả đi qua hàng đợi của hệ thống thử riêng. Trong **Lịch sử gửi đi**, kiểm tra kết quả tại đúng nơi nhận. Gửi lại cùng nội dung trong môi trường thử: một giao dịch chỉ tạo một biên nhận, lần sau trả `duplicate`.
- **401:** kiểm tra chế độ HMAC, đồng hồ, khóa ở hai phía và byte gốc. **400/422:** kiểm tra đúng `standard`, header lần gửi, mã ngân hàng và số 0 đầu. **409:** so sánh bản đã lưu, không xóa biên nhận để ép đi tiếp. **503:** kiểm tra cấu hình và kết nối SQL.
- **Không có lượt gửi:** kiểm tra trạng thái, chiều tiền, ngưỡng tối thiểu và tiền tố. **Có HTTP 200 nhưng không có dòng:** kiểm tra có phải lượt `test_only` hay `duplicate` không.

## 7. Tạm dừng hoặc hoàn tác

Tắt kết nối trong **Báo đơn tự động** để ngừng tạo lượt mới. Kiểm tra các lượt đang chờ trước khi thay URL hay thu hồi khóa: bản đã xếp hàng có thể tiếp tục được gửi. Nếu cần ngừng ngay, chặn xử lý tại bên nhận. Giữ lại biên nhận chống trùng và đối soát mọi lượt chưa rõ kết quả trước khi gửi lại.

Tham khảo: [Node.js Crypto](https://nodejs.org/api/crypto.html), [PHP hash_equals](https://www.php.net/manual/en/function.hash-equals.php). Mã triển khai: `src/worker/dispatcher.ts`, `integrations/php/src/Inbox.php`.
