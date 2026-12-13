# Pay Personal → WooCommerce: hợp đồng webhook v1

**Bản thử trên staging, không cài trên cửa hàng đang nhận tiền.** Plugin tự lưu mã và thông tin chuyển khoản trên đơn Woo. Bản này không đăng ký payment link ở Pay Personal, không đồng bộ ngược trạng thái và không tự xác minh tính thật của sao kê. Chữ ký chỉ xác thực bên giữ khóa; nếu ai cũng có thể gửi thông báo vào Pay Personal thì họ cũng có thể giả mạo giao dịch. Dùng nguồn ngân hàng đã xác thực và kiểm soát riêng quyền nhận dữ liệu lẫn sửa webhook; không cấp khóa nạp dữ liệu cho người mua hoặc ứng dụng phía khách.

## 1. Kiểm tra Worker

Adapter v1 đã có trong cả hai nhánh. Trên `main` chạy `pnpm exec vitest run test/ppwc-dispatch.test.ts`. Trên `feat/rust-worker` chạy `cargo test --locked -p pay-core --test pipeline_dispatcher_tests`. Cấu hình [mẫu v1](../adapter/ppwc-v1.template) cho từng tài khoản. [Ví dụ JSON](../adapter/example-v1.json) chỉ dùng với dữ liệu thử.

## 2. Cấu hình hai đầu

1. Trên Woo thử nghiệm, mỗi cổng và mỗi quy tắc cấu hình **một** tài khoản VND, lưu đúng mã ngân hàng và giữ số 0 đầu. Dùng khóa ngẫu nhiên riêng cho website và môi trường (ít nhất 32 ký tự ASCII không có khoảng trắng, khuyến nghị 32 byte ngẫu nhiên mã hóa hex). Đặt `PPWC_WEBHOOK_SECRET` trong `wp-config.php` ngoài mã quản lý phiên bản hoặc nhập ở phần cài đặt cổng thanh toán. Hằng số được ưu tiên. Không dùng lại `INGEST_SECRET`, mật khẩu quản trị hoặc khóa website khác.
2. Pay Personal → Webhooks: tạo đích **HTTPS POST** đến URL REST trên môi trường thử, ví dụ `https://shop.example.invalid/wp-json/pay-personal/v1/webhook`. Thay tên miền và đường dẫn cài WordPress thực tế. Dùng URL cuối, không chuyển hướng; không cho proxy/cache trả 2xx thay Woo.
3. Chọn **Chỉ khi có Tiền vào (+)**, **Mẫu tin nhắn tự viết (Discord / Slack)** và **Chữ ký bảo mật** (HMAC). Dán cùng khóa. **Không** dùng preset WordPress / SePay hoặc khóa API.
4. Mở **Tuỳ chọn lọc nâng cao** → chọn đúng **một** ngân hàng và nhập **đầy đủ** số tài khoản nhận. Thiếu một trong hai, sai ngân hàng, tài khoản chỉ trùng một phần, phương thức khác POST hoặc không có khóa HMAC đủ dài: bản vá bỏ qua đích v1. Để ngưỡng tiền bằng 0, không bắt buộc mã, không giới hạn tiền tố nếu cần xem cả khoản thiếu mã. Chỉ dùng tài khoản chuyên nhận cho cửa hàng: giao dịch không khớp mã trên tài khoản đó cũng có thể sang Woo để rà soát.
5. Dán nguyên mẫu `adapter/ppwc-v1.template` dưới đây. Không bọc số trong nháy kép, không thay `source` bằng hằng, không dùng `reference_code` cũ làm biến đầu vào và không sửa các trường định danh. Hạn chế quyền xem lịch sử gửi ở Pay Personal: body gốc chứa STK, nội dung giao dịch; bảo vệ cả bản sao lưu.

```text
{
  "ppwc_version": 1,
  "id": {{id}},
  "source": "{{source}}",
  "transaction_type": "{{transaction_type}}",
  "bank_code": "{{bank_code}}",
  "account_number": "{{account_number}}",
  "reference_code": "{{bank_reference}}",
  "transaction_date": "{{bank_timestamp}}",
  "amount": {{amount}},
  "order_id": "{{bank_order_id}}",
  "description": "{{description}}"
}
```

