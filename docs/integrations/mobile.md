# Cài Pay Personal lên điện thoại và nhận thông báo

**Trạng thái: ứng dụng web cài được (PWA), có Web Push trên thiết bị hỗ trợ.** Bạn mở Pay Personal từ biểu tượng trên màn hình chính. Không có tệp APK, ứng dụng App Store hay Google Play cần tải. Cài ứng dụng không tự bật thông báo và không biến điện thoại thành nguồn đọc SMS ngân hàng.

## Chuẩn bị

- Địa chỉ HTTPS chính xác của cửa hàng và quyền đăng nhập phù hợp. Mở trực tiếp trong Safari hoặc Chrome, không cài từ cửa sổ nhúng trong ứng dụng chat. Dùng máy riêng có khóa màn hình.
- Để nhận thông báo cần mạng, trình duyệt có Service Worker, Push API và quyền hiện thông báo. Trên iPhone và iPad, cần iOS hoặc iPadOS từ 16.4 và mở ứng dụng đã thêm vào màn hình chính.
- Thông báo có thể hiện số tiền, ngân hàng, mã đơn và một phần nội dung chuyển khoản hoặc tên người gửi. Đặt chế độ chỉ hiện bản xem trước khi mở khóa nếu người khác có thể nhìn màn hình. Không đăng nhập quản trị trên máy dùng chung của thu ngân.

## 1. Cài ứng dụng

### Android với Chrome

1. Mở Chrome ở chế độ thường, truy cập đúng trang Pay Personal của cửa hàng. Kiểm tra tên miền trước khi đăng nhập.
2. Nếu thấy **Cài ứng dụng về máy** trong thanh điều hướng Pay Personal, bấm nút và xác nhận cài. Nếu không có, mở menu ba chấm của Chrome, chọn **Cài đặt và tạo lối tắt → Cài đặt**. Một số phiên bản hiển thị **Thêm vào màn hình chính → Cài đặt**.
3. Mở biểu tượng Pay Personal vừa tạo. Kỳ vọng ứng dụng có cửa sổ riêng. Nếu chỉ mở tab Chrome, kiểm tra xem bạn đã tạo lối tắt thay vì cài ứng dụng hay chưa.

### iPhone hoặc iPad với Safari

1. Mở đúng trang bằng Safari. Nút **Cài ứng dụng về máy** trên iOS chỉ gợi ý thao tác, không tự cài.
2. Chọn **Chia sẻ → Thêm vào Màn hình chính**. Nếu cần, mở menu thêm tác vụ của Safari để tìm nút Chia sẻ. Bật **Mở dưới dạng ứng dụng web** nếu có, kiểm tra tên rồi chọn **Thêm**.
3. Rời Safari, chạm biểu tượng trên màn hình chính và đăng nhập lại nếu được hỏi. Bật Push từ cửa sổ này, không phải tab Safari ban đầu.

## 2. Chọn đúng vai trò

### Chủ cửa hàng

1. Trong Pay Personal, mở **Loa đọc tiền về → Điều khiển loa & Giọng đọc → Thông báo đẩy màn hình khoá**.
2. Chọn **Bật thông báo màn hình khoá** rồi **Cho phép** ở hộp thoại hệ điều hành. Khi đăng ký xong, nút chuyển thành **Đang bật · Tắt Push**.
3. Nếu cần đọc tiền thành tiếng khi ứng dụng đang mở, thiết lập loa riêng và bấm **Phát thử**. Chuông, giọng đọc và thông báo đẩy là các tính năng khác nhau. Không trông chờ loa web luôn đọc khi máy đang khóa.

### Thu ngân

