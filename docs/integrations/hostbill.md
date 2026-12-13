# HostBill: đối chiếu hóa đơn chuyển khoản VND

**Bản thử cho người vận hành.** Công cụ lấy chi tiết một hóa đơn bằng getInvoiceDetails và đối chiếu với khoản thu trên Pay Personal. Đây không phải module checkout HostBill. Công cụ không cộng giao dịch vào hóa đơn, không thu tiền thẻ, không cấp dịch vụ và không gửi thông báo cho khách.

## 1. Kiểm tra cục bộ, không cần tài khoản

Mở PowerShell ở thư mục gốc dự án với Node.js 22 LTS trở lên. Lệnh trợ giúp không gọi mạng. Lệnh kiểm thử cần các gói phát triển của dự án đã được cài; nó dùng Worker với cơ sở dữ liệu trong bộ nhớ và giả lập phản hồi của HostBill.

```powershell
node plugins/pay-personal-hostbill/cli.mjs --help
node node_modules/vitest/vitest.mjs run test/hostbill-connector.test.ts --no-cache --pool=threads --maxWorkers=1
```

**Kết quả cần thấy:** Vitest báo các ca kiểm thử đều đạt. Hóa đơn mẫu 58 với tổng 150.000 VND tạo đúng một link. Khoản nhận 75.000 VND dẫn đến `review_required`. Hóa đơn có tín dụng, sai tỷ giá hoặc sai mã module phải bị từ chối. Đây là dữ liệu mẫu, chưa xác nhận kết nối với tài khoản thực.

## 2. Chuẩn bị HostBill

1. Xác nhận HostBill được cài ở thư mục gốc một tên miền HTTPS riêng khác Pay Personal, không dùng MultiBrand, cổng tùy chỉnh hoặc thư mục con. Mỗi tên miền đại diện một hệ thống. Kiểm tra ngày hóa đơn theo lịch Việt Nam, vì công cụ hiểu ngày phát hành từ 00:00 giờ Việt Nam.
2. Vào **Settings → Currencies** và kiểm tra đồng tiền chính thực sự là VND. HostBill trả số tiền theo đồng tiền chính. Không thể suy ra điều đó chỉ từ `currency_id=0`. Nếu hệ thống dùng USD làm mặc định, không dùng kết nối này dù hóa đơn đang xem hiển thị VND.
3. Vào **Settings → System Settings → Security settings → API Access**. Đặt tên riêng cho khóa, giới hạn IP máy vận hành và chọn **Add API access**. Chỉ cho phép hàm đọc `getInvoiceDetails`. Không cấp hàm thu tiền, thêm giao dịch hay thay đổi dịch vụ.
4. Mở hóa đơn thử, ghi ID nội bộ, tổng tiền VND cần thu, ID module thanh toán và đúng tên cổng. Ví dụ ID hóa đơn `58`, tổng `150000`, module `22`, tên `Bank Transfer`. Mã hiển thị hóa đơn có thể khác ID nội bộ.

### Điều kiện để cấp link

- `status=Unpaid`, `paid_id` rỗng, `datepaid` là chuỗi `0000-00-00 00:00:00`, chưa có giao dịch và khoản tín dụng bằng 0. Từ chối dữ liệu thiếu hoặc khác kiểu mà công cụ hỗ trợ.
- `currency_id` là chuỗi `0`, tỷ giá bằng 1, đồng tiền nếu được trả về phải là VND. Tổng tiền phải nguyên và bằng số bạn nhập ở lệnh, không trừ thêm thuế, chiết khấu hoặc tín dụng.
- `payment_module` phải trùng ID số đã cấu hình và `gateway` trùng chính xác tên chuyển khoản. Tên được chấp nhận: `Bank Transfer`, `Bank Wire`, `Wire Transfer`, `VietQR`, `Chuyển khoản` hoặc `Chuyển khoản ngân hàng`.
- Số tiền từ 1 VND đến 10 tỷ VND, không có phần lẻ.

## 3. Chuẩn bị Pay Personal thử nghiệm

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, chọn tài khoản nhận tiền đã lưu hoặc **Thêm tài khoản ngân hàng**. Dùng đúng mã ngân hàng và số tài khoản bằng chữ số, giữ cả số 0 đầu. Tách môi trường thử khỏi dữ liệu và nơi nhận thông báo thật.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu danh sách đang trống, chọn **Tạo API Key đầu tiên**. Đặt tên riêng cho HostBill.
3. Bỏ các quyền mặc định `events:stream` và `transactions:read`. Giữ `links:read` để kiểm tra. Chỉ thêm `links:write` khi cần tạo link; quyền này cũng cho phép hủy link.
4. Trong **Ngân hàng được phép**, chỉ chọn ngân hàng nhận. Điền `PAYB1` vào **Tiền tố mã đơn**. Đừng để trống vì ô trống cho phép mọi tiền tố. Chọn **Tạo API Key**, lưu khóa hiển thị một lần vào `PP_API_KEY`.

## 4. Tạo tệp cấu hình riêng

