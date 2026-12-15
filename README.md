# Pay Personal

[![CI](https://github.com/ptn1411/pay-personal/actions/workflows/ci.yml/badge.svg)](https://github.com/ptn1411/pay-personal/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Tạo **VietQR** tại quầy hoặc gửi liên kết thu tiền cho khách. Khi nhận thông báo qua email hoặc webhook, Pay Personal đối chiếu ngân hàng, tài khoản và mã đơn để bạn biết đơn nào đã nhận đủ, còn thiếu hay cần kiểm tra.

Bạn có thể bật loa báo tiền về, lọc giao dịch theo thẻ, chốt ca và xuất CSV. Ứng dụng chạy trên **Cloudflare Workers + D1** của bạn, không cần VPS hay tài khoản SePay. Một số webhook dùng định dạng tương thích SePay.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ptn1411/pay-personal)

**Cài lần đầu:** nút mở Workers Builds từ mã đã đẩy lên GitHub, không lấy thay đổi trên máy và không ghim nhánh. Đặt `ADMIN_PASSWORD`, `SESSION_SECRET` và `INGEST_SECRET` riêng trước khi cho phép truy cập.

**[Xem thử một nhánh](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/):** dự án đang dùng Wrangler `4.83.0`, chưa cấu hình [Worker Previews](https://developers.cloudflare.com/workers/previews/get-started/). Cần Wrangler từ `4.135.0` trong dự án, khối `previews`, D1 và khóa riêng cho bản thử. Giới hạn truy cập trước khi bật **Settings → Build → Branch control → Enable Preview Builds** trên Worker thử. Giữ nguyên nhánh và dữ liệu production.

[Chạy thử](#chạy-thử-trên-máy) · [19 hướng dẫn tích hợp](docs/integrations/README.md) · [Cài đặt và vận hành](docs/setup-and-operations.md)

## Xem giao diện

Ảnh chụp từ bản chạy thử với dữ liệu giả. **Mã QR chỉ để minh họa, không dùng để chuyển tiền.** Chọn ảnh để phóng to hoặc [xem toàn bộ thư viện](docs/screenshots/).

| Tổng quan thu chi | Trang thu tiền của khách |
| --- | --- |
| [![Tổng quan dòng tiền và giao dịch mẫu](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![Đơn trà và bánh 132.000 đồng với mã QR minh họa, không dùng để chuyển tiền](docs/screenshots/payment-qr.png)](docs/screenshots/payment-qr.png) |
| **Lịch sử giao dịch** | **Hướng dẫn tích hợp** |
| [![Danh sách giao dịch và công cụ lọc để đối soát](docs/screenshots/transactions.png)](docs/screenshots/transactions.png) | [![Danh mục hướng dẫn theo nền tảng và phạm vi hỗ trợ](docs/screenshots/integrations.png)](docs/screenshots/integrations.png) |

## Chạy thử trên máy

Dùng **Node.js 22.13+** và **pnpm 10**. Từ thư mục gốc:

1. Cài thư viện bằng `pnpm install --frozen-lockfile`.
2. Nếu chưa có `.dev.vars`, sao chép từ [`.dev.vars.example`](.dev.vars.example). Đặt `ADMIN_PASSWORD`, `SESSION_SECRET` và `INGEST_SECRET` riêng cho bản thử. Không ghi đè tệp đang dùng, không đưa khóa thật lên Git.
3. Khởi tạo D1 **cục bộ**, biên dịch giao diện và chạy Worker:

```sh
pnpm run db:migrate:local
pnpm run build
pnpm run dev:worker
```

Mở [http://127.0.0.1:8787](http://127.0.0.1:8787), đăng nhập rồi vào **Tạo mã QR** để thử với dữ liệu giả. Không cần chuyển tiền. Wrangler có thể yêu cầu đăng nhập Cloudflare cho Workers AI. Xem [hướng dẫn chạy cục bộ](docs/setup-and-operations.md#chạy-cục-bộ) nếu cần chạy thêm Vite.

Để kiểm tra kiểu dữ liệu và chạy bộ kiểm thử trong cửa sổ lệnh khác:

```sh
pnpm run typecheck
pnpm test
```

## Chọn cách tích hợp

Trong ứng dụng, mở **Báo đơn tự động → Hướng dẫn tích hợp**. [Bảng phạm vi](docs/platform-integrations.md) ghi rõ phần đã thử cục bộ, quyền cần cấp và phần chưa kiểm chứng trên hệ thống thật.

| Nhu cầu | Hướng dẫn |
| --- | --- |
| Cài plugin trên cửa hàng thử | [WooCommerce](docs/integrations/woocommerce.md) · [LearnPress](docs/integrations/learnpress.md) · [Botble Shofy](docs/integrations/botble.md) · [NukeViet qua Wallet](docs/integrations/nukeviet.md) |
| Đọc đơn hoặc hóa đơn, tự xác nhận trên hệ thống bán hàng | [Haravan](docs/integrations/haravan.md) · [Sapo Web](docs/integrations/sapo.md) · [Shopify](docs/integrations/shopify.md) · [Callio](docs/integrations/callio.md) · [HostBill](docs/integrations/hostbill.md) |
| Gửi khoản thu một lần để cửa hàng khớp đơn | [LadiPage Ecom Store](docs/integrations/ladipage.md) |
| Gửi webhook tương thích SePay vào EzyPayment, không cần plugin Pay Personal riêng | [EzyPlatform](docs/integrations/ezyplatform.md) |
| Báo giao dịch, ghi bảng hoặc nhận thông báo trên điện thoại | [Telegram](docs/integrations/telegram.md) · [Lark](docs/integrations/lark.md) · [Google Sheets](docs/integrations/google-sheets.md) · [PWA và Web Push](docs/integrations/mobile.md) |
| Nhận sự kiện trên máy chủ | [Webhook](docs/integrations/webhook.md) · [Laravel](docs/integrations/laravel.md) · [PHP và MySQL](docs/integrations/php-mysql.md) |

**Tài liệu API:** trên tên miền đang chạy Pay Personal, mở `/docs` để xem tài liệu hoặc `/api/v1/openapi.json` để lấy đặc tả REST v1. Đường dẫn `/openapi.json` dành riêng cho GPT Actions.

**Trước khi dùng tiền thật:** thử trên cửa hàng riêng. Tin nhắn, ảnh biên lai và HTTP 2xx không chứng minh đơn đã thanh toán. Đối chiếu đúng tài khoản, mã đơn và số tiền từ nguồn ngân hàng đáng tin cậy.

## Vận hành

- [Triển khai Cloudflare](docs/setup-and-operations.md#triển-khai-lên-cloudflare) · [Email Routing](docs/HUONG_DAN_EMAIL_ROUTING.md) · [Khóa riêng cho iPhone](plugins/pay-personal-woocommerce/docs/IPHONE.md)
- [Chốt ca và xuất CSV](docs/closeout.md) · [Thu ngân cá nhân thử nghiệm](docs/named-staff-pilot.md) · [Thẻ giao dịch, sổ vay nợ và lệnh Telegram](docs/setup-and-operations.md#tính-năng-và-cách-sử-dụng)
- [Cập nhật và phát hành](docs/setup-and-operations.md#cập-nhật-và-phát-hành) · [Passkey và khôi phục tài khoản](docs/setup-and-operations.md#đăng-nhập-và-khôi-phục) · [Phạm vi sử dụng](docs/setup-and-operations.md#phạm-vi-sử-dụng-và-thương-hiệu) · [Giấy phép MIT](LICENSE)
