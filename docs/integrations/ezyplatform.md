# EzyPlatform: xác nhận đơn qua SePay của EzyPayment

Pay Personal gửi webhook tương thích SePay thẳng tới cửa hàng thử. Dịch vụ **SEPAY** trong EzyPayment nhận thông báo và cập nhật đơn Ecommerce. **Chưa có plugin Pay Personal riêng cho EzyPlatform.** Đây là cách nối đã thử cục bộ, không phải bản phát hành của EzyPlatform hay cam kết dùng được trên mọi shop.

## Bắt đầu nhanh

1. **Cài:** bật Ecommerce và EzyPayment trên shop thử. Không cần viết plugin Java để kiểm tra cách này.
2. **Nhận:** vào **E-Commerce → Payment Services → SePay**, tạo khóa riêng, ghi lại URL nhận và chọn chế độ lắng nghe.
3. **Gửi:** ở Pay Personal, tạo nơi nhận kiểu **Web WordPress / SePay**, dùng **Mã khoá API** trùng với **Secret key** của dịch vụ. Lọc riêng tiền vào, ngân hàng và số tài khoản.
4. **Xác nhận:** tạo một đơn chuyển khoản, lấy nguyên nội dung trên QR. Đối chiếu cả lịch sử gửi lẫn trạng thái đơn và thanh toán trong Ecommerce.

> Chỉ chọn một nguồn báo tiền cho mỗi đơn: không bật song song webhook Pay Personal và webhook từ SePay cho cùng tài khoản và cùng cửa hàng. Không tạo thêm quy tắc trùng. Nếu đang dùng SePay cho shop thật, hãy giữ nguyên và tạo môi trường thử riêng.

## 1. Chuẩn bị shop và tài khoản

- Sao lưu trước khi cài. Tách riêng dữ liệu, đơn, email và giao hàng. Dùng VND, sản phẩm thử, tài khoản nhận giả lập và khóa mới. Không chuyển tiền thật. Người cài cần quyền quản lý plugin, dịch vụ thanh toán và đơn hàng. Phía Pay Personal cần quyền quản lý nơi nhận báo đơn và xem lịch sử gửi.
- Bộ phiên bản đã thử: EzyPlatform **1.6.3**, Ecommerce **1.6.4**, EzyPayment **0.2.6**. Kiểm tra phiên bản và phụ thuộc trước khi cài từ Market. Không chạy lại tập lệnh tạo dữ liệu trên shop đang dùng.
- Đảm bảo cả **admin** và **web** đã nạp plugin. Nếu cần, khởi động lại cả hai theo hướng dẫn của phiên bản đang chạy. Xác minh trang quản trị có **E-Commerce → Các dịch vụ thanh toán** và trang web có phương thức chuyển khoản với tài khoản thử.
- Dùng tên miền HTTPS, chứng chỉ hợp lệ, không chuyển hướng. HTTP nội bộ chỉ dùng trong phòng thử cô lập trên cùng máy, không phải cấu hình để đưa lên Internet.

## 2. Bật dịch vụ nhận thông báo

