# Pay Personal cho NukeViet Shops qua Wallet

Cổng `paypersonal` dành cho **đơn Shops bằng VND của thành viên đã đăng nhập**. Không thay cổng SePay, không nạp tiền vào ví. **Cần quay lại thẻ cửa hàng và bấm Kiểm tra thanh toán.** Việc mở mã QR hoặc thấy Pay Personal báo đã nhận chưa tự cập nhật đơn Shops.

Bản thử nghiệm. Đã kiểm tra cục bộ trên NukeViet 4.6.02, Shops và Wallet 4.6.00, PHP 8.4 và MariaDB bằng dữ liệu giả lập. Chưa thử ngân hàng thật, iPhone thật hoặc các bản đổi tên mô-đun. Hãy cài trên bản sao thử nghiệm trước.

## Người mua: thanh toán trên điện thoại hoặc máy tính

1. Đăng nhập bằng tài khoản đặt hàng. Từ **đơn Shops chưa thanh toán**, chọn thanh toán trực tuyến, đến Wallet rồi chọn **Pay Personal · Shops**. Không vào mục nạp ví.
2. Trên màn hình **Thanh toán đơn hàng**, kiểm tra **Tổng đơn hàng** và **Nội dung chuyển khoản**. Mã chuyển khoản bắt đầu bằng `PAYNV1`, không phải số đơn Shops. Kiểm tra hạn QR theo giờ Việt Nam.
3. Chọn **Mở mã VietQR**. Mã mở trong thẻ mới. **Giữ nguyên thẻ cửa hàng.** Kiểm tra tên miền Pay Personal, ngân hàng, người nhận, số tiền và nội dung trước khi xác nhận trong ứng dụng ngân hàng.
   - **Hai thiết bị:** mở mã trên máy tính và quét bằng điện thoại.
   - **Một điện thoại:** mở mục **Chỉ có một điện thoại?**. Nếu ứng dụng ngân hàng hỗ trợ quét từ thư viện, lưu ảnh QR rồi chọn ảnh trong ứng dụng. Nếu không, nhập thông tin người nhận từ trang VietQR.
   - **Nhập tay:** chạm biểu tượng hai ô vuông hoặc **Chép** bên cạnh từng giá trị. Ví dụ, `146.000 ₫` được chép thành `146000`. Chép và dán từng ô; lần chép sau thay thế lần trước. Nếu trình duyệt từ chối, nhấn giữ văn bản đã chọn để sao chép thủ công.
4. Quay lại **thẻ cửa hàng ban đầu**, bấm **Kiểm tra thanh toán** một lần và chờ Wallet chuyển về Shops. Kiểm tra đúng đơn và trạng thái **Đã thanh toán**. Không cần nhập mã giao dịch ngân hàng.
5. **Đã bị trừ tiền mà đơn vẫn chờ? Không chuyển lần nữa.** Mở mục **Đã chuyển nhưng đơn vẫn chờ?**. Liên hệ cửa hàng, cung cấp mã đơn, số tiền và thời điểm. Không gửi mật khẩu, OTP, đường dẫn trả về hay ảnh chụp có thông tin nhạy cảm.

Nếu lỡ đóng thẻ, đăng nhập lại bằng chính tài khoản đó và mở đúng đơn Wallet đang chờ. Không tạo đơn Shops khác để kiểm tra. Mã quá hạn, thông tin không khớp hoặc đã có khoản thu có thể làm nút mở mã và nút chép biến mất. Khi đó chỉ kiểm tra hoặc liên hệ cửa hàng, không chuyển thêm.

## Quản trị: cài mới và nâng cấp

### 1. Chuẩn bị cửa hàng thử

- Sao lưu mã và dữ liệu. Dùng môi trường thử tách biệt, sản phẩm, thành viên và tài khoản nhận giả lập. Không chuyển tiền thật để thử.
- Cần cả hai mô-đun tên mặc định `shops`, `wallet`, các bảng cùng tiền tố hệ thống. Chỉ nhận số tiền nguyên bằng VND, không quy đổi hay cộng phí. Không hỗ trợ khách vãng lai, tự hoàn tiền hoặc thông báo nền về Shops.
- Cần PHP 8.1+ 64-bit với cURL, SimpleXML, PDO MySQL, chứng chỉ CA hợp lệ và MySQL/MariaDB hỗ trợ `GET_LOCK`/`RELEASE_LOCK`. Đồng bộ đồng hồ hai máy chủ. Cả hai website phải chạy HTTPS; `NV_MY_DOMAIN` phải đúng tên miền HTTPS cửa hàng.
- **Shops:** bật **Cho phép thanh toán trực tuyến với các cổng đã tích hợp**. Tắt **Kích hoạt chức năng đặt hàng không giới hạn số lượng sản phẩm** vì tùy chọn này vô hiệu hóa thanh toán trực tuyến.
- **Wallet → Quản lý tiền tệ:** nếu thiếu VND, chọn **Thêm loại tiền tệ**, chọn VND và lưu. Chỉ đặt VND ở Shops là chưa đủ.

