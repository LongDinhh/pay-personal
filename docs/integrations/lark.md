# Lark: báo tiền vào hoặc tiền ra trong nhóm

**Trạng thái: đã thử cục bộ với bot giả lập. Bot mới mặc định tắt.** Kết nối dùng Custom Bot để gửi tin nhắn vào một nhóm Lark. Không đồng bộ Lark Base, không đọc tin nhắn và không cập nhật đơn hàng.

## Chuẩn bị nhóm thử

- Dùng Lark trên máy tính, một nhóm nội bộ chỉ gồm người được phép xem giao dịch và quyền thêm bot. Dùng môi trường Pay Personal thử tách khỏi nguồn tiền thật.
- Xác định một ngân hàng và số tài khoản đầy đủ từ 6 đến 19 chữ số. Mỗi kết nối chỉ nhận đúng cặp này, kể cả số 0 đầu.
- Mặc định nhóm thấy **mã ngân hàng, chiều giao dịch, số tiền và giờ Việt Nam**. Không gửi số tài khoản, mã đơn, người gửi hay nội dung chuyển khoản trong mẫu trực tiếp. Số dư là lựa chọn riêng, không nên bật cho nhóm dùng chung.

## 1. Tạo Custom Bot

1. Mở đúng nhóm Lark trên máy tính. Chọn **Settings → Bots → Add Bot → Custom Bot**. Một số phiên bản gọi mục này là **Group Bots**.
2. Đặt tên dễ nhận biết, ví dụ “Pay Personal thử nghiệm”, rồi sao chép Webhook URL của bot. Địa chỉ phải bắt đầu bằng `https://open.larksuite.com/open-apis/bot/v2/hook/` và còn nguyên phần mã riêng phía sau. Không dùng liên kết mời vào nhóm.
3. Nên bật **Signature verification** trong thiết lập bảo mật của bot và giữ khóa ký cùng URL trong kho bí mật của nhóm quản trị. Nếu nhóm có điều kiện về từ khóa, bảo đảm nội dung cố định như `Pay Personal` được chấp nhận. Không tắt chính sách bảo mật của tổ chức chỉ để gửi thử.

## 2. Tạo nơi nhận trên Pay Personal

1. Mở **Báo đơn tự động → Nơi nhận báo đơn → Thêm địa chỉ nhận đơn → Lark Custom Bot**. Không dùng mẫu Discord hay JSON riêng.
2. Nhập tên nhóm, dán URL vào **URL Webhook bí mật (HTTPS)**. Nếu đã bật chữ ký ở Lark, tích **Xác minh chữ ký Lark (HMAC-SHA256)** và dán đúng **Khóa xác minh của bot**. Khóa này không phải URL.
3. Trong **Khi nào thì gửi đi?**, chọn tiền vào, tiền ra hoặc cả hai. Mặc định là tiền vào. Nhập số tài khoản đầy đủ và chọn đúng ngân hàng. Muốn nhận mọi giao dịch của chiều đã chọn, để trống tiền tố, không yêu cầu mã đơn và để ngưỡng tối thiểu bằng `0`.
4. Nếu chỉ muốn báo đơn, đặt tiền tố như `DH` hoặc bật **Bỏ qua các khoản chuyển tiền không ghi mã đơn hàng**. Bộ lọc này không làm mã đơn xuất hiện trong tin. Giữ **Chia sẻ cả số dư sau giao dịch nếu có** ở trạng thái tắt trừ khi tất cả người nhận được phép xem.
5. Chọn **Lưu ở trạng thái tắt**. Trong danh sách, đích hiện ở dạng rút gọn `open.larksuite.com/…`. URL và khóa không được trả lại nguyên văn khi mở sửa.

## 3. Thử trước khi dùng

### Thử cục bộ, không gửi cho ai

Từ thư mục dự án đã cài phụ thuộc, dùng Node.js có `node:sqlite`:

```sh
pnpm exec vitest run test/direct-webhooks.test.ts -t "Pay Personal → Lark"
```

Bài thử thay thế cuộc gọi mạng, kiểm tra chữ ký, số 0 đầu tài khoản, chiều giao dịch, ẩn số dư, kết quả bot và trạng thái tắt. Chạy thành công không đồng nghĩa bot của nhóm đã hoạt động.

### Thử trong nhóm riêng nếu được phép

1. Xác nhận môi trường thử không có nguồn giao dịch thật. Chuyển **Tạm tắt** sang **Đang bật**. Từ lúc này các giao dịch khớp bộ lọc cũng có thể được gửi.
2. Chọn **Gửi thử**, đặt loại giao dịch và số tiền giả, ví dụ 150.000 VND. Chỉ bấm **Bắn gói tin thử ngay** khi nhóm đồng ý nhận tin. Đây là tin thật gửi vào nhóm, không phải bản xem trước.
3. Kiểm tra tin có nhãn `[THỬ]`, đúng ngân hàng, chiều và số tiền, không có số dư nếu chưa cho phép. Kết quả phải là HTTP 2xx và mã Lark bằng `0`. Tin mẫu kiểm tra kết nối, không chứng minh bộ lọc sẽ khớp dữ liệu ngân hàng.
4. Mở **Lịch sử gửi đi** để xem kết quả các giao dịch được chuyển tiếp. Dùng **Lịch sử giao dịch** để đối soát, không lấy tin chat làm bằng chứng đã thanh toán.

## Xử lý lỗi

- **Không có Custom Bot:** kiểm tra loại nhóm, ứng dụng máy tính và quyền thêm bot với quản trị viên Lark.
- **Gửi thử bị khóa:** bot vẫn tắt. Không bật bot trên nguồn thật chỉ để thử.
- **HTTP thành công nhưng báo lỗi Lark:** xem mã trả về, đối chiếu cặp URL và khóa, trạng thái xác minh chữ ký, thời gian máy chủ và chính sách từ khóa của nhóm. Nếu thiếu mã xác nhận, không coi là thành công.
- **Tin thử đến nhưng giao dịch không đến:** so sánh mã ngân hàng, toàn bộ số tài khoản, chiều, tiền tố và mức tối thiểu. Hệ thống có thể thử lại khi gửi lỗi. Kiểm tra lịch sử trước khi gửi lại thủ công để tránh hai tin cho cùng khoản thu.

## Tắt và thay khóa

Chuyển bot về **Tạm tắt** trước khi thay đổi. Chọn **Sửa cấu hình**; để trống URL và khóa để giữ giá trị cũ khi chỉ sửa bộ lọc. Nếu thay URL và dùng chữ ký, phải nhập lại khóa tương ứng. Khi nghi ngờ lộ, thu hồi đường dẫn hoặc gỡ bot cũ trong Lark, tạo cặp mới rồi thử lại ở nhóm riêng. Không trông chờ tin cũ tự chuyển đến nhóm mới. Tắt bot không xóa tin đã đăng.

## Tài liệu chính thức

- [Lark: tạo Custom Bot, thiết lập bảo mật và chữ ký](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/bot-v3/use-custom-bots-in-a-group)