## 3. Dữ liệu nào đi qua?

- Bản vá này chỉ xác nhận xuất xứ cho dữ liệu **mới**, có cấu trúc từ `POST /api/ingest/webhook` đã xác thực. Đầu vào mẫu cho **nguồn giả cô lập**: dùng JSON ở mục 4 nhưng bỏ `ppwc_version`, `id`, `source`. Có thể thêm `event_id` riêng và `currency: "VND"`. Không thêm trường ngoài danh sách; không lấy ID thiết bị hay ID lần gửi làm mã tham chiếu. `order_id` có thể bỏ; nếu gửi phải là mã chuyển khoản đầy đủ, không phải số đơn Woo.
- `bank_reference` chỉ dùng chuỗi `reference_code` gốc trùng bản ghi, không dùng ID giao dịch, mã đơn, mã tạm `FT<id>` hay số tiền thay thế. `bank_timestamp` là giờ giao dịch gốc, có múi giờ; không lấy giờ máy chủ để lấp chỗ trống. `bank_order_id` không bị thay bằng mã suy đoán từ bộ lọc. Chỉ gửi số nguyên VND dương, tài khoản đầy đủ dạng chuỗi số, ngân hàng dạng mã chuẩn, `transaction_type: "credit"`, nội dung nguyên gốc có đúng một mã PP + 16 chữ số. Không tự khớp theo số tiền.
- Nguồn không đủ bằng chứng: tùy trường hợp **không gửi** (email, thông báo tự do không có đủ trường, ghi tay, mô phỏng nhập liệu, nhập lại, chỉnh sửa rồi tạo bản gửi mới, giao dịch không qua bộ lọc) hoặc chỉ **cần đối soát** khi Woo đã nhận (nguồn `unverified`, thiếu tham chiếu, mã mơ hồ, ngày không hợp lệ). Nút thử webhook gửi mẫu `simulation` không có tham chiếu đáng tin, không xác nhận đơn. Dù bộ đọc v1 cho phép nguồn `email` từ bên gửi khác đã được kiểm định, hai bản vá này **chưa cấp bằng chứng cho email**, AI, ảnh hay thông báo iPhone tự do. Không gắn nhãn webhook giả cho các nguồn đó.
- Giữ nguyên cách chạy mẫu SePay/JSON cũ cho các đích khác. Không dùng hai Worker, hai khóa nguồn hay hai website chung một tuyến nhận: ID giao dịch chỉ ổn định trong một cơ sở dữ liệu Pay Personal.

## 4. Dán thử, kiểm tra chữ ký và phát lại

Trong **WooCommerce → Pay Personal** (quyền `manage_woocommerce`), dán **mẫu giả** sau ở “Mô phỏng”. Đây là kiểm tra định dạng bằng PHP, không ghi giao dịch, không chạm đơn/kho, không gửi webhook và không xác minh chữ ký. Đúng mẫu sẽ gợi ý đơn #42, tài khoản ••••5678 và 150.000 ₫. Không dùng mẫu này để xác nhận đơn thật.

```json
{
  "ppwc_version": 1,
  "id": 901,
  "source": "webhook",
  "transaction_type": "credit",
  "bank_code": "ACB",
  "account_number": "0012345678",
  "reference_code": "BANK-123456",
  "transaction_date": "2026-12-13T08:43:00+07:00",
  "amount": 150000,
  "order_id": "PP0000000042123456",
  "description": "Thanh toan PP0000000042123456"
}
```