### 2. Tạo khóa và khai báo cấu hình

Trong Pay Personal, kiểm tra tài khoản nhận tại **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**. Vào **Báo đơn tự động → API Mở & Realtime** để tạo khóa riêng cho website thử nghiệm. Chỉ cấp `links:read` và `links:write`, chọn đúng ngân hàng và đặt tiền tố mã đơn `PAYNV1`. Đây là kết nối máy chủ với máy chủ.

Đặt đủ năm biến sau trong môi trường của **tiến trình PHP chạy website**, không chỉ trong cửa sổ dòng lệnh. Ví dụ bên dưới dùng dữ liệu giả, hai khóa phải được cấp từ kho bí mật máy chủ.

```dotenv
PPNV_ORIGIN=https://pay.example.test
PPNV_BANK=MB
PPNV_ACCOUNT="0012345678"
PPNV_API_KEY=
PPNV_ORDER_KEY=
```

- `PPNV_ORIGIN`: HTTPS, tên miền chữ thường, không cổng, đường dẫn hoặc dấu gạch chéo cuối.
- `PPNV_BANK`: mã ngân hàng viết hoa. `PPNV_ACCOUNT`: chuỗi 4–30 chữ số, giữ số 0 đầu.
- `PPNV_API_KEY`: khóa vừa cấp bên Pay Personal. `PPNV_ORDER_KEY`: chuỗi bí mật ngẫu nhiên riêng cho mỗi cửa hàng và môi trường, ít nhất 32 ký tự, không dùng lại khóa API. Đổi khóa này sẽ đổi mã đối soát.
- Nạp lại cấu hình PHP. Chỉ kiểm tra **có hay chưa**, không in giá trị. Không đưa khóa vào Git, `.config.ini`, URL, nhật ký hay biểu mẫu Wallet. Không yêu cầu khách cung cấp khóa.

### 3. Chép đúng năm tệp, kích hoạt cổng

Từ thư mục plugin, giữ nguyên đường dẫn dưới thư mục gốc NukeViet:

```text
modules/wallet/payment/paypersonal.config.ini
modules/wallet/payment/paypersonal.gateway.php
modules/wallet/payment/paypersonal.checkout_url.php
modules/wallet/payment/paypersonal.complete.php
themes/default/images/wallet/paypersonal.svg
```

1. Cài mới: kiểm tra không có tệp trùng trước khi chép. Nâng cấp: tạm dừng nhận đơn mới, đối soát hết đơn chờ, sao lưu năm tệp cũ rồi thay **cùng phiên bản**. Không chép đè cả thư mục, không đưa `tests/` lên website. Không sửa mã lõi Shops hay Wallet.
2. Trong **Wallet → Cổng thanh toán**, tìm **Pay Personal · Shops** ở danh sách cổng chưa tích hợp, bấm **Tích hợp**. Nếu đã tích hợp thì mở cấu hình hiện tại, không tạo thêm cổng.
3. Bật **Trạng thái**, đặt phí phần trăm và phí cố định bằng **0**, không đổi tiền. Ô **Biến môi trường PHP (chỉ tham khảo)** chỉ nhắc tên biến, **không nhập khóa ở đây**. Ô Domain không thay thế `PPNV_ORIGIN`. Lưu và kiểm tra lại danh sách cổng.
4. Dùng thành viên thử để kiểm tra kết quả. Nếu cần quay lui, dừng nhận đơn mới, đối soát, phục hồi cùng bộ tệp và cấu hình đã sao lưu. Khi gỡ hẳn, tắt cổng và thu hồi khóa API riêng. Không xóa bảng hoặc lịch sử giao dịch.

## Nghiệm thu trên cửa hàng thử

| Tình huống | Kết quả cần thấy |
| --- | --- |
| Đặt đơn thử 146.000 ₫ | Shops, Wallet và **Link thu tiền** có cùng số tiền. Nội dung bắt đầu `PAYNV1` và 18 ký tự 0–9/A–F. |
| Bấm kiểm tra khi chưa có tiền | Đơn chưa được đánh dấu thành công. Không tạo đơn Shops mới. |
| Chuyển đủ bằng **nguồn thử giả lập** đúng mã, tài khoản và hạn | Pay Personal ghi nhận đủ. Trước khi bấm kiểm tra, Shops vẫn chờ. Sau khi bấm, Wallet và Shops đều thành công; chỉ một giao dịch được ghi nhận. |
| Mở lại hoặc kiểm tra lần hai | Không cộng lại khoản thu. Không mở QR mới để trả lại đơn đã trả. |
| Sai mã, thiếu, dư, quá hạn, đổi tài khoản đăng nhập | Không tự xác nhận. Đối chiếu thủ công; không dùng nút sửa trạng thái quản trị để thay cho phép thử. |
| Chặn clipboard hoặc tắt JavaScript | Có thể tự chép/nhập giá trị. Liên kết QR còn hạn và biểu mẫu kiểm tra vẫn hoạt động. Không có kiểm tra tự động. |

