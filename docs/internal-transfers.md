# Chuyển tiền nội bộ

Vào **Cài đặt → tab Parser → Chuyển tiền nội bộ**, tạo nhóm và chọn các tài khoản ngân hàng đã đăng ký bằng số đầy đủ. Một tài khoản chỉ thuộc một nhóm. Để ngừng dùng một nhóm, tắt tự ghép và bỏ chọn các tài khoản; các cặp đã xác nhận vẫn giữ lịch sử. Khi sửa số tài khoản, kiểm tra và lưu lại thành viên nhóm.

- Hai vế phải là ghi nợ và ghi có VNĐ, cùng số tiền, khác tài khoản trong cùng nhóm, cách nhau không quá cửa sổ của nhóm (mặc định 5 phút).
- Tự xác nhận mặc định tắt. Khi bật, chỉ giao dịch mới sau lần bật hoặc đổi thành viên/cửa sổ mới đủ điều kiện. Cần số tài khoản đầy đủ do đường nhận thông báo ghi nhận trên cả hai vế và mã tham chiếu đủ mạnh hoặc cả hai nội dung cùng chỉ rõ số tài khoản đối ứng theo đúng vai trò. Không dùng tên hoặc bốn số cuối để tự xác nhận.
- Cron hiện tại quét hai giờ gần nhất theo ngày giao dịch, đợi ít nhất một cửa sổ tính từ thời điểm giao dịch và ghi nhận muộn hơn. Thứ tự nhận không quan trọng. Thông báo tới rất trễ hoặc nằm ngoài phạm vi này nên đối soát bằng xem trước lịch sử. Không thể tự xác nhận một vế chưa đến. Nhiều ứng viên hoặc bằng chứng yếu chỉ được đề xuất để xem xét.
- **Xem trước → Tạo đề xuất → Xác nhận**. Mỗi lượt tối đa 31 ngày và có giới hạn số giao dịch/ứng viên; chia nhỏ phạm vi nếu được yêu cầu. Xem trước không thay đổi sổ. Xác nhận ẩn cả hai vế khỏi thu và chi, không thay đổi số dư, thông báo, liên kết thanh toán hay giao dịch gốc. Phí ngân hàng ghi riêng vẫn là chi phí.
- **Hủy ghép** phục hồi trạng thái hiển thị trước khi ghép. Một cặp đã từ chối không được hệ thống đề xuất lại. Nếu cần sửa số tiền, chiều, ngày hoặc tài khoản của một vế, hủy ghép trước.
- MCP có sáu công cụ: `manage_account_groups`, `list_internal_transfers`, `reconcile_internal_transfers`, `confirm_internal_transfer`, `reject_internal_transfer`, `update_transaction_report_visibility`. Áp dụng đề xuất cần gửi lại `preview_revision` và `preview_fingerprint` từ đúng phạm vi đã xem trước. Mọi thao tác ghi dùng quyền ghi MCP hiện có.

## Migration và rollout

`0018_internal_transfers.sql` chỉ tạo bảng/index; Worker bootstrap cài trigger sau khi bảo đảm cột `exclude_from_report` có trên D1 cũ. Nhóm, thành viên và cặp chuyển nội bộ nằm trong bản sao sổ; bằng chứng từ webhook là dữ liệu vận hành, không được tái tạo từ bản sao. Kích hoạt bằng một nhóm thử nghiệm, giữ tự ghép tắt đến khi xem lại các cặp đầu tiên. Nếu cần rollback nghiệp vụ, tắt tự ghép, hủy các cặp đã xác nhận cần trả lại báo cáo, và chỉ sau đó mới cân nhắc hạ phiên bản; không xóa bảng khi cặp đã ghép vẫn cần khả năng hoàn tác.

Chạy `pnpm test`, `pnpm run build` và, trên D1 cục bộ trống, `pnpm db:migrate:local`. Không chạy migration remote hoặc deploy để kiểm thử tính năng này.
