# Cấp khóa iPhone riêng cho từng máy

**Trên môi trường thử.** Mỗi khóa chỉ được gửi tin để quản trị viên đối chiếu, gắn với một tài khoản nhận. Không được xem đơn, đọc sổ, đăng nhập, gọi API quản trị hoặc thay thế khóa nhận giao dịch ngân hàng. Các tin này không đi qua AI, sổ giao dịch, liên kết thanh toán, webhook WooCommerce hay cập nhật tồn kho. Phải đối chiếu với nguồn ngân hàng được kiểm soát riêng trước khi giao hàng.

## Từ giao diện Pay Personal

1. Bản này đã tích hợp hỗ trợ iPhone. Dùng `0017_iphone_devices.sql` trên `main` hoặc `0016_iphone_devices.sql` trên `feat/rust-worker`. Tạo bản sao lưu, thử trên cơ sở dữ liệu local/staging. Sau khi dựng lại **cả Worker và giao diện** của cùng runtime, vào **Kết nối nhận tin báo tiền → Hướng dẫn kết nối → iPhone (Phím tắt) → Chỉ đối chiếu · Khóa riêng**. Mục **Ghi sổ · Webhook cũ** dùng `/api/ingest/webhook` và `X-Api-Key`, có thể ghi sổ và gửi webhook. Đừng cấu hình đồng thời cả hai cách cho cùng một tin.
2. Lưu trước một tài khoản ngân hàng đầy đủ, giữ số 0 đầu. Đặt tên dễ phân biệt, chọn đúng tài khoản và bấm **Tạo khóa riêng**. Chép khóa ngay, tránh để lộ qua chia sẻ màn hình hoặc bộ nhớ tạm đồng bộ. Khóa chỉ trả về trong phản hồi tạo thành công, ẩn sau 2 phút, khi đổi tab trình duyệt hoặc rời trang. Mất phản hồi hay khóa: làm mới, thu hồi dòng máy tương ứng rồi cấp mới. Không tự bấm tạo liên tục.
3. QR chỉ mở hướng dẫn trên trang tĩnh cùng tên miền `/iphone-setup/device.html`, không đăng nhập hoặc gắn máy. Trang không chứa mã máy, khóa, tham số truy vấn, biểu mẫu nhập khóa hay mã JavaScript. QR tạo ngay tại trình duyệt. Tách riêng việc chuyển khóa đến chủ máy qua kênh bảo mật được phép.
4. Tạo Phím tắt nhận **một** văn bản thông báo tiền vào. Nếu nguồn không cung cấp trực tiếp văn bản, dùng đầu vào chọn/dán thủ công. Không chuyển tiếp OTP, hộp tin hay ảnh. Tạo mã riêng cho từng tin bằng UUID hoặc định dạng ngày hiện tại theo mẫu `yyyyMMddHHmmssSSS`. Giữ nguyên mã và văn bản khi gửi lại. Trong **Lấy nội dung của URL**: chép địa chỉ HTTPS trong giao diện, chọn phương thức POST, tiêu đề `X-PP-Device-Key` chứa khóa của máy, nội dung JSON gồm đúng hai trường văn bản `event_id` và `message`. Không gửi khóa trong URL, JSON hoặc ảnh QR. Không chia sẻ Phím tắt đã dán khóa.
5. Bấm **Làm mới**. Kiểm tra thời gian nhận (giờ Việt Nam), bốn số cuối của tài khoản, số tiền báo và đuôi tham chiếu. Danh sách chỉ hiện 25 tin mới nhất, không hiện dòng gửi trùng. Mất máy, đổi máy, đổi chủ, đổi tài khoản hay nghi khóa bị lộ: bấm **Thu hồi** máy đó và cấu hình khóa mới cho máy thay thế. Nếu từng cài khóa nạp chung, thu hồi hoặc xoay khóa cũ có phối hợp với tất cả nguồn đang dùng; khóa mới không tự vô hiệu hóa cấu hình cũ.

## Kiểm tra API an toàn

