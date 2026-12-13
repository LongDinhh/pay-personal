# Telegram: nhận báo thu chi và bật lệnh khi cần

**Trạng thái: có sẵn trong Cài đặt cửa hàng.** Bot có hai chức năng độc lập về cách thiết lập: gửi thông báo từ Pay Personal sang Telegram và nhận lệnh từ Telegram. Nếu chỉ cần báo tiền về, dừng sau bước 2. Không cần tạo nơi nhận ở mục Báo đơn tự động.

## Trước khi kết nối

- Cần quyền sửa **Cài đặt cửa hàng**, một bot riêng và cuộc trò chuyện thử chỉ có người được phép xem thông tin. Bắt đầu bằng một chat riêng thay vì nhóm đông người.
- Bot có thể báo **cả thu và chi**. Tin giao dịch có thể chứa số tài khoản đầy đủ, tên người gửi, nội dung chuyển khoản, mã đơn, thời gian, ngân hàng và số tiền. Bộ lọc của các webhook khác không giới hạn bot này. Nếu nhóm chỉ được xem tin tóm tắt theo tài khoản, cân nhắc [Lark Custom Bot](./lark.md).
- Dùng bản Pay Personal thử tách khỏi giao dịch thật. Không chụp màn hình có mã bot, không dán mã vào trình duyệt, bot tra cứu ID hay công cụ trực tuyến. Mã bot khác mật khẩu tài khoản Telegram.

## 1. Tạo bot và xác định đúng nơi nhận

