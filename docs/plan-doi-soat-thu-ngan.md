# Pay Personal | Kế hoạch triển khai và nghiệm thu

**Mốc đối chiếu:** [TypeScript · main · 93a81ec](https://github.com/ptn1411/pay-personal/tree/93a81ec8019d87e0df61fa9867e48666caac1fba) và [Rust · feat/rust-worker · a47869c](https://github.com/ptn1411/pay-personal/tree/a47869cc2c72cf996ab6ab013af5602ccf3b4034). Cả hai khai báo phiên bản 1.4.0 và có migration đến `0014_admin_passkeys.sql`. Dùng mã commit, không dùng mỗi số phiên bản, để xác định bản cần kiểm tra.

**Mục tiêu:** một khoản ngân hàng ghi có chỉ được tính một lần, đúng tài khoản, đúng đơn và đúng ngày Việt Nam. Mỗi thu ngân chỉ thấy phần được giao. Cuối ngày, có thể lần theo từng khoản từ báo cáo đến giao dịch gốc và đối chiếu tệp xuất.

Đây là kế hoạch và tiêu chí đạt, không phải biên bản kiểm thử hay lệnh triển khai. Chỉ làm trên bản sao mã nguồn và dữ liệu giả. Không thay đổi D1 thật, khóa, cấu hình cửa hàng, webhook, thiết bị hoặc phiên đăng nhập thật. Phát hành và chuyển quầy là quyết định riêng sau khi chủ hệ thống duyệt.

## 1. Phạm vi và thứ tự

| Thứ tự | Phần việc và đầu ra độc lập | Điều kiện chuyển bước |
| --- | --- | --- |
| 0 | Cố định hai commit, hai D1 thử nghiệm độc lập, bộ mẫu và số liệu trước nâng cấp. Chặn kết nối ra ngoài khi dùng dữ liệu giả. | Khôi phục thử được, biết từng bảng nào có và không có trong bản sao. |
| A | Ghi nhận đúng tài khoản và phân bổ từng khoản cho link. Chuẩn hóa thời gian, loại trùng, xử lý sửa và gửi lại. Migration 0015. | A1–A6 đạt; tổng trên link truy ngược được về các khoản thành phần hoặc có cờ chờ kiểm tra. |
| B | Danh tính nhân viên, quyền theo ID tài khoản, phiên riêng và luồng nhận tiền tối thiểu. Migration 0016 trên TypeScript, mặc định tắt. | B1–B5 đạt trước khi chuyển quầy. Kênh chưa kiểm soát được phải đóng, không dùng mã chung để thay thế. |
| C | Đối chiếu cuối ngày theo giờ Việt Nam và xuất đủ CSV. Có thể phát triển song song với B sau khi thống nhất thời gian, tài khoản ở A. | C1–C5 đạt. Phần dành cho nhân viên chỉ mở khi kiểm tra quyền bên B cũng đạt. |
| D | Kiểm tra Rust trên cùng dữ liệu chuẩn, so sánh từng kết quả và ràng buộc phát hành với đúng commit. | D1–D4 đạt. Một lần build thành công không thay cho nghiệm thu hai Worker. |

Lấy TypeScript làm chuẩn nghiệp vụ trước. Có thể làm song song các bản thử Rust, nhưng chưa chuyển lưu lượng sang Rust khi chưa đạt các điều kiện ổn định của `main`. Tách thay đổi dữ liệu, xác thực, báo cáo và CI thành các phần có thể dừng riêng.

**Đã có trong mã nền:** sao lưu sổ cục bộ, mã hóa, S3/R2, xem trước khôi phục, nhập CSV/XLSX, lọc nhiều thẻ và tùy chỉnh giao diện. Không lập lại một dự án sao lưu mới. Cần mở rộng và kiểm chứng tương thích cho dữ liệu mới. Tài liệu kho mã ghi nhận thử R2 trước đây; không suy ra AWS S3, tải đồng thời hoặc bản thay đổi này đã đạt. Xem [kế hoạch main, dòng 14–33, 59–103 và 207–224](https://github.com/ptn1411/pay-personal/blob/93a81ec/docs/release-plan-v1.5-v1.6.md#L14-L33) và [sổ Rust](https://github.com/ptn1411/pay-personal/blob/a47869c/docs/rust-ledger-parity.md#L15-L27).

## 2. A | Phân bổ chính xác và chống trùng

**Vấn đề ở mốc gốc.** Cách tìm link theo mã đơn hoặc từ trong mô tả rồi cộng vào `paid_amount` và lưu một `matched_tx_id` không đủ biểu diễn nhiều lần trả. Một giao dịch có thể đúng mã nhưng vào tài khoản khác. Khi sửa lần trả đầu, không thể dựa riêng vào ID cuối. Đối chiếu [TS: db.ts, phần sửa giao dịch](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/db.ts#L1997-L2046), [phần khớp link](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/db.ts#L2926-L2998), [bộ nhận tin](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/pipeline.ts#L427-L560) và [Rust: links_accounts.rs](https://github.com/ptn1411/pay-personal/blob/a47869c/crates/pay-core/src/db/links_accounts.rs#L623-L701).

### Hợp đồng dữ liệu và migration 0015

Tên dưới đây mô tả vai trò, không bắt buộc tên SQL của bản vá. Hai nhánh phải thống nhất số migration, cấu trúc, chỉ mục và dữ liệu có thể đọc qua lại.

- **Giao dịch gốc:** giữ ID, ngân hàng, số tài khoản dạng chuỗi có số 0 đầu, số tiền nguyên VND, chiều tiền, nguồn và mã tham chiếu. Chuẩn hóa giờ ngân hàng về UTC đúng một lần. Nếu thiếu giờ, giữ thời điểm nhận đầu tiên và nhãn nguồn thời gian; không thay bằng giờ xử lý lại. Giờ đã có `Z` hay độ lệch múi giờ thì không nối thêm `+07:00`.
- **Nhận diện tài khoản:** xét toàn bộ tài khoản đã lưu theo ngân hàng, số đầy đủ và bí danh hợp lệ trước khi lọc theo người xem. Số che chỉ được tự nhận khi có đủ bằng chứng và đúng một ứng viên. Không chọn theo tài khoản mặc định, số tiền hoặc quyền của người đang xem. Khi mơ hồ, lưu lý do để Admin xử lý; tách trạng thái chưa xác định tài khoản khỏi trạng thái đã rõ tài khoản nhưng chưa rõ đơn.
- **Sổ phân bổ:** liên kết ID giao dịch với ID link, tài khoản nhận và số tiền. Giai đoạn đầu mỗi giao dịch chỉ có tối đa một phân bổ hiệu lực; một link có nhiều giao dịch. Đặt ràng buộc duy nhất tại D1, chỉ mục theo link và giao dịch. Việc chia một lần chuyển cho nhiều đơn nằm ngoài giai đoạn này.
- **Khớp và tính lại:** chỉ tự ghép khoản ghi có dương từ nguồn ngân hàng được chấp nhận với đúng tài khoản và đúng mã đơn độc lập, không ghép trùng chuỗi con. Khi có nhiều mã hợp lệ, sai tài khoản hoặc link đã hủy, giữ tiền trong sổ đúng tài khoản nhưng không tự ghi nhận cho đơn. Khoản đến muộn cần trạng thái và quy tắc rõ ràng, không tự mở lại đơn đã hủy. Không dùng ảnh biên lai, bút toán công nợ, ghi tay hay nhập lại sao kê như một thông báo ngân hàng mới.
- **Ghi một lần:** kiểm tra ID sự kiện theo kênh, sau đó đối chiếu mã tham chiếu đáng tin cậy trong phạm vi ngân hàng và tài khoản. Hai lần chuyển bằng tiền nhau, khác tham chiếu, không phải một lần. Khi thiếu căn cứ, đánh dấu nghi trùng thay vì âm thầm xóa. Dùng cùng quy tắc cho xem trước, ghi thật và xử lý lại. Bảo vệ việc ghi đồng thời bằng ràng buộc D1 và lô ghi nguyên tử đã kiểm chứng; không chỉ kiểm tra trước rồi cộng số tiền.
- **Cập nhật:** tính tổng từ phân bổ còn hiệu lực sau thêm, sửa, hủy liên kết hoặc chuyển đơn, kể cả cả hai link cũ và mới. `paid_amount`, `matched_tx_id` và `paid_at` chỉ là trường tương thích. Cho đơn có số tiền cố định, lần lượt phân biệt chưa nhận, thiếu, đủ và dư. Giữ quy tắc riêng của link số tiền mở. Không phát lại loa, tin nhắn hay webhook do chạy bù lịch sử.
- **Dữ liệu cũ:** không suy diễn toàn bộ tiền đã trả từ ID cuối. Chỉ dựng lại phân bổ có bằng chứng duy nhất, đối chiếu với tổng cũ. Với số dư chưa giải thích được, giữ nguyên mốc cũ và gắn cờ chờ Admin; không vừa cộng số dư cũ vừa cộng lại các dòng đã dựng. Chạy theo lô có mốc tiếp tục, lặp lại an toàn và không ghi đè quyết định thủ công.

### Nghiệm thu A

| Mã | Dữ liệu và thao tác | Kết quả phải có |
| --- | --- | --- |
| A1 | Hai tài khoản VCB A/B cùng đuôi 6789. Đơn 150.000 ₫ của A nhận 100.000 ₫ rồi 50.000 ₫. | Hai lần trả, lần đầu thiếu 50.000 ₫, lần sau đủ. B không nhận dòng nào. |
| A2 | Chuyển đúng mã đơn A vào B; thử số bị che khớp cả A và B, mã gần giống và hai mã trong một tin. | Không cộng nhầm cho A. Khoản rõ B vẫn ở B. Khoản mơ hồ chỉ Admin thấy trong hàng chờ. |
| A3 | Nhận lại cùng tin, nhận chéo hai kênh cùng tham chiếu, gửi đồng thời; thêm hai lần chuyển cùng số tiền nhưng khác tham chiếu. | Cùng sự kiện chỉ ghi một lần. Hai lần chuyển hợp lệ vẫn có hai dòng. Trùng tham chiếu trên tài khoản khác không bị gộp mù. |
| A4 | Sửa lần đầu của A1 thành 80.000 ₫, sau đó bỏ liên kết hoặc chuyển sang đơn khác. | Tổng lần lượt là 130.000 ₫ rồi 50.000 ₫ trên link cũ. Link mới chỉ tăng đúng một lần nếu hợp lệ. Không giữ mốc đã trả đủ sai. |
| A5 | Thử khoản dư, link hủy, tiền ra, tiền ghi tay, công nợ, ảnh biên lai, sao kê nhập lại và lỗi giữa lô ghi. | Không phát sinh xác nhận sai hoặc ghi dở dang. Đơn 150.000 ₫ nhận 160.000 ₫ thể hiện dư 10.000 ₫. |
| A6 | Nâng từ 0014 có nhiều đợt trả, chạy lại, dừng rồi tiếp tục; so giờ có múi giờ, giờ địa phương và thiếu giờ. | Không mất dòng, không đổi tổng âm thầm, không dịch giờ hai lần. Liệt kê chênh lệch còn chờ, không phát lại sự kiện lịch sử. |

## 3. B | Thu ngân đích danh theo từng tài khoản

Mốc gốc lọc theo ngân hàng, chưa đáp ứng việc giao hai số tài khoản cùng ngân hàng cho hai người khác nhau. Xem [TS: xác minh mã cũ](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/index.ts#L762-L785), [danh sách và kết nối trực tiếp](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/index.ts#L1645-L1692), [Rust: staff.rs](https://github.com/ptn1411/pay-personal/blob/a47869c/crates/pay-worker/src/routes/staff.rs#L79-L143) và [kế hoạch nhân viên](https://github.com/ptn1411/pay-personal/blob/93a81ec/docs/staff-permissions-plan.md#L22-L108).

### Migration 0016 và luồng tối thiểu

1. **Danh tính:** tên đăng nhập duy nhất sau chuẩn hóa, mật khẩu băm, trạng thái, cờ buộc đổi mật khẩu đầu tiên, hạn sử dụng và phiên có thể thu hồi. Tách cookie nhân viên và Admin. Kiểm tra cùng nguồn, giới hạn thử đăng nhập, bảo vệ cookie và chỉ lưu định danh phiên đã băm nếu dùng phiên lưu tại máy chủ. Không ghi mật khẩu, mã chung hoặc giá trị cookie vào nhật ký.
2. **Quyền:** mỗi cặp nhân viên và ID tài khoản có tối đa một quyền hiện hành, kèm mốc cấp và khoảng lịch sử. Chưa giao tài khoản nghĩa là không có dữ liệu. Mặc định tính từ lúc được cấp. Cấp lại dùng mốc mới. Ngoại lệ chỉ có hiệu lực trên tài khoản đã giao. Nếu đổi số nhận, không được vô tình trao lịch sử của tài khoản cũ cho người mới.
3. **Dữ liệu:** tái sử dụng kết quả nhận diện ở A. Nếu cần bảng đối soát tài khoản riêng, có đúng một kết quả hiện hành cho mỗi giao dịch. Tách người xử lý, lý do, giờ xác nhận và phiên bản thay đổi khỏi giờ ngân hàng. Hai quản trị viên xử lý cùng lúc chỉ một quyết định được chấp nhận, thao tác lặp cùng kết quả không thêm khoản thu.
4. **Kiểm tra phía máy chủ:** xác minh phiên, trạng thái, tài khoản, quyền thao tác, mốc lịch sử rồi mới tìm kiếm, tính tổng, phân trang và chọn trường trả về. Chỉ tiền ngân hàng ghi có hợp lệ. Loại số dư, dữ liệu thô, tiền ra và trường bị ẩn kể cả khi nằm trong mô tả. Không dùng quyền Admin làm phương án thay thế ở đường dẫn nhân viên.
5. **Bàn giao:** Admin tạo, giao tài khoản, đặt lại mật khẩu, khóa và thu hồi phiên. Nhân viên đăng nhập tại `/staff`, đổi mật khẩu tạm, xem tiền vào và đăng xuất. Cho phép vô hiệu hóa cả cổng nếu chưa bảo đảm mọi kênh. Giữ nguyên đăng nhập quản trị, Google và passkey.

**Phân kỳ để không làm gián đoạn quầy:** bản thử TypeScript đặt chế độ tài khoản đích danh ở trạng thái tắt mặc định. Khi Admin bật để thử, luồng riêng tại `/staff` dùng phiên nhân viên, còn đường dẫn cũ dùng mã chung tiếp tục hoạt động cho đến thời điểm chuyển đổi. Hai luồng không cấp quyền chéo. Đây chỉ là giai đoạn tương thích: khi mã chung vẫn hoạt động, chưa thể bảo đảm toàn bộ cửa hàng đã được phân quyền theo người. Chưa dùng cho dữ liệu thật cần tách biệt. Chuyển chức năng nhân viên sang Rust và hoàn tất kiểm tra tương đương là việc tiếp theo, không mặc định có trong bản thử.

**Chuyển quầy an toàn ở đợt sau:** chuẩn bị người và quyền trước, thử trên quầy mẫu tách biệt. Khi chuyển, bỏ mã khỏi URL cũ `/staff/<mã>` và chuyển về màn đăng nhập, vô hiệu hóa mã cũ ở máy chủ trên mọi đường dẫn và mọi cách truyền. Đóng WebSocket phiên cũ, bỏ đăng ký push dùng chung, dừng loa đang chờ, xóa dữ liệu tạm và buộc đăng nhập lại. Không giữ chế độ cho phép cả mã cũ lẫn tài khoản mới sau chuyển đổi. Nếu chưa xử lý được WS, push, biên lai hoặc API xuất tệp thì từ chối các kênh đó, không chỉ ẩn nút.

**Giai đoạn sau:** mẫu quyền có phiên bản, xem trước chỉ đọc, giới hạn thiết bị, nhật ký quản trị đầy đủ, QR, xác minh biên lai, chủ sở hữu link, phân biệt quyền xem/hủy của mình và đồng nghiệp, loa/push, báo cáo và XLSX theo quyền. Các chức năng này phải có bộ thử riêng trước khi mở. Không đồng nhất một màn hình đăng nhập với hoàn thành toàn bộ [10 chức năng](https://github.com/ptn1411/pay-personal/blob/93a81ec/docs/staff-permissions-plan.md#L166-L193).

### Nghiệm thu B

- **B1:** Lan chỉ được giao A, Minh chỉ B, một người chưa được giao. Dùng mẫu A1 cùng một bút toán tay 150.000 ₫. Lan thấy hai khoản ngân hàng; Minh và người chưa được giao không thấy hai khoản đó. Không ai thấy dòng tay hoặc số dư qua tài khoản nhân viên.
- **B2:** Lan được cấp từ 14:00. Khoản ghi có 13:58, tin đến 14:05, Admin xác nhận 16:00 phải nằm ngoài phạm vi. Nếu thiếu giờ ngân hàng mới dùng 14:05. Hai tài khoản cùng đuôi chưa được xác nhận không hiện cho ai ngoài Admin.
- **B3:** Mở hai tab, hai máy và trang Admin cùng trình duyệt. Thử mật khẩu tạm, hết hạn, đổi mật khẩu, thu hồi, mở khóa. Phiên đã thu hồi không sống lại. Admin vẫn đăng nhập được bằng các phương thức cũ.
- **B4:** Thu hồi khi đang xem, tìm kiếm, tải tệp hay kết nối lại. Kiểm tra trực tiếp API, số đếm, WS, push và đối chiếu biên lai. Không trả dữ liệu ngoài phạm vi; kênh chưa sẵn sàng phải đóng. Không phát lại loa khi Admin xác nhận.
- **B5:** Sau chuyển đổi, thử dấu trang, mã chung và đăng ký thông báo cũ. Tất cả phải yêu cầu đăng nhập lại hoặc bị từ chối. Tệp đã tải và thông báo đã đến thiết bị trước khi thu hồi không thể thu hồi từ xa.

## 4. C | Chốt ngày Việt Nam và xuất đủ CSV

Ở hai mốc gốc đã có lọc ngày Việt Nam và xuất CSV theo trang 1.000 dòng. Cần kiểm tra tính nhất quán của bộ lọc, tổng và toàn tệp, không giả định giới hạn trang là giới hạn tệp. Xem [TS: lọc ngày](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/db.ts#L1727-L1737), [xuất CSV](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/db.ts#L2069-L2138), [giao diện](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/client/views/TransactionsView.tsx#L73-L151), [Rust: truy vấn và CSV](https://github.com/ptn1411/pay-personal/blob/a47869c/crates/pay-core/src/db/transactions.rs#L942-L990).

**Đầu ra tối thiểu:** một báo cáo đối chiếu theo ngày và tài khoản, số lượt, tổng vào, tổng ra, chênh lệch và CSV có thể kiểm lại. Chốt ngày ở đây là báo cáo tại thời điểm xem, không khóa sổ, không tự tạo bút toán và không tương đương xác nhận số dư của ngân hàng.

- Chọn ngày lịch tại `Asia/Ho_Chi_Minh`. Khoảng lọc bao gồm ngày đầu và ngày cuối, chuyển sang UTC theo dạng `[00:00 ngày đầu, 00:00 ngày sau ngày cuối)`. Không phụ thuộc múi giờ máy xem. Ngày sai hoặc đảo khoảng phải báo lỗi; không âm thầm bỏ lọc. Dùng giờ gốc ở A.
- Phân biệt **sổ Admin** gồm các nguồn theo bộ lọc với **tiền ngân hàng thực nhận của thu ngân** chỉ gồm các khoản hợp lệ được giao. Giao dịch ẩn còn trong sổ nhưng không tính vào tổng báo cáo mặc định. Chỉ so tổng CSV với cùng chế độ và phạm vi; nếu xuất cả dòng ẩn, ghi rõ cột loại khỏi báo cáo và đối chiếu phần được tính riêng.
- Dùng một bộ điều kiện cho danh sách, tổng và CSV: ngày, ID tài khoản, ngân hàng, chiều, nguồn, trạng thái, tìm kiếm, thẻ bất kỳ/đủ và cờ ẩn. Không nhân đôi tiền vì gắn nhiều thẻ, nhiều lần gửi webhook hoặc nhiều đợt trả một đơn. Tổng lấy từ toàn bộ phạm vi, không từ trang hiện tại.
- Giữ thứ tự ổn định theo cặp thời gian và ID. Xuất hết các trang, không bỏ sót khi trùng giờ. Cố định mốc dữ liệu khi bắt đầu xuất; nếu có sửa làm thay đổi tập kết quả mà không bảo đảm ảnh chụp nhất quán, báo cần xuất lại. Khi quá giới hạn an toàn, báo rõ thay vì trả tệp thiếu như thể đã đủ.
- CSV UTF-8, xử lý dấu phẩy, dấu nháy, xuống dòng và ngăn công thức bảng tính. Giữ nguyên số 0 đầu trong dữ liệu mã và tài khoản, số tiền vẫn là số. CSV quản trị khác với ngưỡng nhập sao kê, xuất Telegram hoặc XLSX nhân viên dự kiến. Chưa cấp quyền thì không mở xuất cho nhân viên.

### Nghiệm thu C

| Mã | Cách thử | Kỳ vọng |
| --- | --- | --- |
| C1 | Ngày 31/12/2026: 16:59:59.999Z và 17:00:00.000Z cùng ngày. Mở trên máy đặt UTC và UTC+7. | Lần lượt vào 31/12 và 01/01 theo giờ Việt Nam, mỗi dòng đúng một ngày. Thử thêm ngày nhuận, ngày sai và khoảng đảo. |
| C2 | A1 trên cùng ngày, thêm khoản thu B, tiền ra, dòng tay và một khoản bị ẩn. | Chế độ ngân hàng A theo mẫu A1 là 2 lượt, 150.000 ₫. Báo cáo quản trị giải thích được chênh lệch theo nguồn, chiều và dòng ẩn. |
| C3 | Xuất 0, 1, 999, 1.000, 1.001 và 5.001 dòng giả; có nhiều dòng trùng giờ và giao dịch nhiều thẻ. | Đếm bản ghi bằng trình đọc CSV, bỏ tiêu đề. Đúng số ID duy nhất và tổng trên mọi trang. Không cắt ở 1.000 hay 5.000. |
| C4 | Mã bắt đầu bằng số 0, nội dung có dấu phẩy, dấu nháy, xuống dòng, Unicode và ký tự mở đầu công thức. | Tệp đọc lại được, không đổi cột, không kích hoạt công thức, số tiền cộng được. |
| C5 | Có giao dịch mới hoặc thay đổi quyền giữa hai trang xuất; tải lại trên hai tài khoản cùng ngân hàng. | Tệp nhất quán theo mốc đã chọn hoặc dừng có lý do. Không dùng kết quả lưu tạm của người khác. |

## 5. D | Đối chiếu Rust và điều kiện phát hành

Mốc Rust đã có CI cho nhánh `feat/rust-worker`, Clippy, test Rust, build và kiểm tra dung lượng WASM. Đã có kịch bản đối chiếu sổ và MCP. Không coi đó là bằng chứng các kịch bản đã chạy trong lần kiểm tra này. Worker Rust còn dùng logic TypeScript qua `rust-entry.js`. Cần thử đúng điểm vào đó, không chỉ thử thư viện Rust. Đối chiếu [CI](https://github.com/ptn1411/pay-personal/blob/a47869c/.github/workflows/ci.yml#L3-L60), [phát hành](https://github.com/ptn1411/pay-personal/blob/a47869c/.github/workflows/release.yml#L59-L66), [điểm vào](https://github.com/ptn1411/pay-personal/blob/a47869c/src/worker/rust-entry.js) và [kiểm tra sổ](https://github.com/ptn1411/pay-personal/blob/a47869c/scripts/test-ledger-parity.mjs).

- **D1. Mã nguồn:** cài theo lockfile, chạy `pnpm run typecheck`, `pnpm test`, `pnpm run build`, `pnpm audit --prod` trên từng bản. Rust chạy thêm `pnpm run lint:rust`, `pnpm run test:rust` và `pnpm run check:wasm-size`. Đo cả gói Worker thực sự đóng gói, không chỉ tệp WASM. Ghi rõ các bước không chạy được.
- **D2. Hai Worker thực:** build lại WASM; dùng `node scripts/test-ledger-parity.mjs <checkout-TS>` và `node scripts/test-mcp-parity.mjs <checkout-TS>` ở Rust, trỏ đúng checkout TS đã cài phụ thuộc. Không nhầm bản TS tham chiếu trong nhánh Rust với bản chuẩn. Chạy A–C qua HTTP trên hai D1 độc lập, so mã phản hồi, trường được phép, ID nghiệp vụ, tổng, tệp, trạng thái link, số sự kiện và tác vụ nền. Chỉ chuẩn hóa ID hoặc thời điểm ngẫu nhiên không liên quan.
- **D3. Tương thích:** thử hai D1 trống, nâng từ 0014, chạy lại quá trình khởi tạo, thử sao lưu TS → Rust và Rust → TS. Thử thêm lỗi giữa chừng, thiếu nhóm dữ liệu, tệp quá giới hạn và khôi phục khi đang nhận tin. Địa chỉ tên miền, bí mật, passkey, quyền nhân viên và phiên phải thuộc môi trường đích. Chưa có phần nhân viên trên Rust thì ghi rõ chưa tương đương và chặn chuyển quầy.
- **D4. Phát hành:** yêu cầu kết quả CI và đối chiếu đạt trên đúng SHA trước khi gắn thẻ. Kiểm tra số phiên bản package, giao diện, Worker và Cargo khớp nhau. Không tự phát hành Rust từ luồng phát hành `main`. Bước kiểm thử thất bại hoặc bị bỏ qua không được đánh dấu đạt.

## 6. Nâng cấp, theo dõi và quay lui

1. **Trước khi thay đổi:** ghi mốc phục hồi D1 thích hợp và kiểm tra khả năng phục hồi trên cơ sở dữ liệu khác. Bản sao sổ hiện có chỉ bao gồm các nhóm cho phép, không thay thế ảnh phục hồi toàn D1. So số dòng, tổng thu chi từng tài khoản, liên kết đơn, lịch sử nhận tin và quyền Admin trước/sau. Kiểm tra ID D1, bucket, đích gửi và biến môi trường riêng, không chỉ nhìn tên Worker.
2. **Nâng lược đồ theo hướng bổ sung:** áp dụng 0015 trước 0016, mỗi cơ sở dữ liệu một lần. Dùng cùng nội dung migration trên hai nhánh, kiểm tra cả tạo mới và tự nâng cấp. Tách chạy bù khỏi truy vấn hằng ngày. Nếu mốc số đã được dùng khi tích hợp, dừng và thống nhất lại thứ tự trước khi ghi. Không xóa cột cũ khi chưa hết thời gian quay lui.
3. **Sao lưu và khôi phục:** cập nhật danh sách trường cho phép và phiên bản nếu cần để giữ hoặc dựng lại an toàn các phân bổ. Tệp cũ thiếu phân bổ không đồng nghĩa mọi đơn chưa trả. Trước khi cho ghi đè hoặc reset, kiểm tra liên kết chéo, không chuyển quyền theo ID tài khoản tái sử dụng. Từ chối trước khi ghi nếu không thể phục hồi đúng. Tham chiếu [danh sách trường sổ](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/shared/ledger-backup.ts) và [xử lý khôi phục](https://github.com/ptn1411/pay-personal/blob/93a81ec/src/worker/ledger-backup.ts).
4. **Thử riêng rồi mới đề nghị mở:** chạy so sánh chỉ đọc trước, sau đó một quầy giả lập trên trình duyệt máy tính và điện thoại. Kiểm tra trực tiếp đăng nhập, thu hồi, khoản trả từng phần và tệp tải. Nếu được duyệt riêng cho giai đoạn tiếp theo, chỉ mở rộng sau khi đối chiếu xong một cửa hàng thí điểm. Không gửi thử vào dịch vụ thật.
5. **Dừng ngay khi** khác tài khoản, lộ dữ liệu, sai tổng, trùng tiền, mất dòng CSV, nhận tiền bị gián đoạn hoặc Admin không đăng nhập được. Theo dõi số khoản chờ, khoản trùng, chênh lệch phân bổ, lỗi xác thực, thời gian xuất và sai khác hai Worker. Nhật ký chỉ cần mã sự kiện, thời điểm, loại kết quả và số đếm; không lưu dữ liệu nhạy cảm.
6. **Quay lui:** tắt đúng chức năng có lỗi. Nếu chỉ có lỗi giao diện hoặc quyền, giữ tiếp nhận tiền và Admin khi còn an toàn. Nếu sai quyền, khóa cổng nhân viên cùng WS/push, không bật lại mã chung. Nếu sai phân bổ, dừng tự khớp, giữ giao dịch gốc để đối soát. Nếu sai báo cáo, dừng xuất thay vì phát tệp không đủ. **Khi đã ghi phân bổ mới, không mặc định Worker cũ còn ghi tương thích.** Trước khi đổi phiên bản ghi, tạm dừng luồng nhận và mọi tiến trình ghi liên quan, bao gồm email, cron, nhập sao kê và xử lý lại. Bảo toàn tin đến bằng cơ chế xếp hàng hoặc thử lại đã kiểm chứng; nếu không bảo đảm được thì không chuyển sang bản cũ. Giữ lược đồ bổ sung, các bảng mới và nhật ký. Chỉ mở lại luồng ghi sau khi kiểm chứng bản tương thích trên bản sao, đối chiếu các phân bổ và chạy lại sự kiện chờ không gây trùng. Không tự xóa bảng, xóa phân bổ hoặc chạy migration ngược. Không ghi đè sổ bằng ảnh cũ khi còn tiền đến sau mốc sao lưu. Khôi phục thử sang D1 riêng, đối chiếu các khoản phát sinh rồi mới xin duyệt phục hồi thật.

## 7. Hồ sơ bàn giao

Ghi riêng kết quả cho mỗi nhóm A–D: commit gốc và mã bản vá, migration, số dòng mẫu, lệnh hoặc thao tác, kết quả mong đợi, kết quả quan sát, phần chưa thử và nguyên nhân. Gắn bằng chứng cho từng nhánh thay vì gộp một trạng thái. Phân biệt **đã viết mã**, **đã chạy thử cục bộ**, **đã nghiệm thu trên môi trường thử** và **được phép phát hành**. Thiếu bằng chứng thì ghi “chưa xác minh”.
