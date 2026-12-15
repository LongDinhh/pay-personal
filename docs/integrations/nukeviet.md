# NukeViet Shops: thanh toán đơn hàng qua Wallet

**Bản thử cho NukeViet Shops và Wallet 4.6.00.** Cổng `paypersonal` chỉ dùng cho đơn Shops của thành viên đăng nhập. Không dùng để nạp ví. Không có tác vụ nền tự cập nhật đơn.

## Bắt đầu nhanh

1. **Cài cổng:** bật thanh toán trực tuyến trong Shops, thêm tiền tệ VND vào Wallet, chép năm tệp và khai báo cấu hình máy chủ.
2. **Đặt đơn:** thành viên đăng nhập, chọn **Pay Personal · Shops** ở Wallet, bấm **Mở mã VietQR** và giữ thẻ cửa hàng.
3. **Cập nhật đơn:** quay lại thẻ cửa hàng và bấm **Kiểm tra thanh toán**. Đối chiếu cả giao dịch Wallet lẫn đơn Shops. Chỉ mở mã QR hay đóng thẻ sẽ không tự cập nhật.

## 1. Kiểm tra cửa hàng và quyền cần có

- Tạo bản sao thử tách biệt, sao lưu tệp và cơ sở dữ liệu. Dùng thành viên, sản phẩm, hộp thư và tài khoản nhận giả lập. Không kết nối ngân hàng thật, không chuyển tiền đến QR mẫu.
- Cần quyền quản trị Shops và Wallet, xem đơn và giao dịch, chép tệp vào máy chủ và đặt biến môi trường cho PHP. Phía Pay Personal cần quyền quản lý tài khoản nhận, cấp khóa và xem Link thu tiền.
- Dùng đồng thời hai mô-đun với tên mặc định `shops`, `wallet` và các bảng cùng tiền tố hệ thống. Không dùng hướng dẫn này cho mô-đun đã đổi tên hoặc bản cũ có cơ chế thanh toán riêng.
- Cần PHP 8.1+ 64-bit có cURL, SimpleXML và chứng chỉ CA hợp lệ, MySQL/MariaDB hỗ trợ `GET_LOCK` và `RELEASE_LOCK`. Đồng bộ giờ hai máy chủ. Cửa hàng và Pay Personal đều cần HTTPS. Kiểm tra `NV_MY_DOMAIN` trỏ đúng tên miền HTTPS của cửa hàng.
- Trong cấu hình Shops, bật **Cho phép thanh toán trực tuyến với các cổng đã tích hợp**. Không bật **Kích hoạt chức năng đặt hàng không giới hạn số lượng sản phẩm** vì tùy chọn này làm thanh toán trực tuyến mất tác dụng. Trong quản trị, vào **Wallet → Quản lý tiền tệ → Thêm loại tiền tệ** và thêm VND nếu chưa có. Kiểm tra Wallet đã hoạt động trước khi thêm cổng.

## 2. Tạo khóa tại Pay Personal

1. Vào **Cài đặt cửa hàng → Tài khoản NH & Cửa hàng**. Kiểm tra có tài khoản nhận thử. Ghi lại mã ngân hàng viết hoa và số tài khoản đầy đủ, giữ số 0 đầu.
2. Mở **Báo đơn tự động → API Mở & Realtime**. Chọn **Tạo API Key mới** hoặc **Tạo API Key đầu tiên**, đặt tên riêng cho NukeViet thử nghiệm.
3. Tại **Quyền truy cập**, chỉ chọn `links:read` và `links:write`. Bỏ quyền mặc định khác. Chọn đúng ngân hàng trong **Ngân hàng được phép** và nhập `PAYNV1` ở **Tiền tố mã đơn**. Mã có thêm 18 ký tự thuộc 0–9, A–F sau tiền tố.
4. Để trống Origin trình duyệt và tắt dữ liệu nhạy cảm. Bấm **Tạo API Key**. Lưu khóa chỉ hiển thị một lần vào kho bí mật máy chủ với tên `PPNV_API_KEY`.
5. Tạo thêm `PPNV_ORDER_KEY` riêng trên máy chủ: chuỗi ngẫu nhiên ít nhất 32 ký tự, khác khóa API và không dùng chung giữa các website. Khóa này ràng buộc mã với đơn và phiên kiểm tra. Không nhập nó vào Pay Personal.

## 3. Cài cổng vào Wallet

1. Từ `plugins/pay-personal-nukeviet/`, chỉ chép năm tệp sau vào đúng đường dẫn tương ứng dưới thư mục gốc website thử. Nếu tệp đích đã tồn tại, dừng để đối chiếu, không ghi đè cả thư mục hoặc sửa mã Shops.

