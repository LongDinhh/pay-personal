# Pay Personal: cài đặt và vận hành

[Trang chính](../README.md) · [18 hướng dẫn tích hợp](integrations/README.md) · [Phạm vi từng kết nối](platform-integrations.md)

Các lệnh bên dưới chạy từ thư mục gốc của dự án. Chọn phần phù hợp, không chạy tất cả theo thứ tự.

- [Chạy cục bộ](#chạy-cục-bộ) và [lưu ý nâng cấp D1](#đối-soát-và-woocommerce-trên-môi-trường-thử)
- [Triển khai lên Cloudflare](#triển-khai-lên-cloudflare) hoặc [cập nhật và phát hành](#cập-nhật-và-phát-hành)
- [Đăng nhập và khôi phục](#đăng-nhập-và-khôi-phục)
- [Nhận tin, đối soát, báo cáo và lệnh Telegram](#tính-năng-và-cách-sử-dụng)
- [Kiến trúc và bảo mật](#kiến-trúc-và-bảo-mật), [cấu trúc thư mục](#cấu-trúc-thư-mục) và [phạm vi sử dụng](#phạm-vi-sử-dụng-và-thương-hiệu)

## Chạy cục bộ

### Yêu cầu

- [Node.js](https://nodejs.org/) dòng 22 từ bản 22.13 trở lên để chạy kiểm thử dùng [node:sqlite](https://nodejs.org/api/sqlite.html) mà không cần cờ bổ sung.
- [pnpm](https://pnpm.io/) từ 10. [CI](../.github/workflows/ci.yml) dùng Node.js 22 và pnpm 10.
- Tài khoản [Cloudflare](https://dash.cloudflare.com/) cho bước triển khai và kết nối dịch vụ từ xa. Kiểm tra hạn mức phù hợp của từng dịch vụ trước khi vận hành.

---

### Worker, D1 và giao diện quản trị

Chạy ở thư mục gốc. Chỉ sao chép tệp mẫu khi chưa có `.dev.vars`. Không thay tệp đang dùng. Trong PowerShell, có thể dùng `Copy-Item .dev.vars.example .dev.vars` thay cho `cp`.

```bash
# 1. Cài đặt gói phụ thuộc
pnpm install

# 2. Tạo file biến môi trường local từ file mẫu và đổi mật khẩu quản trị
if [ ! -e .dev.vars ]; then cp .dev.vars.example .dev.vars; fi
```

Mở `.dev.vars` và thay `ADMIN_PASSWORD`, `SESSION_SECRET`, `INGEST_SECRET` bằng các giá trị riêng cho môi trường thử trước khi tiếp tục. Không dùng dữ liệu hoặc khóa thật. Giữ `ALLOW_LOCAL_WEBHOOKS=false` nếu không cần gửi đến máy cục bộ.

```bash

# 3. Khởi tạo cơ sở dữ liệu D1 local
pnpm run db:migrate:local

# 4. Biên dịch giao diện React Admin UI
pnpm run build

# 5. Khởi chạy Worker + D1 + Admin UI tại http://127.0.0.1:8787
pnpm run dev:worker
```

> **Lưu ý:** `.dev.vars` đã được đưa vào `.gitignore`. Không commit mật khẩu hoặc khóa thật. D1 cục bộ không đồng nghĩa mọi dịch vụ đều ngoại tuyến. Wrangler có thể yêu cầu đăng nhập cho Workers AI. Nếu gặp yêu cầu này, kiểm tra đúng tài khoản và [cấu hình dịch vụ](https://developers.cloudflare.com/workers/local-development/bindings-per-env/) trước khi tiếp tục.

Để phát triển giao diện, giữ Worker chạy ở cổng 8787 rồi mở cửa sổ lệnh thứ hai và chạy `pnpm dev`. Vite phục vụ giao diện ở cổng 5173, chuyển tiếp yêu cầu API sang Worker. Chạy Vite riêng không khởi động Worker.

Chạy kiểm tra kiểu và bộ test tự động:

```bash
pnpm run typecheck
pnpm test
```

## Đối soát và WooCommerce trên môi trường thử

Trước khi nâng cấp từ 0014, sao lưu và thử khôi phục trên D1 riêng. Áp dụng lần lượt 0015 (phân bổ), 0016 ([thu ngân thử nghiệm](named-staff-pilot.md), mặc định tắt) và 0017 (iPhone). Dùng đúng thư mục migration của nhánh đang chạy.

- [Chốt ca](closeout.md) cho phép quản trị viên lọc theo tài khoản, giờ Việt Nam và xuất CSV.
- [Plugin WooCommerce 0.2.1](../plugins/pay-personal-woocommerce/README.md) hỗ trợ nhiều tài khoản. [Cấu hình webhook](../plugins/pay-personal-woocommerce/docs/ppwc-wire.md) với nguồn giao dịch đã xác thực.
- [Khóa riêng cho iPhone](../plugins/pay-personal-woocommerce/docs/IPHONE.md) gửi thông báo vào hộp thư rà soát. Những tin này không tự ghi sổ hay xác nhận đơn.

## Triển khai lên Cloudflare

Dùng tài khoản thử và D1 riêng trước. Không công khai màn hình đăng nhập lần đầu nếu chưa đặt `ADMIN_PASSWORD` hoặc giới hạn quyền truy cập. Kiểm tra cấu hình `DB`, `REALTIME_HUB`, `AI`, thư mục `dist/client` và lịch Cron trong [wrangler.jsonc](../wrangler.jsonc). Trước khi nâng cấp hoặc đổi nhánh, xem [lưu ý về đối soát và migration](#đối-soát-và-woocommerce-trên-môi-trường-thử).

### Cách 1: Dùng nút Deploy to Cloudflare

Nút này lấy mã từ kho GitHub được liên kết, không tự lấy các thay đổi chưa đẩy lên từ máy của bạn.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ptn1411/pay-personal)

1. Bấm nút **Deploy to Cloudflare** ở trên và đăng nhập tài khoản GitHub + Cloudflare của bạn.
2. Xem lại các thao tác Cloudflare đề xuất và kiểm tra kết quả:
   - Clone kho mã nguồn này về GitHub cá nhân của bạn.
   - Tự khởi tạo cơ sở dữ liệu **Cloudflare D1** (`pay-personal-db`) và gắn vào binding `DB`.
   - Build giao diện React Admin UI và deploy Worker kèm Cron Trigger `*/5 * * * *`.
3. Nếu không có `ADMIN_PASSWORD` và chưa có mật khẩu riêng, Worker có thể tự tạo mật khẩu và khóa phiên trong D1. Mật khẩu ban đầu chỉ hiện khi chưa được nhận và chưa có hoạt động trước đó. Đặt mật khẩu riêng trong **Cloudflare Dashboard → Workers & Pages → `pay-personal` → Settings → Variables and Secrets** bằng loại **Secret**, tên `ADMIN_PASSWORD`. Khóa nhận webhook (`ingest_api_key`) được tạo trong D1 nếu chưa có `INGEST_SECRET`.

### Cách 2: Triển khai thủ công bằng Wrangler CLI

#### Bước 1: Tạo cơ sở dữ liệu Cloudflare D1

```bash
pnpm exec wrangler login
pnpm exec wrangler d1 create pay-personal-db
```

Ghi `database_id` vừa tạo vào mục `d1_databases` trong [wrangler.jsonc](../wrangler.jsonc) nếu muốn ghim cố định ID. Đối chiếu tên cơ sở dữ liệu và tài khoản Cloudflare trước khi áp dụng migration lên D1 từ xa:

```bash
pnpm run db:migrate:remote
```

#### Bước 2: Mật khẩu quản trị

Đặt mật khẩu quản trị trước khi cho phép truy cập công khai. Cơ chế tạo mật khẩu tự động chỉ phù hợp khi bạn đã giới hạn quyền truy cập lần đầu.

```bash
pnpm exec wrangler secret put ADMIN_PASSWORD
# (Tuỳ chọn) Đặt khoá ký phiên đăng nhập riêng biệt:
pnpm exec wrangler secret put SESSION_SECRET
```

#### Bước 3: Build & Deploy

```bash
pnpm run deploy
```

#### Bước 4: Nối Cloudflare Email Routing vào Worker (tùy chọn)

Xem thêm [hướng dẫn Email Routing chi tiết](HUONG_DAN_EMAIL_ROUTING.md).

1. Mở **Cloudflare Dashboard** → chọn tên miền của bạn → **Email** → **Email Routing**.
2. Bật Email Routing nếu chưa bật.
3. Vào **Routing Rules** → **Create address**:
   - Custom address: `pay@tenmien-cua-ban.com`
   - Action: **Send to a Worker** → chọn `pay-personal`.
4. Trong **Gmail Settings → Forwarding and POP/IMAP → Add a forwarding address**, nhập `pay@tenmien-cua-ban.com`, rồi mở trang **Tổng quan** của `pay-personal` để lấy mã/link xác nhận Google.

## Cập nhật và phát hành

Khi kho gốc `ptn1411/pay-personal` phát hành phiên bản mới (GitHub Release), giao diện Web Admin của bạn sẽ tự kiểm tra qua Worker (cache 30 phút) và hiển thị nút **`Có bản mới vX.Y.Z`** trên thanh trên cùng (hoặc bấm **Phiên bản v...** ở cuối menu trái để kiểm tra thủ công).

> **Sao lưu trước khi cập nhật.** Dữ liệu giao dịch, tài khoản, liên kết thanh toán, cấu hình và khóa MCP được lưu trong D1 (`pay-personal-db`). `ensureSchema()` có thể bổ sung bảng hoặc cột còn thiếu, nhưng không thay thế kiểm tra migration, sao lưu và thử khôi phục. Kiểm tra riêng các biến bí mật đã cấu hình trên Worker.

### A. Kho tạo từ Fork trên GitHub

Nếu muốn cập nhật bằng tính năng **Sync fork**, kết nối kho đã fork với Cloudflare Workers Builds:

1. Ở góc phải trên cùng của trang GitHub repo gốc [ptn1411/pay-personal](https://github.com/ptn1411/pay-personal), bấm nút **Fork** → **Create fork** để đưa repo về GitHub của bạn (`https://github.com/<ten-cua-ban>/pay-personal`).
2. Vào **Cloudflare Dashboard → Workers & Pages → Create application → Import a repository** → chọn kho `pay-personal` vừa Fork (nhánh `main`).
3. Trong mục **Bindings**, đảm bảo đã gắn D1 database `pay-personal-db` vào biến **`DB`** (Cloudflare đọc sẵn từ [wrangler.jsonc](../wrangler.jsonc)) → bấm **Deploy**.

**Mỗi khi Web báo `Có bản mới vX.Y.Z`:**
1. Mở kho `pay-personal` trên GitHub của bạn (`https://github.com/<ten-cua-ban>/pay-personal`).
2. Ngay phía trên danh sách file, bấm **Sync fork** → chọn **Update branch**.
3. Chờ **Cloudflare Workers Builds** hoàn tất nếu đã bật tự động triển khai. Xác nhận đúng phiên bản, cấu hình và D1 trước khi mở lại cho người dùng.

### B. Kho tạo bằng Deploy to Cloudflare, không có Sync fork

Với kho dạng clone có cùng lịch sử Git, dùng workflow [Sync Upstream](../.github/workflows/sync-upstream.yml) khi bạn đã xem xét các thay đổi trên nhánh `main` và sẵn sàng cập nhật:

1. Mở kho `pay-personal` trên GitHub của bạn → chọn tab **Actions** → chọn workflow **Sync Upstream (Cập nhật bản mới)** ở cột trái.
2. Bấm **Run workflow** → giữ nguyên `ptn1411/pay-personal` → bấm **Run workflow**.
3. Workflow cố gắng gộp mã mới từ `ptn1411/pay-personal` vào nhánh `main`, kiểm tra rồi đẩy lên kho của bạn. Cloudflare có thể triển khai ngay nếu đã bật tự động. Nếu lịch sử không chung hoặc có xung đột, quy trình sẽ dừng. Giữ các thay đổi riêng trên nhánh khác và rà soát trước khi gộp thủ công.

### C. Git và Wrangler CLI

Các lệnh sau thay đổi nhánh hiện tại và triển khai lên Cloudflare. Chỉ chạy khi đã lưu lại thay đổi của bạn, xem phiên bản mới và xác nhận đúng Worker. Nếu cần migration, dừng sau khi cài phụ thuộc để áp dụng trên đúng D1 trước khi triển khai.

```bash
git pull https://github.com/ptn1411/pay-personal.git main
pnpm install
pnpm run deploy
```

### D. Phát hành từ kho gốc

- Tăng `"version"` trong [package.json](../package.json) và `APP_VERSION` trong [src/shared/version.ts](../src/shared/version.ts) rồi `git push` lên nhánh `main`.
- GitHub Action [`.github/workflows/release.yml`](../.github/workflows/release.yml) chỉ chạy công việc phát hành tại `ptn1411/pay-personal`. Với thẻ phiên bản mới, workflow chạy `typecheck`, `pnpm test`, `pnpm run build` rồi tạo **GitHub Release (`vX.Y.Z`)** kèm ghi chú tự động.

## Đăng nhập và khôi phục

### Đăng nhập bằng passkey

1. Mở trang quản trị qua HTTPS hoặc `http://localhost:5173` khi chạy local. Đăng nhập và vào **Cài đặt cửa hàng → Thu ngân & Bảo mật → Passkey**.
2. Đặt tên để nhận biết thiết bị, chọn **Thêm passkey** rồi xác nhận bằng vân tay, khuôn mặt hoặc mã PIN. Bạn có thể thêm nhiều khoá.
3. Lần sau, mở đúng tên miền đã đăng ký và chọn **Đăng nhập bằng passkey**. Bạn vẫn có thể dùng mật khẩu quản trị.

Để thu hồi một khoá, chọn **Xoá → Xác nhận xoá** bên cạnh tên khoá. Thao tác này chặn lần đăng nhập mới bằng khoá đó. Nếu mất thiết bị, hãy thu hồi cả phiên đang mở trong **Thiết bị đang đăng nhập**. Bạn có thể xoá bản lưu trên thiết bị trong trình quản lý mật khẩu.

### Khôi phục hoặc đổi mật khẩu quản trị

Chỉ dành cho chủ Worker hoặc quản trị viên được ủy quyền. Kiểm tra tên Worker, tài khoản và cơ sở dữ liệu trước khi thay đổi. Ưu tiên đăng nhập Google nếu đã cấu hình, hoặc đặt lại bằng bí mật của Worker. Khi có `ADMIN_PASSWORD`, giá trị này được ưu tiên hơn mật khẩu trong D1.

1. **Cách 1: Đặt lại bằng Wrangler CLI.**

   ```bash
   pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal
   ```

   Nếu cần chuyển về đổi mật khẩu trực tiếp trên giao diện web, kiểm tra cơ chế đăng nhập dự phòng trước khi bỏ biến bằng `pnpm exec wrangler secret delete ADMIN_PASSWORD --name pay-personal`. Bỏ biến có thể làm mật khẩu trong D1 có hiệu lực trở lại.

2. **Cách 2: Đặt lại trên Cloudflare Dashboard.**
   - Mở **Cloudflare Dashboard → Workers & Pages → `pay-personal` → Settings → Variables and Secrets → Add**.
   - Chọn **Secret**, đặt tên biến `ADMIN_PASSWORD`, nhập mật khẩu mới → bấm **Deploy**.

3. **Cách 3: Khôi phục qua D1 Console khi không dùng biến `ADMIN_PASSWORD`.**
   - Chỉ dùng nếu đã sao lưu, kiểm soát quyền truy cập cơ sở dữ liệu và có thể đổi mật khẩu ngay. Mở **Cloudflare Dashboard → Storage & Databases → D1 SQL Database → `pay-personal-db` → Console**. Mẫu SQL dưới đây ghi giá trị tạm chưa băm và thay thông tin xác thực cũ. Thay `THAY_BANG_MAT_KHAU_TAM_RIENG` bằng mật khẩu ngẫu nhiên dùng một lần, không dùng nguyên mẫu. Không chia sẻ câu lệnh đã điền.

   ```sql
   DELETE FROM settings WHERE key = 'admin_password_hash';
   INSERT OR REPLACE INTO settings (key, value, updated_at)
   VALUES
     ('generated_admin_password', 'THAY_BANG_MAT_KHAU_TAM_RIENG', datetime('now')),
     ('generated_admin_password_claimed', 'true', datetime('now'));
   ```

   - Dùng mật khẩu tạm để đăng nhập và đổi ngay trong **Cài đặt cửa hàng** để hệ thống băm `PBKDF2-SHA256` và xóa mật khẩu tạm. Thu hồi các phiên không còn sử dụng.

4. **Cách 4: Đăng nhập Google hoặc kiểm tra môi trường cục bộ.**
   - Nếu đã bật **Đăng nhập bằng Google** và thêm email quản trị vào danh sách cho phép, hãy đăng nhập trực tiếp bằng nút Google trên màn hình đăng nhập.
   - Nếu đang chạy cục bộ (`pnpm dev`), mở file `.dev.vars` ở thư mục gốc dự án để xem hoặc sửa `ADMIN_PASSWORD`.

## Tính năng và cách sử dụng

- **Nhận biến động qua Cloudflare Email Routing (`email()`)**
  - Giải mã MIME trực tiếp bằng `postal-mime`, kiểm tra chống giả mạo SPF/DKIM/DMARC theo header biên (`Authentication-Results`) của Cloudflare.
  - Bóc tách chuyên sâu HTML/text cho **Cake by VPBank, ACB, Timo** cùng bộ nhận diện hơn **40 ngân hàng Việt Nam** (Vietcombank, MBBank, Techcombank, BIDV, TPBank, VPBank, VietinBank, Sacombank, VIB, MSB, HDBank, Agribank...).
  - Tự động bắt thư **xác nhận chuyển tiếp Gmail** (`forwarding-noreply@google.com`) và hiển thị mã + link xác nhận chính chủ của Google ngay trên trang Tổng quan.
  - **Hộp thư đến**: đọc lại nội dung email đã gửi vào (ngân hàng, xác nhận Gmail, thư bị chặn giả mạo hoặc nằm ngoài whitelist), gồm người gửi, người nhận, tiêu đề và thân thư.
- **Nhận biến động qua HTTP Webhook (`POST /api/ingest/webhook` & `/api/ingest/email`)**
  - Cổng nhận hỗ trợ `X-Api-Key` hoặc HMAC-SHA256. Xem [xác thực đầu vào](../src/worker/index.ts) tại `verifyIngestAuth`. Để kiểm tra chữ ký **do Pay Personal gửi đi**, dùng [hướng dẫn webhook](integrations/webhook.md). Hai chiều có cấu hình riêng.
  - Hỗ trợ **Phím tắt iPhone** qua webhook cũ (`Form` URL-encoded hoặc multipart với `title` và `message`, `text/plain`, JSON, [hướng dẫn có ảnh](../public/iphone-setup/index.html)), **Android MacroDroid** (`application/x-www-form-urlencoded`), **SePay 12 trường**, **Nested JSON** và **Custom JSON**.
  - Tự động tách chuỗi gộp nhiều thông báo ngân hàng và chống trùng khi quét lại màn hình.
- **Chống trùng 2 lớp & Tách mã đơn hàng thông minh**
  - Lớp 1: Khoá duy nhất `(channel, external_event_id)` trên bảng `inbound_events`.
  - Lớp 2: Đối chiếu mã tham chiếu theo ngân hàng, tài khoản và chiều giao dịch. Hai lần chuyển bằng nhau cho cùng đơn vẫn ghi nhận riêng nếu mỗi lần có mã tham chiếu khác nhau (từ 4 ký tự). Khi thiếu mã tin cậy, hệ thống dùng cửa sổ 10 phút theo cùng tài khoản, mã đơn, số tiền và chiều giao dịch.
- **Đối soát từng lần chuyển (từ migration 0015)**
  - Link thanh toán chỉ tự ghi nhận tiền vào khi khớp đúng ngân hàng, tài khoản và mã đơn. Nếu tài khoản bị che, chỉ dùng khi khớp duy nhất một tài khoản đã lưu. Giao dịch ghi tay, nhập sao kê hoặc mô phỏng không xác nhận link. Khi sửa hoặc xóa khoản đã đối soát, số đã nhận và số còn thiếu được tính lại.
  - Hệ thống giữ nguyên tổng tiền lịch sử, không suy đoán từng lần chuyển trước khi nâng cấp. Sửa hoặc xóa giao dịch cũ chưa có phân bổ không tự điều chỉnh tổng này. Nếu bản sao cũ không có phân bổ, hãy khôi phục sang D1 trống thay vì ghi đè sổ đã có phân bổ.
- **Phát Webhook đích (Outbound) & Tự động thử lại qua Cron (`scheduled()`)**
  - Có định dạng tương thích SePay 12 trường (kèm `X-SePay-Signature` và `X-SePay-Timestamp` khi dùng chữ ký), JSON chuẩn và mẫu JSON tùy chỉnh (Discord, Slack, Lark, n8n...). Các định dạng này không cần tài khoản SePay.
  - Bộ lọc linh hoạt theo chiều tiền (`credit`/`debit`/`both`), ngân hàng, số tài khoản (hỗ trợ cả STK che dạng `xxxx4567890`), số tiền tối thiểu và tiền tố mã đơn (`DH`, `ORD`, `PAY`, `TT`...).
  - Với các kết nối có hỗ trợ gửi lại, khoảng chờ tăng dần. Cron `*/5 * * * *` xử lý tối đa 15 lượt gửi đến hạn mỗi lần. [LadiPage Ecom Store](integrations/ladipage.md) chỉ gửi tối đa một lần, không gửi mẫu và không thử lại. [Lark Custom Bot](integrations/lark.md) và LadiPage yêu cầu khớp chính xác ngân hàng và toàn bộ số tài khoản.
  - Xem [Telegram](integrations/telegram.md) để nhận tin thu chi. Với [Google Sheets](integrations/google-sheets.md), dùng bảng thử riêng và đầu nhận có xác thực trước khi chuyển dữ liệu thật.

### Thẻ, báo cáo và sổ vay nợ

- **Thẻ giao dịch** ở trang Giao dịch cho phép tạo thẻ màu, gắn hoặc gỡ cho từng giao dịch hay cả nhóm đã chọn. Bộ lọc thẻ và trạng thái báo cáo áp dụng cho cả CSV. Công cụ MCP `list_transactions` nhận `tag_id` và `report_visibility` (`all`, `visible` hoặc `hidden`).
- **Tự động ẩn giao dịch khỏi báo cáo** trong Cài đặt → Mã đơn, Email & AI. Mỗi quy tắc kết hợp ngân hàng, số tài khoản đầy đủ, chiều thu chi và một trong các từ khóa đã nhập. Dùng dấu phẩy để tách từ khóa. Lưu cài đặt để xử lý giao dịch mới hoặc chọn **Lưu và áp dụng cho giao dịch cũ** để quét lại. Tắt quy tắc không tự hiện lại các giao dịch đã ẩn. Mở chi tiết giao dịch để hiện lại.
- Giao dịch ẩn không tính vào tổng thu chi trên Tổng quan và báo cáo Telegram. Sổ giao dịch, số dư, thông báo và đối soát thanh toán vẫn giữ nguyên. Trên Telegram, dùng `/the` để lọc, `/gd 12` để gắn thẻ hoặc ẩn, `/xuat visible` hay `/xuat hidden` để xuất CSV. Biểu đồ thu và chi theo thẻ tính mỗi giao dịch một lần theo thẻ có ID nhỏ nhất.
- **Sổ vay nợ** theo dõi khoản phải thu và phải trả, hạn thanh toán, từng lần trả và số dư theo người. Số dư chỉ tính tiền gốc. Lãi hiển thị là ước tính theo dư nợ hiện tại và số ngày kể từ ngày bắt đầu. Sổ không tự cộng lãi. Báo cáo và tệp CSV áp dụng bộ lọc đang chọn. Hạn trả tính theo giờ Việt Nam.
- Chọn ghi thêm vào sổ thu chi để tạo giao dịch tiền mặt. Nếu đã có giao dịch ngân hàng, mở chi tiết giao dịch để gắn vào khoản vay hoặc đợt thanh toán thay vì ghi thêm. Khi xóa khoản vay hoặc lần trả, chỉ giao dịch do sổ tự tạo bị xóa theo. Hủy theo dõi vẫn giữ lịch sử. QR thu nợ được tạo trong trình duyệt. Khi nhận tiền, gắn giao dịch vào sổ để cập nhật dư nợ.
- Gửi `/no` trong Telegram để xem, tạo, thu/trả, tất toán, xuất CSV hoặc xem biểu đồ công nợ. Ví dụ khi bot hỏi khoản mới, nhập `cho_vay | An | 1,5tr | Học phí`. Dùng `/gd 12` để gắn giao dịch có sẵn. Chỉ cấp quyền cho người được phép xem và cập nhật toàn bộ sổ, kể cả thông tin liên hệ.

### Lệnh Telegram

- **Lệnh Telegram** hoạt động khi quản trị viên lưu cấu hình trong Cài đặt → Telegram & Loa đọc tiền rồi chọn **Kết nối webhook** trên tên miền HTTPS. Nút này thay webhook cũ của bot. Có thể lưu tối đa 10 Chat ID, cách nhau bằng dấu phẩy. Chat riêng chỉ nhận lệnh từ chính chủ. Với nhóm, nhập danh sách User ID được phép dùng toàn bộ lệnh. Mọi người trong nhóm đều thấy câu trả lời, kể cả CSV. Sau khi đổi token hoặc Chat ID, hãy kết nối lại. Dùng **Kiểm tra** để xem trạng thái và tải danh sách quyền, hoặc **Ngắt webhook** để dừng lệnh.
- Gửi `/menu` hoặc `/help` để mở hướng dẫn. Ghi nhanh bằng `/ghinhanh 185k ăn tối` hoặc `/ghinhanh +1,5tr lương`. Trong chat riêng có thể bỏ tên lệnh. Mặc định là tiền mặt. Dùng bí danh hoặc chọn tài khoản từ `/ghinhanh`. Lệnh nhập tiếp hết hạn sau 15 phút, có thể hủy bằng `/cancel`. Dùng `/ganday`, `/tim`, `/gd` và `/sua` để xem và sửa. Dùng `/hopthu` để phân tích lại tin bị bỏ qua theo cấu hình AI hiện tại.
- `/homnay`, `/thang` và `/bieudo 7d` gửi báo cáo PNG tính theo giờ Việt Nam. Chuyển giữa biểu đồ tròn thu/chi, cơ cấu theo ngân hàng và cột theo ngày ngay dưới ảnh. Ảnh được vẽ trong Worker. `/xuat` gửi CSV tối đa 5.000 dòng.
- `/link 250k Đơn A` hoặc `/qr 250k Đơn A` dùng tài khoản mặc định. Link QR có thời hạn 10 phút. Bot dọn ảnh khi có xác nhận thanh toán, khi hủy hoặc trong đợt cron sau khi hết hạn. QR đã tải về vẫn có thể dùng để chuyển khoản. Bảng lưu phiên QR và chống lặp tin được tạo khi kết nối webhook.

### Nhận diện, thông báo và màn hình bán hàng

- **Nhận diện thông minh bằng Cloudflare Workers AI (Fallback)**
  - Trong Cài đặt, có thể bật cảnh báo Telegram khi API AI riêng gặp lỗi lúc phân loại giao dịch hoặc tạo Regex. Mặc định tắt. Cần bật Telegram, cấu hình Bot Token và Chat ID. Mỗi phiên Worker gửi tối đa một tin mỗi phút đến Chat ID đầu tiên, kể cả khi không dùng được Workers AI.
  - Cảnh báo cho biết hệ thống có thử Workers AI hay không. Tin nhắn không chứa nội dung giao dịch hay phản hồi thô của API.
  - Khi được bật, dùng model trên Cloudflare Workers AI (có bật/tắt & chọn model trong **Cài đặt**) để lọc bỏ tin nhắc hoá đơn, quảng cáo hoặc giải mã thông báo từ app mới mà bộ lọc Regex không chắc chắn.
- **Realtime WebSocket (Durable Objects) & Loa đọc tiền về**
  - Sử dụng Cloudflare **Durable Object (`RealtimeHub`)** phát sự kiện giao dịch tức thì xuống trình duyệt, kêu chuông **Ting Ting** và đọc to số tiền bằng tiếng Việt.
- **Màn hình QR Quầy & In Bill / Hoá đơn (K58/K80/A5) & Hộp thư đến**
  - Hiển thị mã VietQR cỡ lớn tuỳ chỉnh nội dung chuyển khoản cho khách quét (hỗ trợ toàn màn hình, tự báo xanh khi tiền về), in phiếu xác nhận / hoá đơn bán hàng kèm QR, **Hộp thư đến** đọc lại email gốc, Tổng quan dòng tiền & biểu đồ 7 ngày, Lịch sử giao dịch + Xuất CSV chống Formula Injection, Dán thử & nạp file `.eml` trực tiếp, Live Test Webhook, Trình tạo thẻ **VietQR EMVCo NAPAS 247** cục bộ, và trang Cài đặt bảo mật.
- **Tối ưu & Bảo vệ biên Cloudflare**
  - Bật sẵn **Smart Placement** cho Workers + D1, hỗ trợ **Cloudflare Access** (Zero Trust JWT `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) và **Cloudflare Turnstile** (`TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`).

## Kiến trúc và bảo mật

```text
[Gmail / Bank Email] ──► Cloudflare Email Routing ──►┐
                                                     ├──► Pay Personal Worker ──► Cloudflare D1 (SQLite)
[iPhone / MacroDroid / API] ──► POST /api/ingest/* ──┘          │
                                                                ├──► Webhook đi (JSON, mẫu tương thích, bot)
                                                                ├──► Telegram Bot Alert
                                                                └──► React Admin UI (Workers Static Assets)
```

Các lớp bảo vệ mặc định:
- Phiên quản trị dùng **HttpOnly + SameSite=Strict + Secure** cookie ký `HMAC-SHA256`, kèm kiểm tra cùng nguồn (anti-CSRF) và giới hạn tốc độ đăng nhập chống brute-force trong D1 (`auth_rate_limits`).
- Chống giả mạo email (xác thực header `Authentication-Results` ngoài cùng từ edge MTA + whitelist người gửi ngân hàng).
- Giới hạn đích webhook (HTTPS khi triển khai, chặn loopback, RFC 1918, CGNAT `100.64.0.0/10`, link-local, IPv4-mapped/compatible IPv6, NAT64 `64:ff9b::`). Không tự đi theo chuyển hướng HTTP tùy ý. Ngoại lệ cho phản hồi Google Apps Script được kiểm tra riêng trong [bộ gửi](../src/worker/dispatcher.ts).
- Bảo vệ header đầy đủ (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`) và chống CSV Formula Injection khi xuất bảng kê.

## Cấu trúc thư mục

```text
pay-personal/
├── migrations/              # D1 SQLite schema migrations
├── docs/integrations/       # 18 hướng dẫn tích hợp hiển thị trên giao diện
├── integrations/            # Bộ nhận webhook cho lập trình viên
├── plugins/                 # Plugin và công cụ đối soát cho cửa hàng
├── src/
│   ├── client/              # React 18 + Vite Admin UI
│   │   ├── components/      # Toast, CopyChip, TransactionDetailDrawer
│   │   └── views/           # Dashboard, Transactions, VietQR, Inbound, Mailbox, Webhooks, Settings
│   ├── shared/              # Types, danh mục 40+ ngân hàng VN, bộ tạo EMVCo VietQR
│   └── worker/              # Cloudflare Worker API, D1 repo, parser, pipeline, dispatcher
├── test/                    # Vitest unit & integration tests + anonymized .eml fixtures
├── wrangler.jsonc           # Cấu hình Cloudflare Worker, D1 & Cron Trigger
└── .dev.vars.example        # Mẫu biến môi trường phát triển cục bộ
```

## Phạm vi sử dụng và thương hiệu

- **Dự án độc lập & không liên kết thương hiệu:** Pay Personal là phần mềm mã nguồn mở độc lập do người dùng tự triển khai trên tài khoản Cloudflare cá nhân. Dự án không liên kết, không đại diện và không phải sản phẩm chính thức của SePay; tên gọi `SePay` trong các tuỳ chọn webhook / API chỉ phục vụ khả năng tương thích kỹ thuật với các plugin sẵn có.
- **Mô hình tự sử dụng / tự đối soát:** Phần mềm được thiết kế để chủ tài khoản ngân hàng tự đối soát biến động số dư và tạo mã VietQR cho chính mình — **không phải** dịch vụ trung gian thanh toán, thu hộ hay chi hộ cho bên thứ ba. Nếu bạn có ý định cung cấp thành dịch vụ cho nhiều cửa hàng/người bán khác sử dụng chung, hãy tham vấn luật sư về quy định trung gian thanh toán và thương mại điện tử trước khi triển khai.
- **Chuẩn bị tuân thủ khi dùng thu tiền khách hàng tại Việt Nam:**
  1. Vào **Cài đặt cửa hàng** để điền đầy đủ *Tên đơn vị, Mã số thuế / Mã số hộ kinh doanh, Địa chỉ, Số điện thoại, Email tiếp nhận khiếu nại, Ghi chú thuế/phí vận chuyển* và *Chính sách đổi trả / hoàn tiền*. Hệ thống sẽ tự đồng bộ các thông tin này ra chân trang thanh toán công khai (`/pay/:slug`) và trang Chính sách bảo vệ dữ liệu (`/chinh-sach-bao-mat`).
  2. Dữ liệu trong **Cloudflare D1** và các dịch vụ tùy chọn như Telegram, Workers AI hoặc API AI khác có thể được xử lý ngoài Việt Nam. Khi kinh doanh, hãy rà soát luồng dữ liệu thực tế và hỏi chuyên gia pháp lý về nghĩa vụ liên quan đến chuyển dữ liệu cá nhân xuyên biên giới theo [Luật 91/2025/QH15](https://vanban.chinhphu.vn/?docid=214590&pageid=27160), [Nghị định 356/2025/NĐ-CP](https://vanban.chinhphu.vn/?docid=216387&pageid=27160) và nghĩa vụ thông báo nếu dùng trang đặt hàng hoặc bán hàng trực tiếp theo [Luật 122/2025/QH15](https://vanban.chinhphu.vn/?classid=1&docid=216503&pageid=27160&typegroupid=3), [Nghị định 248/2026/NĐ-CP](https://vanban.chinhphu.vn/?docid=218747&pageid=27160&typegroupid=4).
  3. Ảnh biên lai K58/K80/A5 do ứng dụng tạo chỉ là phiếu xác nhận thanh toán nội bộ, không thay thế hoá đơn điện tử theo quy định pháp luật về thuế.

## Giấy phép

Phát hành theo giấy phép [MIT](../LICENSE).
