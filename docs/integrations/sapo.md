# Sapo Web: tạo link chuyển khoản và đối chiếu đơn

**Bản thử cho người vận hành.** Công cụ này dành cho cửa hàng Sapo Web có ứng dụng riêng trên miền mysapo.net. Nó đọc đơn, phát hành link VietQR tại Pay Personal và báo khi đủ dữ liệu để người bán xác nhận thủ công. Không cài cổng vào checkout, không thu tiền hộ và không ghi vào Sapo.

## 1. Kiểm tra cục bộ, không cần tài khoản

Mở PowerShell ở thư mục gốc dự án với Node.js 22 LTS trở lên. Lệnh trợ giúp không gọi mạng. Lệnh kiểm thử cần các gói phát triển của dự án đã được cài; nó dùng Worker với cơ sở dữ liệu trong bộ nhớ và giả lập phản hồi của Sapo Web.

```powershell
node plugins/pay-personal-commerce/cli.mjs --help
node node_modules/vitest/vitest.mjs run test/commerce-connector.test.ts --no-cache --pool=threads --maxWorkers=1
```

**Kết quả cần thấy:** Vitest báo các ca kiểm thử đều đạt. Đơn mẫu 100.000 VND có thể trả về chuỗi `100000.00`. Khi nhận 50.000 hoặc 120.000 VND, kết quả phải là `review_required`, không có URL để thu lại. Đây là dữ liệu mẫu, chưa xác nhận kết nối với tài khoản thực.

## 2. Chuẩn bị Sapo Web

1. Kiểm tra miền quản trị của shop thử. Với `shop-mau.mysapo.net`, chỉ điền `shop-mau` vào `SAPO_SHOP`. Không nhập địa chỉ chứa tài khoản, tên miền tự mua hay đường dẫn `/admin`.
2. Trong quản trị Sapo Web chọn **Ứng dụng → Ứng dụng riêng → Tạo ứng dụng riêng**. Cấp quyền đọc đơn và giao dịch, không cấp quyền chỉnh sửa. Lưu hai giá trị **API Key** và **API Secret** của cùng ứng dụng.
3. Trong **Cấu hình → Thanh toán → Phương thức thanh toán thủ công**, kiểm tra phương thức chuyển khoản đang dùng. Nếu chưa có trên shop thử, chọn **Thêm phương thức**, đặt tên, kiểm tra tài khoản thụ hưởng rồi cho phép sử dụng. Không để khách nhận cả QR riêng của Sapo lẫn link Pay Personal cho cùng một đơn.
4. Chọn một đơn VND chưa thanh toán. Lấy `order.id` nội bộ, không dùng `order.name` như `#1001`. Ghi lại `total_price` đã tính phí và giảm giá, không dùng tạm tính sản phẩm.

### Điều kiện để cấp link

- `financial_status` phải là `pending`, `closed_on` và `cancelled_on` bằng null, `test` bằng false, có `created_on` hợp lệ. Các đơn đã thu một phần, đã hoàn tiền hoặc đã ủy quyền thanh toán không phù hợp.
- `SHOP_TRANSFER_METHOD` phải trùng chính xác `gateway`. Khi không có tên ở trường này, công cụ chỉ chấp nhận một tên duy nhất trong `payment_gateway_names`. Không được có tên khác với tên đã cấu hình. Không dùng COD.
- Lịch sử giao dịch phải rỗng hoặc chỉ còn bản ghi chờ đúng phương thức, tiền tệ, ID đơn và toàn bộ số tiền. Nếu có giao dịch thẻ, giữ tiền, đã thu hoặc hoàn, cần kiểm tra riêng.
- Số tiền từ 1 VND đến 10 tỷ VND, không có phần lẻ.

## 3. Chuẩn bị Pay Personal thử nghiệm

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, chọn tài khoản nhận tiền đã lưu hoặc **Thêm tài khoản ngân hàng**. Dùng đúng mã ngân hàng và số tài khoản bằng chữ số, giữ cả số 0 đầu. Tách môi trường thử khỏi dữ liệu và nơi nhận thông báo thật.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu danh sách đang trống, chọn **Tạo API Key đầu tiên**. Đặt tên riêng cho Sapo Web.
3. Bỏ các quyền mặc định `events:stream` và `transactions:read`. Giữ `links:read` để kiểm tra. Chỉ thêm `links:write` khi cần tạo link; quyền này cũng cho phép hủy link.
4. Trong **Ngân hàng được phép**, chỉ chọn ngân hàng nhận. Điền `PAYS1` vào **Tiền tố mã đơn**. Đừng để trống vì ô trống cho phép mọi tiền tố. Chọn **Tạo API Key**, lưu khóa hiển thị một lần vào `PP_API_KEY`.

## 4. Tạo tệp cấu hình riêng