```text
modules/wallet/payment/paypersonal.config.ini
modules/wallet/payment/paypersonal.gateway.php
modules/wallet/payment/paypersonal.checkout_url.php
modules/wallet/payment/paypersonal.complete.php
themes/default/images/wallet/paypersonal.svg
```

2. Khai báo các biến dưới đây cho tiến trình PHP của website. Tên miền, mã ngân hàng và số tài khoản chỉ là ví dụ. Điền hai giá trị còn trống từ kho bí mật; không ghi chúng vào tệp công khai, Git, giao diện Wallet hoặc `.config.ini`.

```dotenv
PPNV_ORIGIN=https://pay.example.test
PPNV_BANK=MB
PPNV_ACCOUNT="0012345678"
PPNV_API_KEY=
PPNV_ORDER_KEY=
```

3. Dùng tên miền HTTPS chữ thường, không cổng, đường dẫn hay dấu gạch chéo cuối. Số tài khoản là chuỗi 4–30 chữ số. Nạp lại cấu hình PHP theo quy trình máy chủ. Chỉ kiểm tra biến đã có hay chưa, không in giá trị khóa.
4. Mở quản trị **Wallet → Cổng thanh toán**. Ở **Các cổng thanh toán khả dụng khác chưa tích hợp**, tìm **Pay Personal · Shops**, chọn **Tích hợp**. Kiểm tra cổng đã nằm trong danh sách đã tích hợp, kích hoạt và lưu. Mục **Biến môi trường PHP (chỉ tham khảo)** không phải nơi dán khóa.
5. Chỉ dùng VND. Để phí theo phần trăm và phí cố định bằng 0, không đổi tiền. Kiểm tra tổng phải trả tại Shops, số tiền của đơn Wallet và số cần chuyển luôn giống nhau.

Xem thêm [cách dùng QR và kiểm tra trạng thái trên điện thoại](./public-checkout.md).

## Kiểm tra an toàn

- Dùng đúng tài khoản thành viên tạo đơn. Không chia sẻ liên kết trả về vì liên kết gắn với phiên đăng nhập.
- Tại **Thanh toán đơn hàng**, so sánh **Tổng đơn hàng**, **Nội dung chuyển khoản** và hạn QR theo giờ Việt Nam. Trên điện thoại, mở mục **Chỉ có một điện thoại?**. Không thử chuyển tiền thật.
- **Kiểm tra thanh toán** yêu cầu máy chủ đối chiếu khoản thu, không phải nút tự khai đã trả. Khi chưa trả, đơn phải còn chờ. Cùng một khoản thu không được cộng hai lần.

## 4. Thử thanh toán từ đầu đến cuối

1. Đăng nhập bằng thành viên thử và tạo đơn Shops của chính thành viên đó, ví dụ 150.000 ₫. Bắt đầu thanh toán trực tuyến từ đơn đang chờ. Khi sang Wallet, chọn **Pay Personal · Shops**. Không đi từ màn hình nạp ví.
2. Tại trang cửa hàng, kiểm tra tổng và mã bắt đầu bằng `PAYNV1`. Bấm **Mở mã VietQR**. Giữ nguyên thẻ cửa hàng. Ở thẻ mới, đối chiếu tên miền Pay Personal, tài khoản nhận, 150.000 ₫ và nội dung chuyển khoản với mã vừa thấy.
3. Trong Pay Personal → **Link thu tiền**, tìm cùng mã. Liên kết có hạn 30 phút. Khi chưa có khoản thu, bấm **Kiểm tra thanh toán** ở thẻ cửa hàng phải để đơn chưa thanh toán. Nếu cần mở lại, vào đúng đơn Wallet ban đầu bằng cùng tài khoản, không tạo đơn Shops mới.
4. Chỉ khi có bộ dữ liệu kiểm thử cô lập với tình huống nhận đủ tiền đúng hạn, quay lại thẻ cửa hàng và bấm **Kiểm tra thanh toán**. Chờ Wallet trả về Shops. Nếu chưa có nguồn thử phù hợp, dừng ở bước xác minh đơn đang chờ. Không sửa dữ liệu hay dùng nút quản trị xác nhận thủ công để thay cho phép thử.
5. Đối chiếu ba nơi: **Link thu tiền** báo đủ, giao dịch Wallet hoàn tất và **Trạng thái thanh toán** của đúng đơn Shops là **Đã thanh toán**. Kiểm tra lại cùng đơn không được ghi nhận thêm tiền. Không dùng ảnh chụp QR hoặc trang báo thành công làm bằng chứng duy nhất.

