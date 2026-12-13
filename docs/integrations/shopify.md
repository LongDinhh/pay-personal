# Shopify: đối chiếu đơn chuyển khoản thủ công

**Bản thử cho người vận hành.** Pay Personal tạo link VietQR ngoài trang checkout và đọc lại trạng thái đơn qua Shopify Admin GraphQL. Bạn tự đưa link cho khách và xác nhận khi ngân hàng đã ghi có. Đây không phải ứng dụng Shopify Payments, tiện ích checkout hay tác vụ tự động đánh dấu đã thanh toán.

## 1. Kiểm tra cục bộ, không cần tài khoản

Mở PowerShell ở thư mục gốc dự án với Node.js 22 LTS trở lên. Lệnh trợ giúp không gọi mạng. Lệnh kiểm thử cần các gói phát triển của dự án đã được cài; nó dùng Worker với cơ sở dữ liệu trong bộ nhớ và giả lập phản hồi của Shopify.

```powershell
node plugins/pay-personal-commerce/cli.mjs --help
node node_modules/vitest/vitest.mjs run test/commerce-connector.test.ts --no-cache --pool=threads --maxWorkers=1
```

**Kết quả cần thấy:** Vitest báo các ca kiểm thử đều đạt. Với đơn 100.000 VND, một giao dịch thủ công đang chờ và chưa nhận tiền, có thể tạo link. Nếu chỉ còn nợ 50.000 VND hoặc tiền tệ hiển thị là USD, công cụ dừng trước khi tạo link. Đây là dữ liệu mẫu, chưa xác nhận kết nối với tài khoản thực.

## 2. Chuẩn bị Shopify

1. Trên shop thử, vào **Settings → Payments → Manual payment methods → Create custom payment method**. Đặt tên như “Chuyển khoản ngân hàng”. Điền hướng dẫn khách chờ link của shop, sau đó chọn **Activate**. Không nhập khóa API vào nội dung hướng dẫn.
2. Chuẩn bị app quản trị do shop cấp quyền với phạm vi `read_orders`. Lấy **Admin API access token** dành cho đúng shop qua quy trình xác thực của app. Không dùng Client Secret, API key của Storefront hoặc token của Pay Personal. Công cụ không tự cài app hay tự làm mới token.
3. Với miền `shop-mau.myshopify.com`, điền `shop-mau` vào `SHOPIFY_SHOP`. Dùng đúng miền Shopify trả về tại `shop.myshopifyDomain`, không dùng miền cửa hàng tùy chỉnh.
4. Mở **Orders**, chọn đơn chuyển khoản chưa trả. Từ ID dạng `gid://shopify/Order/7001`, chỉ lấy phần số `7001`. Mã hiển thị kiểu `#1001` không thay thế được ID đó. Mặc định API cho đọc đơn trong 60 ngày gần đây.

### Điều kiện để cấp link

- Đơn đang mở, chưa hủy, không gắn cờ thử, `displayFinancialStatus=PENDING`. Tiền tệ cửa hàng và tiền tệ khách nhìn thấy đều là VND.
- Đúng một phương thức trong `paymentGatewayNames` và đúng một giao dịch, được đếm chính xác. Giao dịch phải là `SALE` ở trạng thái `PENDING`, `manualPaymentGateway=true`, không phải giao dịch thử. Tên `gateway` hoặc `formattedGateway` phải trùng tên cấu hình.
- Tổng đã thu bằng 0. Tổng đơn hiện tại, số còn phải thu và số tiền của giao dịch chờ phải bằng nhau. Bộ kết nối không xử lý đa tiền tệ, thẻ, trả góp, thanh toán kết hợp hoặc hoàn tiền.
- Số tiền từ 1 VND đến 10 tỷ VND, không có phần lẻ.

## 3. Chuẩn bị Pay Personal thử nghiệm

1. Trong **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**, chọn tài khoản nhận tiền đã lưu hoặc **Thêm tài khoản ngân hàng**. Dùng đúng mã ngân hàng và số tài khoản bằng chữ số, giữ cả số 0 đầu. Tách môi trường thử khỏi dữ liệu và nơi nhận thông báo thật.
2. Mở **Báo đơn tự động → API Mở & Realtime → Tạo API Key mới**. Nếu danh sách đang trống, chọn **Tạo API Key đầu tiên**. Đặt tên riêng cho Shopify.
3. Bỏ các quyền mặc định `events:stream` và `transactions:read`. Giữ `links:read` để kiểm tra. Chỉ thêm `links:write` khi cần tạo link; quyền này cũng cho phép hủy link.
4. Trong **Ngân hàng được phép**, chỉ chọn ngân hàng nhận. Điền `PAYT1` vào **Tiền tố mã đơn**. Đừng để trống vì ô trống cho phép mọi tiền tố. Chọn **Tạo API Key**, lưu khóa hiển thị một lần vào `PP_API_KEY`.

## 4. Tạo tệp cấu hình riêng

