<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

/**
 * The customer surface never writes an order, interprets a transfer or accepts proof.
 * Only the Woo order and the authenticated reconciliation projection drive the display.
 */
final class PPWC_Storefront {
    private const REST_NAMESPACE = 'pay-personal/v1';
    private const NO_STORE = 'private, no-store, no-cache, must-revalidate, max-age=0';
    private static array $rendered = [];
    private const TITLES = [
        'waiting' => 'Chờ chuyển khoản',
        'partial' => 'Cần chuyển thêm',
        'paid' => 'Đã thanh toán',
        'expired' => 'Đã hết hạn thanh toán',
        'closed' => 'Đơn không còn chờ thanh toán',
        'review' => 'Vui lòng liên hệ cửa hàng',
        'checking' => 'Đang đối soát giao dịch',
    ];

    public static function register(): void {
        add_action('rest_api_init', [self::class, 'routes']);
        add_filter('rest_post_dispatch', [self::class, 'rest_headers'], 10, 3);
        add_action('template_redirect', [self::class, 'private_page'], 0);
        add_action('wp_enqueue_scripts', [self::class, 'styles']);
        // Both Classic and the Order Confirmation Status block fire this early.
        add_action('woocommerce_before_thankyou', [self::class, 'render_once'], 5);
        foreach (PPWC_Receivers::ids() as $id) {
            // Fallback for themes and custom block templates without the early hook.
            add_action('woocommerce_thankyou_' . $id, [self::class, 'render_once']);
            add_action('woocommerce_receipt_' . $id, [self::class, 'render_once']);
        }
        add_action('woocommerce_view_order', [self::class, 'render_once'], 6);
        add_action('woocommerce_email_before_order_table', [self::class, 'email'], 10, 4);
    }

    private static function is_customer_page(): bool {
        return is_order_received_page() || is_wc_endpoint_url('view-order') || is_wc_endpoint_url('order-pay');
    }

    public static function private_page(): void {
        if (!self::is_customer_page()) {
            return;
        }
        if (!defined('DONOTCACHEPAGE')) {
            define('DONOTCACHEPAGE', true);
        }
        if (!headers_sent()) {
            nocache_headers();
            header('Cache-Control: ' . self::NO_STORE);
            header('Referrer-Policy: no-referrer');
        }
    }

    public static function styles(): void {
        if (self::is_customer_page()) {
            wp_enqueue_style('ppwc-storefront', plugins_url('assets/storefront.css', PPWC_FILE), [], PPWC_VERSION);
        }
    }

    public static function routes(): void {
        register_rest_route(self::REST_NAMESPACE, '/status', [
            'methods' => 'POST',
            'permission_callback' => [self::class, 'can_read_status'],
            'callback' => [self::class, 'status'],
        ]);
    }

    public static function rest_headers($response, $server, $request) {
        if (rtrim($request->get_route(), '/') === '/' . self::REST_NAMESPACE . '/status') {
            $response->header('Cache-Control', self::NO_STORE);
            $response->header('Pragma', 'no-cache');
        }
        return $response;
    }

    private static function owner(WC_Order $order): bool {
        $uid = get_current_user_id();
        return $uid > 0 && ((int) $order->get_customer_id('edit') === $uid || current_user_can('manage_woocommerce'));
    }

    private static function valid_key(WC_Order $order, $key): bool {
        return is_string($key) && $key !== '' && strlen($key) <= 128
            && hash_equals((string) $order->get_order_key('edit'), $key);
    }

    private static function denied(): WP_Error {
        return new WP_Error('ppwc_unavailable', 'Không thể xem thông tin thanh toán.', ['status' => 404]);
    }

    private static function authorized_order(WP_REST_Request $request): ?WC_Order {
        $body = $request->get_json_params();
        // Reject extra fields: this is deliberately not a payment submission endpoint.
        if (!is_array($body) || array_keys($body) !== ['order_id'] || !is_int($body['order_id'])
            || $body['order_id'] <= 0 || $body['order_id'] > 9999999999) {
            return null;
        }
        $order = wc_get_order($body['order_id']);
        if (!$order instanceof WC_Order || !PPWC_Receivers::owns($order)) {
            return null;
        }
        if (self::valid_key($order, $request->get_header('X-PPWC-Order-Key'))) {
            return $order;
        }
        $nonce = (string) $request->get_header('X-WP-Nonce');
        return $nonce !== '' && wp_verify_nonce($nonce, 'wp_rest') && self::owner($order) ? $order : null;
    }

    public static function can_read_status(WP_REST_Request $request): bool|WP_Error {
        return self::authorized_order($request) ? true : self::denied();
    }

