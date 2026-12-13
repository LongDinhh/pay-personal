# Thu ngân cá nhân · thử nghiệm TypeScript

Đây là lát cắt **chỉ xem tiền vào**, không phải bước chuyển đổi cổng thu ngân. Mặc định tắt. Không thay đổi `/staff/<mã>`, `/api/staff/feed`, quyền của liên kết chung, WebSocket hay Web Push. Quyền của tài khoản cá nhân **không thu hẹp** những quyền khác người đó đã có, ví dụ quyền từ liên kết chung hoặc phiên Admin. Không đưa liên kết chung hay đăng nhập Admin trên thiết bị được giao cho thu ngân.

## Dùng trên bản thử nghiệm riêng

1. Dùng D1 tách biệt, migration `0016_staff_accounts.sql` (cũng có tự khởi tạo), bật biến Worker `STAFF_ACCOUNTS_ENABLED=true`. Không dùng mật khẩu thật hay dữ liệu thật khi kiểm thử. Dùng HTTPS ngoài localhost.
2. Admin vào **Cài đặt cửa hàng → Thu ngân & Bảo mật → Tài khoản thu ngân cá nhân**. Tạo tên đăng nhập, mật khẩu tạm và chọn từng tài khoản. Bỏ trống nghĩa là không xem được gì. Ví dụ: giao VCB #1 cho Lan, VCB #2 cho Minh dù cả hai cùng đuôi 6789.
3. Trên **/staff**, nhân viên nhập mật khẩu tạm, đổi sang mật khẩu khác rồi đăng nhập lại. Phiên đầu giới hạn 15 phút và chỉ cho đổi mật khẩu, xem trạng thái hoặc đăng xuất. Phiên thường tối đa 12 giờ. Không lưu mật khẩu hay mã phiên vào localStorage. Cookie riêng, HttpOnly, SameSite=Strict, chỉ gửi đến /api/staff, có Secure trên HTTPS.
4. Gửi dữ liệu tổng hợp qua cổng thử nghiệm đã xác thực. Màn hình tải 50 dòng mỗi lần. **Mới nhất** tải lại, **Cũ hơn** xem trang trước; khi mở trang có tự kiểm tra sau 30 giây. Ẩn dữ liệu khi chuyển nền hoặc mất mạng. Việc thu hồi chặn yêu cầu tiếp theo, không cam kết xóa tức thì nội dung đã hiển thị.
5. Admin làm mới danh sách, mở tên nhân viên để sửa quyền, thu hồi một phiên hoặc mọi phiên, đặt lại mật khẩu tạm hoặc khóa tài khoản. Đổi quyền hay đặt lại mật khẩu sẽ đăng xuất mọi phiên của người đó. Tài khoản ngân hàng giữ nguyên quyền thì giữ thời điểm cấp; bỏ rồi thêm lại tính lại từ lúc cấp mới. Khóa tài khoản là vĩnh viễn trong bản thử nghiệm.

## Phạm vi và giới hạn

- Bằng chứng nội bộ chỉ được ghi cho giao dịch mới tại cổng webhook/email đã xác thực hoặc thư tiếp nhận qua Worker sau kiểm tra hiện có. Không phải bằng chứng xác nhận độc lập của ngân hàng. Chỉ lấy ghi có dương khớp duy nhất theo ngân hàng và số đầy đủ từ 7 chữ số, trước khi thay bí danh hoặc số bị che. Không lấy dòng cũ, bút toán tay, công nợ, nhập sao kê, dữ liệu mô phỏng, kênh universal hay kết quả chạy lại parser.
- Phải khớp với bản ghi gốc, ID và số tài khoản được giao. Giờ giao dịch và giờ tiếp nhận đều không được sớm hơn thời điểm cấp. Nếu không có giờ ngân hàng, dùng thời điểm tiếp nhận theo pipeline hiện tại. Không gửi số dư, nội dung, người gửi hay dữ liệu thô cho nhân viên. Xóa giao dịch, sự kiện gốc hoặc tài khoản ngân hàng cũng xóa bằng chứng liên quan.
- Các endpoint mới: `/api/staff/auth/{login,me,password,logout}`, `/api/staff/history`, `/api/admin/staff/users` và `/api/admin/staff/users/{id}/{grants,revoke,reset-password,disable}`.
- Chưa gồm hạn dùng theo người, giới hạn thiết bị, nhật ký quản trị, phục hồi dữ liệu nhân viên, phân quyền từng cột, mẫu quyền, đối soát thủ công, báo cáo, xuất Excel, QR, loa, WebSocket/Push cá nhân hoặc triển khai Rust. Không dùng để thay thế cổng cũ trên môi trường thật.
