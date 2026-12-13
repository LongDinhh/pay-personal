<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

use Automattic\WooCommerce\Blocks\Payments\Integrations\AbstractPaymentMethodType;

final class PPWC_Blocks {
    public static function register(): void {
        // Loading Classic does not require Woo's Blocks classes.
        add_action('woocommerce_blocks_payment_method_type_registration', [self::class, 'payment_method']);
    }

    public static function payment_method($registry): void {
        if (!class_exists(AbstractPaymentMethodType::class)) {
            return;
        }
        foreach (PPWC_Receivers::ids() as $id) {
            $registry->register(new class($id) extends AbstractPaymentMethodType {
                public function __construct(string $id) {
                    $this->name = $id;
                }

                public function initialize(): void {
                    $this->settings = PPWC_Receivers::settings($this->name);
                }

                public function is_active(): bool {
                    return 'VND' === get_woocommerce_currency() && PPWC_Gateway::configured($this->settings, $this->name);
                }

                public function get_payment_method_script_handles(): array {
                    wp_register_script('ppwc-blocks', plugins_url('assets/blocks.js', PPWC_FILE),
                        ['wc-blocks-registry', 'wc-settings', 'wp-element', 'wp-html-entities'], PPWC_VERSION, true);
                    // One shared bundle; enqueue just the IDs that Woo elected to load.
                    wp_add_inline_script('ppwc-blocks', '(window.ppwcMethodIds=window.ppwcMethodIds||[]).push('
                        . wp_json_encode($this->name) . ');', 'before');
                    return ['ppwc-blocks'];
                }

                public function get_payment_method_data(): array {
                    // Do not serialize settings (account, holder and HMAC are private).
                    $display = PPWC_Receivers::display($this->settings, $this->name);
                    return [
                        'title' => $display['title'],
                        'description' => wp_strip_all_tags($display['description']),
                        'icon' => PPWC_Receivers::icon($this->settings),
                        'supports' => $this->get_supported_features(),
                    ];
                }
            });
        }
    }
}
