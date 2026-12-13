<?php
/**
 * Plugin Name: Pay Personal for LearnPress
 * Description: Thanh toán VietQR cho khóa học qua Pay Personal. Đối soát bằng Open API và WP-Cron.
 * Version: 0.1.0
 * Requires PHP: 8.1
 * Requires Plugins: learnpress
 */

defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/includes/class-pplp-payment.php';

// Resolve the base class only when LearnPress initializes its gateways.
add_filter( 'learn-press/payment-methods', static function ( $methods ) {
    if ( class_exists( 'LP_Gateway_Abstract' ) ) {
        require_once __DIR__ . '/includes/class-pplp-gateway.php';
        $methods[ PPLP_Payment::METHOD ] = PPLP_Gateway::class;
    }
    return $methods;
} );

add_action( PPLP_Payment::HOOK, [ PPLP_Payment::class, 'reconcile' ] );
