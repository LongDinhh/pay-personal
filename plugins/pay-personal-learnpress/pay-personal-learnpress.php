<?php
/**
 * Plugin Name: Pay Personal for LearnPress
 * Description: Thanh toán VietQR cho khóa học qua Pay Personal. Đối soát bằng Open API và WP-Cron.
 * Version: 0.2.0
 * Requires PHP: 8.1
 * Requires Plugins: learnpress
 */

defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/includes/class-pplp-payment.php';
require_once __DIR__ . '/includes/class-pplp-orders.php';

// Scope the assets to LearnPress. Each enhancement checks for its own markup.
add_action( 'wp_enqueue_scripts', static function () {
    if ( ! is_callable( [ 'LP_Page_Controller', 'is_page_checkout' ] )
        || ! is_callable( [ 'LP_Page_Controller', 'is_page_profile' ] )
        || ! ( LP_Page_Controller::is_page_checkout() || LP_Page_Controller::is_page_profile() ) ) {
        return;
    }
    $base = plugin_dir_url( __FILE__ ) . 'assets/';
    wp_enqueue_style( 'pplp', $base . 'payment.css', [], '0.2.0' );
    wp_enqueue_script( 'pplp', $base . 'payment.js', [], '0.2.0', true );
} );

// Both views remain behind the native LearnPress checks, plus our owner check.
add_action( 'learn-press/profile/layout/order-detail', [ PPLP_Orders::class, 'profile' ], 5 );
add_action( 'learn-press/order/after-received-order-message', [ PPLP_Orders::class, 'receipt' ] );

// Resolve the base class only when LearnPress initializes its gateways.
add_filter( 'learn-press/payment-methods', static function ( $methods ) {
    if ( class_exists( 'LP_Gateway_Abstract' ) ) {
        require_once __DIR__ . '/includes/class-pplp-gateway.php';
        $methods[ PPLP_Payment::METHOD ] = PPLP_Gateway::class;
    }
    return $methods;
} );

add_action( PPLP_Payment::HOOK, [ PPLP_Payment::class, 'reconcile' ] );
