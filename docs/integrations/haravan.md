# Haravan: tạo VietQR cho đơn chuyển khoản

**Bản thử cho người vận hành.** Công cụ đọc cửa hàng, đơn hàng và lịch sử giao dịch từ Haravan. Bạn tạo link VietQR trên Pay Personal, rồi tự xác nhận đã thu tiền trong Haravan sau khi kiểm tra ngân hàng. Đây không phải tiện ích cài vào trang thanh toán; không có lệnh thu tiền hay cập nhật đơn Haravan.

## 1. Kiểm tra cục bộ, không cần tài khoản

Mở PowerShell ở thư mục gốc dự án với Node.js 22 LTS trở lên. Lệnh trợ giúp không gọi mạng. Lệnh kiểm thử cần các gói phát triển của dự án đã được cài; nó dùng Worker với cơ sở dữ liệu trong bộ nhớ và giả lập phản hồi của Haravan.

```powershell
node plugins/pay-personal-commerce/cli.mjs --help
node node_modules/vitest/vitest.mjs run test/commerce-connector.test.ts --no-cache --pool=threads --maxWorkers=1
```

**Kết quả cần thấy:** Vitest báo các ca kiểm thử đều đạt. Đơn 100.000 VND tạo đúng một link. Chạy lại với cùng ID phải cho cùng mã đơn. Trường hợp tổng tiền đổi trong lúc tạo phải dừng trước khi hiển thị URL. Đây là dữ liệu mẫu, chưa xác nhận kết nối với tài khoản thực.

## 2. Chuẩn bị Haravan

1. Tại **Cấu hình → Phương thức thanh toán → Phương thức thủ công → Thêm thanh toán thủ công**, chọn **Chuyển khoản qua ngân hàng**. Đặt tên dễ nhận ra, chẳng hạn “Chuyển khoản ngân hàng”. Hướng dẫn khách sử dụng đúng mã trên link do cửa hàng gửi. Chỉ kích hoạt trong cửa hàng thử ở bước này.
2. Đăng nhập bằng tài khoản chủ shop, vào **Ứng dụng → Ứng dụng riêng → Tạo ứng dụng riêng**. Đặt tên “Pay Personal đối chiếu”. Chỉ cấp quyền đọc cửa hàng `com.read_shop` và đọc đơn `com.read_orders`. Lưu token của ứng dụng vào nơi riêng. Không cần quyền ghi đơn hay đăng ký webhook.
3. Lấy ID số của đúng cửa hàng từ trường `shop.id` trong phản hồi Shop API do quản trị viên kiểm tra. Đây là `HARAVAN_SHOP_ID`, không phải tên miền, mã chi nhánh hay ID của đơn. Bộ kết nối gọi `GET /com/shop.json` trên `apis.haravan.com` để đối chiếu ID và VND.
4. Chọn đơn chưa thu, ghi lại ID nội bộ, số tiền và tên cổng chuyển khoản. Ví dụ dưới đây dùng ID `7001`, không phải tên hiển thị `#7001`.

### Điều kiện để cấp link

- Đơn phải tồn tại ở đúng shop, dùng VND, có thời điểm tạo hợp lệ, chưa hủy và chưa đóng. `financial_status` phải là `pending`. Không dùng với COD, thẻ hoặc đơn đã thanh toán một phần.
- `SHOP_TRANSFER_METHOD` phải đúng tên `gateway` Haravan trả về, kể cả dấu và khoảng trắng. Dùng tên thể hiện chuyển khoản, chẳng hạn “Chuyển khoản ngân hàng”, “VietQR” hoặc “Bank Transfer”.
- Lịch sử phải rỗng hoặc chỉ gồm bản ghi `Pending` đúng đơn, phương thức và toàn bộ số tiền, trạng thái `pending` hoặc `success`, không phải giao dịch thử, COD, ủy quyền hay thanh toán thẻ. Một bản ghi Pending thành công **không** chứng minh ngân hàng đã nhận tiền.
- Số tiền từ 1 VND đến 10 tỷ VND, không có phần lẻ.

## 3. Chuẩn bị Pay Personal thử nghiệm

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, chọn tài khoản nhận tiền đã lưu hoặc **Thêm tài khoản ngân hàng**. Dùng đúng mã ngân hàng và số tài khoản bằng chữ số, giữ cả số 0 đầu. Tách môi trường thử khỏi dữ liệu và nơi nhận thông báo thật.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu danh sách đang trống, chọn **Tạo API Key đầu tiên**. Đặt tên riêng cho Haravan.
3. Bỏ các quyền mặc định `events:stream` và `transactions:read`. Giữ `links:read` để kiểm tra. Chỉ thêm `links:write` khi cần tạo link; quyền này cũng cho phép hủy link.
4. Trong **Ngân hàng được phép**, chỉ chọn ngân hàng nhận. Điền `PAYH1` vào **Tiền tố mã đơn**. Đừng để trống vì ô trống cho phép mọi tiền tố. Chọn **Tạo API Key**, lưu khóa hiển thị một lần vào `PP_API_KEY`.

## 4. Tạo tệp cấu hình riêng

