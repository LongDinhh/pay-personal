# HostBill → Pay Personal: tạo VietQR và đối chiếu thủ công

CLI Node.js 22+ cho người vận hành, dùng chung [mã tạo và đọc link](../pay-personal-commerce/connector.mjs) với các kết nối thương mại. Không phải module checkout cài trong HostBill. **Không ghi vào HostBill**, không thu tiền thẻ, không cấp dịch vụ, không gửi thông báo cho khách.

## Giới hạn

Chỉ dùng cho **một** bản HostBill tại tên miền HTTPS riêng, cài ở thư mục gốc, không MultiBrand. Ngày hóa đơn theo giờ Việt Nam. Người vận hành phải kiểm tra trong **Settings → Currencies** rằng tiền tệ mặc định là VND: [HostBill trả giá theo tiền tệ mặc định](https://api2.hostbillapp.com/remote.html), không thể suy ra VND từ số ID. Không dùng với cài đặt khác.

Trước mỗi lần chạy, kiểm tra độc lập ID nội bộ, số tiền còn nợ bằng toàn bộ hóa đơn và phương thức chuyển khoản ngân hàng thủ công. Chỉ nhận [getInvoiceDetails](https://api2.hostbillapp.com/invoices/getInvoiceDetails.html) đúng mẫu chuỗi của API: trạng thái Unpaid, chưa ghi nhận thanh toán, không áp dụng tín dụng, lịch sử giao dịch rỗng, tiền tệ chính (ID `0`), tỷ giá 1. Nếu phiên bản HostBill trả dữ liệu khác, dừng và kiểm tra thủ công.

## Thiết lập

- Tạo khóa [HostBill Admin API](https://api2.hostbillapp.com/remote.html) chỉ cho phép hàm `getInvoiceDetails`, giới hạn theo IP máy vận hành. Không cấp quyền thêm giao dịch hoặc thu tiền.
- Tạo khóa Open API Pay Personal chỉ cho ngân hàng cần dùng, tiền tố `PAYB1`, quyền `links:read` khi kiểm tra, thêm `links:write` nếu muốn tạo link. Tài khoản nhận tiền phải có sẵn.
- Dùng biến môi trường riêng cho từng hệ thống. Nếu dùng tệp môi trường, đặt **ngoài repo**, giới hạn quyền đọc và tránh trộn với biến đã có trong shell. Không dán khóa vào lệnh, tin nhắn hay lịch sử log.

```dotenv
HOSTBILL_ORIGIN=https://billing.example.com
HOSTBILL_API_ID=
HOSTBILL_API_KEY=
HOSTBILL_DEFAULT_CURRENCY=VND
HOSTBILL_BANK_MODULE_ID=22
HOSTBILL_BANK_GATEWAY="Bank Transfer"
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
```

Thay ID và tên module bằng đúng giá trị trả về cho cổng ngân hàng đã kiểm tra. Giữ nguyên tên miền chuẩn; đổi tên miền sẽ đổi mã đơn. Chỉ dùng khóa thử và môi trường thử tách biệt trước khi làm thật.

## Dùng từ thư mục gốc dự án

Ví dụ dưới dùng hóa đơn 58 và số tiền dự kiến 150.000 VND (không có dấu phân cách):

```sh
node plugins/pay-personal-hostbill/cli.mjs --help
node --env-file=/private/hostbill.env plugins/pay-personal-hostbill/cli.mjs check 58 150000
node --env-file=/private/hostbill.env plugins/pay-personal-hostbill/cli.mjs link 58 150000
```

- `check` chỉ đọc. `link` có thể tạo link **thật ở Pay Personal**, không tạo lại nếu mã đã tồn tại. Mã gắn với nền tảng, tên miền và ID hóa đơn, không phụ thuộc giá.
- `no_link`: chưa có link. `awaiting_payment`: đã đối chiếu lại hóa đơn, kiểm tra lần cuối trước khi chia sẻ URL. Khi khách trả, chạy lại `check`.
- `ready_for_manual_confirmation`: Pay Personal báo link đã nhận đủ, có ID giao dịch khớp; HostBill vẫn chưa trả. Kiểm tra chứng từ ngân hàng, ID giao dịch và số tiền **thủ công** trước khi xác nhận. Trạng thái của link không chứng minh độc lập nguồn tiền.
- `review_required` hoặc lỗi: không cấp link mới hay xác nhận tự động. Nếu hóa đơn thay đổi hoặc mất kết nối sau khi tạo link, kiểm tra/hủy link cũ trong Pay Personal. CLI không khóa hóa đơn trên hai hệ thống.
- Phiếu có tín dụng, số dư lẻ, trả nhiều lần, sai module, dữ liệu thiếu hoặc tỷ giá khác 1 cần người vận hành kiểm tra. [addInvoicePayment](https://api2.hostbillapp.com/invoices/addInvoicePayment.html) không cam kết tính duy nhất khi gửi lại, nên công cụ không gọi API đó.

Kiểm thử: `pnpm exec vitest run test/hostbill-connector.test.ts`. Dùng Worker cục bộ với D1 thử và HostBill mô phỏng, không kết nối cửa hàng thật.