1. Trong **E-Commerce → Payment Services**, sửa đúng dịch vụ **SEPAY**. Đây là dịch vụ lắng nghe biến động số dư, không phải nút thanh toán mới cho khách. Nếu không thấy, kiểm tra plugin và quyền trước, không nhân bản một cổng khác rồi đổi tên.
2. Chọn đúng ngân hàng và tiền tệ VND. Đối chiếu các trường phiên bản, Service URL và Service API URL với [hướng dẫn dịch vụ của EzyPayment](https://ezyplatform.com/market/items/ezypayment/docs/sepay-integration?lang=vi). Không thay các trường này bằng địa chỉ quản trị Pay Personal.
3. Tạo **Client key** và **Secret key** riêng, khác nhau, lưu trong kho bí mật. Chỉ dùng **Secret key** cho ô mã kết nối bên gửi. Không dùng khóa của Open API Pay Personal hay mật khẩu quản trị, không đặt khóa trong URL, ảnh chụp hoặc nhật ký.
4. Giữ đường dẫn **Callback URL** của dịch vụ. Ghép với tên miền web của shop thử, không phải tên miền admin. Địa chỉ mẫu dưới đây cần thay bằng địa chỉ của shop.
5. Trên bản thử 0.2.6, đặt trạng thái **Đang lắng nghe** (`LISTENING`) và lưu. Tài liệu nhà cung cấp có thể minh họa trạng thái khác. Kiểm tra lại trạng thái thực tế trước khi gửi và không đổi dịch vụ trên shop thật.

```text
https://shop.example.test/payment/verify/SEPAY
```

## 3. Tạo nơi gửi trên Pay Personal

Mở **Báo đơn tự động → Nơi nhận báo đơn → Thêm địa chỉ nhận đơn**. Chọn **Web WordPress / SePay**. Tên mẫu có chữ WordPress nhưng không cần cài WordPress.

| Trường | Giá trị dùng cho shop thử |
|---|---|
| Tên | EzyPlatform thử nghiệm |
| Chiều giao dịch | Chỉ khi có Tiền vào (+) |
| Đường dẫn nhận báo đơn | Callback URL đầy đủ ở bước 2, nhận POST, đúng chữ hoa `SEPAY` |
| Kiểu tin nhắn gửi đi | Website bán hàng WordPress / SePay, không chọn mẫu v1 của WooCommerce |
| Khoá bảo mật đính kèm | Mã khoá API |
| Mã kết nối | Chỉ dán giá trị Secret key. Pay Personal tự thêm `Authorization: Apikey` khi gửi. |
| Tuỳ chọn lọc nâng cao | Chọn một ngân hàng, nhập toàn bộ số tài khoản thử, giữ số 0 đầu. Dùng riêng tài khoản này cho một shop. |

- Chỉ đưa vào nguồn giao dịch tin cậy, có cấu trúc, đủ tài khoản, mã tham chiếu, tiền tệ, thời gian và nội dung. Bộ lọc của mẫu SePay có thể khớp cả số đã che một phần. Không coi kết quả lọc là bằng chứng sở hữu tài khoản hay chứng từ ngân hàng.
- Kiểm tra nguồn gửi giữ nguyên mã đơn. Nếu áp dụng lọc mã hoặc tiền tố, thử trước với mã thật của **đơn thử**. Một số cách lấy mã từ mô tả có thể đổi chữ hoa, làm mất phần mã hoặc bỏ sót đơn.
- Kiểm tra tên miền, bộ lọc và không có nguồn trùng rồi chọn **Tạo kết nối**. Không dùng nút gửi thử với mã đơn thật: nơi nhận có thể xử lý đó là thanh toán.

## Kiểm tra an toàn

1. Tạo một đơn chuyển khoản **150.000 ₫**. Trước khi gửi, xác minh trạng thái `WAITING_FOR_PAYMENT`. Ghi lại ID, số tiền và nội dung đúng như QR của đơn. Ví dụ `PAYUser1Order1` chỉ dành cho dữ liệu mẫu, không phải mã chung. Không thay bằng số đơn hiển thị.
2. Nếu có bộ giả lập được kiểm soát, gửi vào Pay Personal một giao dịch VND đúng số tiền, đúng ngân hàng và tài khoản. Giữ nguyên mã ở cả `order_id` và `description` như lần thử cục bộ. Nếu chưa có nguồn giả lập, dừng ở đơn chờ. Không sửa cơ sở dữ liệu hoặc đánh dấu đã trả thủ công để thay cho phép thử.
3. Trong **Lịch sử gửi đi**, đối chiếu một lần gửi tới đúng đích. Trong dữ liệu tương thích SePay, kiểm tra `code`, `content`, `transferAmount` và `transferType` là `in`. Mẫu đạt ở phòng thử nhận HTTP 200 và `{"success":true}`.
4. Vào **E-Commerce → Orders** và mở đúng đơn. Đối chiếu cả trạng thái đơn và trạng thái thanh toán đều `PAID`, không có khoản thu hoặc thao tác giao hàng lặp. Chỉ HTTP 200 chưa đủ.
5. Dùng các đơn thử riêng cho ca sai nội dung và sai tài khoản. Đối chiếu lại đơn sau từng lần, không yêu cầu khách trả thêm. Chưa dùng cho shop thật nếu chưa kiểm chứng các ca thiếu, dư, trễ, hủy, gửi trùng và mất phản hồi trên chính bản cài đó.

## 4. Khi đơn chưa cập nhật

| Dấu hiệu | Việc cần làm |
|---|---|
| Không có dòng gửi | Kiểm tra quy tắc đang bật, đúng chiều tiền vào, ngân hàng, số tài khoản, tiền tố và mã đã nhận diện. |
| Không kết nối hoặc 404 | Kiểm tra HTTPS, tên miền web, POST và đường dẫn `/payment/verify/SEPAY`. Không dùng đường dẫn quản trị. |
| Lỗi xác thực | Đối chiếu Secret key và Mã kết nối ở hai bên qua kho bí mật. Không thêm chữ Apikey vào ô nhập. |
| 400 hoặc `invalid` | So sánh mã trong QR, mã Pay Personal nhận và nội dung đã gửi, kể cả chữ hoa. Sai nội dung từng trả 400 trong thử nghiệm. |
| Hết thời gian chờ hoặc đã nhận nhưng chưa rõ kết quả | Mở đúng đơn và lịch sử trước khi xử lý. Kiểm tra lượt gửi đang chờ thử lại. Không tạo thêm giao dịch, đơn hay quy tắc để ép xác nhận. |

## 5. Tắt kết nối và đổi khóa

1. Ngừng tạo đơn mới, đối chiếu đơn chờ và hàng đợi gửi. Tắt đúng quy tắc ở Pay Personal. Kiểm tra các lượt đã xếp hàng vì chúng vẫn có thể tiếp tục chạy.
2. Sau khi đối chiếu, đưa dịch vụ thử về trạng thái không lắng nghe và thu hồi hoặc thay khóa thử. Không gỡ plugin dùng chung cho cổng khác.
3. Khi đổi khóa, cập nhật cả **Secret key** và **Mã kết nối**. Chỉ bật lại sau khi kiểm tra cấu hình bằng một đơn thử mới. Nếu nghi lộ khóa, ngừng nhận và thay ngay rồi rà soát đơn.

## 6. Phạm vi đã thử

Với 100 đơn đã tạo sẵn qua API quản trị, 100 sản phẩm và 100 mức giá, bộ thử gửi 100 yêu cầu vào Pay Personal trong khoảng 0,060 giây. Quan sát đủ 100 đơn ở trạng thái PAID sau khoảng 2,59 giây. Không phải 100 đơn hoàn tất trong một giây.

Lần thử riêng ghi nhận sai tài khoản không được chuyển tiếp và cùng giao dịch nhập lại chỉ tạo một khoản thu, một lượt gửi ở Pay Personal. Chưa chứng minh EzyPayment tự chống trùng khi nhận lại webhook độc lập. Đây là phép thử máy chủ trên dữ liệu giả, không phải khách thao tác từ đầu đến cuối, giao dịch ngân hàng thật hoặc kiểm thử nhận dạng thông báo iPhone.

## Tài liệu

- [EzyPayment: tích hợp SePay](https://ezyplatform.com/market/items/ezypayment/docs/sepay-integration?lang=vi)
- [EzyPlatform Market: Ecommerce](https://ezyplatform.com/market/items/ecommerce)
- [Pay Personal: định dạng và theo dõi webhook](./webhook.md)
