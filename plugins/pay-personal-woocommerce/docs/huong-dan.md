# Pay Personal cho WooCommerce 0.2.2 · Hướng dẫn dùng thử

**Chỉ thực hiện trên cửa hàng thử nghiệm tách biệt.** Dùng sản phẩm, tài khoản ngân hàng, khóa và khách hàng giả. Chặn email ra ngoài hoặc dùng hộp thư thử. Không quét để chuyển tiền, không dán dữ liệu thật, không gửi liên kết chứa khóa đơn hàng cho người khác.

## 1. Chủ shop: cài hoặc nâng cấp

1. Sao lưu cả tệp và cơ sở dữ liệu. Dùng WordPress 6.5+, WooCommerce 8.2+, PHP 8.1+, MySQL/MariaDB hỗ trợ khóa `GET_LOCK()` trên cùng kết nối ghi chính. Đặt đồng hồ máy chủ đúng giờ, kiểm tra HTTPS và lịch chạy Action Scheduler/WP-Cron.
2. Bật WooCommerce. Trong **Plugin → Cài plugin → Tải plugin lên**, chọn `pay-personal-woocommerce-v0.2.2.zip`. Bấm **Cài đặt ngay → Kích hoạt**. Nếu đã có bản cũ, chỉ thay đúng plugin Pay Personal sau khi sao lưu. Không cài hai bản cùng lúc. Xem lại số phiên bản 0.2.2, xóa bộ nhớ đệm CSS/JS của website. Không lưu đệm trang đơn và đường dẫn kiểm tra trạng thái.
3. Vào **WooCommerce → Cài đặt → Chung**, chọn VND. Để tổng tiền WooCommerce giống thẻ Pay, chọn 0 chữ số thập phân, dấu chấm ngăn cách hàng nghìn, đơn vị tiền ở bên phải. Muốn phần còn lại của cửa hàng cũng dùng tiếng Việt, chọn **Cài đặt → Tổng quan → Ngôn ngữ trang web** trong WordPress và cập nhật bản dịch của WooCommerce.
4. Trong **WooCommerce → Cổng Pay Personal**, chọn **Cấu hình** ở dòng `pay_personal`. Trang này cần quyền `manage_woocommerce`. Nếu mới cài, giữ cổng tắt tới khi nối xong. Nhập tên cổng dễ nhận biết, chọn ngân hàng và BIN, nhập trọn số tài khoản thử 6–19 chữ số kể cả số 0 đầu, tên chủ tài khoản và hạn 1–1.440 phút. Mặc định là 30 phút.
5. Dùng khóa HMAC ngẫu nhiên riêng cho shop thử, ít nhất 32 ký tự không có khoảng trắng. Ưu tiên cấp qua `PPWC_WEBHOOK_SECRET` trong cấu hình máy chủ WordPress, ngoài mã nguồn, hoặc nhập ở ô **Khóa ký webhook** của cổng chính. Hằng số được ưu tiên. Ô trống khi mở lại không có nghĩa là mất khóa. Lưu lại. Không dùng chung khóa này với khóa nhận dữ liệu, khóa iPhone hay mật khẩu quản trị.

**Thêm tài khoản khác:** trong **Cổng Pay Personal**, nhập mã cố định như `quay2`, bấm **Thêm và cấu hình**. Mỗi tài khoản là một cổng; có thể dùng cùng ngân hàng. Dùng **Lên/Xuống** để đổi vị trí khi có nhiều cổng. Mọi cổng dùng cùng khóa shop. Cổng chính có thể tắt. Thay đổi tài khoản chỉ áp dụng cho đơn mới.

## 2. Nối Pay Personal với shop

