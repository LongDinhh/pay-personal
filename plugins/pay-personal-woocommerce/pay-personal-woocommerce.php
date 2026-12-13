<?php
/**
 * Plugin Name: Pay Personal for WooCommerce
 * Description: Xác nhận chuyển khoản Pay Personal đã đối soát, trên WooCommerce. Bản thử staging, mặc định tắt.
 * Version: 0.2.1
 * Requires at least: 6.5
 * Requires PHP: 8.1
 * Requires Plugins: woocommerce
 * WC requires at least: 8.2
 * Text Domain: pay-personal-woocommerce
 */
declare(strict_types=1);

defined('ABSPATH') || exit;

define('PPWC_FILE', __FILE__);
define('PPWC_VERSION', '0.2.1');
define('PPWC_GATEWAY_ID', 'pay_personal');

function ppwc_bootstrap_install(): void {
    require_once __DIR__ . '/includes/class-ppwc-webhook.php';
    PPWC_Webhook::install();
}
register_activation_hook(PPWC_FILE, 'ppwc_bootstrap_install');

add_action('before_woocommerce_init', static function (): void {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', PPWC_FILE, true);
    }
});

add_action('plugins_loaded', static function (): void {
    if (!class_exists('WooCommerce') || !class_exists('WC_Payment_Gateway')) {
        add_action('admin_notices', static function (): void {
            if (current_user_can('activate_plugins')) {
                echo '<div class="notice notice-warning"><p>' . esc_html__('Pay Personal cần WooCommerce đang hoạt động.', 'pay-personal-woocommerce') . '</p></div>';
            }
        });
        return;
    }

    foreach (['matcher', 'receivers', 'order-lock', 'expiry', 'webhook', 'gateway', 'storefront', 'blocks'] as $module) {
        require_once __DIR__ . '/includes/class-ppwc-' . $module . '.php';
    }
    PPWC_Gateway::register();
    PPWC_Webhook::register();
    PPWC_Expiry::register();
    PPWC_Storefront::register();
    PPWC_Blocks::register();

    $admin = __DIR__ . '/includes/class-ppwc-admin.php';
    if (is_readable($admin)) {
        require_once $admin;
        PPWC_Admin::register();
        require_once __DIR__ . '/includes/class-ppwc-receiver-admin.php';
        PPWC_Receiver_Admin::register();
    }
}, 20);