Dùng **tổng cuối cùng của đơn Shops**, không lấy giá niêm yết của sản phẩm. Ví dụ, nếu cửa hàng làm tròn 14.639 ₫ thành 14.600 ₫, cả liên kết và khoản thu giả lập phải dùng 14.600 ₫.

Nếu chưa có nguồn giao dịch giả lập cô lập, chỉ thử đến bước chờ. **Không dùng QR mẫu để chuyển tiền thật.**

### Khi có lỗi

- **Không hỗ trợ VND:** kiểm tra riêng danh sách tiền tệ của Wallet, lưu lại VND và làm mới bộ nhớ đệm mô-đun theo quy trình của website.
- **Không thấy cổng:** kiểm tra thanh toán trực tuyến, tùy chọn không giới hạn, năm đường dẫn, SimpleXML, trạng thái cổng và phiên đăng nhập.
- **Kiểm tra trả về 403:** dùng đúng một tên miền HTTPS, mở lại đơn bằng cùng trình duyệt. Kiểm tra proxy không ghi đè `Referrer-Policy: strict-origin` thành `no-referrer` trên trang cửa hàng. Một số trình duyệt khi đó gửi `Origin: null` và NukeViet từ chối POST. Liên kết ra Pay vẫn đặt `noreferrer`. **Không tắt kiểm tra nguồn hay phiên của CMS.**
- **Tiền đã đến nhưng đơn chưa đổi:** tra đúng mã ở **Link thu tiền**, kiểm tra giao dịch Wallet và đơn Shops. Nếu Wallet thành công còn Shops chưa nhận phản hồi, dừng thử lại và chuyển quản trị đối soát. Kiểm tra nhật ký đã loại bỏ khóa và mã phiên trước khi chia sẻ.

### Cổng xác minh thế nào?

Máy chủ tạo liên kết có hạn 30 phút bằng `POST /api/v1/payment-links`. Nếu trùng mã (HTTP 409), cổng đọc lại cùng liên kết. QR chỉ hiện khi liên kết còn hạn, chưa nhận tiền, chưa gắn giao dịch và còn thiếu đúng tổng đơn. Mốc hạn trên trang chỉ hỗ trợ hiển thị; máy chủ mới quyết định hợp lệ.

Nút kiểm tra gửi một mã gắn với phiên và giao dịch về Wallet. Cổng đọc lại `GET /api/v1/payment-links/{order_code}` và đối chiếu chủ đơn, mã, đường dẫn, tài khoản, số tiền, thời điểm và giao dịch. Chỉ khi `paid`, nhận đủ đúng hạn và còn thiếu 0, cổng mới trả `pay` / trạng thái 4. Wallet cập nhật rồi ký phản hồi về Shops. Không có webhook trực tiếp vào cổng này.

Khóa MySQL chỉ tuần tự hóa việc xác nhận qua cổng này cho cùng đơn Wallet. Nó không khóa phương thức khác và không gộp hai lần ghi của Wallet cùng lượt chuyển tiếp về Shops thành một giao dịch duy nhất. Nếu bị ngắt giữa các bước, đối soát cả ba nơi trước khi xử lý.

## Chạy kiểm thử cục bộ

Từ thư mục plugin, dùng PHP CLI có PDO, SimpleXML, PDO SQLite, **không bật cURL** để dùng API giả trong bộ nhớ:

```sh
php -n -d extension=pdo -d extension=simplexml -d extension=pdo_sqlite tests/gateway-test.php
```

Bỏ cờ nạp mô-đun nào đã tích hợp sẵn trong PHP. Trên Windows có thể cần chỉ định `-d "extension_dir=<thư mục PHP>\ext"`.

Bài trình duyệt tùy chọn cần Node.js 20+, gói `playwright` và Chromium đã cài trong môi trường kiểm thử. Chỉ mở cổng PHP tạm thời trên `127.0.0.1`, chặn các yêu cầu tới hai tên miền giả. Có thể đặt `PHP_BIN` và `CHROMIUM` bằng đường dẫn tuyệt đối đến tệp thực thi.

```sh
node tests/checkout-browser.cjs -n -d extension=pdo -d extension=simplexml -d extension=pdo_sqlite
```

Hai bài trên không thay thế thử nghiệm trên CMS. Xem [hướng dẫn tích hợp](../../docs/integrations/nukeviet.md), [Shops chuyển đơn](https://github.com/nukeviet/module-shops/blob/develop/modules/shops/funcs/payment.php), [Wallet nhận kết quả](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/funcs/pay.php) và [quản lý cổng](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/admin/payport.php).