1. Quay lại **Cổng Pay Personal**. Chọn **Sao chép URL** ở **Địa chỉ nhận webhook** để lấy đúng địa chỉ của website, kể cả đường dẫn con hay kiểu `?rest_route=`. Nếu URL hiện HTTP, phải sửa HTTPS trước. Không tự xóa tham số, không dùng URL trang thanh toán của khách.
2. Trong Pay Personal mở **Báo đơn tự động → Thêm địa chỉ nhận đơn**. Đặt tên, dán URL, chọn **POST**, **Chỉ khi có Tiền vào (+)**, **Mẫu tin nhắn tự viết (Discord / Slack)** và **Chữ ký bảo mật**. Dán cùng khóa HMAC vào ô dành cho chữ ký. Không dùng mẫu WordPress / SePay hoặc API key.
3. Ở **Cổng Pay Personal**, mở **Mẫu gửi đi cho Pay Personal → Sao chép mẫu**. Dán nguyên nội dung vào **Mẫu tin nhắn gửi đi**. Không sửa biến, thêm khóa hay dùng bản JSON đã có giá trị. Nếu thiếu nút, xem [mẫu trong gói](../adapter/ppwc-v1.template).
4. Trong **Tuỳ chọn lọc nâng cao**, chọn đúng một ngân hàng và nhập đủ số tài khoản của cổng. Nếu cần xem khoản không có mã, đặt mức tối thiểu 0, không bắt buộc mã và để trống tiền tố. Chỉ dùng một tài khoản dành riêng cho shop thử vì khoản cần kiểm tra cũng có thể được gửi đến Woo. Chọn **Tạo kết nối**. Mỗi tài khoản ngân hàng thêm một quy tắc riêng.
5. Bật cổng thanh toán Woo rồi lưu. **Đã bật** là trạng thái cấu hình tại Woo, không phải kết quả thử webhook. Mở cửa sổ riêng tư, đặt một đơn thử và chọn đúng cổng. Xem [chi tiết trường dữ liệu và chữ ký](ppwc-wire.md).

## 3. Khách: thao tác trên điện thoại

- Khi checkout trả về, thẻ mở ở **Chờ chuyển khoản**. Vẫn có thể cuộn để xem thông tin đơn gốc. Kiểm tra tên người nhận, số tài khoản, tiền còn phải chuyển và hạn theo giờ Việt Nam. Nội dung chuyển khoản là **PP và 16 chữ số**, không phải số đơn Woo.
- **Cùng điện thoại:** nếu ứng dụng ngân hàng hỗ trợ đọc ảnh, chọn **Tải ảnh QR** để lưu, rồi dùng chức năng đọc QR từ ảnh. Hoặc bấm **Sao chép** từng trường số tài khoản, số tiền, nội dung. Khi không cấp quyền sao chép, dùng lệnh Sao chép của thiết bị với phần đã chọn. Trong thử nghiệm chỉ kiểm tra ảnh và clipboard, không tạo lệnh chuyển.
- **Hai thiết bị:** thẻ hiển thị VietQR tạo ngay trong trình duyệt. Nếu QR không hiện, kiểm tra ba trường chuyển khoản. Không dùng ảnh QR cũ sau khi số tiền còn lại thay đổi hoặc đơn hết hạn.
- **Quay lại từ ứng dụng khác:** đợi kiểm tra đơn mới nhất. Trang tự cập nhật; **Kiểm tra lại** chỉ hỏi trạng thái ở shop, không gửi xác nhận hoặc trừ tiền. Nếu trình duyệt đóng trang, dùng liên kết **Xem lại thanh toán** trong email giữ đơn. Khi JavaScript bị tắt, mở lại đơn để kiểm tra.
- **Cần chuyển thêm:** số trên thẻ và QR đã đổi theo phần thiếu. Giữ nguyên nội dung. **Đã thanh toán:** thẻ bỏ QR, đồng hồ và các nút chuyển. **Mất kết nối**, **Đang đối soát**, **Hết hạn** hay yêu cầu liên hệ: không chuyển thêm, đối chiếu với cửa hàng.

**Ví điện tử:** MoMo, Viettel Money, VNPT Money dùng số ví 10 chữ số bắt đầu bằng 0. Chỉ chuyển thủ công qua đúng ứng dụng ví. Không tạo VietQR, không tự xác nhận và không tự hủy. Nhân viên kiểm tra lịch sử ví gốc trước khi cập nhật hoặc hủy đơn đang giữ kho. Không xác nhận theo ảnh chụp.

## 4. Nhân viên: thử đọc và đối soát

Vào **WooCommerce → Pay Personal → Thử đọc JSON**. Mở **Xem mẫu giả cho đơn #42 → Sao chép ví dụ**, dán vào ô **Nội dung JSON** và bấm **Kiểm tra định dạng**. Mẫu hợp lệ hiện đơn gợi ý #42, tài khoản kết thúc 5678 và 150.000 ₫. Đổi nguồn từ `webhook` thành `simulation` trong mẫu thử: phải báo chưa đạt. Đây chỉ là kiểm tra định dạng, không xác thực chữ ký, không gửi webhook và không ghi tiền.