| API | Quyền và dữ liệu |
|---|---|
| `GET /api/admin/iphone-devices` | Quản trị viên. Trả `devices`, `observations`; không có khóa, hash, STK đầy đủ hoặc nội dung tin. |
| `POST /api/admin/iphone-devices` | Quản trị viên, cùng nguồn. JSON `name` (1–64 ký tự), `bank_account_id` (số nguyên). Trả 201 và `{id, key}` đúng một lần. |
| `POST /api/admin/iphone-devices/{id}/revoke` | Quản trị viên, cùng nguồn; gửi `{}`. Không xóa lịch sử. |
| `POST /api/ingest/iphone` | Chỉ khóa thiết bị qua header; JSON tối đa 24 KiB. Không dùng cookie/khóa chung thay thế. Chỉ nhận một tin ghi có, ngân hàng và STK đầy đủ 6–19 chữ số chính xác. |

`event_id` dài 8–100 ký tự ASCII thuộc A-Z, a-z, 0-9, dấu chấm, gạch nối, gạch dưới, hai chấm. `message` là chuỗi tối đa 4.096 ký tự. Mẫu hoàn toàn giả, dành cho tài khoản thử ACB 10203040:

```json
{
  "event_id": "demo-phone-a-0001",
  "message": "ACB trân trọng thông báo tài khoản 10203040 của Quý khách đã thay đổi số dư: Số dư mới là: 15,250,000.00 VND. Giao dịch mới nhất:Ghi có +250,000.00 VND. Nội dung giao dịch: PHIEU PP0000000042123456 GD 6259TESTREF00001 261126-14:20:10."
}
```

- Kết quả 202 `review`: đã nhận để xem xét, **không phải đã thanh toán**. 202 `duplicate`: không thêm dòng hiển thị. Gửi lại cùng mã sự kiện nhưng đổi nội dung hoặc cùng tham chiếu nhưng đổi số tiền: 409, đối chiếu thủ công.
- 400: sai cấu trúc. 401: sai khóa, đã thu hồi hoặc liên kết tài khoản không còn hợp lệ. 413: quá lớn. 415: không phải JSON. 422: sai tài khoản, thiếu thông tin, nhiều tin hoặc không phải khoản ghi có. 429: giảm tốc và gửi lại đúng mã cũ. Tối đa 120 lần/phút trên mỗi khóa hợp lệ; sai khóa có giới hạn IP riêng.
- Mỗi máy có vùng mã sự kiện riêng. Khi gửi lại, giữ nguyên mã sự kiện và thông báo. Nếu có mã tham chiếu ngân hàng hợp lệ, hệ thống so sánh theo ngân hàng và tài khoản giữa các máy.
- Riêng tin ACB dạng TK (VND) không có tham chiếu, hộp thư nhận diện bản lặp khi khớp tài khoản, chiều tiền vào, số tiền, thời điểm, số dư sau giao dịch và nội dung GD. Nếu thiếu các dữ kiện này, hai mã sự kiện khác nhau vẫn tạo hai dòng. Hai tin có toàn bộ dữ kiện giống hệt nhau có thể chỉ hiện một dòng. Hãy kiểm tra sao kê khi cần phân biệt. Quy tắc này chỉ áp dụng cho hộp thư iPhone, không tạo mã tham chiếu ngân hàng hoặc xác nhận đơn.

## Kiểm tra và quay lui

TypeScript: `pnpm exec vitest run test/iphone-devices.test.ts test/ppwc-dispatch.test.ts`, `pnpm run build`. Rust: `cargo test --locked -p pay-core --test iphone_devices`, kiểm tra Worker WASM và build giao diện theo dự án. Không áp migration của runtime khác. Không có khóa thật trong mẫu. Chưa kiểm tra trên thiết bị iOS thật; kiểm tra truyền văn bản, giao diện và quyền Phím tắt trên máy đích trước khi cho phép dùng.

Trước khi quay lui, dừng Phím tắt và thu hồi khóa, lưu sổ rà soát trong môi trường được bảo vệ. Dữ liệu khóa máy và hộp tin tách khỏi sổ tiền; không giả định bản sao lưu sổ thông thường có thể khôi phục đăng ký máy. Giữ schema bổ sung, không xóa hàng hoặc tự chuyển tin sang giao dịch. Sau khi khôi phục một bản sao cơ sở dữ liệu cũ, chặn đường nhận iPhone cho đến khi đã kiểm tra và thu hồi lại các khóa không còn hợp lệ.
