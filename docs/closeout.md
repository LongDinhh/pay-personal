# Chốt ca theo tài khoản

Trong trang quản trị, mở **Lịch sử giao dịch → Chốt ca**. Chọn tài khoản đã lưu, giờ bắt đầu và kết thúc theo giờ Việt Nam, rồi bấm **Xem ca**. Đây là báo cáo đọc từ sổ, **không khóa sổ**, không phát loa và không đổi trạng thái đơn. Không cấp báo cáo này cho nhân viên vì có cả tiền ra.

- Khoảng thời gian tính từ lúc bắt đầu, không tính mốc kết thúc. Ca 22:00–02:00 chọn ngày hôm sau ở ô kết thúc. Lúc 02:00 thuộc ca sau. Dùng giờ giao dịch đã lưu, nếu thiếu dùng giờ ghi nhận. Mốc UTC và mốc có độ lệch múi giờ được đưa về cùng UTC trước khi so sánh.
- Chỉ chọn đúng mã ngân hàng và toàn bộ số tài khoản hiện lưu, giữ số 0 đầu. Không đoán theo đuôi số, nội dung, mã đơn hay tài khoản mặc định. Chưa truy vết lịch sử thay đổi số tài khoản theo ID. Chỉ những bí danh đã được quy về số tài khoản khi ghi nhận mới khớp.
- Mỗi dòng nguồn `email` hoặc `webhook` có số tiền dương và không bị ẩn được tính một lần. Hai lần chuyển cho một mã đơn vẫn là hai lượt, bất kể đơn đã đủ tiền hay báo đơn thành công. Không tính nguồn `manual`, `debt`, `import`, `simulation` hay nguồn khác. Không cộng thêm biên lai hoặc tổng trên link thu tiền.
- Nhãn nguồn cho biết **cách hệ thống ghi nhận**, không xác minh độc lập với ngân hàng. Dữ liệu thử cũ từng lưu dưới nhãn email/webhook có thể vẫn xuất hiện. Kiểm tra và ẩn dòng thử khỏi báo cáo trước khi chốt ca.
- Tiền vào, tiền ra và số lượt tính trên toàn khoảng, không chỉ trang đang xem. Chênh lệch là tiền vào trừ tiền ra, không phải số dư tài khoản hoặc lợi nhuận. Mỗi lần xem, chuyển trang hoặc xuất tệp đều đọc lại sổ; nếu sổ vừa thay đổi, bấm **Xem ca** để cập nhật.
- **Xuất toàn bộ ca (CSV)** xuất đúng bộ lọc của ca, độc lập với trang. Tối đa 5.000 dòng mỗi lần; vượt ngưỡng phải chia nhỏ theo mốc giờ liền nhau. Khi mở bảng tính, chọn kiểu văn bản cho cột số tài khoản và mã tham chiếu để giữ số 0 đầu.

## API quản trị

- `GET /api/closeout?account_id=1&from=2026-12-12T22:00&to=2026-12-13T02:00&page=1&limit=25`
- `GET /api/closeout/export.csv?account_id=1&from=2026-12-12T22:00&to=2026-12-13T02:00`

Hai mốc là giờ Việt Nam dạng `YYYY-MM-DDTHH:mm[:ss]`, không truyền hậu tố múi giờ. Phân trang từ 1, mặc định 25 dòng, tối đa 100. CSV dùng UTF-8 BOM, hai cột tiền dạng số VND. Tham số không hợp lệ trả 400, chưa xác thực 401, tài khoản không tồn tại 404, CSV quá giới hạn 413. Không cần migration mới.

Kiểm thử: `pnpm exec vitest run test/closeout.test.ts` (Worker TypeScript và SQLite tạm).