Ví dụ dưới đây dùng `C:\private\shopify-test.env` bên ngoài kho mã. Thay địa chỉ, tài khoản và ID mẫu, điền các ô trống bằng thông tin của môi trường thử. `PP_ORIGIN` là địa chỉ gốc HTTPS của Pay Personal, không kèm đường dẫn. Chỉ tài khoản vận hành được đọc tệp. Không gửi khóa qua chat hoặc lưu vào Git.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
SHOP_PLATFORM=shopify
SHOPIFY_SHOP=shop-mau
SHOPIFY_ACCESS_TOKEN=
SHOP_TRANSFER_METHOD="Chuyển khoản ngân hàng"
```

Dùng cửa sổ PowerShell không chứa cấu hình của cửa hàng khác. Biến đã có trong môi trường được Node.js ưu tiên hơn giá trị trong tệp.

## 5. Tạo và kiểm tra link

**Các lệnh sau gọi hệ thống đã cấu hình.** Chỉ chạy với môi trường thử đã được phép. Thay `7001` bằng ID nội bộ của đơn hàng thử. Chạy từng lệnh riêng và đọc kết quả trước khi tiếp tục.

```powershell
node --env-file="C:\private\shopify-test.env" plugins/pay-personal-commerce/cli.mjs check 7001
```

Lệnh `check` chỉ đọc. `no_link` nghĩa là chưa tìm thấy link trong phạm vi khóa. Đối chiếu đúng đơn hàng, số tiền và tài khoản trước khi tạo.

```powershell
node --env-file="C:\private\shopify-test.env" plugins/pay-personal-commerce/cli.mjs link 7001
```

Lệnh `link` có thể tạo một link thật trên Pay Personal, hạn 60 phút. Cùng nền tảng, cửa hàng và ID dùng lại cùng mã; đổi giá không cấp mã mới. Khi thấy `awaiting_payment`, kiểm tra `checkout_url`, QR, số tiền, người nhận, mã chuyển khoản và thời hạn. Trong bước thử không gửi cho khách và không chuyển tiền.

```powershell
node --env-file="C:\private\shopify-test.env" plugins/pay-personal-commerce/cli.mjs watch 7001
```

Lệnh `watch` chỉ đọc. Sau lần kiểm tra đầu, công cụ chờ 15 giây giữa các lượt, tối đa 60 lượt tiếp theo khi còn chờ. Nhấn Ctrl+C để dừng và dùng `check` để xem lại sau.

## 6. Đọc kết quả và xử lý lỗi

- `ready_for_manual_confirmation`: Pay Personal đã ghi nhận đủ tiền đúng mã, tài khoản, thời hạn và có ID giao dịch. Đây **không phải** xác nhận tự động trên Shopify. Đối chiếu chứng từ ngân hàng với **Lịch sử giao dịch**, kiểm tra từng khoản nếu có nhiều lần chuyển, rồi tải lại đơn hàng để chắc chắn chưa ai thu. Chỉ khi mọi thông tin khớp mới ghi nhận đã nhận chuyển khoản thủ công.
- `review_required`: tạm dừng, không gửi QR mới. Kiểm tra thiếu, thừa, quá hạn, link đã hủy hoặc thiếu bằng chứng giao dịch. `matched_tx_id` chỉ chỉ ra giao dịch khớp cuối, không đại diện mọi khoản.
- Mất kết nối sau khi tạo: chạy `check` trước. Nếu đơn hàng đã đổi, xem **Link thu tiền** để xử lý link cũ. Công cụ không tự hủy link. Mã thoát 0 không có nghĩa khách đã trả tiền; mã 2 là chưa có link hoặc cần xem lại, mã 1 là lỗi.
- **HTTP 200 nhưng vẫn lỗi:** Shopify có thể trả `errors` cùng dữ liệu một phần. Công cụ bỏ kết quả này. Kiểm tra quyền `read_orders`, hạn token, shop, ID và thời gian tạo đơn.
- **Không đúng giao dịch thủ công:** xem tên phương thức đã lưu trên đơn. Một giao dịch tự động, hai giao dịch hoặc số liệu không đầy đủ đều bị từ chối. Không đổi trạng thái đơn để ép khớp.
- **Vì sao có HTTP POST?** API GraphQL phiên bản `2026-10` nhận truy vấn đọc qua POST. Bộ kết nối không dùng mutation, không gọi `orderMarkAsPaid` và không thu tiền từ thẻ.

## 7. Dừng kết nối và đổi khóa

Dừng lệnh đang theo dõi bằng Ctrl+C. Trong **Link thu tiền**, kiểm tra mã đơn và dùng **Huỷ link** nếu link đang chờ hoặc mới nhận một phần và không còn sử dụng. Hủy link không hoàn tiền. Trong **API Mở & Realtime**, tắt hoặc thu hồi khóa riêng. Nếu chỉ thay khóa, thử khóa mới bằng `check` trước khi thu hồi khóa cũ. Thu hồi quyền app hoặc xoay token quản trị khi ngừng dùng. Nếu bỏ phương thức thủ công, kiểm tra đơn đang chờ trước khi tắt nó tại Settings → Payments. Xóa tệp cấu hình thử khi không còn cần.

## Tài liệu chính thức

- [Shopify: thiết lập thanh toán thủ công](https://help.shopify.com/en/manual/payments/manual-payments)
- [Quyền API](https://shopify.dev/docs/api/usage/access-scopes) và [token của ứng dụng](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens)
- [Order](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order) và [OrderTransaction](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/OrderTransaction)
