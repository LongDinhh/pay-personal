# Callio: tạo VietQR cho đơn được chỉ định rõ

**Bản thử cho người vận hành.** Công cụ chỉ đọc một đơn hàng từ Callio, tạo link trên Pay Personal và trả kết quả để nhân viên đối chiếu. Nó không cài ứng dụng trong Callio, không tạo phiếu thu hay tự đổi trạng thái đơn. Không nhập khóa Pay Personal vào ô cấu hình SePay của Callio.

## 1. Kiểm tra cục bộ, không cần tài khoản

Mở PowerShell ở thư mục gốc dự án với Node.js 22 LTS trở lên. Lệnh trợ giúp không gọi mạng. Lệnh kiểm thử cần các gói phát triển của dự án đã được cài; nó dùng Worker với cơ sở dữ liệu trong bộ nhớ và giả lập phản hồi của Callio.

```powershell
node plugins/pay-personal-commerce/cli.mjs --help
node node_modules/vitest/vitest.mjs run test/commerce-connector.test.ts --no-cache --pool=threads --maxWorkers=1
```

**Kết quả cần thấy:** Vitest báo các ca kiểm thử đều đạt. Một đơn mẫu 100.000 VND đúng điều kiện có thể nhận link. Thiếu trường xác nhận, đặt cọc dù chỉ 1 VND, đổi client hoặc đã hủy thì phải dừng trước khi tạo link. Đây là dữ liệu mẫu, chưa xác nhận kết nối với tài khoản thực.

## 2. Chuẩn bị Callio

1. Bắt đầu ở môi trường thử. Tại **Cài đặt → Token → Tạo token**, dùng tài khoản có phạm vi hẹp nhất đủ đọc đơn. Lấy đúng ID của doanh nghiệp trong trường `client`. Đây không phải ID khách hàng, nhân viên hay đơn.
2. Vì dữ liệu đơn Callio không bảo đảm có trường tiền tệ và cổng chuyển khoản, shop phải dành một trường tùy chỉnh **do nhân viên kiểm soát** để xác nhận thu bằng VND qua Pay Personal. Ví dụ dùng khóa kỹ thuật `phuong_thuc_thu`. Không dùng trường có thể được điền từ biểu mẫu công khai.
3. Trong môi trường thử, vào **Bán hàng → Đơn hàng → Thêm mới**. Dùng dữ liệu giả, không chọn giao hàng thu hộ. Trên đúng đơn cần thử, đặt giá trị duy nhất của trường đó là `PAY_PERSONAL_VND_TRANSFER`. Đây là quy ước của bộ kết nối, không phải chế độ mặc định của Callio.
4. Nhờ quản trị viên kiểm tra trường `customFields` trong phản hồi API. Tên hiển thị có thể khác `key`. Nếu không xác minh được quyền sửa, khóa kỹ thuật và giá trị trả về, không dùng kết nối cho cửa hàng này.

Ví dụ cấu trúc dữ liệu cần thấy trên đơn, không phải lệnh gửi vào Callio:

```json
{
  "customFields": [
    { "key": "phuong_thuc_thu", "val": ["PAY_PERSONAL_VND_TRANSFER"] }
  ]
}
```

### Điều kiện để cấp link

- Dùng `_id` và `client` dạng 24 ký tự hex viết thường. Công cụ đọc `GET /product-order/{_id}` với header `token` trên `clientapidev.phonenet.io` cho sandbox hoặc `clientapi.phonenet.io` cho production.
- Đơn phải ở `new` hoặc `confirmed`, `isPayment=false`; `depositAmount`, `transferAmount`, `cancelTime`, `finishTime` đều bằng số 0. Thời điểm tạo `createTime` tính bằng mili giây.
- Tổng `totalAmount` phải tương ứng toàn bộ tiền cần thu. Chỉ chấp nhận đúng một trường mang khóa cấu hình, với duy nhất giá trị nêu trên. Dừng nếu có tiền tệ khác VND, có `paymentMethod` khác null hoặc có cờ thử `test=true`.
- Số tiền từ 1 VND đến 10 tỷ VND, không có phần lẻ.

## 3. Chuẩn bị Pay Personal thử nghiệm

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, chọn tài khoản nhận tiền đã lưu hoặc **Thêm tài khoản ngân hàng**. Dùng đúng mã ngân hàng và số tài khoản bằng chữ số, giữ cả số 0 đầu. Tách môi trường thử khỏi dữ liệu và nơi nhận thông báo thật.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu danh sách đang trống, chọn **Tạo API Key đầu tiên**. Đặt tên riêng cho Callio.
3. Bỏ các quyền mặc định `events:stream` và `transactions:read`. Giữ `links:read` để kiểm tra. Chỉ thêm `links:write` khi cần tạo link; quyền này cũng cho phép hủy link.
4. Trong **Ngân hàng được phép**, chỉ chọn ngân hàng nhận. Điền `PAYC1` vào **Tiền tố mã đơn**. Đừng để trống vì ô trống cho phép mọi tiền tố. Chọn **Tạo API Key**, lưu khóa hiển thị một lần vào `PP_API_KEY`.

## 4. Tạo tệp cấu hình riêng

