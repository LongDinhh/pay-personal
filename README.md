# Pay Personal

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ptn1411/pay-personal)
[![CI](https://github.com/ptn1411/pay-personal/actions/workflows/ci.yml/badge.svg)](https://github.com/ptn1411/pay-personal/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> Cổng đối soát biến động số dư, tạo mã **VietQR NAPAS 247**, nhận thông báo đa kênh và phát **Webhook chuẩn SePay** chạy trọn gói trên **1 Cloudflare Worker + 1 D1 SQLite + React Admin UI** — không cần VPS, PostgreSQL, Redis hay mail server riêng.

---

## Đối soát và WooCommerce trên môi trường thử

Sao lưu và thử khôi phục trên D1 riêng trước khi nâng cấp từ 0014. Áp dụng lần lượt 0015 (phân bổ), 0016 ([thu ngân thử nghiệm](docs/named-staff-pilot.md), mặc định tắt) và 0017 (iPhone). Dùng đúng thư mục migration của nhánh đang chạy.

- [Chốt ca](docs/closeout.md) cho phép quản trị viên lọc theo tài khoản, giờ Việt Nam và xuất CSV.
- [Plugin WooCommerce 0.2.1](plugins/pay-personal-woocommerce/README.md) hỗ trợ nhiều tài khoản. [Cấu hình webhook](plugins/pay-personal-woocommerce/docs/ppwc-wire.md) với nguồn giao dịch đã xác thực.
- [Khóa riêng cho iPhone](plugins/pay-personal-woocommerce/docs/IPHONE.md) gửi thông báo vào hộp thư rà soát. Những tin này không tự ghi sổ hay xác nhận đơn.


## Tính năng nổi bật

- **Nhận biến động qua Cloudflare Email Routing (`email()`)**
  - Giải mã MIME trực tiếp bằng `postal-mime`, kiểm tra chống giả mạo SPF/DKIM/DMARC theo header biên (`Authentication-Results`) của Cloudflare.
  - Bóc tách chuyên sâu HTML/text cho **Cake by VPBank, ACB, Timo** cùng bộ nhận diện hơn **40 ngân hàng Việt Nam** (Vietcombank, MBBank, Techcombank, BIDV, TPBank, VPBank, VietinBank, Sacombank, VIB, MSB, HDBank, Agribank...).
  - Tự động bắt thư **xác nhận chuyển tiếp Gmail** (`forwarding-noreply@google.com`) và hiển thị mã + link xác nhận chính chủ của Google ngay trên trang Tổng quan.
  - **Hộp thư đến**: đọc lại nội dung email đã gửi vào (ngân hàng, xác nhận Gmail, thư bị chặn giả mạo hoặc nằm ngoài whitelist), gồm người gửi, người nhận, tiêu đề và thân thư.
- **Nhận biến động qua HTTP Webhook (`POST /api/ingest/webhook` & `/api/ingest/email`)**
  - Xác thực bằng `X-Api-Key` (so sánh thời gian hằng) hoặc chữ ký `X-Webhook-Signature` / `X-SePay-Signature` (`HMAC-SHA256`).
  - Hỗ trợ **Phím tắt iPhone** qua webhook cũ (`Form` URL-encoded hoặc multipart với `title` và `message`, `text/plain`, JSON, [hướng dẫn có ảnh](public/iphone-setup/index.html)), **Android MacroDroid** (`application/x-www-form-urlencoded`), **SePay 12 trường**, **Nested JSON** và **Custom JSON**.
  - Tự động tách chuỗi gộp nhiều thông báo ngân hàng và chống trùng khi quét lại màn hình.
- **Chống trùng 2 lớp & Tách mã đơn hàng thông minh**
  - Lớp 1: Khoá duy nhất `(channel, external_event_id)` trên bảng `inbound_events`.
  - Lớp 2: Đối chiếu mã tham chiếu theo ngân hàng, tài khoản và chiều giao dịch. Hai lần chuyển bằng nhau cho cùng đơn vẫn ghi nhận riêng nếu mỗi lần có mã tham chiếu khác nhau (từ 4 ký tự). Khi thiếu mã tin cậy, hệ thống dùng cửa sổ 10 phút theo cùng tài khoản, mã đơn, số tiền và chiều giao dịch.
- **Đối soát từng lần chuyển (từ migration 0015)**
  - Link thanh toán chỉ tự ghi nhận tiền vào khi khớp đúng ngân hàng, tài khoản và mã đơn. Nếu tài khoản bị che, chỉ dùng khi khớp duy nhất một tài khoản đã lưu. Giao dịch ghi tay, nhập sao kê hoặc mô phỏng không xác nhận link. Khi sửa hoặc xóa khoản đã đối soát, số đã nhận và số còn thiếu được tính lại.
  - Hệ thống giữ nguyên tổng tiền lịch sử, không suy đoán từng lần chuyển trước khi nâng cấp. Sửa hoặc xóa giao dịch cũ chưa có phân bổ không tự điều chỉnh tổng này. Nếu bản sao cũ không có phân bổ, hãy khôi phục sang D1 trống thay vì ghi đè sổ đã có phân bổ.
- **Phát Webhook đích (Outbound) & Tự động thử lại qua Cron (`scheduled()`)**
  - Tương thích **1:1 chuẩn SePay 12 trường** (kèm chữ ký `X-SePay-Signature` + `X-SePay-Timestamp`), JSON chuẩn, hoặc **Custom JSON Template** (Discord, Slack, Lark, n8n...).
  - Bộ lọc linh hoạt theo chiều tiền (`credit`/`debit`/`both`), ngân hàng, số tài khoản (hỗ trợ cả STK che dạng `xxxx4567890`), số tiền tối thiểu và tiền tố mã đơn (`DH`, `ORD`, `PAY`, `TT`...).
  - Tự động thử lại với khoảng chờ tăng dần. Cron `*/5 * * * *` xử lý tối đa 15 lượt gửi đến hạn mỗi lần.
  - Tích hợp gửi thông báo biến động tức thì qua **Telegram Bot**.
  - **Thẻ giao dịch** ở trang Giao dịch cho phép tạo thẻ màu, gắn hoặc gỡ cho từng giao dịch hay cả nhóm đã chọn. Bộ lọc thẻ và trạng thái báo cáo áp dụng cho cả CSV. Công cụ MCP `list_transactions` nhận `tag_id` và `report_visibility` (`all`, `visible` hoặc `hidden`).
  - **Tự động ẩn giao dịch khỏi báo cáo** trong Cài đặt → Mã đơn, Email & AI. Mỗi quy tắc kết hợp ngân hàng, số tài khoản đầy đủ, chiều thu chi và một trong các từ khóa đã nhập. Dùng dấu phẩy để tách từ khóa. Lưu cài đặt để xử lý giao dịch mới hoặc chọn **Lưu và áp dụng cho giao dịch cũ** để quét lại. Tắt quy tắc không tự hiện lại các giao dịch đã ẩn. Mở chi tiết giao dịch để hiện lại.
  - Giao dịch ẩn không tính vào tổng thu chi trên Tổng quan và báo cáo Telegram. Sổ giao dịch, số dư, thông báo và đối soát thanh toán vẫn giữ nguyên. Trên Telegram, dùng `/the` để lọc, `/gd 12` để gắn thẻ hoặc ẩn, `/xuat visible` hay `/xuat hidden` để xuất CSV. Biểu đồ thu và chi theo thẻ tính mỗi giao dịch một lần theo thẻ có ID nhỏ nhất.
  - **Sổ vay nợ** theo dõi khoản phải thu và phải trả, hạn thanh toán, từng lần trả và số dư theo người. Số dư chỉ tính tiền gốc. Lãi hiển thị là ước tính theo dư nợ hiện tại và số ngày kể từ ngày bắt đầu. Sổ không tự cộng lãi. Báo cáo và tệp CSV áp dụng bộ lọc đang chọn. Hạn trả tính theo giờ Việt Nam.
  - Chọn ghi thêm vào sổ thu chi để tạo giao dịch tiền mặt. Nếu đã có giao dịch ngân hàng, mở chi tiết giao dịch để gắn vào khoản vay hoặc đợt thanh toán thay vì ghi thêm. Khi xóa khoản vay hoặc lần trả, chỉ giao dịch do sổ tự tạo bị xóa theo. Hủy theo dõi vẫn giữ lịch sử. QR thu nợ được tạo trong trình duyệt. Khi nhận tiền, gắn giao dịch vào sổ để cập nhật dư nợ.
  - Gửi `/no` trong Telegram để xem, tạo, thu/trả, tất toán, xuất CSV hoặc xem biểu đồ công nợ. Ví dụ khi bot hỏi khoản mới, nhập `cho_vay | An | 1,5tr | Học phí`. Dùng `/gd 12` để gắn giao dịch có sẵn. Chỉ cấp quyền cho người được phép xem và cập nhật toàn bộ sổ, kể cả thông tin liên hệ.
  - **Lệnh Telegram** hoạt động khi quản trị viên lưu cấu hình trong Cài đặt → Telegram & Loa đọc tiền rồi chọn **Kết nối webhook** trên tên miền HTTPS. Nút này thay webhook cũ của bot. Có thể lưu tối đa 10 Chat ID, cách nhau bằng dấu phẩy. Chat riêng chỉ nhận lệnh từ chính chủ. Với nhóm, nhập danh sách User ID được phép dùng toàn bộ lệnh. Mọi người trong nhóm đều thấy câu trả lời, kể cả CSV. Sau khi đổi token hoặc Chat ID, hãy kết nối lại. Dùng **Kiểm tra** để xem trạng thái và tải danh sách quyền, hoặc **Ngắt webhook** để dừng lệnh.
  - Gửi `/menu` hoặc `/help` để mở hướng dẫn. Ghi nhanh bằng `/ghinhanh 185k ăn tối` hoặc `/ghinhanh +1,5tr lương`. Trong chat riêng có thể bỏ tên lệnh. Mặc định là tiền mặt. Dùng bí danh hoặc chọn tài khoản từ `/ghinhanh`. Lệnh nhập tiếp hết hạn sau 15 phút, có thể hủy bằng `/cancel`. Dùng `/ganday`, `/tim`, `/gd` và `/sua` để xem và sửa. Dùng `/hopthu` để phân tích lại tin bị bỏ qua theo cấu hình AI hiện tại.
  - `/homnay`, `/thang` và `/bieudo 7d` gửi báo cáo PNG tính theo giờ Việt Nam. Chuyển giữa biểu đồ tròn thu/chi, cơ cấu theo ngân hàng và cột theo ngày ngay dưới ảnh. Ảnh được vẽ trong Worker. `/xuat` gửi CSV tối đa 5.000 dòng.
  - `/link 250k Đơn A` hoặc `/qr 250k Đơn A` dùng tài khoản mặc định. Link QR có thời hạn 10 phút. Bot dọn ảnh khi có xác nhận thanh toán, khi hủy hoặc trong đợt cron sau khi hết hạn. QR đã tải về vẫn có thể dùng để chuyển khoản. Bảng lưu phiên QR và chống lặp tin được tạo khi kết nối webhook.
- **Nhận diện thông minh bằng Cloudflare Workers AI (Fallback)**
  - Trong Cài đặt, có thể bật cảnh báo Telegram khi API AI riêng gặp lỗi lúc phân loại giao dịch hoặc tạo Regex. Mặc định tắt. Cần bật Telegram, cấu hình Bot Token và Chat ID. Mỗi phiên Worker gửi tối đa một tin mỗi phút đến Chat ID đầu tiên, kể cả khi không dùng được Workers AI.
  - Cảnh báo cho biết hệ thống có thử Workers AI hay không. Tin nhắn không chứa nội dung giao dịch hay phản hồi thô của API.
  - Tự động dùng model trên Cloudflare Workers AI (có bật/tắt & chọn model trong **Cài đặt**) để lọc bỏ tin nhắc hoá đơn, quảng cáo hoặc giải mã thông báo từ app mới mà bộ lọc Regex không chắc chắn.
- **Realtime WebSocket (Durable Objects) & Loa đọc tiền về**
  - Sử dụng Cloudflare **Durable Object (`RealtimeHub`)** phát sự kiện giao dịch tức thì xuống trình duyệt, kêu chuông **Ting Ting** và đọc to số tiền bằng tiếng Việt.
- **Màn hình QR Quầy & In Bill / Hoá đơn (K58/K80/A5) & Hộp thư đến**
  - Hiển thị mã VietQR cỡ lớn tuỳ chỉnh nội dung chuyển khoản cho khách quét (hỗ trợ toàn màn hình, tự báo xanh khi tiền về), in phiếu xác nhận / hoá đơn bán hàng kèm QR, **Hộp thư đến** đọc lại email gốc, Tổng quan dòng tiền & biểu đồ 7 ngày, Lịch sử giao dịch + Xuất CSV chống Formula Injection, Dán thử & nạp file `.eml` trực tiếp, Live Test Webhook, Trình tạo thẻ **VietQR EMVCo NAPAS 247** cục bộ, và trang Cài đặt bảo mật.
- **Tối ưu & Bảo vệ biên Cloudflare**
  - Bật sẵn **Smart Placement** cho Workers + D1, hỗ trợ **Cloudflare Access** (Zero Trust JWT `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`) và **Cloudflare Turnstile** (`TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`).

---

## Kiến trúc & Bảo mật

```text
[Gmail / Bank Email] ──► Cloudflare Email Routing ──►┐
                                                     ├──► Pay Personal Worker ──► Cloudflare D1 (SQLite)
[iPhone / MacroDroid / API] ──► POST /api/ingest/* ──┘          │
                                                                ├──► Outbound Webhooks (SePay / JSON / Discord)
                                                                ├──► Telegram Bot Alert
                                                                └──► React Admin UI (Workers Static Assets)
```

Các lớp bảo vệ mặc định:
- Phiên quản trị dùng **HttpOnly + SameSite=Strict + Secure** cookie ký `HMAC-SHA256`, kèm kiểm tra cùng nguồn (anti-CSRF) và giới hạn tốc độ đăng nhập chống brute-force trong D1 (`auth_rate_limits`).
- Chống giả mạo email (xác thực header `Authentication-Results` ngoài cùng từ edge MTA + whitelist người gửi ngân hàng).
- Chống SSRF cho Webhook đích (bắt buộc HTTPS ở production, chặn loopback, RFC 1918, CGNAT `100.64.0.0/10`, link-local, IPv4-mapped/compatible IPv6, NAT64 `64:ff9b::`, và chặn HTTP redirect).
- Bảo vệ header đầy đủ (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`) và chống CSV Formula Injection khi xuất bảng kê.

---

## Yêu cầu hệ thống

- [Node.js](https://nodejs.org/) >= 22
- [pnpm](https://pnpm.io/) >= 10
- Tài khoản [Cloudflare](https://dash.cloudflare.com/) (gói **Free** đủ để vận hành)

---

## Chạy thử trên máy cá nhân (Local Development)

```bash
# 1. Cài đặt gói phụ thuộc
pnpm install

# 2. Tạo file biến môi trường local từ file mẫu và đổi mật khẩu quản trị
cp .dev.vars.example .dev.vars

# 3. Khởi tạo cơ sở dữ liệu D1 local
pnpm run db:migrate:local

# 4. Biên dịch giao diện React Admin UI
pnpm run build

# 5. Khởi chạy Worker + D1 + Admin UI tại http://127.0.0.1:8787
pnpm run dev:worker
```

> **Lưu ý:** File `.dev.vars` đã được đưa vào `.gitignore` — tuyệt đối không commit mật khẩu hoặc khoá thật lên Git.

Chạy kiểm tra kiểu và bộ test tự động:

```bash
pnpm run typecheck
pnpm test
```

---

## Triển khai lên Cloudflare (Production — Gói Free)

### Cách 1: Triển khai 1 chạm (Khuyên dùng)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ptn1411/pay-personal)

1. Bấm nút **Deploy to Cloudflare** ở trên và đăng nhập tài khoản GitHub + Cloudflare của bạn.
2. Cloudflare sẽ tự động:
   - Clone kho mã nguồn này về GitHub cá nhân của bạn.
   - Tự khởi tạo cơ sở dữ liệu **Cloudflare D1** (`pay-personal-db`) và gắn vào binding `DB`.
   - Build giao diện React Admin UI và deploy Worker kèm Cron Trigger `*/5 * * * *`.
3. Lần mở trang đầu tiên, nếu chưa có secret **`ADMIN_PASSWORD`**, Worker tự tạo mật khẩu quản trị và khóa phiên rồi lưu vào D1. Mật khẩu hiện trên màn đăng nhập để bạn vào được ngay. Khóa nhận webhook (`ingest_api_key`) cũng được tạo trong D1 khi chưa có `INGEST_SECRET`. Khi muốn mật khẩu riêng, vào **Cloudflare Dashboard → Workers & Pages → `pay-personal` → Settings → Variables and Secrets** và thêm **`ADMIN_PASSWORD`**.

---

### Cách cập nhật phiên bản mới 1 chạm (Dành cho người dùng Fork / Deploy GitHub)

Khi kho gốc `ptn1411/pay-personal` phát hành phiên bản mới (GitHub Release), giao diện Web Admin của bạn sẽ tự kiểm tra qua Worker (cache 30 phút) và hiển thị nút **`Có bản mới vX.Y.Z`** trên thanh trên cùng (hoặc bấm **Phiên bản v...** ở cuối menu trái để kiểm tra thủ công).

> **An toàn dữ liệu 100%:** Toàn bộ giao dịch, tài khoản ngân hàng, link thanh toán, cấu hình, mật khẩu và khoá MCP nằm trên **Cloudflare D1 (`pay-personal-db`)**. Khi cập nhật code mới, hàm `ensureSchema()` tự nâng cấp các bảng/cột còn thiếu mà **không làm mất dữ liệu cũ**.

#### A. Khuyên dùng cho người cài mới: Fork về GitHub để có nút `Sync fork` 1 chạm

Nếu muốn mỗi lần có bản mới chỉ cần **1 bấm trên GitHub** là Cloudflare tự động cập nhật:

1. Ở góc phải trên cùng của trang GitHub repo gốc [ptn1411/pay-personal](https://github.com/ptn1411/pay-personal), bấm nút **Fork** → **Create fork** để đưa repo về GitHub của bạn (`https://github.com/<ten-cua-ban>/pay-personal`).
2. Vào **Cloudflare Dashboard → Workers & Pages → Create application → Import a repository** → chọn kho `pay-personal` vừa Fork (nhánh `main`).
3. Trong mục **Bindings**, đảm bảo đã gắn D1 database `pay-personal-db` vào biến **`DB`** (Cloudflare đọc sẵn từ [wrangler.jsonc](wrangler.jsonc)) → bấm **Deploy**.

**Mỗi khi Web báo `Có bản mới vX.Y.Z`:**
1. Mở kho `pay-personal` trên GitHub của bạn (`https://github.com/<ten-cua-ban>/pay-personal`).
2. Ngay phía trên danh sách file, bấm **Sync fork** → chọn **Update branch**.
3. Đợi ~1 phút để **Cloudflare Workers Builds** tự build & deploy bản mới lên Worker của bạn (F5 lại trang Web là thấy số phiên bản mới).

#### B. Nếu trước đây bạn bấm nút *Deploy to Cloudflare* (Repo dạng Clone không có nút `Sync fork`)

Nút *Deploy to Cloudflare* mặc định tạo repo rời (Clone) nên GitHub không hiện nút *Sync fork*. Project đã kèm sẵn workflow **Sync Upstream** để bạn cập nhật chỉ bằng **1 lần bấm**:

1. Mở kho `pay-personal` trên GitHub của bạn → chọn tab **Actions** → chọn workflow **Sync Upstream (Cập nhật bản mới)** ở cột trái.
2. Bấm **Run workflow** → giữ nguyên `ptn1411/pay-personal` → bấm **Run workflow**.
3. Workflow tự kéo code mới nhất từ `ptn1411/pay-personal` gộp vào nhánh `main` của bạn, kích hoạt Cloudflare tự build & lên bản mới. *(Lưu ý: nếu bạn đã chỉnh trực tiếp file cốt lõi, hãy ưu tiên Fork mới hoặc chọn giữ file tuỳ chỉnh trước khi merge.)*

#### C. Nếu bạn cập nhật bằng máy tính (Git + Wrangler CLI)

```bash
git pull https://github.com/ptn1411/pay-personal.git main
pnpm install
pnpm run deploy
```

#### D. Dành cho chủ dự án khi phát hành bản mới

- Tăng `"version"` trong [package.json](package.json) và `APP_VERSION` trong [src/shared/version.ts](src/shared/version.ts) rồi `git push` lên nhánh `main`.
- GitHub Action [`.github/workflows/release.yml`](.github/workflows/release.yml) sẽ tự chạy `typecheck`, `pnpm test`, `pnpm run build` và tạo **GitHub Release (`vX.Y.Z`)** kèm Release Notes tự động để mọi website đang chạy nhận thông báo **Có bản mới**.

---

### Cách 2: Triển khai thủ công bằng Wrangler CLI

#### Bước 1: Tạo cơ sở dữ liệu Cloudflare D1

```bash
pnpm exec wrangler login
pnpm exec wrangler d1 create pay-personal-db
```

Ghi `database_id` vừa tạo vào mục `d1_databases` trong [wrangler.jsonc](wrangler.jsonc) (nếu muốn ghim cố định ID), sau đó áp dụng migration lên D1 remote:

```bash
pnpm run db:migrate:remote
```

#### Bước 2: Mật khẩu quản trị

Bỏ qua bước này nếu muốn Worker tự tạo mật khẩu và hiện trên màn đăng nhập. Muốn đặt mật khẩu riêng:

```bash
pnpm exec wrangler secret put ADMIN_PASSWORD
# (Tuỳ chọn) Đặt khoá ký phiên đăng nhập riêng biệt:
pnpm exec wrangler secret put SESSION_SECRET
```

#### Bước 3: Build & Deploy

```bash
pnpm run deploy
```

---

### Đăng nhập bằng passkey

1. Mở trang quản trị qua HTTPS hoặc `http://localhost:5173` khi chạy local. Đăng nhập và vào **Cài đặt cửa hàng → Thu ngân & Bảo mật → Passkey**.
2. Đặt tên để nhận biết thiết bị, chọn **Thêm passkey** rồi xác nhận bằng vân tay, khuôn mặt hoặc mã PIN. Bạn có thể thêm nhiều khoá.
3. Lần sau, mở đúng tên miền đã đăng ký và chọn **Đăng nhập bằng passkey**. Bạn vẫn có thể dùng mật khẩu quản trị.

Để thu hồi một khoá, chọn **Xoá → Xác nhận xoá** bên cạnh tên khoá. Thao tác này chặn lần đăng nhập mới bằng khoá đó. Nếu mất thiết bị, hãy thu hồi cả phiên đang mở trong **Thiết bị đang đăng nhập**. Bạn có thể xoá bản lưu trên thiết bị trong trình quản lý mật khẩu.

### Khôi phục / Đổi mật khẩu quản trị khi quên mật khẩu cũ

Pay Personal lưu xác thực hoàn toàn trên tài khoản Cloudflare của bạn (không gửi mật khẩu qua máy chủ trung gian). Khi quên mật khẩu hiện tại, bạn có thể khôi phục hoặc đặt lại bằng 1 trong 4 cách sau:

1. **Cách 1 — Đặt lại bằng Wrangler CLI (nhanh nhất, ghi đè mọi mật khẩu cũ):**

   ```bash
   pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal
   ```

   *(Nếu muốn mở khoá lại tính năng đổi mật khẩu trực tiếp trên giao diện Web sau khi đăng nhập, xoá secret bằng lệnh: `pnpm exec wrangler secret delete ADMIN_PASSWORD --name pay-personal`.)*

2. **Cách 2 — Đặt lại trên Cloudflare Dashboard (không cần máy tính):**
   - Mở **Cloudflare Dashboard → Workers & Pages → `pay-personal` → Settings → Variables and Secrets → Add**.
   - Chọn **Secret**, đặt tên biến `ADMIN_PASSWORD`, nhập mật khẩu mới → bấm **Deploy**.

3. **Cách 3 — Reset trong Cloudflare D1 Console (giữ chế độ đổi mật khẩu PBKDF2 trên Web):**
   - Mở **Cloudflare Dashboard → Storage & Databases → D1 SQL Database → `pay-personal-db` → Console** và chạy câu lệnh SQL sau (đặt mật khẩu tạm là `MatKhauTam_2026!`):

   ```sql
   DELETE FROM settings WHERE key = 'admin_password_hash';
   INSERT OR REPLACE INTO settings (key, value, updated_at)
   VALUES
     ('generated_admin_password', 'MatKhauTam_2026!', datetime('now')),
     ('generated_admin_password_claimed', 'true', datetime('now'));
   ```

   - Đăng nhập bằng `MatKhauTam_2026!`, sau đó mở **Cài đặt cửa hàng** để đổi sang mật khẩu chính thức (hệ thống tự băm `PBKDF2-SHA256` và xoá mật khẩu tạm).

4. **Cách 4 — Đăng nhập Google hoặc máy Local (`pnpm dev`):**
   - Nếu đã bật **Đăng nhập bằng Google** và thêm email quản trị vào danh sách cho phép, hãy đăng nhập trực tiếp bằng nút Google trên màn hình đăng nhập.
   - Nếu đang chạy cục bộ (`pnpm dev`), mở file `.dev.vars` ở thư mục gốc dự án để xem hoặc sửa `ADMIN_PASSWORD`.

---

### Bước 4: Nối Cloudflare Email Routing vào Worker (tuỳ chọn)

1. Mở **Cloudflare Dashboard** → chọn tên miền của bạn → **Email** → **Email Routing**.
2. Bật Email Routing nếu chưa bật.
3. Vào **Routing Rules** → **Create address**:
   - Custom address: `pay@tenmien-cua-ban.com`
   - Action: **Send to a Worker** → chọn `pay-personal`.
4. Trong **Gmail Settings → Forwarding and POP/IMAP → Add a forwarding address**, nhập `pay@tenmien-cua-ban.com`, rồi mở trang **Tổng quan** của `pay-personal` để lấy mã/link xác nhận Google.

---

## Cấu trúc thư mục

```text
pay-personal/
├── migrations/              # D1 SQLite schema migrations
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

---

## Lưu ý pháp lý & Thương hiệu (Dành cho người tự triển khai)

- **Dự án độc lập & không liên kết thương hiệu:** Pay Personal là phần mềm mã nguồn mở độc lập do người dùng tự triển khai trên tài khoản Cloudflare cá nhân. Dự án không liên kết, không đại diện và không phải sản phẩm chính thức của SePay; tên gọi `SePay` trong các tuỳ chọn webhook / API chỉ phục vụ khả năng tương thích kỹ thuật với các plugin sẵn có.
- **Mô hình tự sử dụng / tự đối soát:** Phần mềm được thiết kế để chủ tài khoản ngân hàng tự đối soát biến động số dư và tạo mã VietQR cho chính mình — **không phải** dịch vụ trung gian thanh toán, thu hộ hay chi hộ cho bên thứ ba. Nếu bạn có ý định cung cấp thành dịch vụ cho nhiều cửa hàng/người bán khác sử dụng chung, hãy tham vấn luật sư về quy định trung gian thanh toán và thương mại điện tử trước khi triển khai.
- **Chuẩn bị tuân thủ khi dùng thu tiền khách hàng tại Việt Nam:**
  1. Vào **Cài đặt cửa hàng** để điền đầy đủ *Tên đơn vị, Mã số thuế / Mã số hộ kinh doanh, Địa chỉ, Số điện thoại, Email tiếp nhận khiếu nại, Ghi chú thuế/phí vận chuyển* và *Chính sách đổi trả / hoàn tiền*. Hệ thống sẽ tự đồng bộ các thông tin này ra chân trang thanh toán công khai (`/pay/:slug`) và trang Chính sách bảo vệ dữ liệu (`/chinh-sach-bao-mat`).
  2. Dữ liệu giao dịch lưu trên **Cloudflare D1** (và các dịch vụ tuỳ chọn như Telegram, Workers AI, API AI bên thứ ba) đặt ở nước ngoài. Nếu vận hành cho hoạt động kinh doanh, hãy tham vấn luật sư về nghĩa vụ lập hồ sơ đánh giá tác động chuyển dữ liệu cá nhân xuyên biên giới theo **Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15** và **Nghị định 356/2025/NĐ-CP**, cũng như nghĩa vụ thông báo nền tảng thương mại điện tử theo **Luật Thương mại điện tử 122/2025/QH15** và **Nghị định 248/2026/NĐ-CP** (nếu dùng làm trang đặt hàng/bán hàng trực tiếp).
  3. Ảnh biên lai K58/K80/A5 do ứng dụng tạo chỉ là phiếu xác nhận thanh toán nội bộ, không thay thế hoá đơn điện tử theo quy định pháp luật về thuế.

---

## Giấy phép

Phát hành theo giấy phép [MIT](LICENSE).
