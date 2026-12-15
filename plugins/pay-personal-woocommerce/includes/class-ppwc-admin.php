<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

/** Read-only inbox. Neither the review list nor the parser demo can post a payment. */
final class PPWC_Admin {
    private const CAP = 'manage_woocommerce';
    private const PAGE = 'ppwc-review';
    private const SIZE = 25;

    public static function register(): void {
        add_action('admin_enqueue_scripts', static function (string $screen): void {
            if (!str_ends_with($screen, '_page_' . self::PAGE) && !str_ends_with($screen, '_page_ppwc-receivers')) {
                return;
            }
            wp_enqueue_style('ppwc-admin', plugins_url('assets/admin.css', PPWC_FILE), [], PPWC_VERSION);
            wp_enqueue_script('ppwc-admin', plugins_url('assets/admin.js', PPWC_FILE), [], PPWC_VERSION, true);
        });
        add_action('admin_menu', static function (): void {
            add_submenu_page(
                'woocommerce', 'Pay Personal', 'Pay Personal', self::CAP,
                self::PAGE, [self::class, 'render']
            );
        });
    }

    private static function cell(string $text): void {
        echo '<td>' . esc_html($text) . '</td>';
    }

    private static function summary(array $event, int $order_id): void {
        $bank = (string) ($event['bank_code'] ?? '');
        $tail = substr((string) ($event['account_last4'] ?? $event['account_number'] ?? ''), -4);
        $source = (string) ($event['source'] ?? '');
        $when = (string) ($event['transaction_date'] ?? '');
        $amount = (int) ($event['amount_vnd'] ?? $event['amount'] ?? 0);
        self::cell($order_id > 0 ? '#' . $order_id : '—');
        self::cell(in_array($source, ['email', 'webhook', 'simulation', 'manual'], true) ? $source : '—');
        self::cell((preg_match('/^[A-Z][A-Z0-9]{1,14}$/D', $bank) ? $bank : '—')
            . (preg_match('/^[0-9]{4}$/D', $tail) ? ' ••••' . $tail : ''));
        self::cell($amount > 0 ? number_format($amount, 0, ',', '.') . ' ₫' : '—');
        self::cell(preg_match('/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/D', $when) ? $when : '—');
    }

    private static function reason(string $reason): string {
        return preg_match('/^[a-z][a-z0-9_]{0,63}$/D', $reason) ? $reason : 'review';
    }

    private static function guidance(string $reason): string {
        return match ($reason) {
            'missing_code', 'ambiguous_code', 'multiple_codes', 'code_conflict', 'code_mismatch', 'invalid_order_id'
                => 'Đối chiếu mã PP trong nội dung với đúng một đơn.',
            'bank_mismatch', 'account_mismatch', 'invalid_account', 'unsupported_bank'
                => 'Kiểm tra ngân hàng và số tài khoản khi đặt đơn.',
            'untrusted_reference' => 'Kiểm tra mã giao dịch gốc của ngân hàng.',
            'late_payment', 'before_order', 'future_receipt', 'invalid_transaction_date'
                => 'So giờ giao dịch với thời điểm tạo và hạn của đơn.',
            'overpaid' => 'Đã ghi nhận tiền dư. Kiểm tra số dư trước khi xử lý.',
            'wallet_manual_review' => 'Kiểm tra lịch sử ví gốc.',
            'unsupported_source' => 'Kiểm tra nguồn giao dịch. Mô phỏng không xác nhận đơn.',
            'order_not_payable', 'order_not_found' => 'Kiểm tra đơn và trạng thái trong WooCommerce.',
            default => 'Đối chiếu sao kê gốc, đơn hàng và nhật ký gửi.',
        };
    }

    private static function preview(): void {
        // This form never accepts a webhook secret or forwards a request to the REST route.
        check_admin_referer('ppwc_preview', 'ppwc_nonce');
        $raw = $_POST['ppwc_sample'] ?? null;
        if (!is_string($raw) || strlen($raw) > 32768) {
            echo '<p>Dữ liệu không hợp lệ hoặc quá dài.</p>';
            return;
        }
        $payload = json_decode(wp_unslash($raw), true, 12);
        if (!is_array($payload) || array_is_list($payload)) {
            echo '<p>Cần một đối tượng JSON.</p>';
            return;
        }
        $parsed = PPWC_Matcher::parse($payload);
        if (empty($parsed['ok'])) {
            $reason = self::reason((string) ($parsed['reason'] ?? ''));
            echo '<p class="ppwc-warn">Chưa đạt: <code>' . esc_html($reason) . '</code> ' . esc_html(self::guidance($reason)) . '</p>';
            return;
        }
        echo '<p>Đúng định dạng. Chưa xác thực nguồn, chữ ký, mã lưu trên đơn hay số tiền cần thu.</p>';
        echo '<div class="ppwc-scroll" tabindex="0" role="region" aria-label="Kết quả mô phỏng"><table class="widefat striped"><thead><tr><th>Đơn dự kiến</th><th>Nguồn khai báo</th><th>Tài khoản</th><th>Tiền</th><th>Giờ GD (UTC)</th></tr></thead><tbody><tr>';
        self::summary($parsed['event'], (int) $parsed['order_id']);
        echo '</tr></tbody></table></div>';
    }