Trong **Sự kiện cần kiểm tra**, xem thời điểm UTC, số tiền, tài khoản đã che và lý do. So với sao kê nguồn, lịch sử gửi của Pay và ghi chú đơn Woo. Không tự gán khoản lạc vào đơn chỉ theo mệnh giá. Nếu không có sự kiện, kiểm tra xem bộ lọc có chặn bản gửi từ đầu không. HTTP 200 vẫn có thể là `review`, không thay thế trạng thái thanh toán trên Woo.

## 5. Kịch bản nghiệm thu không dùng tiền thật

Dùng shop cô lập có nguồn thử được kiểm soát. Nút thử kết nối, ô JSON, bản tin iPhone và ảnh chụp không thay cho luồng Pay → webhook đã ký → Woo. Nếu chưa có nguồn thử, dừng ở bước kiểm tra định dạng và ghi rõ chưa nghiệm thu thanh toán. Không tự sửa trạng thái đơn, nguồn giao dịch hay cơ sở dữ liệu để tạo kết quả.

1. Đặt đơn 189.000 ₫ có quản lý tồn. Xem trạng thái **Tạm giữ** và email thử. Đối chiếu số tiền, mã PP, tài khoản và tồn kho. Thử trên cả checkout cổ điển và Checkout Block nếu shop dùng cả hai.
2. Đưa chứng từ giả 80.000 ₫ đúng tài khoản, mã và thời điểm qua Pay trong môi trường cô lập theo [hợp đồng v1](ppwc-wire.md#3-dữ-liệu-nào-đi-qua). Quay lại trang, chờ **Cần chuyển thêm** và **109.000 ₫**. QR và nút sao chép tiền chỉ dùng số còn thiếu. Bấm kiểm tra không làm tăng số đã nhận.
3. Mô phỏng mất phản hồi bằng cách phát lại chính chứng từ đó theo [hướng dẫn phát lại](ppwc-wire.md#4-dán-thử-kiểm-tra-chữ-ký-và-phát-lại). Số còn thiếu không đổi. Khoản 109.000 ₫ dùng một mã giao dịch ngân hàng mới nhưng cùng mã PP. Chờ **Đã thanh toán** không tải lại trang, Woo chuyển **Đang xử lý** hoặc **Hoàn thành** đúng một lần, không trừ kho lần hai.
4. Đơn khác: thử sai tài khoản, thiếu mã, nhiều mã và giao dịch muộn. Nếu được chuyển đến Woo thì phải chờ đối soát, không tự trả đơn. Tiền dư không tự hoàn. Đơn ngân hàng chưa nhận tiền, không bị giữ đối soát, sẽ trả kho một lần sau tác vụ hết hạn. Không tự hủy đơn đã nhận một phần.
5. Kiểm tra 320/390/430 px, sao chép khi bị chặn clipboard, chuyển ứng dụng và mất mạng. Khi không kiểm chứng được trạng thái, thông tin chuyển phải tạm ẩn. Khi có mạng, chỉ hiện lại nếu máy chủ vẫn cho phép.

**Gỡ lỗi:** thiếu cổng thì kiểm tra VND, nút bật, tên người nhận, số tài khoản, hạn và khóa chính. Không thấy bản gửi thì xem nguồn có cấu trúc và bộ lọc. HTTP 401: đối chiếu hai khóa và đồng hồ; 400: chép lại mẫu; 503: kiểm tra dịch vụ, khóa đơn và cơ sở dữ liệu. Chậm hủy: xem **WooCommerce → Trạng thái → Scheduled Actions**, tìm `ppwc_expire_order`, kiểm tra WP-Cron. Không xóa sổ, không tắt HMAC, không đổi mã tham chiếu để thử lại.

**Dừng thử:** tắt các cổng và quy tắc nhận mới. Kiểm tra cả lượt đã xếp hàng, số dư, đơn treo và tồn kho. Sao lưu sổ trước khi gỡ hoặc quay lui. Không xóa bảng giao dịch.
