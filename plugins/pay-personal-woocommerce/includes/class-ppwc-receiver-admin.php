<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

/** Edit each receiver in Woo's own settings. This screen only registers and orders IDs. */
final class PPWC_Receiver_Admin {
    private const CAP = 'manage_woocommerce';
    private const PAGE = 'ppwc-receivers';
    private const ACTION = 'ppwc_receivers';

    public static function register(): void {
        add_action('admin_menu', static function (): void {
            add_submenu_page('woocommerce', 'Cổng Pay Personal', 'Cổng Pay Personal', self::CAP,
                self::PAGE, [self::class, 'render']);
        });
        add_action('admin_post_' . self::ACTION, [self::class, 'save']);
    }

    private static function settings_url(string $id): string {
        return admin_url('admin.php?page=wc-settings&tab=checkout&section=' . $id);
    }

    private static function fail(string $message, int $code = 400): never {
        wp_die(esc_html($message), '', ['response' => $code]);
        exit;
    }

    /** Move only our methods. Other payment methods retain their relative positions. */
    private static function move(array $ids, string $id, int $delta): void {
        $from = array_search($id, $ids, true);
        if ($from === false || !isset($ids[$from + $delta])) {
            self::fail('Không thể đổi vị trí cổng này.');
        }
        $other = $ids[$from + $delta];
        $ordering = get_option('woocommerce_gateway_order', []);
        $ordering = is_array($ordering) ? array_filter($ordering, 'is_numeric') : [];
        asort($ordering, SORT_NUMERIC);
        $all = array_values(array_unique(array_merge(array_keys($ordering), $ids)));
        $a = array_search($id, $all, true);
        $b = array_search($other, $all, true);
        [$all[$a], $all[$b]] = [$all[$b], $all[$a]];
        if (!update_option('woocommerce_gateway_order', array_flip($all))) {
            self::fail('Không lưu được thứ tự cổng.', 409);
        }
    }

    public static function save(): void {
        if (!current_user_can(self::CAP) || ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST'
            || !check_admin_referer(self::ACTION, 'ppwc_nonce')) {
            self::fail('Không đủ quyền hoặc phiên đã hết hạn.', 403);
        }
        $id = is_string($_POST['ppwc_id'] ?? null) ? wp_unslash($_POST['ppwc_id']) : '';
        $operation = $_POST['ppwc_operation'] ?? '';
        $url = admin_url('admin.php?page=' . self::PAGE);
        if ($operation === 'add') {
            if (!preg_match(PPWC_Receivers::SLUG, $id)) {
                self::fail('Mã cổng phải bắt đầu bằng chữ thường, chỉ dùng a–z, 0–9 và _, tối đa 24 ký tự.');
            }
            $slugs = get_option(PPWC_Receivers::OPTION, []);
            $gateway = PPWC_GATEWAY_ID . '_' . $id;
            if (!is_array($slugs) || !array_is_list($slugs) || in_array($id, $slugs, true)
                || get_option('woocommerce_' . $gateway . '_settings', null) !== null) {
                self::fail('Mã cổng đã tồn tại hoặc danh sách cổng không hợp lệ.', 409);
            }
            // No delete, no rename: disabled methods retain all links to historic orders.
            $slugs[] = $id;
            if (!update_option(PPWC_Receivers::OPTION, $slugs)) {
                self::fail('Chưa lưu được cổng. Hãy tải lại danh sách.', 409);
            }
            $url = self::settings_url($gateway);
        } elseif (in_array($operation, ['up', 'down'], true)) {
            self::move(PPWC_Receivers::ids(), $id, $operation === 'up' ? -1 : 1);
        } else {
            self::fail('Thao tác không hợp lệ.');
        }
        wp_safe_redirect($url, 303);
        exit;
    }

    private static function form(): void {
        echo '<form action="' . esc_url(admin_url('admin-post.php')) . '" method="post">';
        echo '<input type="hidden" name="action" value="' . esc_attr(self::ACTION) . '">';
        wp_nonce_field(self::ACTION, 'ppwc_nonce', false);
    }

    public static function render(): void {
        if (!current_user_can(self::CAP)) {
            self::fail('Không đủ quyền.', 403);
        }
        $ids = PPWC_Receivers::ids();
        echo '<div class="wrap"><h1>Cổng Pay Personal</h1>';
        echo '<p>Mỗi cổng nhận tiền vào một tài khoản. Để ngừng nhận đơn mới, chọn <strong>Cấu hình</strong> rồi bỏ chọn Bật. Đơn cũ luôn dùng thông tin đã lưu.</p>';
        echo '<p>Mọi cổng dùng chung khóa ký của <a href="' . esc_url(self::settings_url(PPWC_GATEWAY_ID)) . '">cổng chính</a> hoặc PPWC_WEBHOOK_SECRET. Cổng chính có thể tắt.</p>';
        echo '<p><strong>Ví điện tử:</strong> Không tạo QR, không tự xác nhận và không tự hủy. Khi hết hạn, kiểm tra lịch sử ví rồi xử lý đơn đang giữ trong WooCommerce.</p>';
        echo '<table class="widefat striped"><thead><tr><th>Phương thức</th><th>Tài khoản nhận</th><th>Trạng thái</th><th>Thứ tự</th><th></th></tr></thead><tbody>';
        foreach ($ids as $i => $id) {
            $settings = PPWC_Receivers::settings($id);
            $display = PPWC_Receivers::display($settings, $id);
            $valid = PPWC_Gateway::valid_account($settings);
            $tail = $valid ? $settings['bank_code'] . ' ••••' . substr($settings['account_number'], -4) : 'Chưa cấu hình';
            $state = PPWC_Gateway::configured($settings, $id) ? 'Đã bật' : (($settings['enabled'] ?? '') === 'yes' ? 'Cần kiểm tra' : 'Đã tắt');
            echo '<tr><td><img width="34" height="26" style="object-fit:contain;vertical-align:middle" alt="" src="'
                . esc_url(PPWC_Receivers::icon($settings)) . '"> <strong>' . esc_html($display['title']) . '</strong><br><code>' . esc_html($id) . '</code></td>';
            echo '<td>' . esc_html($tail) . '</td><td>' . esc_html($state) . '</td><td>';
            self::form();
            echo '<input type="hidden" name="ppwc_id" value="' . esc_attr($id) . '">';
            if ($i > 0) {
                echo '<button type="submit" class="button" name="ppwc_operation" value="up">↑ Lên</button> ';
            }
            if ($i + 1 < count($ids)) {
                echo '<button type="submit" class="button" name="ppwc_operation" value="down">↓ Xuống</button>';
            }
            echo '</form></td><td><a class="button" href="' . esc_url(self::settings_url($id)) . '">Cấu hình</a></td></tr>';
        }
        echo '</tbody></table><h2>Thêm cổng nhận tiền</h2>';
        self::form();
        echo '<label for="ppwc-slug">Mã cố định, ví dụ <code>quay2</code> hoặc <code>vi_momo</code>:</label> ';
        echo '<input type="text" id="ppwc-slug" name="ppwc_id" pattern="[a-z][a-z0-9_]{0,23}" maxlength="24" required> ';
        echo '<button class="button button-primary" name="ppwc_operation" value="add">Thêm và cấu hình</button></form>';
        echo '<p>Mã dùng chữ thường, số và dấu gạch dưới, không đổi sau khi tạo. Có thể thay tên hiển thị và logo bất cứ lúc nào.</p></div>';
    }
}