1. Trong Telegram mở [@BotFather chính thức](https://t.me/BotFather), gửi `/newbot`, đặt tên và tên người dùng theo hướng dẫn. Lưu Bot Token trong kho bí mật của cửa hàng.
2. Mở đúng bot vừa tạo, bấm **Start**. Nếu dùng nhóm, thêm bot vào nhóm thử, bảo đảm bot có quyền nhắn và gửi lệnh hướng đến bot như `/start@ten_bot_cua_ban`. Không cần trao quyền quản trị nhóm chỉ để nhận thông báo.
3. Dùng công cụ quản trị Bot API riêng của bạn để đọc `getUpdates` cho bot mới chưa có webhook. Trong đúng bản cập nhật vừa tạo, kiểm tra tên hoặc loại chat rồi lấy `message.chat.id` làm **Chat ID nhận tin**. Với nhóm, giữ cả dấu trừ. Lấy `message.from.id` của chính người thực hiện làm **User ID** nếu sau này cho phép ra lệnh. Hai số này có vai trò khác nhau.
4. Nếu bot đã dùng webhook, `getUpdates` không hoạt động. Không ngắt webhook của hệ thống khác để lấy ID. Dùng bot thử riêng hoặc lấy ID đã xác minh từ quản trị viên bot.

## 2. Bật báo thu chi

1. Vào **Cài đặt cửa hàng → Telegram & Loa đọc tiền**. Nếu tính năng loa đã tắt, tên thẻ là **Telegram**. Tìm **Nhận tin báo thu chi qua Telegram**.
2. Điền **Mã bot Telegram** và một **Chat ID nhận tin**. Với nhiều nơi nhận, dùng tối đa 10 ID cách nhau bằng dấu phẩy. Tất cả cùng nhận nội dung tương tự, không phải danh sách dự phòng.
3. Để lưu mà chưa gửi mẫu, đặt công tắc **Bật gửi tin nhắn báo biến động qua Telegram** theo trạng thái mong muốn rồi chọn **Lưu cài đặt** ở cuối trang. Chọn tắt nếu chưa kiểm tra xong người nhận.
4. **Lưu & Gửi tin nhắn thử vào Telegram** sẽ lưu token, danh sách chat và **bật gửi tự động**, kể cả khi công tắc trước đó đang tắt. Chỉ dùng trên môi trường thử khi mọi nơi nhận đã đồng ý. Nếu gửi lỗi, tải lại và kiểm tra trạng thái vì cấu hình có thể đã được lưu.
5. Kết quả mong đợi: từng chat nhận tin ACB **+150.000 đ**, người gửi `TEST PAY PERSONAL`, mã đơn kết thúc bằng `8888` và nội dung kiểm tra Telegram. Đây là tin mẫu, không phải khoản thu. Kiểm tra từng nơi trước khi thử lại vì một chat lỗi không ngăn chat khác nhận tin.

## 3. Bật điều khiển qua Telegram nếu cần

Webhook nhận lệnh là tùy chọn và cần địa chỉ Pay Personal HTTPS Telegram truy cập được. Lệnh có thể làm thay đổi sổ hoặc hiển thị báo cáo cho cả nhóm. Dùng bot riêng vì thao tác kết nối thay webhook và danh sách quyền đang có.

1. Sau khi đã lưu và bật thông báo, mở **Điều khiển qua Telegram Bot**. Bấm **Kiểm tra** để tải danh sách quyền hiện tại trước khi sửa.
2. Chat riêng chỉ chấp nhận chính chủ chat. Với bất kỳ nhóm nào, điền ít nhất một **User ID được phép ra lệnh trong nhóm**, tối đa 50 ID số dương, cách nhau bằng dấu phẩy. Đây là danh sách chung cho bot, không phân quyền riêng từng nhóm. Chỉ thêm người được phép thao tác.
3. Bấm **Kết nối webhook**, rồi **Kiểm tra**. Kỳ vọng thấy “Bot đang hoạt động”. Trong chat thử, người được phép gửi `/menu`. Kết quả là bảng chọn thao tác của Pay Personal. Không cần nhập khoản thu chi để kiểm tra.
4. Đổi token, danh sách Chat ID hoặc tên miền thì kiểm tra và thiết lập lại quyền. Nút **Kiểm tra** chỉ kiểm tra webhook điều khiển, không thay thế việc xác nhận chat đã nhận thông báo.

## Thử cục bộ và xử lý lỗi

Không có bot thật vẫn có thể chạy từ thư mục dự án đã cài phụ thuộc:

```sh
pnpm exec vitest run test/telegram-bot.test.ts
```

Bài thử kiểm tra xử lý Chat ID, diễn giải số tiền và báo cáo. Không chứng minh Telegram đã giao tin.

- **Không thấy bot hoặc không có tin:** kiểm tra đã bấm Start, bot còn trong nhóm, có quyền gửi và dấu trừ của Chat ID. Phân biệt ID của người với ID của nhóm.
- **Nút kết nối bị khóa:** lưu token, Chat ID, trạng thái bật trước. Nếu vẫn lỗi, kiểm tra HTTPS và danh sách User ID của nhóm.
- **Nhận tin nhưng không nhận lệnh:** xác nhận đúng bot, chat và người gửi đã được phép; kiểm tra webhook của đúng tên miền. Không dùng lệnh ghi sổ để thử lặp.

## Ngắt và đổi token

Nếu đã bật điều khiển, bấm **Ngắt webhook** khi token cũ còn hiệu lực. Sau đó tắt gửi báo biến động và **Lưu cài đặt**. Ngắt riêng webhook không tắt tin đi. Khi token lộ, thu hồi ngay tại BotFather, cấp lại và lưu token mới. Xác nhận lại từng Chat ID và quyền lệnh trước khi bật. Nếu ngừng hẳn, xóa thông tin đã lưu và gỡ bot khỏi nhóm. Tin đã gửi vẫn ở Telegram.

## Tài liệu chính thức

- [Telegram: tạo và quản lý token bot](https://core.telegram.org/bots/tutorial)
- [Bot API: getUpdates](https://core.telegram.org/bots/api#getupdates), [sendMessage](https://core.telegram.org/bots/api#sendmessage) và [setWebhook](https://core.telegram.org/bots/api#setwebhook)
- [Telegram: bot nhận được tin nhắn nào trong nhóm](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get)
