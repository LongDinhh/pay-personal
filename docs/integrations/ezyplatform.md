# EzyPlatform: chuẩn bị cửa hàng thử cho Pay Personal

**Trạng thái: chưa có plugin Pay Personal cho EzyPlatform.** Chưa thể bật nhận tiền từ màn hình quản trị. Cần một bản EzyPlatform chạy được cả admin và web, đã cài Ecommerce, cùng đúng phiên bản thư viện Java `ecommerce-sdk`. Tài liệu công khai nêu cơ chế mở rộng nhưng chưa đủ để xác nhận tương thích với bản đang cài.

## 1. Kiểm tra trên cửa hàng thử

1. Nhờ quản trị viên tạo môi trường thử tách khỏi đơn thật, cơ sở dữ liệu thật, email khách hàng và luồng giao hàng. Chuẩn bị một sản phẩm thử và một đơn chuyển khoản VND chưa thanh toán. Không cần gửi tiền.
2. Trong trang quản trị EzyPlatform, tìm **E-Commerce → Các dịch vụ thanh toán**. Ghi lại phiên bản EzyPlatform, phiên bản Ecommerce, Java và các plugin thanh toán đang hoạt động. Không cần gửi mật khẩu, mã đăng nhập Market hay tập tin cấu hình máy chủ.
3. Xem danh sách dịch vụ gốc, loại và trạng thái của từng dịch vụ. Nếu chưa có plugin cung cấp Pay Personal thì **không thấy Pay Personal là đúng**. Không sửa cấu hình của nhà cung cấp khác hoặc nhân bản một dịch vụ rồi đổi tên. Bản nhân sẽ vẫn dùng mã xử lý của dịch vụ gốc.
4. Xác nhận cả trang quản trị lẫn trang bán hàng hoạt động và quản trị viên xem được mã đơn, tiền tệ, số tiền còn phải thu, trạng thái đơn. Ghi những thông tin này bằng dữ liệu giả để làm mốc trước kiểm thử.

## 2. Nếu chưa có Ecommerce hoặc SDK

- **Chưa có Ecommerce:** quản trị viên kiểm tra gói Ecommerce trên EzyPlatform Market và hướng dẫn cài tương ứng với phiên bản máy chủ. Việc gói được niêm yết miễn phí không thay thế bước đăng nhập Market. Quy trình cài qua CLI của nhà cung cấp yêu cầu đăng nhập Market từ màn hình admin ít nhất một lần.
- **Cài xong nhưng không thấy menu:** kiểm tra quyền admin, trạng thái kích hoạt, phần khởi tạo dữ liệu của Ecommerce và việc khởi động lại cả admin lẫn web theo tài liệu phiên bản đó. Không chạy lại tệp SQL trên cơ sở dữ liệu thật để thử.
- **Thiếu thư viện:** người phát triển cần dự án thử đã liên kết plugin với SDK và thông tin phụ thuộc Java được EzyPlatform tạo. Xác định phiên bản `ecommerce-sdk` thực tế trong `pom.xml` hoặc bộ thư viện được cấp quyền. Không tự đoán tên gói, phiên bản hoặc đường dẫn tải.
- **Đủ điều kiện bắt đầu viết plugin** khi cả hai ứng dụng khởi động được và trình biên dịch có thể đọc đúng giao diện `PaymentService`. Nếu chưa đạt, giữ nguyên phương thức thanh toán hiện tại, không tạo địa chỉ webhook giả trong Pay Personal.

## 3. Phạm vi cần triển khai

Các bước sau là **kế hoạch cho lập trình viên**, chưa phải tùy chọn có sẵn.