Ví dụ dưới đây dùng `C:\private\haravan-test.env` bên ngoài kho mã. Thay địa chỉ, tài khoản và ID mẫu, điền các ô trống bằng thông tin của môi trường thử. `PP_ORIGIN` là địa chỉ gốc HTTPS của Pay Personal, không kèm đường dẫn. Chỉ tài khoản vận hành được đọc tệp. Không gửi khóa qua chat hoặc lưu vào Git.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
SHOP_PLATFORM=haravan
HARAVAN_SHOP_ID=123
HARAVAN_TOKEN=
SHOP_TRANSFER_METHOD="Chuyển khoản ngân hàng"
```

Dùng cửa sổ PowerShell không chứa cấu hình của cửa hàng khác. Biến đã có trong môi trường được Node.js ưu tiên hơn giá trị trong tệp.

## 5. Tạo và kiểm tra link

**Các lệnh sau gọi hệ thống đã cấu hình.** Chỉ chạy với môi trường thử đã được phép. Thay `7001` bằng ID nội bộ của đơn hàng thử. Chạy từng lệnh riêng và đọc kết quả trước khi tiếp tục.

```powershell
node --env-file="C:\private\haravan-test.env" plugins/pay-personal-commerce/cli.mjs check 7001
```

Lệnh `check` chỉ đọc. `no_link` nghĩa là chưa tìm thấy link trong phạm vi khóa. Đối chiếu đúng đơn hàng, số tiền và tài khoản trước khi tạo.

```powershell
node --env-file="C:\private\haravan-test.env" plugins/pay-personal-commerce/cli.mjs link 7001
```

Lệnh `link` có thể tạo một link thật trên Pay Personal, hạn 60 phút. Cùng nền tảng, cửa hàng và ID dùng lại cùng mã; đổi giá không cấp mã mới. Khi thấy `awaiting_payment`, kiểm tra `checkout_url`, QR, số tiền, người nhận, mã chuyển khoản và thời hạn. Trong bước thử không gửi cho khách và không chuyển tiền.

```powershell
node --env-file="C:\private\haravan-test.env" plugins/pay-personal-commerce/cli.mjs watch 7001
```

Lệnh `watch` chỉ đọc. Sau lần kiểm tra đầu, công cụ chờ 15 giây giữa các lượt, tối đa 60 lượt tiếp theo khi còn chờ. Nhấn Ctrl+C để dừng và dùng `check` để xem lại sau.

## 6. Đọc kết quả và xử lý lỗi

- `ready_for_manual_confirmation`: Pay Personal đã ghi nhận đủ tiền đúng mã, tài khoản, thời hạn và có ID giao dịch. Đây **không phải** xác nhận tự động trên Haravan. Đối chiếu chứng từ ngân hàng với **Lịch sử giao dịch**, kiểm tra từng khoản nếu có nhiều lần chuyển, rồi tải lại đơn hàng để chắc chắn chưa ai thu. Chỉ khi mọi thông tin khớp mới ghi nhận đã nhận chuyển khoản thủ công.
- `review_required`: tạm dừng, không gửi QR mới. Kiểm tra thiếu, thừa, quá hạn, link đã hủy hoặc thiếu bằng chứng giao dịch. `matched_tx_id` chỉ chỉ ra giao dịch khớp cuối, không đại diện mọi khoản.
- Mất kết nối sau khi tạo: chạy `check` trước. Nếu đơn hàng đã đổi, xem **Link thu tiền** để xử lý link cũ. Công cụ không tự hủy link. Mã thoát 0 không có nghĩa khách đã trả tiền; mã 2 là chưa có link hoặc cần xem lại, mã 1 là lỗi.
- **Sai cửa hàng Haravan:** so sánh `HARAVAN_SHOP_ID`, chủ token và tiền tệ của shop. Không thay ngẫu nhiên ID để vượt lỗi.
- **Lịch sử giao dịch cần đối chiếu:** mở giao dịch của đơn trong Haravan. Nếu có khoản giữ tiền, đã thu, hoàn tiền hoặc nhiều phương thức, không dùng link. Không bấm Capture: thao tác đó có thể thu khoản được ủy quyền.
- **Tên phương thức không khớp:** đọc đúng tên shop trả về. Đổi tên cổng sau khi đặt hàng không nhất thiết thay tên đã lưu trên đơn cũ.

## 7. Dừng kết nối và đổi khóa

Dừng lệnh đang theo dõi bằng Ctrl+C. Trong **Link thu tiền**, kiểm tra mã đơn và dùng **Huỷ link** nếu link đang chờ hoặc mới nhận một phần và không còn sử dụng. Hủy link không hoàn tiền. Trong **API Mở & Realtime**, tắt hoặc thu hồi khóa riêng. Nếu chỉ thay khóa, thử khóa mới bằng `check` trước khi thu hồi khóa cũ. Thu hồi token ứng dụng riêng Haravan khi ngừng hẳn. Nếu chỉ đổi khóa, thử khóa mới với đúng cửa hàng trước khi thu hồi khóa cũ. Xóa tệp cấu hình thử khi không còn cần.

## Tài liệu chính thức

- [Haravan: tạo ứng dụng và lấy token](https://docs.haravan.com/docs/get-started/overview/)
- [Haravan: thêm phương thức chuyển khoản](https://help.haravan.com/docs/faqs/payments/lam-cach-nao-de-them-phuong-thuc-chuyen-khoan-tai-ngan-hang-vao-trang-thanh-toan/)
- [Shop API](https://docs.haravan.com/docs/omni-apis/shop/), [Order API](https://docs.haravan.com/docs/omni-apis/orders/) và [Transaction API](https://docs.haravan.com/docs/omni-apis/transactions/)