- Thay nguồn bằng `simulation`, xóa tham chiếu, nhập thêm mã khác hoặc bỏ múi giờ: mẫu phải bị từ chối. Không dán khóa, PII hay nội dung ngân hàng thật. Màn hình **Cần đối soát** chỉ đọc, có phân trang và chỉ hiện đuôi tài khoản. Tham chiếu kỹ thuật, mã đầy đủ, bí mật và nội dung thô không hiển thị. Giao dịch dư cần xem cả số dư trên đơn. Không có nút ép trả tiền.
- Khi chạy thử luồng thật trên staging, tạo đơn mới và dùng **mã ngẫu nhiên của chính đơn thử**; điều chỉnh tài khoản, số tiền và giờ phát sinh tại thời điểm đơn còn hạn. Kiểm tra kho và email với dữ liệu giả cùng hộp thư thử; không gửi tiền. `X-SePay-Timestamp` là thời điểm gửi, dạng giây Unix thập phân. `X-SePay-Signature` là `sha256=` nối mã hex chữ thường của HMAC-SHA256 với thông điệp **timestamp + dấu chấm ASCII + từng byte body UTF-8**. Không ký lại JSON sau khi parse. Cửa sổ 300 giây, đồng bộ đồng hồ. `X-Signature` và `X-Delivery-Id` không thay thế.
- Thử phát lại bằng **cùng body đã lưu**, ký lại với thời điểm gửi mới, giữ nguyên ID và tham chiếu. Dù lặp nhiều lần, một chứng từ chỉ cộng một lần; cùng tham chiếu nhưng ID khác cũng không cộng lại. Đổi số tiền hoặc mã trên chứng từ đã có phải vào đối soát, không điều chỉnh âm thầm. Hai khoản thật khác nhau cùng mệnh giá phải có **hai** tham chiếu và ID khác nhau.
- `200` có thể là ghi nhận để rà soát, không phải cam kết đã trả. Kiểm tra trạng thái đơn Woo và màn hình đối soát. `401`: chữ ký hoặc thời gian sai; `400`: JSON hỏng; `413`: quá 64 KiB; `503`: cấu hình, khóa xử lý hoặc lưu trữ chưa sẵn sàng. Pay Personal tự thử lại delivery chưa thành công, tối đa 8 lượt cho mỗi chu kỳ; kiểm tra các bản gửi chết và giao dịch chưa có delivery. Không sửa nội dung cũ để tạo lần gửi mới.

## 5. Tạm dừng và quay lui

Dừng tiếp nhận đơn mới của cổng và cô lập webhook trước khi quay lui. Tắt quy tắc chỉ ngăn tạo bản gửi mới; các delivery đã xếp hàng có thể tiếp tục. Kiểm kê hàng đợi, biên nhận đang xử lý, đơn chưa đủ tiền và tồn trước khi thu hồi khóa, chuyển phiên bản hoặc phục hồi sao lưu. Khi cần trở lại Worker cũ, dừng pipeline, giữ nhật ký, đối soát với bản sao đã kiểm tra; không xóa sổ Woo, không tự hoàn tiền/trả kho. Nếu đã lộ khóa, vô hiệu hóa ngay, đối chiếu sao kê và chỉ mở lại với khóa mới.

## 6. Nhiều cổng nhận trong v0.2

- Tạo cổng dưới **WooCommerce → Cổng Pay Personal**, rồi chỉnh tài khoản và trạng thái bật/tắt tại cài đặt thanh toán Woo. Mỗi đơn giữ nguyên tài khoản, mã và cổng đã cấp khi đặt. Mỗi quy tắc webhook Pay Personal v1 vẫn giới hạn một ngân hàng + số tài khoản đầy đủ; nhiều quy tắc có thể trỏ cùng URL shop. Dùng chung khóa HMAC riêng cho shop ở gateway mặc định hoặc hằng `PPWC_WEBHOOK_SECRET`. Gateway mặc định có thể tắt mà vẫn giữ khóa.
- Cổng ví chỉ hiển thị hướng dẫn chuyển tiền để đối soát thủ công. Không chạy quy tắc webhook tự xác nhận cho ví. Khi hết hạn chuyển ví, thông tin thanh toán được ẩn; nhân viên kiểm tra lịch sử ứng dụng ví rồi quyết định cập nhật hoặc hủy đơn giữ kho.
- Mẫu iPhone tạo thông báo cần rà soát qua `/api/ingest/iphone`, tách riêng khỏi luồng giao dịch gốc. Không dùng khóa iPhone để ký webhook v1 hoặc dùng thông báo này thay cho bằng chứng chuyển tiền.
