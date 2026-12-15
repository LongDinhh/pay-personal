<?php
// Included by gateway-test.php, never a public route.
if ( PHP_SAPI !== 'cli' || ! defined( 'ABSPATH' ) ) {
    exit;
}
$student = 45;
$transients = [];
function get_current_user_id() { return $GLOBALS['student']; }
function get_transient( $key ) { return $GLOBALS['transients'][ $key ] ?? false; }
function set_transient( $key, $value, $seconds ) { $GLOBALS['transients'][ $key ] = $value; }
function wp_unslash( $text ) { return $text; }
function wp_verify_nonce( $token, $name ) { return $token === $name; }
function wp_nonce_field( $name, $field, $referer ) { echo $name; }
function wp_date( $format, $timestamp ) { return date( $format, $timestamp ); }
function esc_html( $text ) { return htmlspecialchars( (string) $text ); }
function esc_attr( $text ) { return esc_html( $text ); }
function esc_url( $text ) { return esc_html( $text ); }
class LP_Gateways {
    public static function instance() { return new self(); }
    public function get_gateway( $id ) { return $GLOBALS['gateway']; }
}
function receipt( $id ) {
    ob_start();
    PPLP_Orders::receipt( $id );
    return ob_get_clean();
}
function review_state( $id ) {
    $GLOBALS['transients'] = [];
    return PPLP_Payment::review( $id );
}

$id = 205;
$order = start_order( $id );
$url = $gateway->process_payment( $id )['redirect'];
$code = code_for( $id );
$original = $links[ $code ];
$before = count( $calls );
check( str_contains( receipt( $id ), 'data-state="waiting"' ), 'Default review never creates payment' );
$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST['pplp_review'] = 'pplp-review-206';
check( str_contains( receipt( $id ), 'data-state="session"' ), 'Order-specific review nonce' );
$_POST['pplp_review'] = 'pplp-review-205';
$gateway->enabled = 'no';
check( str_contains( receipt( $id ), 'data-state="disabled"' ), 'Disabled gateway cannot reopen payment' );
$gateway->enabled = 'yes';
foreach ( [ 0, 46 ] as $student ) {
    check( '' === receipt( $id ) && 'review' === review_state( $id )['state'], 'No reviews by guests or other students' );
}
$student = 45;
$order->owner = [ 45, 46 ];
check( '' === receipt( $id ) && 'review' === review_state( $id )['state'], 'No group receipts' );
$order->owner = 45;
check( count( $calls ) === $before, 'No network call before validation' );
$html = receipt( $id );
check( str_contains( $html, $url ) && str_contains( $html, 'noopener noreferrer' ), 'Authenticated fresh result can reopen pinned checkout' );
check( ! str_contains( $html, PPLP_API_KEY ) && ! str_contains( $html, $order->get_order_key() ), 'No secret in the panel' );
check( str_contains( receipt( $id ), 'data-state="slow"' ) && count( $calls ) === $before + 1, 'Throttle repeated requests without URL caching' );
foreach ( [
    [ 'status' => 'underpaid', 'paid_amount' => 30000, 'remaining_amount' => 90000 ],
    [ 'status' => 'overpaid' ], [ 'status' => 'expired' ], [ 'status' => 'cancelled' ],
    [ 'paid_amount' => 1 ], [ 'matched_tx_id' => 481 ], [ 'remaining_amount' => 30000 ],
    [ 'checkout_url' => 'https://other.example.test/pay/sample' ],
    [ 'bank_code' => 'ACB' ], [ 'slug' => 'other' ], [ 'currency' => 'USD' ],
    array_replace( paid_data(), [ 'matched_tx_id' => null ] ),
] as $change ) {
    $links[ $code ] = array_replace( $original, $change );
    $review = review_state( $id );
    check( ! isset( $review['url'] ) && 'received' !== $review['state'], 'Partial, closed or invalid payment cannot reopen' );
}
$links[ $code ] = $original;
unset( $jobs[ $id ] );
check( 'review' === review_state( $id )['state'], 'Missing cron: do not surface a new payment prompt' );
$jobs[ $id ] = time() + 60;
$during_get = static function () use ( $order ) { $order->owner = 46; };
check( 'review' === review_state( $id )['state'], 'Owner changes while waiting for response' );
$order->owner = 45;
$during_get = null;
$links[ $code ] = array_replace( $original, paid_data() );
check( [ 'state' => 'received' ] === review_state( $id ), 'Verified payment does not imply enrollment' );
check( ! $order->completions && isset( $jobs[ $id ] ), 'Review never grants access or disables scheduled checks' );
foreach ( array_slice( $calls, $before ) as $call ) {
    check( 'GET' === $call[0], 'Review is read-only' );
}
cron_check( $id );
check( 1 === $order->completions && ! isset( $jobs[ $id ] ), 'Cron remains authoritative' );
