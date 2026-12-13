# Google Sheets: thử ghi một dòng và chuẩn bị nơi nhận có xác thực

**Trạng thái: có mẫu webhook cho cầu nối Google Apps Script.** Pay Personal không đăng nhập Google bằng OAuth, không tự tạo bảng và chưa cung cấp dịch vụ trung gian để bảo vệ bảng. Có thể thử cách ghi dữ liệu giả mà không công khai Apps Script. Muốn dùng với giao dịch thật, cần người phụ trách kỹ thuật thiết lập đầu nhận đã xác thực.

## 1. Xác định dữ liệu được phép ghi

- Tạo một bảng tính riêng chỉ bạn truy cập. Dùng tài khoản Google được phép dùng Apps Script. Không chọn bảng kế toán, bảng chia sẻ toàn công ty hoặc bảng đã liên kết với báo cáo thật.
- Mẫu gửi có thể chứa cả số tài khoản, nội dung, số dư, mã tham chiếu và mã đơn, kể cả khi bảng cuối cùng chỉ ghi vài cột. Chỉ chuyển tới máy chủ do cửa hàng kiểm soát. Không đặt token vào URL, tên trang tính hay ô dữ liệu.
- Để thử, chỉ cần bốn cột: `id` là mã giao dịch Pay Personal, `transferType` là `in` hoặc `out`, `transferAmount` là số tiền VND, `code` là mã đơn nếu có. Không dùng mã đơn làm khóa duy nhất vì một đơn có thể có nhiều khoản chuyển.

## 2. Thử ghi riêng tư trong Google Sheets

Bài này chỉ chạy trong trình chỉnh sửa của bảng thử. Không có hàm nhận mạng, không cần tạo Web App và không cần quyền truy cập công khai.

1. Trong Google Sheets tạo bảng trống, đổi tên trang tính dưới cùng thành `PP_DEMO`. Nhập vào A1 đến D1 lần lượt `id`, `transferType`, `transferAmount`, `code`.
2. Mở **Tiện ích mở rộng → Apps Script** từ chính bảng này. Trong dự án thử mới, dán đoạn dưới đây rồi lưu. Không ghi đè mã đang sử dụng.
3. Chọn hàm `thuGhiMau` và bấm **Chạy**. Nếu Google yêu cầu cấp quyền, kiểm tra đã chọn đúng dự án, đúng tài khoản và chỉ tiếp tục nếu chấp nhận phạm vi quyền. Không cần chọn **Triển khai**.

```javascript
/** @OnlyCurrentDoc */
function thuGhiMau() {
  const bang = SpreadsheetApp.getActiveSpreadsheet();
  const trang = bang.getSheetByName('PP_DEMO');
  if (!trang) throw new Error('Thiếu trang PP_DEMO');
  const tieuDe = trang.getRange('A1:D1').getValues()[0].join('|');
  if (tieuDe !== 'id|transferType|transferAmount|code') {
    throw new Error('Kiểm tra lại A1:D1');
  }

  const mau = { id: 900001, transferType: 'in', transferAmount: 150000, code: 'DEMO01' };
  const soDong = trang.getLastRow();
  if (soDong > 1) {
    const ids = trang.getRange(2, 1, soDong - 1, 1).getValues();
    if (ids.some(dong => String(dong[0]) === String(mau.id))) return;
  }
  trang.appendRow([mau.id, mau.transferType, mau.transferAmount, mau.code]);
}
```

4. Mở lại trang `PP_DEMO`. Dòng 2 phải có `900001`, `in`, `150000` và `DEMO01`. Chạy lần hai, bảng vẫn chỉ có một dòng dữ liệu. Đây là thử nghiệm tuần tự với mẫu cố định, không xử lý hai yêu cầu đồng thời.
5. Nếu chỉ muốn xem kết quả, kết thúc tại đây. Chưa có luồng tự động từ Pay Personal sang Google. Không đổi hàm mẫu thành một `doPost` công khai.

## 3. Chuẩn bị đầu nhận cho dữ liệu thật

Phần này cần máy chủ trung gian của cửa hàng. Nếu chưa có, **không tạo kết nối trên hệ thống thật**. Không dùng chế độ truy cập “Anyone” cho một Apps Script có thể ghi trực tiếp vào bảng mà không xác thực.

