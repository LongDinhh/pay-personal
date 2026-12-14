# Menu quản trị và tính năng tùy chọn

Trong **Cài đặt → Giao diện & tính năng**, chỉnh các mục hiện trên menu,
đổi thứ tự hoặc chọn mẫu **Bán hàng gọn**. Tổng quan và Cài đặt luôn có lối vào.
Cấu hình áp dụng cho giao diện quản trị của cửa hàng, không đổi quyền của thu ngân.
Ẩn menu không tắt điểm nhận tin, gửi webhook, API hay luồng thanh toán.
Các mục kỹ thuật vẫn truy cập được từ Cài đặt khi ẩn khỏi menu.

Công tắc tính năng nằm riêng với việc ẩn menu. Tắt module không xóa dữ liệu.
Thẻ tín dụng và Sổ tài sản mặc định tắt:

- **Thẻ tín dụng** là sổ nhập thủ công, không kết nối ngân hàng và không giữ số thẻ đầy đủ hoặc CVV.
  Không tự tạo bút toán, thanh toán dư nợ hoặc gửi thông báo.
- **Sổ tài sản** ghi vàng, bạc, ngoại tệ với số lượng và giá nhập tay.
  Không đồng bộ giá, giao dịch tài sản hoặc ghi vào sổ thu chi.

Hai sổ lưu riêng và hiện không nằm trong tệp sao lưu sổ giao dịch cũ.
Chúng không bị xóa khi ẩn menu hay tắt module; đừng coi bản sao lưu sổ giao dịch
là bản sao toàn bộ hai sổ mới.

Nguồn đối chiếu và đóng góp: [PR #5 của Nguyen Hieu](https://github.com/ptn1411/pay-personal/pull/5).
Phần mã chuyển thể có ghi đồng tác giả trên commit tương ứng; PR không được merge nguyên trạng.
