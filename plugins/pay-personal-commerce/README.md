# Pay Personal cho Haravan, Sapo Web, Shopify và Callio

Công cụ dòng lệnh cho **người vận hành shop**. Nhập ID đơn chuyển khoản đang chờ. Công cụ đọc đơn và lịch sử giao dịch của shop, sau đó tạo một đường dẫn VietQR trên Pay Personal. Khi khách đã chuyển khoản, công cụ đối chiếu lại để bạn quyết định xác nhận trên trang quản trị shop.

**Chỉ đọc trên Haravan/Sapo/Shopify/Callio.** Không nhúng mã vào checkout, không tự chuyển trạng thái đơn, không gọi Capture/Sale, không yêu cầu tài khoản SePay. Lệnh `link` có thể tạo link thật **trên Pay Personal**. Thử với shop và máy chủ Pay Personal riêng trước khi dùng cho khách. Các bài kiểm thử trong repo dùng dữ liệu mô phỏng, không chứng nhận kết nối với shop thật.

## 1. Chuẩn bị

- Node.js 22 LTS trở lên. Chạy ở thư mục gốc dự án; bản thân công cụ không cần cài gói npm.
- Bên Pay Personal: lưu tài khoản nhận tiền, tạo khóa Open API riêng giới hạn đúng ngân hàng và tiền tố `PAYH1` (Haravan), `PAYS1` (Sapo), `PAYT1` (Shopify) hoặc `PAYC1` (Callio). Dùng quyền `links:read` cho đối chiếu; thêm `links:write` nếu cần tạo link. Không cấp quyền quản trị.
- Bên shop: cấu hình phương thức chuyển khoản thủ công, ví dụ “Chuyển khoản ngân hàng”. Không dùng cho COD, thẻ, giữ tiền, hoàn tiền hoặc thanh toán hỗn hợp.
- **Haravan:** [tạo ứng dụng riêng](https://docs.haravan.com/docs/get-started/overview/) với `com.read_shop`, `com.read_orders`. Đối chiếu [ID cửa hàng](https://docs.haravan.com/docs/omni-apis/shop/), [đơn](https://docs.haravan.com/docs/omni-apis/orders/) và [giao dịch](https://docs.haravan.com/docs/omni-apis/transactions/).
- **Sapo Web:** [tạo ứng dụng riêng](https://support.sapo.vn/ung-dung-rieng-private-apps/) với quyền đọc [đơn](https://support.sapo.vn/phuong-thuc-get-cua-order-phan-2) và [giao dịch](https://support.sapo.vn/transaction). Dùng tên shop của địa chỉ `*.mysapo.net`, không dùng tên miền bán hàng riêng.

- **Shopify:** cấp `read_orders` cho app riêng của shop. Dùng token Admin API cho đúng miền `*.myshopify.com`. Công cụ gửi [GraphQL Admin 2026-10](https://shopify.dev/docs/api/admin-graphql/2026-10) bằng HTTP POST nhưng chỉ có truy vấn đọc [Order](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order) và [OrderTransaction](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/OrderTransaction), không có mutation. Chỉ nhận đơn có một giao dịch chuyển khoản thủ công `SALE/PENDING`, số đã nhận bằng 0 và còn phải thu đúng tổng đơn VND. Mặc định API chỉ cho đọc đơn trong 60 ngày gần nhất. Đây không phải Shopify Payments app hay tiện ích cài vào giao diện thanh toán.

- **Callio:** sử dụng tài khoản với quyền đọc đơn, token API và đúng ID của client. [Đặc tả ProductOrder](https://docs.callio.vn/phonenet.yaml?ver=1.0.1) không bảo đảm cung cấp trường tiền tệ hoặc phương thức chuyển khoản. Vì vậy, chỉ dùng khi **người vận hành shop kiểm soát được trường tùy chỉnh trên từng đơn**. Tên khóa do shop chọn (`CALLIO_TRANSFER_FIELD`); giá trị duy nhất phải là `PAY_PERSONAL_VND_TRANSFER`, nghĩa là shop xác nhận đây là đơn chuyển khoản VND. Đây là quy ước của bộ kết nối, không phải tính năng thanh toán mặc định của Callio. Không dùng trường khách hàng có thể tự sửa. Nếu không thiết lập được trường này, không dùng adapter cho shop đó.
  - Bộ kết nối chỉ đọc `GET /product-order/{_id}` và không gửi thông tin khách hàng sang Pay Personal. Chỉ nhận đơn mới/đã xác nhận, chưa thu tiền, không có khoản đặt cọc hay chuyển khoản, thời gian kết thúc và hủy đều bằng 0.
  - Dùng `CALLIO_ENV=sandbox` với một Pay Personal thử riêng; không ghép sandbox với tài khoản nhận tiền thật. Nếu chuyển sang môi trường chính thức, cần khóa riêng và `CALLIO_ENV=production`. Không dán khóa vào trường SePay của Callio.

Cất cấu hình dưới đây trong tệp riêng **ngoài repo**, chỉ tài khoản vận hành được đọc. Dùng một tệp riêng cho mỗi shop. Không đưa khóa, tên tài khoản hay tệp này vào mã nguồn, trình duyệt hoặc tin nhắn.

```dotenv
PP_ORIGIN=https://pay.example.com
PP_API_KEY=
PP_BANK_CODE=VCB
PP_ACCOUNT_NUMBER=0012345678
SHOP_TRANSFER_METHOD="Chuyển khoản ngân hàng"

# Haravan
SHOP_PLATFORM=haravan
HARAVAN_SHOP_ID=123
HARAVAN_TOKEN=

# Nếu là Sapo: thay phần Haravan bằng các dòng sau, bỏ dấu #.
# SHOP_PLATFORM=sapo
# SAPO_SHOP=shop-mau
# SAPO_API_KEY=
# SAPO_API_SECRET=

# Nếu là Shopify: thay phần Haravan bằng các dòng sau, bỏ dấu #.
# SHOP_PLATFORM=shopify
# SHOPIFY_SHOP=shop-mau
# SHOPIFY_ACCESS_TOKEN=

# Với Callio: thay phần Haravan, bỏ SHOP_TRANSFER_METHOD, mở chú thích các dòng sau.
# CALLIO_CLIENT_ID là ObjectId 24 ký tự hex của client.
# SHOP_PLATFORM=callio
# CALLIO_ENV=sandbox
# CALLIO_CLIENT_ID=
# CALLIO_TOKEN=
# CALLIO_TRANSFER_FIELD=phuong_thuc_thu
```

`PP_ORIGIN` là địa chỉ HTTPS gốc do bạn quản lý. `PP_BANK_CODE` và `PP_ACCOUNT_NUMBER` phải khớp chính xác tài khoản đã lưu, gồm cả số 0 đầu. Với Haravan, Sapo và Shopify, tên phương thức thanh toán phải khớp giá trị shop trả về và có “chuyển khoản”, “VietQR” hoặc “bank transfer”. Node ưu tiên biến có sẵn trong môi trường hơn tệp; tránh trộn cấu hình nhiều shop trong một phiên.

## 2. Thử với một đơn

Đổi đường dẫn tệp và `7001` thành **ID số nội bộ** của đơn, không phải mã hiển thị `#1001`. Riêng Callio, dùng `_id` dạng 24 ký tự hex thường thay cho `7001`. Lệnh trợ giúp không gọi mạng.

```powershell
node plugins/pay-personal-commerce/cli.mjs --help
node --env-file="C:\private\shop.env" plugins/pay-personal-commerce/cli.mjs check 7001
node --env-file="C:\private\shop.env" plugins/pay-personal-commerce/cli.mjs link 7001
node --env-file="C:\private\shop.env" plugins/pay-personal-commerce/cli.mjs watch 7001
```

1. `check` chỉ đọc. Nếu chưa có đường dẫn Pay Personal, kết quả là `no_link`.
2. `link` chỉ tạo cho đơn VND đang chờ trả toàn bộ. Kiểm tra đúng đơn và số tiền trước khi chia sẻ **chỉ** `checkout_url` với khách. Trang Pay Personal hiển thị QR có số tiền và mã chuyển khoản. Link có hạn 60 phút. Cùng nền tảng, shop và ID dùng cùng một mã; chạy lại không chủ động cấp mã mới. Không tạo thêm tại cổng khác.
3. `watch` chỉ đọc, kiểm tra mỗi 15 giây, tối đa khoảng 15 phút. Có thể dừng bằng Ctrl+C và chạy `check` sau. Không có dịch vụ chạy nền. Nếu lỗi mạng hoặc mất phản hồi khi tạo link, dùng `check` trước khi thử lại.

| Kết quả | Việc cần làm |
| --- | --- |
| `awaiting_payment` | Chưa ghi nhận tiền. Kiểm tra thời hạn trước khi gửi link. |
| `ready_for_manual_confirmation` | Pay Personal ghi nhận đúng số tiền, tài khoản, mã và thời gian; shop vẫn chờ. Kiểm tra chứng từ ngân hàng và ID giao dịch trên Pay Personal. Tải lại đơn, chỉ đánh dấu **đã nhận chuyển khoản** trong trang quản trị khi chắc chắn đơn chưa được thu. Không thu tiền lần hai. |
| `review_required` | Không gửi lại QR. Xem giao dịch thiếu/thừa, quá hạn, bị hủy hoặc thiếu chứng từ trong Pay Personal. Khi có nhiều đợt chuyển, `matched_tx_id` chỉ là giao dịch khớp cuối, không thay thế việc xem toàn bộ phân bổ. |
| Lỗi hoặc trạng thái shop không còn chờ | Không xác nhận tự động. Kiểm tra quyền, phương thức, tổng tiền, giao dịch đã tồn tại và tình trạng đơn. Nếu đơn thay đổi hoặc hủy, hủy riêng link cũ trong Pay Personal; công cụ không tự hủy. |

Mã thoát 0 chỉ cho biết thao tác đọc/tạo đã hoàn tất, **không có nghĩa đã thanh toán**. Mã 2 ứng với `no_link` hoặc `review_required`; mã 1 là lỗi hoặc đơn không đủ điều kiện. Kết quả là ảnh chụp tại thời điểm đọc, không phải khóa liên hệ thống: thay đổi từ nhân viên khác vẫn cần kiểm tra lại.

## 3. Kiểm tra cục bộ

```powershell
node node_modules/vitest/vitest.mjs run test/commerce-connector.test.ts --no-cache --pool=threads
```

Bài thử dùng Worker thật với D1 trong bộ nhớ, khóa thử có phạm vi hẹp và phản hồi shop mô phỏng. Không cần khóa thật và không gọi tài khoản ngoài.