    public static function status(WP_REST_Request $request): WP_REST_Response|WP_Error {
        $order = self::authorized_order($request);
        if (!$order) {
            return self::denied();
        }
        return new WP_REST_Response(self::state($order), 200, ['Cache-Control' => self::NO_STORE]);
    }

    /** No order keys, buyer data, receiver details, internal reasons or gateway settings here. */
    private static function state(WC_Order $order): array {
        $now = time();
        $state = ['state' => 'review', 'remaining_vnd' => 0, 'expires_at' => 0, 'server_now' => $now];
        if ($order->is_paid()) {
            $state['state'] = 'paid';
            return $state;
        }
        $expires = (string) $order->get_meta('_ppwc_expires_at', true, 'edit');
        $valid_expiry = preg_match('/^[1-9][0-9]{0,10}$/D', $expires) === 1;
        if (!$order->has_status(['pending', 'on-hold'])) {
            $state['state'] = $order->has_status('cancelled') && $valid_expiry && (int) $expires <= $now
                ? 'expired' : 'closed';
            return $state;
        }
        $account = $order->get_meta('_ppwc_account', true, 'edit');
        if ($valid_expiry && (int) $expires <= $now && PPWC_Receivers::wallet($account)
            && $order->get_meta('_ppwc_review', true, 'edit') === 'wallet_expired') {
            $state['state'] = 'expired';
            return $state;
        }
        $code = (string) $order->get_meta('_ppwc_payment_code', true, 'edit');
        $amount = PPWC_Gateway::amount_vnd($order->get_meta('_ppwc_amount_vnd', true, 'edit'));
        $raw = $order->get_meta('_ppwc_received_vnd', true, 'edit');
        $received = in_array($raw, ['', 0, '0', null], true) ? 0 : PPWC_Gateway::amount_vnd($raw);
        if ($order->get_date_paid('edit') || (string) $order->get_meta('_ppwc_version', true, 'edit') !== '1' || $order->get_currency('edit') !== 'VND'
            || !$amount || $amount !== PPWC_Gateway::amount_vnd($order->get_total('edit')) || $received === null
            || !$valid_expiry || !is_array($account) || !PPWC_Gateway::valid_account($account)
            || !preg_match('/^PP[0-9]{16}$/D', $code) || (int) substr($code, 2, 10) !== $order->get_id()
            || !in_array($order->get_meta('_ppwc_review', true, 'edit'), ['', null, false, 0, '0', 'no'], true)) {
            return $state;
        }
        $state['expires_at'] = (int) $expires;
        if ($state['expires_at'] <= $now) {
            $state['state'] = 'expired';
        } elseif ($received >= $amount || PPWC_Webhook::has_pending($order->get_id())) {
            // Even if the projection covers the full amount, only Woo is_paid() means paid.
            $state['state'] = 'checking';
        } else {
            $state['state'] = $received > 0 ? 'partial' : 'waiting';
            $state['remaining_vnd'] = $amount - $received;
        }
        return $state;
    }

    private static function expiry_label(int $expires): string {
        return wp_date('H:i:s d/m/Y', $expires, new DateTimeZone('Asia/Ho_Chi_Minh')) . ' (giờ Việt Nam)';
    }

    private static function fields(WC_Order $order, int $remaining): array {
        $account = $order->get_meta('_ppwc_account', true, 'edit');
        return [
            'bank' => PPWC_Receivers::wallet($account)
                ? ['Ví điện tử', PPWC_Matcher::WALLETS[$account['bank_code']]['label'], '']
                : ['Ngân hàng', $account['bank_code'], ''],
            'holder' => [PPWC_Receivers::wallet($account) ? 'Chủ ví' : 'Chủ tài khoản', $account['account_holder'], ''],
            'number' => [PPWC_Receivers::wallet($account) ? 'Số ví' : 'Số tài khoản', $account['account_number'], $account['account_number']],
            'amount' => ['Số tiền cần chuyển', number_format($remaining, 0, ',', '.') . ' ₫', (string) $remaining],
            'code' => ['Nội dung chuyển khoản', $order->get_meta('_ppwc_payment_code', true, 'edit'), $order->get_meta('_ppwc_payment_code', true, 'edit')],
        ];
    }

    public static function render_once($order_id): void {
        self::render($order_id, true);
    }