1. Kiểm tra chữ ký phương thức, kiểu dữ liệu và cách xử lý lỗi của `PaymentService` trên đúng SDK cho cả admin và web. Đối chiếu `getCode()` và `getType()`. Với luồng nhận chuyển khoản, loại dự kiến là `BALANCE_CHANGE_NOTIFICATION_SERVICE`, khác với `PAYMENT_GATEWAY` chuyển người mua sang trang thanh toán.
2. Xác định cách nhà cung cấp yêu cầu xử lý thông báo, lấy đơn và xác minh kết quả qua `verifyPaymentRequestParameters`, `extractPaymentOrder` và `verifyPaymentResult`. Xác nhận cách xử lý `createPaymentUrl` cho dịch vụ chỉ nhận thông báo trên phiên bản thực tế.
3. Đăng ký dịch vụ riêng cho cả admin và web. Theo thiết kế của nền tảng, sau khi cài plugin và khởi động lại, dịch vụ gốc mới phải xuất hiện ở **Chưa kích hoạt**. Chỉ khi đã có plugin mới kiểm tra đường dẫn gọi lại hiển thị trong cấu hình của chính dịch vụ đó.
4. Chỉ thử chế độ **Đang lắng nghe** trong môi trường cách ly sau khi kiểm tra chữ ký, nguồn giao dịch, mã đơn, tài khoản, tiền tệ, đối chiếu số tiền và chống ghi trùng. Không kỳ vọng chế độ này tạo thêm nút thanh toán ở giỏ hàng.

## 4. Tiêu chí kiểm thử trên bản thử

Dùng một đơn giả định `DEMO01`, còn phải thu 150.000 VND. Dùng dữ liệu giả lập kiểm soát được ở cả hai phía. Mỗi lần ghi lại trạng thái ban đầu, kết quả trên đơn và số bút toán. Các kết quả dưới đây **chưa được kiểm chứng trên EzyPlatform thật**.

| Tình huống | Kết quả yêu cầu |
|---|---|
| Dịch vụ chưa kích hoạt | Đơn giữ nguyên, không ghi khoản thu. |
| Đúng cửa hàng, tài khoản, mã đơn, khoản vào 150.000 VND, xác thực hợp lệ | Xác nhận đúng một đơn và một khoản thu. |
| Nhận lại cùng thông báo | Không thêm bút toán, không gửi lại hàng hoặc cấp quyền lần hai. |
| Thiếu tiền, thừa tiền, sai tiền tệ hoặc mã mơ hồ | Không tự hoàn tất, chuyển người phụ trách đối soát. |
| Tin không xác thực, khác tài khoản, đơn đã hủy hoặc đã thanh toán | Không đổi đơn, không ghi thêm khoản thu. |
| Mất kết nối sau khi xử lý | Tra lại đơn và lịch sử trước khi thử lại; không nhân đôi khoản thu. |

## 5. Dừng thử và thay khóa

Hiện không có khóa hay kết nối Pay Personal riêng cho EzyPlatform cần thu hồi. Sau này khi có bản thử, tắt nơi gửi trên Pay Personal và đưa đúng dịch vụ thử về **Chưa kích hoạt**. Đối chiếu mọi giao dịch đang chờ, thu hồi khóa thử ở hai bên và kiểm tra đơn không còn thay đổi. Nếu phải quay lại bản cũ, dùng bản sao của môi trường thử; không gỡ plugin thanh toán đang dùng của cửa hàng.

## Tài liệu chính thức

- [EzyPlatform Market: Ecommerce](https://ezyplatform.com/market/items/ecommerce)
- [Ecommerce: dịch vụ thanh toán, trạng thái và giao diện PaymentService](https://ezyplatform.com/market/items/ecommerce/docs/mo-ta-chi-tiet-tinh-nang-quan-ly-cac-dich-vu-van-chuyen-va-thanh-toan)
- [Young Monkeys: điều kiện cài đặt qua Market](https://youngmonkeys.org/ezyplatform/guides/ezyplatform-deployment-guide-for-infrastructure-providers)
- [Young Monkeys: liên kết plugin với dự án phát triển](https://youngmonkeys.org/ezyplatform/guides/link-a-plugin)
