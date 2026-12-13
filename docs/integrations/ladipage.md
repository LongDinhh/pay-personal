# LadiPage Ecom Store: gửi thông báo chuyển khoản để khớp đơn

**Trạng thái: đã thử cục bộ với cửa hàng giả lập. Kết nối mới mặc định tắt.** Pay Personal chỉ gửi thông tin tiền vào cho Ecom Store. Chính cửa hàng quyết định đơn nào được xác nhận. Pay Personal không đọc lại đơn, không kiểm tra được số tiền phải thu bên LadiPage và không cần tài khoản SePay.

## Chuẩn bị

- Quyền quản trị cửa hàng thử, quyền tạo nơi nhận trên Pay Personal và người quản lý Worker của môi trường thử. Mỗi Worker chỉ dùng **một cửa hàng** vì tất cả quy tắc LadiPage dùng chung một URL.
- Một tài khoản ngân hàng nhận tiền, mã ngân hàng và số tài khoản đầy đủ từ 6 đến 19 chữ số. Giữ cả số 0 đầu. Chuẩn bị một đơn chuyển khoản chưa thanh toán và kiểm tra mã hiển thị tại trang thanh toán.
- Nguồn dữ liệu ngân hàng gửi giao dịch gốc đến `POST /api/ingest/webhook` với `X-Api-Key` của đầu nhận. Không dùng nhập tay, ảnh biên lai, email hay mô phỏng để xác nhận đơn. Không đưa khóa nhận tin sang LadiPage.

## 1. Lấy đúng URL của cửa hàng