### Máy chủ xác minh những gì?

Cổng chỉ mở QR khi chưa nhận tiền, chưa gắn giao dịch và còn thiếu đúng tổng đơn. Nếu Pay Personal trả 409 do tạo trùng, cổng đọc lại liên kết của cùng đơn Wallet thay vì coi là đã trả.

Nút kiểm tra gửi mã gắn với phiên về Wallet. Máy chủ đối chiếu chủ đơn, giao dịch còn chờ và thông tin Shops với Wallet rồi đọc lại liên kết qua API. Mã, đường dẫn, ngân hàng, tài khoản, số tiền và thời điểm phải khớp. Chỉ trạng thái `paid`, có giao dịch khớp, số đã nhận đúng tổng, còn thiếu 0 và nhận trong hạn mới trả kết quả thành công cho Wallet. Wallet tự cập nhật và ký phản hồi về Shops.

## 5. Khi kết quả không như mong đợi

- **“Hệ thống không hỗ trợ thanh toán loại tiền VND”:** thêm VND tại Wallet → Quản lý tiền tệ, kiểm tra lại tiền tệ của đơn và phí bằng 0.
- **Không thấy Wallet khi đặt hàng:** kiểm tra thiết lập thanh toán trực tuyến, tùy chọn số lượng không giới hạn và tên mô-đun. Nếu Wallet có nhưng thiếu Pay Personal, kiểm tra đủ năm tệp, SimpleXML và danh sách cổng chưa tích hợp.
- **Không mở được QR:** kiểm tra phiên đăng nhập, chủ đơn, tiền tệ, phí, số tiền, hai khóa và tên miền. Liên kết hết hạn, nhận một phần hoặc đã có giao dịch sẽ không hiện QR toàn giá. Không yêu cầu chuyển thêm.
- **Mất thẻ hoặc đổi trình duyệt:** mở lại đúng đơn đang chờ, đăng nhập lại nếu cần và kiểm tra từ trang mới. Không sao chép địa chỉ trả về hoặc mã phiên cho người khác.
- **Pay Personal đã nhận nhưng Shops chưa cập nhật:** đối chiếu cả giao dịch Wallet trước khi thử lại. Nếu Wallet đã hoàn tất mà Shops chưa nhận phản hồi, chuyển người quản trị rà soát thay vì tạo giao dịch mới.

## 6. Tắt cổng, đổi khóa và gỡ

Không hỗ trợ khách vãng lai, nạp ví, quy đổi, tự hoàn tiền hoặc tự kiểm tra khi đóng trình duyệt. Khóa cơ sở dữ liệu chỉ ngăn các lượt xác nhận đồng thời của cổng này trên cùng đơn Wallet. Hai lần cập nhật của Wallet và lượt chuyển tiếp về Shops không phải một thao tác duy nhất, cũng không khóa phương thức khác. Khoản thiếu, dư, trễ hoặc đơn thay đổi phải được rà soát thủ công.

1. Trước khi bảo trì, dừng tạo đơn mới trên shop thử và xử lý các đơn chờ khi cổng còn hoạt động. Ghi nhận mã liên kết, đơn Shops và giao dịch Wallet, không lưu khóa hay mã phiên vào biên bản.
2. Đổi khóa API bằng khóa mới cùng ngân hàng, tiền tố và quyền. Nạp lại PHP, thử bằng đơn mẫu rồi **Thu hồi & Xóa** khóa cũ. Chỉ đổi `PPNV_ORDER_KEY` theo kế hoạch sau khi đối soát hết đơn cũ vì đổi khóa sẽ làm thay đổi mã. Nếu có dấu hiệu lộ khóa, đóng cổng ngay và rà soát trước khi mở lại.
3. Để gỡ, tắt cổng trong Wallet, sao lưu lịch sử, thu hồi khóa API riêng rồi gỡ đúng các tệp bổ sung trên. Không xóa mô-đun, bảng đơn hoặc giao dịch của Wallet và Shops.

## Tài liệu chính thức

- [NukeViet Shops: chuyển đơn sang Wallet](https://github.com/nukeviet/module-shops/blob/develop/modules/shops/funcs/payment.php)
- [Wallet: quản lý cổng thanh toán](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/admin/payport.php)
- [Wallet: tiếp nhận kết quả thanh toán](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/funcs/pay.php)
- [Wallet: xác minh kết quả trả về Shops](https://github.com/nukeviet/module-wallet/blob/master/modules/wallet/wallet.class.php)