Mở đúng trang dành cho quầy mà chủ cửa hàng cấp, không chia sẻ đường dẫn này. Nếu trình duyệt hỗ trợ, chọn **Bật báo màn hình khoá** trên trang thu ngân. Khi thành công, nút hiện **Push khoá màn hình: Đang bật**. Vai trò thu ngân chỉ nhận khoản vào thuộc phạm vi ngân hàng được phép. Không dùng chung hồ sơ trình duyệt với quản trị viên. Nếu biểu tượng PWA mở màn hình quản trị, quay về trang quầy được cấp, không mượn tài khoản chủ cửa hàng.

## 3. Kiểm tra an toàn

1. Mở lại từ biểu tượng, kiểm tra đúng cửa hàng và vai trò, rồi kiểm tra trạng thái Push. Dừng ở đây nếu không muốn gửi thông báo ra thiết bị.
2. Chỉ trên môi trường thử và khi mọi người liên quan đã đồng ý, quản trị viên bấm **Gửi thử Push**. Nút này có thể gửi đến **nhiều thiết bị quản trị đã đăng ký**, không chỉ điện thoại đang cầm. Nó không phải phép thử cho máy thu ngân.
3. Trên máy thử, kiểm tra thông báo có tiêu đề **+150.000 đ** kèm tên cửa hàng và nội dung kiểm tra Web Push. Chạm vào sẽ mở mục loa. Không ghi nhận đây là khoản thu. Số thiết bị được báo đã gửi không bảo đảm hệ điều hành đã hiển thị thông báo.
4. Khi vận hành, chỉ xác nhận thanh toán sau khi đối chiếu giao dịch và đơn. Không dùng ảnh thông báo hay dữ liệu cũ lúc mất mạng làm căn cứ giao hàng.

Để kiểm tra tài nguyên PWA không gửi thông báo, từ thư mục dự án đã cài phụ thuộc chạy:

```sh
pnpm exec vitest run test/pwa.test.ts
```

Bài thử kiểm tra tệp mô tả ứng dụng, biểu tượng và hành vi liên quan trong dự án; vẫn cần thử trên từng thiết bị mục tiêu.

## Khi không có thông báo

- **Không thấy nút cài:** kiểm tra ứng dụng đã cài chưa, tên miền HTTPS và trình duyệt đang dùng. Trên iOS, mở từ biểu tượng sau khi thêm vào màn hình chính.
- **Trình duyệt không hỗ trợ hoặc nút chờ lâu:** cập nhật hệ điều hành, mở lại trên trình duyệt đầy đủ. Nhờ người quản lý kiểm tra trang có tải được `/sw.js` và `/manifest.webmanifest` từ đúng tên miền.
- **Đã từ chối quyền:** trong cài đặt thông báo của thiết bị hoặc quyền trang web của Chrome, cho phép lại rồi trở về ứng dụng bật Push. Kiểm tra chế độ Tập trung, Không làm phiền, tiết kiệm pin và kết nối mạng.
- **Máy thu ngân không nhận:** kiểm tra trang quầy còn được cấp quyền, loại giao dịch và ngân hàng. Không mở rộng quyền của thu ngân để khắc phục lỗi trình duyệt.

## Tắt, gỡ hoặc đổi máy

Trên từng máy, bấm **Đang bật · Tắt Push** hoặc **Push khoá màn hình: Đang bật** để hủy đăng ký, sau đó đăng xuất. Có thể tắt quyền thông báo trong hệ điều hành, gỡ ứng dụng trên Android hoặc xóa ứng dụng web khỏi màn hình chính iOS. Nếu mất máy, yêu cầu chủ cửa hàng thu hồi phiên hoặc thay đường dẫn quầy đã cấp. Trên máy mới, cài lại và cấp quyền từ đầu. Không cần sao chép khóa máy chủ hay thông tin đăng ký Push giữa các máy.

## Tài liệu chính thức

- [Chrome: cài và gỡ ứng dụng web trên Android](https://support.google.com/chrome/answer/9658361?hl=vi&co=GENIE.Platform%3DAndroid)
- [WebKit: thêm ứng dụng vào màn hình chính và nhận Web Push trên iOS, iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
