<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

/** Shop-local, append-only identifiers. Disabling a gateway never deletes an order's identity. */
final class PPWC_Receivers {
    public const OPTION = 'ppwc_receiver_ids';
    public const SLUG = '/^[a-z][a-z0-9_]{0,23}$/D';

    /** Preserve Woo's own sort order for both Classic and Blocks. */
    public static function ids(): array {
        $ids = [PPWC_GATEWAY_ID];
        $slugs = get_option(self::OPTION, []);
        if (is_array($slugs) && array_is_list($slugs)) {
            foreach ($slugs as $slug) {
                if (is_string($slug) && preg_match(self::SLUG, $slug)) {
                    $ids[] = PPWC_GATEWAY_ID . '_' . $slug;
                }
            }
        }
        $ids = array_values(array_unique($ids));
        $order = get_option('woocommerce_gateway_order', []);
        if (is_array($order)) {
            usort($ids, static fn($a, $b) => (int) ($order[$a] ?? PHP_INT_MAX) <=> (int) ($order[$b] ?? PHP_INT_MAX));
        }
        return $ids;
    }

    public static function registered(string $id): bool {
        return $id === PPWC_GATEWAY_ID || in_array($id, self::ids(), true);
    }

    /** Do not claim arbitrary methods by prefix. v0.1 orders predate the binding. */
    public static function owns(WC_Order $order): bool {
        $id = $order->get_payment_method('edit');
        $bound = $order->get_meta('_ppwc_gateway_id', true, 'edit');
        if ($bound === '') {
            return $id === PPWC_GATEWAY_ID;
        }
        return is_string($id) && $id === $bound && self::registered($id);
    }

    public static function settings(string $id): array {
        $settings = get_option('woocommerce_' . $id . '_settings', []);
        return is_array($settings) ? $settings : [];
    }

    /** One shop key. No receiver selection, current enablement or payload may affect authentication. */
    public static function secret(?array $base = null): string {
        $key = defined('PPWC_WEBHOOK_SECRET')
            ? PPWC_WEBHOOK_SECRET : (($base ?? self::settings(PPWC_GATEWAY_ID))['webhook_secret'] ?? '');
        return is_string($key) ? $key : '';
    }

    public static function wallet(mixed $account): bool {
        $code = is_array($account) ? ($account['bank_code'] ?? '') : '';
        return is_string($code) && isset(PPWC_Matcher::WALLETS[$code]);
    }

    /** No URL input, server-side image download, embedded markup or remote CDN. */
    public static function media_icon(mixed $attachment): ?string {
        if (!(is_int($attachment) || is_string($attachment)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string) $attachment)) {
            return null;
        }
        $id = (int) $attachment;
        if (get_post_type($id) !== 'attachment' || get_post_status($id) !== 'publish'
            || !in_array(get_post_mime_type($id), ['image/png', 'image/jpeg', 'image/webp'], true)) {
            return null;
        }
        $url = wp_get_attachment_image_url($id, 'thumbnail');
        $uploads = wp_get_upload_dir();
        $home = wp_parse_url(home_url('/'));
        $target = is_string($url) ? wp_parse_url($url) : false;
        if (!is_array($target) || !is_array($home) || empty($uploads['baseurl'])
            || !str_starts_with($url, rtrim($uploads['baseurl'], '/') . '/')
            || isset($target['user']) || isset($target['pass']) || isset($target['query']) || isset($target['fragment'])
            || empty($target['host']) || $target['host'] !== ($home['host'] ?? null)
            || !in_array($target['scheme'] ?? null, ['https', 'http'], true)
            || $target['scheme'] !== ($home['scheme'] ?? null) || ($target['port'] ?? null) !== ($home['port'] ?? null)
            || !preg_match('~\.(?:png|jpe?g|webp)$~iD', $target['path'] ?? '')
            || str_contains(rawurldecode($target['path']), '..')) {
            return null;
        }
        return $url;
    }

    public static function icon(array $settings): string {
        return self::media_icon($settings['icon_id'] ?? '')
            ?? plugins_url(self::wallet($settings) ? 'assets/wallet.svg' : 'assets/bank.svg', PPWC_FILE);
    }

    /** The shop can label a counter, but a wallet must not inherit bank-specific instructions. */
    public static function display(array $settings, string $id): array {
        $code = is_string($settings['bank_code'] ?? null) ? $settings['bank_code'] : '';
        $title = trim(wp_strip_all_tags((string) ($settings['title'] ?? '')));
        $default = 'Chuyển khoản qua Pay Personal';
        $wallet = self::wallet($settings);
        if ($title === '' || $title === $default) {
            $title = $wallet ? PPWC_Matcher::WALLETS[$code]['label'] : $default;
            if ($id !== PPWC_GATEWAY_ID) {
                $title = ($wallet ? $title : 'Chuyển khoản ' . $code) . ' · ' . substr($id, strlen(PPWC_GATEWAY_ID) + 1);
            }
        }
        if ($wallet) {
            return [
                'title' => $title . ' (xác nhận thủ công)',
                'description' => 'Chuyển tiền trong ứng dụng ' . PPWC_Matcher::WALLETS[$code]['label']
                    . ' theo hướng dẫn sau khi đặt hàng. Cửa hàng sẽ kiểm tra và xác nhận thủ công.',
            ];
        }
        return [
            'title' => $title,
            'description' => (string) ($settings['description'] ?? 'Quét VietQR hoặc chuyển khoản sau khi đặt hàng.'),
        ];
    }
}