    private static function render_field(string $id, array $field): void {
        [$label, $value, $copy] = $field;
        ?>
        <div class="ppwc-field ppwc-<?php echo esc_attr($id); ?>">
            <dt><?php echo esc_html($label); ?></dt>
            <dd>
                <strong data-field="<?php echo esc_attr($id); ?>"><?php echo esc_html((string) $value); ?></strong>
                <?php if ($copy !== '') : ?>
                    <button hidden type="button" data-ppwc-copy="<?php echo esc_attr($id); ?>"
                        data-value="<?php echo esc_attr((string) $copy); ?>"
                        aria-label="<?php echo esc_attr('Sao chép: ' . $label); ?>">Sao chép</button>
                <?php endif; ?>
            </dd>
        </div>
        <?php
    }

    public static function render($order_id, bool $once = false): void {
        $order = wc_get_order($order_id);
        if (!$order instanceof WC_Order || !PPWC_Receivers::owns($order)) {
            return;
        }
        $key = isset($_GET['key']) && is_string($_GET['key']) ? wp_unslash($_GET['key']) : '';
        $owner = self::owner($order);
        if (!$owner && !self::valid_key($order, $key)) {
            return;
        }
        if ($once) {
            $id = (int) $order->get_id();
            if (isset(self::$rendered[$id])) {
                return;
            }
            self::$rendered[$id] = true;
        }
        $status = self::state($order);
        $name = $status['state'];
        $can_pay = $status['remaining_vnd'] > 0;
        $watch = $can_pay || $name === 'checking';
        $wallet = PPWC_Receivers::wallet($order->get_meta('_ppwc_account', true, 'edit'));
        if ($watch) {
            if (!$wallet) {
                wp_enqueue_script('ppwc-qr', plugins_url('assets/vendor/qr.js', PPWC_FILE), [], PPWC_VERSION, true);
                wp_enqueue_script('ppwc-vietqr', plugins_url('assets/vietqr.js', PPWC_FILE), ['ppwc-qr'], PPWC_VERSION, true);
            }
            wp_enqueue_script('ppwc-storefront', plugins_url('assets/storefront.js', PPWC_FILE), $wallet ? [] : ['ppwc-vietqr'], PPWC_VERSION, true);
        }
        $message = match ($name) {
            'paid' => 'Cửa hàng đã ghi nhận thanh toán. Bạn không cần chuyển thêm.',
            'waiting' => $wallet ? 'Mở đúng ứng dụng ví, kiểm tra người nhận và ghi mã đơn nếu có ô lời nhắn. Cửa hàng xác nhận thủ công. Không chuyển lại khi chờ.'
                : 'Quét VietQR hoặc sao chép bên dưới. Kiểm tra tên người nhận trước khi chuyển.',
            'partial' => 'Chỉ chuyển số tiền còn thiếu và giữ nguyên nội dung chuyển khoản.',
            'checking' => 'Vui lòng đợi xác nhận của cửa hàng. Không chuyển thêm tiền.',
            default => 'Không chuyển thêm tiền. Nếu bạn đã chuyển khoản, hãy liên hệ cửa hàng.',
        };
        ?>
        <section class="ppwc-payment" lang="vi" id="ppwc-payment" aria-label="Thanh toán Pay Personal" data-state="<?php echo esc_attr($name); ?>"
            <?php if ($watch) : ?>
            data-ppwc-status="<?php echo esc_url(rest_url(self::REST_NAMESPACE . '/status')); ?>"
            data-order-id="<?php echo esc_attr((string) $order->get_id()); ?>"
            data-expires="<?php echo esc_attr((string) $status['expires_at']); ?>"
            data-now="<?php echo esc_attr((string) $status['server_now']); ?>"
            data-nonce="<?php echo esc_attr($owner ? wp_create_nonce('wp_rest') : ''); ?>"
            <?php endif; ?>>
            <div role="status" aria-live="polite" aria-atomic="true">
                <h2 data-ppwc-title><?php echo esc_html(self::TITLES[$name]); ?></h2>
                <p data-ppwc-message><?php echo esc_html($message); ?></p>
            </div>
            <?php if ($can_pay) :
                $account = $order->get_meta('_ppwc_account', true, 'edit');
                $fields = self::fields($order, $status['remaining_vnd']);
            ?>
                <div data-ppwc-details <?php if ($wallet) : ?>data-manual-wallet="1"<?php else : ?>data-bin="<?php echo esc_attr($account['bank_bin']); ?>"<?php endif; ?>>
                    <div class="ppwc-summary">
                        <div class="ppwc-clock">
                            <strong data-ppwc-timer role="timer"></strong>
                            <span>Hạn: <time datetime="<?php echo esc_attr(gmdate(DATE_ATOM, $status['expires_at'])); ?>"><?php
                                echo esc_html(self::expiry_label($status['expires_at']));
                            ?></time></span>
                        </div>
                        <dl class="ppwc-current-amount">
                            <?php self::render_field('amount', $fields['amount']); ?>
                        </dl>
                    </div>
                    <div class="ppwc-panel">
                        <?php if (!$wallet) : ?>
                        <div class="ppwc-qr" data-ppwc-qr hidden>
                            <canvas role="img" aria-label="VietQR cho số tiền còn thiếu"></canvas>
                            <div class="ppwc-save">
                                <button type="button" data-ppwc-download>Tải ảnh QR</button>
                                <p>Dùng một điện thoại? Chọn ảnh vừa tải trong ứng dụng ngân hàng.</p>
                            </div>
                        </div>
                        <?php endif; ?>
                        <dl class="ppwc-bank-details">
                            <?php foreach ($fields as $id => $field) {
                                if ($id !== 'amount') {
                                    self::render_field($id, $field);
                                }
                            } ?>
                        </dl>
                    </div>
                    <p class="ppwc-feedback" role="status" data-ppwc-feedback></p>
                </div>
            <?php endif; ?>
            <?php if ($watch) : ?>
                <div class="ppwc-sync" data-ppwc-sync hidden>
                    <span data-ppwc-sync-note role="status">Tự cập nhật. Đã chuyển thì không chuyển lại.</span>
                    <button type="button" data-ppwc-refresh>Kiểm tra lại</button>
                </div>
                <noscript>Hãy mở lại trang sau khi chuyển khoản để kiểm tra trạng thái. Không chuyển lần hai khi chờ xác nhận.</noscript>
            <?php endif; ?>
        </section>
        <?php
    }