Ví dụ dưới đây dùng `C:\private\callio-test.env` bên ngoài kho mã. Thay địa chỉ, tài khoản và ID mẫu, điền các ô trống bằng thông tin của môi trường thử. `PP_ORIGIN` là địa chỉ gốc HTTPS của Pay Personal, không kèm đường dẫn. Chỉ tài khoản vận hành được đọc tệp. Không gửi khóa qua chat hoặc lưu vào Git.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
SHOP_PLATFORM=callio
CALLIO_ENV=sandbox
CALLIO_CLIENT_ID=111111111111111111111111
CALLIO_TOKEN=
CALLIO_TRANSFER_FIELD=phuong_thuc_thu
```

Dùng cửa sổ PowerShell không chứa cấu hình của cửa hàng khác. Biến đã có trong môi trường được Node.js ưu tiên hơn giá trị trong tệp.

## 5. Tạo và kiểm tra link

**Các lệnh sau gọi hệ thống đã cấu hình.** Chỉ chạy với môi trường thử đã được phép. Thay `abcdef0123456789abcdef01` bằng ID nội bộ của đơn hàng thử. Chạy từng lệnh riêng và đọc kết quả trước khi tiếp tục.

```powershell
node --env-file="C:\private\callio-test.env" plugins/pay-personal-commerce/cli.mjs check abcdef0123456789abcdef01
```

Lệnh `check` chỉ đọc. `no_link` nghĩa là chưa tìm thấy link trong phạm vi khóa. Đối chiếu đúng đơn hàng, số tiền và tài khoản trước khi tạo.

```powershell
node --env-file="C:\private\callio-test.env" plugins/pay-personal-commerce/cli.mjs link abcdef0123456789abcdef01
```

Lệnh `link` có thể tạo một link thật trên Pay Personal, hạn 60 phút. Cùng nền tảng, cửa hàng và ID dùng lại cùng mã; đổi giá không cấp mã mới. Khi thấy `awaiting_payment`, kiểm tra `checkout_url`, QR, số tiền, người nhận, mã chuyển khoản và thời hạn. Trong bước thử không gửi cho khách và không chuyển tiền.

```powershell
node --env-file="C:\private\callio-test.env" plugins/pay-personal-commerce/cli.mjs watch abcdef0123456789abcdef01
```

Lệnh `watch` chỉ đọc. Sau lần kiểm tra đầu, công cụ chờ 15 giây giữa các lượt, tối đa 60 lượt tiếp theo khi còn chờ. Nhấn Ctrl+C để dừng và dùng `check` để xem lại sau.

## 6. Đọc kết quả và xử lý lỗi

- `ready_for_manual_confirmation`: Pay Personal đã ghi nhận đủ tiền đúng mã, tài khoản, thời hạn và có ID giao dịch. Đây **không phải** xác nhận tự động trên Callio. Đối chiếu chứng từ ngân hàng với **Lịch sử giao dịch**, kiểm tra từng khoản nếu có nhiều lần chuyển, rồi tải lại đơn hàng để chắc chắn chưa ai thu. Chỉ khi mọi thông tin khớp mới ghi nhận đã nhận chuyển khoản thủ công.
- `review_required`: tạm dừng, không gửi QR mới. Kiểm tra thiếu, thừa, quá hạn, link đã hủy hoặc thiếu bằng chứng giao dịch. `matched_tx_id` chỉ chỉ ra giao dịch khớp cuối, không đại diện mọi khoản.
- Mất kết nối sau khi tạo: chạy `check` trước. Nếu đơn hàng đã đổi, xem **Link thu tiền** để xử lý link cũ. Công cụ không tự hủy link. Mã thoát 0 không có nghĩa khách đã trả tiền; mã 2 là chưa có link hoặc cần xem lại, mã 1 là lỗi.
- **Sai đơn hoặc không thuộc client:** kiểm tra lại môi trường và `_id`. Mã đơn in trên hóa đơn không thay thế được ObjectId. Mỗi môi trường tạo mã Pay Personal khác nhau, không mang link thử sang shop thật.
- **Thiếu xác nhận chuyển khoản VND:** kiểm tra mảng `val`, chữ hoa và dấu gạch dưới. Không thêm nhãn vào đơn đã thu hoặc chưa thống nhất cách trả tiền chỉ để vượt lỗi.
- **Đã thu cọc:** không dùng lệnh tạo một link mới cho phần còn lại. Kiểm tra phiếu thu và sổ giao dịch trước.

## 7. Dừng kết nối và đổi khóa

Dừng lệnh đang theo dõi bằng Ctrl+C. Trong **Link thu tiền**, kiểm tra mã đơn và dùng **Huỷ link** nếu link đang chờ hoặc mới nhận một phần và không còn sử dụng. Hủy link không hoàn tiền. Trong **API Mở & Realtime**, tắt hoặc thu hồi khóa riêng. Nếu chỉ thay khóa, thử khóa mới bằng `check` trước khi thu hồi khóa cũ. Thu hồi token trong Cài đặt → Token. Trước khi bỏ trường tùy chỉnh, xử lý hết các đơn đang chờ. Khi đổi môi trường phải dùng token, dữ liệu và Pay Personal tương ứng, không chỉ đổi CALLIO_ENV. Xóa tệp cấu hình thử khi không còn cần.

## Tài liệu chính thức

- [Callio: thông tin API và token](https://docs.callio.vn/)
- [Đặc tả OpenAPI: tìm ProductOrder và đường dẫn chi tiết đơn](https://docs.callio.vn/phonenet.yaml?ver=1.0.1)
- [Cài đặt và quản lý đơn hàng Callio](https://callio.vn/huong-dan-chi-tiet-cai-dat-va-quan-ly-don-hang-callio/)