1. Đăng nhập [LadiPage](https://app.ladipage.com), mở **Ecom Store** của cửa hàng thử. Vào **Cài đặt → Thanh toán → Chuyển khoản qua ngân hàng**.
2. Kiểm tra ngân hàng và tài khoản nhận, chọn **Tự động xác nhận thanh toán**. Sao chép URL HTTPS ở **Xác nhận qua Webhook** theo mục 1 “Xác thực với hệ thống tự triển khai” trong tài liệu LadiPage. Không chọn phương án bên thứ ba hay webhook thông báo đơn đi ra.
3. Xem nội dung chuyển khoản mà khách phải ghi. Ví dụ nếu đơn hiện `LDP1301` thì tiền tố là `LDP`. Nếu cửa hàng không dùng dạng tiền tố liền chữ số, dừng ở đây để kiểm tra khả năng tương thích.

## 2. Đặt bí mật trên Worker

Chỉ người quản lý máy chủ thực hiện bước này. URL cho phép gửi thông tin xác nhận tới shop. Không dán URL vào ô nhận webhook thông thường, mã nguồn, ảnh chụp hay tin nhắn hỗ trợ.

1. Trong Cloudflare chọn **Workers & Pages → Worker thử của Pay Personal → Settings → Variables and Secrets → Add**.
2. Chọn loại **Secret**, đặt tên `LADIPAGE_WEBHOOK_URL` và dán nguyên URL HTTPS do cửa hàng cấp. Không đổi tên miền, cắt đường dẫn hay thêm tham số.
3. Kiểm tra lại tên Worker và môi trường. Chọn **Deploy** chỉ khi được phép cập nhật môi trường đó. Nếu chưa được cấp quyền, để kết nối tắt và chạy bài thử cục bộ bên dưới.

## 3. Lọc đúng giao dịch trên Pay Personal

1. Mở **Báo đơn tự động → Nơi nhận báo đơn → Thêm địa chỉ nhận đơn → LadiPage Ecom Store**. Đặt tên dễ phân biệt, chẳng hạn “Cửa hàng thử LDP”.
2. **Khi nào thì gửi đi?** cố định ở tiền vào. Trong **Chỉ nhận mã đơn bắt đầu bằng**, nhập đúng một tiền tố gồm 2 đến 16 ký tự chữ in hoa và số, bắt đầu bằng chữ cái. Nhập `LDP`, không nhập cả `LDP1301`, không thêm dấu sao.
3. Nhập đủ số tài khoản rồi chọn đúng một ngân hàng. Mức tối thiểu `0` không lọc theo số tiền. Đây là ngưỡng gửi thông báo, không phải giá trị phải trả cho đơn.
4. Chọn **Lưu ở trạng thái tắt**. Kiểm tra tên shop, tài khoản và tiền tố ở danh sách. Chỉ chuyển **Tạm tắt** sang **Đang bật** khi đã xác nhận đúng môi trường. Lúc bật, Pay Personal cố định đích theo URL trên Worker.

## 4. Kiểm tra không chuyển tiền

Ở thư mục gốc dự án đã cài phụ thuộc, dùng Node.js có `node:sqlite` và chạy:

```sh
pnpm exec vitest run test/direct-webhooks.test.ts -t "Pay Personal → LadiPage"
```

Bài thử dùng dữ liệu giả và thay thế lệnh gọi mạng. Với nguồn tiền vào hợp lệ, nội dung hiển thị ở bên nhận giả lập có dạng:

```json
{
  "content": "Chuyen khoan LDP1301 FT12345",
  "transferAmount": 150000,
  "transferType": "in"
}
```

Đây là **dữ liệu gửi đi**, không phải mẫu để gửi vào cổng nhận tin. Khi đối chiếu dữ liệu gốc, cần `bank_code`, `account_number` dạng chuỗi, `transaction_type` bằng `credit`, `amount` là số nguyên dương tính bằng VND, `transaction_date` hợp lệ, `reference_code` không trống và `description` nguyên văn. Nếu khai báo `currency` thì phải là `VND`. Nội dung phải có đúng một mã đứng riêng như `LDP1301`; nếu có `order_id`, giá trị phải trùng mã đó. Không tự thêm trường ngoài bộ dữ liệu mà bộ nhận hỗ trợ.

Khi cửa hàng thử có nguồn ngân hàng thử được phép sử dụng, đối chiếu **Lịch sử giao dịch → Báo đơn tự động → Lịch sử gửi đi** với mã, số tiền và trạng thái của chính đơn trong Ecom Store. **HTTP 2xx chỉ xác nhận máy chủ đã nhận thông báo.** Không giao hàng chỉ vì thấy kết quả gửi thành công.

## Nếu chưa khớp đơn

- **Không bật được:** kiểm tra biến bí mật trên đúng Worker và URL có đủ đường dẫn. Giao diện không có ô nhập URL LadiPage.
- **Có tiền vào nhưng không có lịch sử gửi:** đối chiếu nguồn, tên trường, tiền tệ, tài khoản, ngưỡng, chữ hoa và số lần xuất hiện mã đơn. Mã lặp, bị cắt hoặc khác `order_id` sẽ không được chuyển tiếp.
- **Không gửi mẫu, lỗi mạng hoặc kết quả chưa rõ:** mỗi giao dịch chỉ được gửi tối đa một lần. Không có nút gửi mẫu, gửi lại hay tự thử lại vì có thể thay đổi đơn thật. Kiểm tra sao kê và đơn tại shop; không nhập lại giao dịch để ép gửi. Nếu đã có tiền nhưng đơn chưa khớp, chuyển cho người phụ trách đối soát thủ công.

## Tắt hoặc đổi URL

Chuyển kết nối về **Tạm tắt**. Nếu URL lộ hoặc đổi cửa hàng, yêu cầu quản trị viên của shop thu hồi URL cũ và cấp lại nếu nền tảng hỗ trợ. Chủ Worker thay bí mật, kiểm tra lại bộ lọc rồi bật lại để gắn đích mới. Các khoản trước đó cần đối chiếu riêng. Nếu ngừng sử dụng, tắt tất cả quy tắc liên quan trước khi xóa bí mật trên Worker.

## Tài liệu chính thức

- [LadiPage: xác thực qua webhook, mục 1](https://help.ladipage.vn/ecom/tu-dong-xac-nhan-thanh-toan-qua-webhook)
- [Cloudflare: thao tác với Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