Ví dụ dưới đây dùng `C:\private\hostbill-test.env` bên ngoài kho mã. Thay địa chỉ, tài khoản và ID mẫu, điền các ô trống bằng thông tin của môi trường thử. `PP_ORIGIN` là địa chỉ gốc HTTPS của Pay Personal, không kèm đường dẫn. Chỉ tài khoản vận hành được đọc tệp. Không gửi khóa qua chat hoặc lưu vào Git.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
HOSTBILL_ORIGIN=https://billing.example.com
HOSTBILL_API_ID=
HOSTBILL_API_KEY=
HOSTBILL_DEFAULT_CURRENCY=VND
HOSTBILL_BANK_MODULE_ID=22
HOSTBILL_BANK_GATEWAY="Bank Transfer"
```

Dùng cửa sổ PowerShell không chứa cấu hình của cửa hàng khác. Biến đã có trong môi trường được Node.js ưu tiên hơn giá trị trong tệp.

## 5. Tạo và kiểm tra link

**Các lệnh sau gọi hệ thống đã cấu hình.** Chỉ chạy với môi trường thử đã được phép. Sau tên lệnh là ID hóa đơn và số VND dự kiến, ghi liền, không có dấu phân cách hoặc ký hiệu tiền tệ. Dùng lại cùng hai giá trị khi kiểm tra. Chạy từng lệnh riêng và đọc kết quả trước khi tiếp tục.

```powershell
node --env-file="C:\private\hostbill-test.env" plugins/pay-personal-hostbill/cli.mjs check 58 150000
```

Lệnh `check` chỉ đọc. `no_link` nghĩa là chưa tìm thấy link trong phạm vi khóa. Đối chiếu đúng hóa đơn, số tiền và tài khoản trước khi tạo.

```powershell
node --env-file="C:\private\hostbill-test.env" plugins/pay-personal-hostbill/cli.mjs link 58 150000
```

Lệnh `link` có thể tạo một link thật trên Pay Personal, hạn 60 phút. Cùng nền tảng, cửa hàng và ID dùng lại cùng mã; đổi giá không cấp mã mới. Khi thấy `awaiting_payment`, kiểm tra `checkout_url`, QR, số tiền, người nhận, mã chuyển khoản và thời hạn. Trong bước thử không gửi cho khách và không chuyển tiền.

```powershell
node --env-file="C:\private\hostbill-test.env" plugins/pay-personal-hostbill/cli.mjs check 58 150000
```

Bộ kết nối HostBill không có lệnh theo dõi liên tục. Chạy lại `check` sau khi được báo có tiền.

## 6. Đọc kết quả và xử lý lỗi

- `ready_for_manual_confirmation`: Pay Personal đã ghi nhận đủ tiền đúng mã, tài khoản, thời hạn và có ID giao dịch. Đây **không phải** xác nhận tự động trên HostBill. Đối chiếu chứng từ ngân hàng với **Lịch sử giao dịch**, kiểm tra từng khoản nếu có nhiều lần chuyển, rồi tải lại hóa đơn để chắc chắn chưa ai thu. Chỉ khi mọi thông tin khớp mới ghi nhận đã nhận chuyển khoản thủ công.
- `review_required`: tạm dừng, không gửi QR mới. Kiểm tra thiếu, thừa, quá hạn, link đã hủy hoặc thiếu bằng chứng giao dịch. `matched_tx_id` chỉ chỉ ra giao dịch khớp cuối, không đại diện mọi khoản.
- Mất kết nối sau khi tạo: chạy `check` trước. Nếu hóa đơn đã đổi, xem **Link thu tiền** để xử lý link cũ. Công cụ không tự hủy link. Mã thoát 0 không có nghĩa khách đã trả tiền; mã 2 là chưa có link hoặc cần xem lại, mã 1 là lỗi.
- **Không đọc được hóa đơn:** kiểm tra IP được cho phép, API ID, API Key và đường dẫn `/admin/api.php`. HostBill dùng POST cho cả yêu cầu đọc; công cụ chỉ gửi `call=getInvoiceDetails` và không đưa khóa lên URL.
- **Sai số tiền hoặc tỷ giá:** so lại giá trị `total`, đồng tiền mặc định và số còn nợ. Nếu có tín dụng hoặc thanh toán một phần, xử lý ngoài công cụ.
- **Sai module:** đối chiếu cả ID và tên. Không đổi tên cấu hình để nhận hóa đơn của cổng thẻ. Không dùng nút thu thẻ thay cho ghi nhận chuyển khoản.

## 7. Dừng kết nối và đổi khóa

Dừng chạy lệnh. Trong **Link thu tiền**, kiểm tra mã đơn và dùng **Huỷ link** nếu link đang chờ hoặc mới nhận một phần và không còn sử dụng. Hủy link không hoàn tiền. Trong **API Mở & Realtime**, tắt hoặc thu hồi khóa riêng. Nếu chỉ thay khóa, thử khóa mới bằng `check` trước khi thu hồi khóa cũ. Khi đổi khóa, tạo quyền API mới giới hạn cùng IP và hàm đọc, thử bằng check rồi thu hồi khóa cũ. Khi dừng hẳn, xóa quyền API riêng của bộ kết nối tại API Access. Xóa tệp cấu hình thử khi không còn cần.

## Tài liệu chính thức

- [HostBill: thiết lập API, giới hạn IP và đồng tiền chính](https://api2.hostbillapp.com/remote.html)
- [HostBill: dữ liệu getInvoiceDetails](https://api2.hostbillapp.com/invoices/getInvoiceDetails.html)
