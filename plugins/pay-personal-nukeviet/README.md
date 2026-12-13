# Pay Personal cho NukeViet Shops qua Wallet

**Bản thử nghiệm đã kiểm tra bằng dữ liệu giả lập.** Chưa chạy trên NukeViet, MySQL hay tài khoản ngân hàng thật. Chỉ dùng trên môi trường thử nghiệm tách biệt. Đây là cổng riêng `paypersonal`, không cần và không thay cổng SePay.

## Phạm vi

- Đối chiếu mã nguồn [Shops 4.6.00](https://github.com/nukeviet/module-shops/blob/develop/modules/shops/funcs/payment.php) và [Wallet 4.6.00](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/funcs/pay.php). Cần cả hai mô-đun dùng tên và bảng mặc định `shops`, `wallet` với cùng tiền tố hệ thống. Chưa xác nhận các phiên bản khác hoặc bản đổi tên mô-đun.
- Chỉ nhận **đơn Shops đang chờ thanh toán của chính thành viên đã đăng nhập** bằng VND nguyên, không phí cộng thêm, không đổi tiền. Không nạp ví, không hỗ trợ khách vãng lai, hoàn tiền hay IPN chạy nền.
- Cần PHP 8.1+ 64-bit có cURL, chứng chỉ CA hợp lệ, đồng hồ đồng bộ, MySQL/MariaDB hỗ trợ `GET_LOCK` và `RELEASE_LOCK`. Cả website và Pay Personal phải chạy HTTPS, `NV_MY_DOMAIN` phải là địa chỉ HTTPS chính xác của cửa hàng.

## Cài thử

1. Trên bản sao NukeViet thử nghiệm, bật phương thức Wallet của Shops. Chép **chỉ các tệp mới** từ hai thư mục `modules/` và `themes/` vào đúng đường dẫn tương ứng dưới thư mục gốc NukeViet. Không ghi đè tệp có sẵn; không cần sửa mã Shops hay Wallet. Không đưa `tests/` lên máy chủ.
2. Khai báo biến môi trường cho tiến trình PHP của riêng cửa hàng:
   - `PPNV_ORIGIN`: tên miền Pay Personal dạng `https://pay.example.test`, chữ thường, không có đường dẫn hoặc dấu gạch chéo cuối.
   - `PPNV_BANK`: mã ngân hàng viết hoa. `PPNV_ACCOUNT`: số tài khoản dạng chuỗi, giữ cả số 0 ở đầu.
   - `PPNV_API_KEY`: khóa Pay Personal riêng, chỉ có `links:read` và `links:write`. Giới hạn theo tiền tố mã đơn `PAYNV1` và tài khoản nhận đã cấu hình.
   - `PPNV_ORDER_KEY`: chuỗi bí mật ngẫu nhiên riêng cho từng cửa hàng và môi trường, tối thiểu 32 ký tự, khác khóa API. Không thay đổi cấu hình khi còn đơn đang chờ đối soát.

   Không đưa khóa vào mã nguồn, tệp `.config.ini`, giao diện Wallet, URL hoặc nhật ký.
3. Trong phần [quản lý cổng thanh toán của Wallet](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/admin/payport.php), thêm và bật **Pay Personal · Shops**, chỉ VND, không phí hay quy đổi. Nếu tên bảng, cấu trúc hoặc luồng trả về khác các bản nêu trên, dừng và đối chiếu trước khi thử.

## Thanh toán và đối soát

Chọn Wallet trong đơn Shops, rồi Pay Personal. Nhấn **Mở mã VietQR** để mở trang Pay Personal trong thẻ mới. **Giữ thẻ cửa hàng mở**, quay lại và nhấn **Kiểm tra thanh toán** sau khi chuyển. Đóng trình duyệt sẽ không tự cập nhật đơn. Nếu mất trang, mở lại đúng đơn Wallet để kiểm tra; không chuyển tiền lần hai.

Máy chủ tạo liên kết 30 phút bằng `POST /api/v1/payment-links`. Mã được ràng buộc với cửa hàng, đơn, người mua, số tiền và tài khoản nhận. Nếu tạo trùng (HTTP 409), cổng đọc lại liên kết theo mã, không tự cấp mã mới. Chỉ hiện QR khi liên kết còn hạn, chưa ghi nhận tiền hay giao dịch và còn thiếu đúng tổng đơn.

Nút kiểm tra gửi mã xác thực theo phiên về Wallet. Cổng đọc lại `GET /api/v1/payment-links/{order_code}`, đối chiếu mã, slug, tài khoản, số tiền, giao dịch khớp và mốc thời gian trên máy chủ. Chỉ khi trạng thái là `paid`, đã nhận đúng số tiền và còn thiếu 0 thì mới trả kết quả `pay` / trạng thái 4 cho Wallet. Dữ liệu từ trình duyệt không quyết định số tiền hay trạng thái. [Wallet](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/wallet.class.php) tự cập nhật và ký phản hồi về Shops.

**Giới hạn:** khóa MySQL chỉ tuần tự hóa các lượt xác nhận từ cổng này cho cùng đơn Wallet trong một yêu cầu. Không khóa phương thức thanh toán khác, không gộp hai lần cập nhật của Wallet thành một giao dịch cơ sở dữ liệu, không bao phủ yêu cầu chuyển tiếp sang Shops. Nếu bị ngắt giữa các bước, hai bên lệch trạng thái, đơn thay đổi, chuyển thiếu/thừa, quá hạn hoặc đã trừ tiền mà chưa xác nhận, hãy đối chiếu thủ công cả Pay Personal, Wallet và Shops trước khi thử lại. Không tự chuyển thêm tiền.

## Kiểm tra ngoại tuyến

Từ gốc repo, dùng PHP CLI có PDO, SimpleXML và SQLite; tắt cURL để dùng mô phỏng:

```sh
php -n -d extension=pdo_sqlite plugins/pay-personal-nukeviet/tests/gateway-test.php
```

Trên Windows có thể cần thêm `-d "extension_dir=<thư mục PHP>\ext"`. Bộ kiểm tra dùng SQLite trong bộ nhớ, mô phỏng HTTP, khóa và hai đầu ký/kiểm tra phản hồi Wallet. Nó kiểm tra lớp cổng và tệp `paypersonal.complete.php`, không thay thế kiểm thử trên CMS thật. Trước khi triển khai cần kiểm tra trên staging: phát hiện cổng, mở QR, thanh toán giả lập, nhấn kiểm tra hai lần, đổi phương thức, ngắt chuyển hướng và đối chiếu trạng thái cả hai mô-đun.