    public static function render(): void {
        if (!current_user_can(self::CAP)) {
            wp_die('Không đủ quyền.', '', ['response' => 403]);
            return;
        }

        echo '<div class="wrap ppwc-admin" lang="vi"><h1>Pay Personal · Cần đối soát</h1>';
        echo '<p><a class="button" href="' . esc_url(admin_url('admin.php?page=ppwc-receivers')) . '">Quản lý cổng nhận tiền</a> <a class="button" href="#ppwc-preview">Thử đọc JSON</a></p>';
        echo '<p>Chỉ xem. Số đơn là gợi ý, không phải bằng chứng đã nhận tiền. Kiểm tra sao kê gốc và đơn WooCommerce trước khi xử lý.</p>';
        try {
            $total = PPWC_Webhook::review_count();
            $pages = max(1, (int) ceil($total / self::SIZE));
            $page = $_GET['ppwc_page'] ?? '';
            $page = min($pages, max(1, is_string($page) ? absint($page) : 1));
            $rows = PPWC_Webhook::review_items(self::SIZE, ($page - 1) * self::SIZE);
        } catch (RuntimeException $error) {
            echo '<div class="notice notice-error"><p>Không đọc được sổ giao dịch. Hãy kiểm tra cơ sở dữ liệu và thử lại.</p></div></div>';
            return;
        }
        echo '<section class="ppwc-box"><h2>Sự kiện cần kiểm tra (' . (int) $total . ')</h2>';
        echo '<div class="ppwc-scroll" tabindex="0" role="region" aria-label="Sổ đối soát"><table class="widefat striped"><thead><tr><th>ID sự kiện</th><th>Đơn gợi ý</th><th>Nguồn</th><th>Tài khoản</th><th>Tiền</th><th>Giờ GD (UTC)</th><th>Lý do</th></tr></thead><tbody>';
        foreach ($rows as $row) {
            echo '<tr>';
            self::cell((string) (int) $row['id']);
            self::summary($row, (int) ($row['order_id'] ?? 0));
            $reason = self::reason((string) ($row['reason'] ?? ''));
            echo '<td>' . esc_html(self::guidance($reason)) . '<br><code>' . esc_html($reason) . '</code></td>';
            echo '</tr>';
        }
        if (!$rows) {
            echo '<tr><td colspan="7">Chưa có sự kiện cần đối soát.</td></tr>';
        }
        echo '</tbody></table></div>';
        $url = admin_url('admin.php?page=' . self::PAGE);
        echo '<p>' . esc_html(sprintf('%d sự kiện · Trang %d/%d', $total, $page, $pages)) . ' ';
        foreach ([-1 => 'Trang trước', 1 => 'Trang sau'] as $delta => $label) {
            if ($page + $delta >= 1 && $page + $delta <= $pages) {
                echo '<a class="button" href="' . esc_url(add_query_arg('ppwc_page', $page + $delta, $url)) . '">' . esc_html($label) . '</a> ';
            }
        }
        echo '</p></section><section id="ppwc-preview" class="ppwc-box"><h2>Mô phỏng · Kiểm tra JSON v1</h2>';
        echo '<p>Chỉ dùng mẫu giả. Không dán thông tin khách hàng, mật khẩu hoặc khóa HMAC. Không gửi webhook, không ghi sổ, không thay đổi đơn.</p>';
        if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
            self::preview();
        }
        $file = __DIR__ . '/../adapter/example-v1.json';
        $example = is_readable($file) ? file_get_contents($file) : false;
        if (is_string($example) && $example !== '') {
            echo '<details><summary>Xem mẫu giả cho đơn #42</summary>';
            echo '<textarea class="large-text code" id="ppwc-example" aria-label="Ví dụ JSON" readonly rows="6">' . esc_textarea($example) . '</textarea>';
            echo '<button type="button" class="button" data-ppwc-clipboard="ppwc-example" hidden>Sao chép ví dụ</button> <span role="status" data-ppwc-copy-note></span></details>';
        }
        echo '<form method="post" action="' . esc_url($url . '#ppwc-preview') . '">';
        wp_nonce_field('ppwc_preview', 'ppwc_nonce', false);
        echo '<label for="ppwc-sample">Nội dung JSON (tối đa 16.384 ký tự)</label>';
        echo '<textarea id="ppwc-sample" name="ppwc_sample" rows="8" class="large-text code" autocomplete="off" spellcheck="false" maxlength="16384" required></textarea>';
        submit_button('Kiểm tra định dạng', 'secondary');
        echo '</form></section></div>';
    }
}