Ví dụ dưới đây dùng `C:\private\sapo-test.env` bên ngoài kho mã. Thay địa chỉ, tài khoản và ID mẫu, điền các ô trống bằng thông tin của môi trường thử. `PP_ORIGIN` là địa chỉ gốc HTTPS của Pay Personal, không kèm đường dẫn. Chỉ tài khoản vận hành được đọc tệp. Không gửi khóa qua chat hoặc lưu vào Git.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
SHOP_PLATFORM=sapo
SAPO_SHOP=shop-mau
SAPO_API_KEY=
SAPO_API_SECRET=
SHOP_TRANSFER_METHOD="Chuyển khoản ngân hàng"
```

Dùng cửa sổ PowerShell không chứa cấu hình của cửa hàng khác. Biến đã có trong môi trường được Node.js ưu tiên hơn giá trị trong tệp.

## 5. Tạo và kiểm tra link

**Các lệnh sau gọi hệ thống đã cấu hình.** Chỉ chạy với môi trường thử đã được phép. Thay `7001` bằng ID nội bộ của đơn hàng thử. Chạy từng lệnh riêng và đọc kết quả trước khi tiếp tục.

```powershell
node --env-file="C:\private\sapo-test.env" plugins/pay-personal-commerce/cli.mjs check 7001
```

Lệnh `check` chỉ đọc. `no_link` nghĩa là chưa tìm thấy link trong phạm vi khóa. Đối chiếu đúng đơn hàng, số tiền và tài khoản trước khi tạo.

```powershell
node --env-file="C:\private\sapo-test.env" plugins/pay-personal-commerce/cli.mjs link 7001
```

Lệnh `link` có thể tạo một link thật trên Pay Personal, hạn 60 phút. Cùng nền tảng, cửa hàng và ID dùng lại cùng mã; đổi giá không cấp mã mới. Khi thấy `awaiting_payment`, kiểm tra `checkout_url`, QR, số tiền, người nhận, mã chuyển khoản và thời hạn. Trong bước thử không gửi cho khách và không chuyển tiền.

```powershell
node --env-file="C:\private\sapo-test.env" plugins/pay-personal-commerce/cli.mjs watch 7001
```

Lệnh `watch` chỉ đọc. Sau lần kiểm tra đầu, công cụ chờ 15 giây giữa các lượt, tối đa 60 lượt tiếp theo khi còn chờ. Nhấn Ctrl+C để dừng và dùng `check` để xem lại sau.

## 6. Đọc kết quả và xử lý lỗi

- `ready_for_manual_confirmation`: Pay Personal đã ghi nhận đủ tiền đúng mã, tài khoản, thời hạn và có ID giao dịch. Đây **không phải** xác nhận tự động trên Sapo Web. Đối chiếu chứng từ ngân hàng với **Lịch sử giao dịch**, kiểm tra từng khoản nếu có nhiều lần chuyển, rồi tải lại đơn hàng để chắc chắn chưa ai thu. Chỉ khi mọi thông tin khớp mới ghi nhận đã nhận chuyển khoản thủ công.
- `review_required`: tạm dừng, không gửi QR mới. Kiểm tra thiếu, thừa, quá hạn, link đã hủy hoặc thiếu bằng chứng giao dịch. `matched_tx_id` chỉ chỉ ra giao dịch khớp cuối, không đại diện mọi khoản.
- Mất kết nối sau khi tạo: chạy `check` trước. Nếu đơn hàng đã đổi, xem **Link thu tiền** để xử lý link cũ. Công cụ không tự hủy link. Mã thoát 0 không có nghĩa khách đã trả tiền; mã 2 là chưa có link hoặc cần xem lại, mã 1 là lỗi.
- **401/403:** kiểm tra tên miền shop và cặp API Key/API Secret. Công cụ tự tạo Basic Authentication cho yêu cầu đọc; không chèn hai giá trị đó vào URL.
- **Không tìm thấy đơn:** kiểm tra miền của shop và ID số nội bộ. Không thay bằng mã vận đơn hoặc số thứ tự hiển thị.
- **Không khớp phương thức:** lấy tên mà API trả về trên chính đơn đó. Nếu cấu hình đã sinh một QR khác hoặc khách đã trả bằng kênh khác, dừng trước khi cấp link.

## 7. Dừng kết nối và đổi khóa

Dừng lệnh đang theo dõi bằng Ctrl+C. Trong **Link thu tiền**, kiểm tra mã đơn và dùng **Huỷ link** nếu link đang chờ hoặc mới nhận một phần và không còn sử dụng. Hủy link không hoàn tiền. Trong **API Mở & Realtime**, tắt hoặc thu hồi khóa riêng. Nếu chỉ thay khóa, thử khóa mới bằng `check` trước khi thu hồi khóa cũ. Khi đổi khóa, cấp cặp khóa mới và kiểm tra với đúng shop. Sửa quyền ứng dụng riêng không tự thay API Key/API Secret; khi ngừng dùng, vô hiệu hóa hoặc thu hồi ứng dụng riêng theo quyền quản trị. Xóa tệp cấu hình thử khi không còn cần.

## Tài liệu chính thức

- [Sapo Web: ứng dụng riêng và xác thực](https://support.sapo.vn/ung-dung-rieng-private-apps/)
- [Sapo: cấu hình thanh toán thủ công](https://support.sapo.vn/cau-hinh-thanh-toan/)
- [Đọc một đơn](https://support.sapo.vn/phuong-thuc-get-cua-order-phan-2), [thuộc tính đơn](https://support.sapo.vn/cac-thuoc-tinh-cua-order-api) và [giao dịch](https://support.sapo.vn/transaction)