1. Đặt một đầu nhận HTTPS riêng trước Google Sheets, dùng [hướng dẫn webhook](./webhook.md) để kiểm tra chữ ký và thời gian trước khi xử lý. Mẫu dữ liệu tương thích dùng tên trường kiểu SePay nhưng không cần đăng ký SePay. Kiểm tra `X-SePay-Timestamp` và `X-SePay-Signature` trên nội dung gốc, không tính lại từ JSON đã định dạng.
2. Tại đầu nhận, kiểm tra đúng cửa hàng, tài khoản, chiều và số tiền. Chống ghi trùng theo cửa hàng và `id` bằng ràng buộc duy nhất hoặc hàng đợi bền vững. Khi bật yêu cầu xác nhận cho thông báo tự động, chỉ trả HTTP 200 hoặc 201 (không dùng 202) với `{"success":true}` sau khi đã ghi hoặc lưu bền vững để xử lý. Với sự kiện trùng đã xử lý, xác nhận lại mà không ghi thêm.
3. Cấp quyền ghi đúng bảng thử cho danh tính dịch vụ được tổ chức chấp thuận. Một phương án là dùng Google Sheets API với `valueInputOption=RAW` cho dữ liệu văn bản. Loại bỏ cột nhạy cảm ngay tại máy chủ trước khi chuyển sang Google. Không diễn giải nội dung chuyển khoản như công thức.
4. Nếu dùng Apps Script trong luồng riêng đã được kiểm soát, cố định ID bảng và tên trang phía máy chủ. `getActiveSpreadsheet()` trong ví dụ chỉ dành cho trình chỉnh sửa gắn với bảng, không dùng được như vậy khi chạy Web App. Đối tượng `doPost(e)` có `e.postData.contents` nhưng không cung cấp bộ header tùy chỉnh để kiểm tra chữ ký Pay Personal theo cách trên.

## 4. Kết nối Pay Personal với đầu nhận thử

1. Trên bản Pay Personal không có giao dịch thật, mở **Báo đơn tự động → Nơi nhận báo đơn → Thêm địa chỉ nhận đơn → Google Sheets**.
2. Nhập tên, URL HTTPS của đầu nhận có xác thực và chọn chiều muốn gửi. Mẫu mặc định gửi cả tiền vào lẫn tiền ra. Trong **Khoá bảo mật đính kèm**, chọn **Chữ ký bảo mật**, đặt cùng khóa riêng của môi trường thử ở hai phía. Không giữ lựa chọn không cần khóa.
3. Mở **Tuỳ chọn lọc nâng cao**, giới hạn ngân hàng, tài khoản và mức tối thiểu nếu cần. Giữ yêu cầu phản hồi `{"success":true}`. Bộ lọc không thay thế xác thực và kiểm tra tài khoản ở máy chủ.
4. Rà soát trước khi chọn **Tạo kết nối**. Khác với Lark và LadiPage, quy tắc thông thường có thể hoạt động ngay khi lưu. Chỉ chọn **Gửi thử** nếu đã được phép gửi tới đầu nhận thử và bộ lọc không chứa số tài khoản thật. Tin thử có thể dùng số tài khoản đã cấu hình.
5. Đối chiếu **Dữ liệu gửi đi**, **Phản hồi từ đích** và đúng dòng trong bảng thử. HTTP 2xx ở cửa sổ gửi thử không chứng minh đã ghi bảng. Với thông báo tự động, xem thêm **Lịch sử gửi đi** và trạng thái xử lý ở đầu nhận.

## Xử lý lỗi

- **Không thấy trang hoặc sai tiêu đề:** kiểm tra tên tab `PP_DEMO`, không phải tên tệp, và bốn ô đầu dòng 1. Mở Apps Script từ chính bảng thử.
- **Nhận HTML đăng nhập hoặc 403:** kiểm tra quyền của danh tính ghi bảng và đầu nhận. Không khắc phục bằng cách công khai bảng hay tắt xác thực.
- **Có dòng nhưng hệ thống thử lại:** kiểm tra phản hồi JSON có `success` kiểu boolean, thời gian phản hồi và cơ chế chống trùng. Không xóa lịch sử nhận để ép gửi lại.
- **Lệch số tiền:** lưu số nguyên VND thay vì chuỗi đã định dạng tiền. So sánh theo `id` ở cả hai bên. Bảng tính không phải bằng chứng thanh toán.

## Tắt và đổi khóa

Chuyển nơi nhận về **Tạm tắt**, kiểm tra các lần gửi còn chờ và dừng xử lý ở đầu nhận nếu cần. Đổi khóa ký trên máy chủ và trong **Sửa cấu hình**, thử bằng dữ liệu giả trước khi bật lại. Khi dừng hẳn, thu hồi quyền ghi bảng, ngừng bản triển khai cũ nếu có và xóa bảng thử theo quy định lưu dữ liệu.

## Tài liệu chính thức

- [Apps Script: phạm vi của mã gắn với bảng tính](https://developers.google.com/apps-script/guides/bound)
- [Apps Script: dữ liệu doPost và quyền Web App](https://developers.google.com/apps-script/guides/web)
- [Apps Script: thao tác trên trang tính](https://developers.google.com/apps-script/reference/spreadsheet/sheet)
- [Sheets API: thêm dòng](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append) và [chế độ RAW](https://developers.google.com/workspace/sheets/api/reference/rest/v4/ValueInputOption)