    private static function reopen_url(WC_Order $order): string {
        $url = esc_url_raw($order->get_checkout_order_received_url(), ['http', 'https']);
        $target = wp_parse_url($url);
        $home = wp_parse_url(home_url('/'));
        if (!is_array($target) || !is_array($home) || isset($target['user']) || isset($target['pass'])
            || empty($target['host']) || strtolower($target['host']) !== strtolower($home['host'] ?? '')
            || ($target['scheme'] ?? '') !== ($home['scheme'] ?? '') || ($target['port'] ?? null) !== ($home['port'] ?? null)) {
            return '';
        }
        parse_str($target['query'] ?? '', $query);
        return self::valid_key($order, $query['key'] ?? null) ? PPWC_Gateway::payment_url($url) : '';
    }

    public static function email($order, $sent_to_admin, $plain_text, $email): void {
        if ($sent_to_admin || !$order instanceof WC_Order || !PPWC_Receivers::owns($order)
            || !in_array($email->id ?? '', ['customer_on_hold_order', 'customer_invoice'], true)) {
            return;
        }
        $status = self::state($order);
        if (!$status['remaining_vnd']) {
            return;
        }
        $fields = self::fields($order, $status['remaining_vnd']);
        $fields['expires'] = ['Hạn chuyển', self::expiry_label($status['expires_at'])];
        $url = self::reopen_url($order);
        $heading = $status['state'] === 'partial' ? 'Chuyển khoản phần còn thiếu' : 'Chuyển khoản qua Pay Personal';
        $note = 'Mở lại đơn để kiểm tra số tiền và hạn trước khi chuyển. Nếu đã thanh toán, không chuyển lần nữa.';
        if (PPWC_Receivers::wallet($order->get_meta('_ppwc_account', true, 'edit'))) {
            $heading = 'Chuyển tiền qua ví · Xác nhận thủ công';
            $note = 'Mở đúng ứng dụng ví và kiểm tra tên người nhận. Ghi mã đơn nếu có ô lời nhắn. Cửa hàng xác nhận thủ công. ' . $note;
        }
        if ($plain_text) {
            echo "\n" . $heading . "\n";
            foreach ($fields as [$label, $value]) {
                echo $label . ': ' . wp_strip_all_tags((string) $value, true) . "\n";
            }
            echo $note . "\n" . ($url !== '' ? 'Xem lại thanh toán: ' . $url . "\n" : '') . "\n";
            return;
        }
        echo '<h2>' . esc_html($heading) . '</h2><ul>';
        foreach ($fields as [$label, $value]) {
            echo '<li>' . esc_html($label) . ': <strong>' . esc_html((string) $value) . '</strong></li>';
        }
        echo '</ul><p>' . esc_html($note) . '</p>';
        if ($url !== '') {
            echo '<p><a rel="noreferrer" href="' . esc_url($url) . '">Xem lại thanh toán</a></p>';
        }
    }
}
