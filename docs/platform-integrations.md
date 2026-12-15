# Pay Personal hỗ trợ những nền tảng nào?

Pay Personal nhận và đối soát giao dịch, sau đó gửi kết quả **từ Pay Personal tới cửa hàng, ứng dụng hoặc kênh thông báo**. [Danh sách tích hợp của SePay](https://sepay.vn/tich-hop.html) chỉ dùng để đối chiếu phạm vi. Các kết nối của Pay Personal không yêu cầu tài khoản SePay. Tương thích định dạng dữ liệu không có nghĩa là đã có plugin hay đã được nền tảng phê duyệt.

Có **19 hướng dẫn** cho cửa hàng, liên kết VietQR, kênh thông báo và công cụ phát triển. Các lượt thử 100 đơn dùng Pay Personal `46242df`, dữ liệu giả và shop riêng, không phải cam kết tốc độ hay chứng nhận toàn bộ phiên bản.

- **Có sẵn**: đã tìm thấy mã ở mốc đối chiếu. Ghi rõ plugin riêng, kết nối trực tiếp, mẫu webhook hay cầu nối. Không mặc định đã chạy trên môi trường thật.
- **Thử cục bộ**: mã đã chạy với dữ liệu hoặc dịch vụ giả lập. Chưa xác nhận trên shop của nhà cung cấp. **Đang làm**: chưa nghiệm thu.
- **Cần môi trường thử**: chưa thể xác nhận hợp đồng kỹ thuật. Không dùng chức năng mới với tiền thật trước khi kiểm thử trên đúng nền tảng.

## 1. Cửa hàng và hóa đơn

| # | Nền tảng | Hiện trạng và hướng kết nối | Điều kiện để kiểm tra |
|---|---|---|---|
| 1 | [WooCommerce](../plugins/pay-personal-woocommerce/README.md) | **Plugin dùng thử.** Checkout hiển thị QR, nhận [webhook đã ký](../plugins/pay-personal-woocommerce/docs/ppwc-wire.md) và cập nhật đơn. Luồng trên bản 0.2.1 đã thử 100 giao dịch giả; 100 đơn cập nhật, nhưng Pay chỉ nhận kịp 37 phản hồi webhook đầu tiên. | WordPress + WooCommerce, PHP 8.1+, MySQL/MariaDB, VND và khóa riêng của shop thử. Khi Pay báo hết thời gian, kiểm tra đơn và biên nhận trước khi thử gửi lại. |
| 2 | [LadiPage Ecom Store](https://help.ladipage.vn/ecom/tu-dong-xac-nhan-thanh-toan-qua-webhook) | **Thử cục bộ: [webhook trực tiếp](../src/worker/direct-webhooks.ts), mặc định tắt.** Chỉ gửi tiền vào đúng ngân hàng, tài khoản và tiền tố mã đơn. Gửi tối đa một lần cho mỗi giao dịch, không tự tra cứu đơn. | Chủ máy chủ lưu URL của shop thử vào `LADIPAGE_WEBHOOK_URL` trên Worker; bật lại khi đổi đích. Kiểm tra kết quả tại shop, kể cả khi HTTP trả 200. Đối chiếu thủ công nếu chưa rõ kết quả. |
| 3 | [LearnPress](../plugins/pay-personal-learnpress/README.md) | **Plugin đã chạy trên shop thử.** WP-Cron định kỳ đọc trạng thái link; 100 đơn thử hoàn tất và mỗi đơn cấp quyền học đúng một lần. Không đẩy webhook vào LearnPress. | WordPress, LearnPress 4.x, MySQL/MariaDB và WP-Cron hoạt động. Phải kiểm tra riêng trạng thái khoản thu và quyền học. |
| 4 | [Haravan](https://docs.haravan.com/docs/omni-apis/orders/) | **Thử cục bộ: chỉ đọc.** Công cụ dòng lệnh kiểm tra shop, đơn hàng và lịch sử giao dịch. Pay Personal cấp link VietQR, nhân viên xác nhận trên Haravan. | [Ứng dụng riêng](https://docs.haravan.com/docs/get-started/overview/) của shop thử, `com.read_shop` và `com.read_orders`. Kiểm tra đúng ID shop, mã đơn và phương thức chuyển khoản. |
| 5 | [Sapo Web](https://support.sapo.vn/transaction) | **Thử cục bộ: chỉ đọc.** Đối chiếu đơn và giao dịch trước khi tạo link VietQR, sau đó kiểm tra lại để nhân viên tự xác nhận trong shop. | [Ứng dụng riêng](https://support.sapo.vn/ung-dung-rieng-private-apps/), đúng tên miền `mysapo.net` và quyền đọc đơn, giao dịch của shop thử. Không cần quyền ghi. |
| 6 | [Shopify](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order) | **Thử cục bộ: chỉ đọc.** Công cụ gửi truy vấn GraphQL không có mutation, chỉ xét đơn chuyển khoản thủ công còn nợ toàn bộ bằng VND. Không nhúng vào checkout. | Cần shop thử, đúng miền `myshopify.com` và quyền `read_orders`. Đây không phải [Shopify Payments App](https://shopify.dev/docs/apps/build/payments/payments-extension-review), vốn cần tư cách đối tác và phê duyệt riêng. |
| 7 | [Botble Shofy](../plugins/pay-personal-botble/README.md) | **Thử cục bộ: plugin chuyển hướng.** Đơn VND đơn lẻ, khách đăng nhập, không phí. Lệnh nội bộ xác minh link, đối chiếu đơn mới đọc và kiểm tra bản ghi sau khi gọi [hook thanh toán](https://docs.botble.com/shofy/developer-payment-gateway.html). | Cần bản Shofy có Payment và Ecommerce, xác minh cấu trúc đơn, khóa dòng và lệnh đối soát định kỳ. Mới thử bằng lớp giả lập, chưa cài trên shop. |
| 8 | [NukeViet Shops](../plugins/pay-personal-nukeviet/README.md) | **Cổng Wallet đã chạy trên shop thử.** 100 đơn chỉ chuyển sang đã thanh toán sau khi khách bấm kiểm tra; không đẩy webhook trực tiếp vào Shops. | Cần NukeViet, Shops và Wallet tương thích. Chỉ dùng VND, không nạp ví, không tự kiểm tra nền. |
| 9 | [EzyPlatform](./integrations/ezyplatform.md) | **Đã xác nhận trên shop thử qua EzyPayment (định dạng SePay).** 100 đơn giả lập chuyển sang Paid. Đây là đường tích hợp có sẵn trong EzyPayment, không phải plugin Pay Personal Java. | EzyPlatform + Ecommerce + EzyPayment; callback HTTPS, khóa thử riêng, lọc tiền vào theo đúng tài khoản. Kiểm tra trạng thái đơn thay vì chỉ dựa vào HTTP 2xx. |
| 10 | [Callio](https://docs.callio.vn/phonenet.yaml?ver=1.0.1) | **Thử cục bộ: chỉ đọc.** Dùng `GET /product-order/{_id}`, đối chiếu khách hàng doanh nghiệp, đơn chưa thu tiền, không cọc, chưa chuyển khoản và trường đánh dấu chuyển khoản VND. Không dùng [màn hình kết nối riêng của SePay](https://callio.vn/huong-dan-tich-hop-sepay-vao-callio-nhanh-chong/). | Cần môi trường Callio thử, mã client, token và trường riêng có giá trị `PAY_PERSONAL_VND_TRANSFER`. Chủ shop xác nhận đồng tiền và phương thức; không tự tạo phiếu thu hay đổi trạng thái. |
| 11 | [HostBill](../plugins/pay-personal-hostbill/README.md) | **Thử cục bộ: công cụ chỉ đọc hóa đơn.** Chỉ gọi [getInvoiceDetails](https://api2.hostbillapp.com/invoices/getInvoiceDetails.html). Tạo link bên Pay Personal rồi đối chiếu thủ công. Không ghi tiền, cấp dịch vụ hay cài phương thức checkout. | Một bản HostBill thử, không MultiBrand; chỉ cho phép API trên. Xác minh VND là tiền mặc định, hóa đơn chưa thanh toán, không có tín dụng và phương thức là chuyển khoản thủ công. |

[Công cụ cho Haravan, Sapo, Shopify và Callio](../plugins/pay-personal-commerce/README.md) chỉ đọc dữ liệu từ shop. Lệnh tạo link ghi dữ liệu **trên Pay Personal**. Người vận hành so khớp mã đơn, tài khoản nhận, số tiền VND và tình trạng công nợ trước khi tự xác nhận trong shop. Các [mẫu nhập danh mục](../src/client/views/SettingsView.tsx) không phải cổng thanh toán.

## 2. Chia sẻ biến động số dư

| # | Kênh | Hiện trạng | Điều kiện để kiểm tra |
|---|---|---|---|
| 12 | [Telegram](https://core.telegram.org/bots/api#sendmessage) | **Có sẵn: [bot trực tiếp](../src/worker/telegram-bot.ts).** | Bot thử, nhóm thử, quyền gửi tin. Kiểm tra bộ lọc và người nhận. |
| 13 | [Lark](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/bot-v3/use-custom-bots-in-a-group) | **Thử cục bộ: [Custom Bot trực tiếp](../src/worker/direct-webhooks.ts), mặc định tắt.** Có tùy chọn ký, mặc định ẩn số dư. Mẫu JSON cũ vẫn là cách cấu hình riêng. | Cần URL bot nhóm thử, đúng ngân hàng và tài khoản, khóa ký nếu bật. Kiểm tra phản hồi và nội dung trong nhóm; không phải đồng bộ Lark Base. |
| 14 | [Google Sheets](https://developers.google.com/apps-script/guides/web) | **Có sẵn: [cầu nối Apps Script](../src/client/views/WebhooksView.tsx).** Script của chủ bảng nhận POST và ghi dòng, không phải kết nối OAuth trực tiếp từ Pay Personal. | Dùng bảng thử, quyền thực thi và URL web app phù hợp. Kiểm tra cột, dữ liệu và cách xử lý khi nhận lại giao dịch. |
| 15 | [Mobile App](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) | **Có sẵn: [PWA](../public/manifest.webmanifest) và [Web Push](../src/worker/web-push.ts).** Chưa tương đương ứng dụng iOS/Android gốc. | Kiểm tra trên thiết bị và trình duyệt mục tiêu, cài PWA nếu cần, cấp quyền thông báo và xác nhận có thể tắt nhận. |

## 3. Công cụ cho lập trình viên

| # | Công cụ | Hiện trạng | Điều kiện để kiểm tra |
|---|---|---|---|
| 16 | [Webhook gửi ra](../src/worker/dispatcher.ts) | **Có sẵn: kết nối chung.** Có mẫu JSON, lọc giao dịch và gửi lại. Chỉ dùng biến thể tương thích khi bên nhận thực sự hỗ trợ. | Thử với máy nhận cục bộ, sau đó dùng đầu nhận thử của đối tác. Kiểm tra cả lỗi tạm thời và thông báo trùng. |
| 17 | [Laravel](../integrations/php/README.md) | **Thử cục bộ: gói Composer tại chỗ và controller mẫu.** Xác minh thông báo và lưu vào cùng bảng nhận như ví dụ PHP. Chưa phát hành trên Packagist. | Cần ứng dụng Laravel thử, PHP 8.2+ 64-bit và MySQL 8. Đối chiếu [cấu hình gói](https://laravel.com/docs/13.x/packages), định tuyến, quyền cơ sở dữ liệu và gửi lặp. |
| 18 | [PHP + MySQL](../integrations/php/README.md) | **Thử cục bộ: điểm nhận mẫu.** Kiểm tra chữ ký và lưu thông báo hợp lệ vào [bảng nhận](../integrations/php/schema.sql), không ghi trùng. Không cập nhật đơn, cộng tiền vào ví hay giao hàng. | Cần PHP 8.2+ 64-bit, PDO MySQL, MySQL 8/InnoDB và URL thử. Kiểm tra số dòng đã lưu khi nhận trùng và khi lỗi cơ sở dữ liệu. |

## Thứ tự triển khai và tiêu chí nghiệm thu

1. **Kiểm tra cục bộ trước:** chạy luồng WooCommerce hiện có, kiểm tra dữ liệu gửi sang LadiPage/Lark, gói LearnPress và ví dụ PHP/MySQL, Laravel. Dùng giao dịch giả và máy nhận thử, không đưa khóa hoặc dữ liệu khách vào bản ghi kiểm thử.
2. **Đối soát trên shop thử:** ưu tiên Haravan và Sapo, sau đó Shopify. Với mỗi shop, kiểm tra đơn chưa thanh toán, đúng ngân hàng, tài khoản, mã đơn, tiền tệ và số tiền. Không đánh dấu đã trả đủ cho khoản thiếu, đơn đã hủy hoặc khoản chưa khớp. Gửi lại cùng sự kiện không được cộng tiền lần hai.
3. **Xác nhận từng môi trường:** thử Callio và HostBill ở chế độ chỉ đọc. Kiểm tra phiên bản của Botble, NukeViet Shop và EzyPlatform trước khi tích hợp. Cài riêng trên shop không tương đương phát hành qua kho ứng dụng.

Khi đổi trạng thái một mục, ghi lại phiên bản nền tảng, đường dẫn tới mã và kiểm thử, môi trường đã chạy, kết quả quan sát tại bên nhận và giới hạn còn lại. Nếu mới chạy với máy nhận giả lập, ghi **đã thử cục bộ**. Chỉ ghi **đã xác minh trên shop thử** sau khi kiểm tra được trạng thái đơn hoặc thông báo ở hệ thống đích.
