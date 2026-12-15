<?php
// Offline contract test: no WordPress database, actual checkout or real network calls.
if ( PHP_SAPI !== 'cli' ) {
    exit;
}

define( 'ABSPATH', __DIR__ );
define( 'DAY_IN_SECONDS', 86400 );
define( 'PPLP_ORIGIN', 'https://pay.example.test' );
define( 'PPLP_API_KEY', 'ppk_test_fixture_only' );
define( 'PPLP_BANK', 'MB' );
define( 'PPLP_ACCOUNT', '0012345678' );
$hooks = $jobs = $meta = $orders = $links = $calls = [];
$enabled = 'no';
$http = 200;
$fail_after_create = false;
$during_create = null;
$during_get = null;
$check_count = 0;

function iso_ms( int $ms ): string {
    return gmdate( 'Y-m-d\TH:i:s', intdiv( $ms, 1000 ) ) . sprintf( '.%03dZ', $ms % 1000 );
}

function check( $ok, $message ) {
    global $check_count;
    if ( ! $ok ) {
        throw new LogicException( $message );
    }
    ++$check_count;
}
function expect_failure( $operation ) {
    try {
        $operation();
    } catch ( RuntimeException $e ) {
        check( ! str_contains( $e->getMessage(), PPLP_API_KEY ), 'No credentials in exception' );
        return;
    }
    throw new LogicException( 'Checkout should not proceed' );
}

class LP_Gateway_Abstract {
    public $enabled, $title, $description, $order_button_text;
    protected $method_title, $method_description;
    public function __construct() { $this->enabled = $GLOBALS['enabled']; }
    public function is_enabled() { return $this->enabled === 'yes'; }
}
class Test_Order {
    public $owner = 45;
    public function get_user_id() { return $this->owner; }
    public $status = 'pending', $amount = '120000.00', $currency = 'VND', $completions = 0;
    public function __construct( private int $id ) {}
    public function get_id() { return $this->id; }
    public function get_currency() { return $this->currency; }
    public function get_total() { return $this->amount; }
    public function get_order_key() { return 'order_key_' . $this->id; }
    public function has_status( $status ) { return $this->status === $status; }
    public function payment_complete( $tx ) {
        ++$this->completions;
        $this->status = 'completed';
        update_post_meta( $this->id, '_transaction_id', $tx );
    }
}
$wpdb = new class {
    public $prefix = 'test_', $busy = false;
    public function prepare( $query, $key ) { return sprintf( $query, $key ); }
    public function get_var( $query ) {
        if ( str_contains( $query, 'GET_LOCK' ) && $this->busy ) { return '0'; }
        $this->busy = str_contains( $query, 'GET_LOCK' );
        return '1';
    }
};
function add_filter( $name, $func ) { $GLOBALS['hooks'][ $name ] = $func; }
function add_action( $name, $func ) { add_filter( $name, $func ); }
function get_post_meta( $id, $key, $single ) { return $GLOBALS['meta'][ $id ][ $key ] ?? ''; }
function update_post_meta( $id, $key, $value ) { $GLOBALS['meta'][ $id ][ $key ] = $value; }
function clean_post_cache( $id ) {}
function wp_next_scheduled( $hook, $args ) { return $GLOBALS['jobs'][ $args[0] ] ?? false; }
function wp_schedule_single_event( $time, $hook, $args ) {
    $GLOBALS['jobs'][ $args[0] ] = $time;
    return true;
}
function wp_clear_scheduled_hook( $hook, $args ) { unset( $GLOBALS['jobs'][ $args[0] ] ); }
function learn_press_get_currency() { return 'VND'; }
function learn_press_get_order( $id ) { return $GLOBALS['orders'][ $id ] ?? false; }
function get_current_blog_id() { return 5; }
function home_url() { return 'https://courses.example.test'; }
function wp_http_validate_url( $url ) { return $url === PPLP_ORIGIN; }
function wp_json_encode( $data ) { return json_encode( $data, JSON_THROW_ON_ERROR ); }
function is_wp_error( $data ) { return false; }
function wp_remote_retrieve_body( $res ) { return wp_json_encode( [ 'data' => $res[1] ] ); }
function wp_remote_retrieve_response_code( $res ) { return $res[0]; }
function wp_safe_remote_request( $url, $args ) {
    global $calls, $links, $http, $fail_after_create, $during_create, $during_get;
    $calls[] = [ $args['method'], $url ];
    check( $args['redirection'] === 0, 'Do not follow redirects' );
    check( $args['headers']['Authorization'] === 'Bearer ' . PPLP_API_KEY, 'Server authentication' );
    $base = PPLP_ORIGIN . '/api/v1/payment-links';
    if ( 'POST' === $args['method'] ) {
        check( $url === $base, 'Create URL' );
        $body = json_decode( $args['body'], true );
        $code = $body['order_code'];
        check( preg_match( '/^PAYLP1[A-F0-9]{18}$/D', $code ), 'Parser-compatible code' );
        check( $body['bank_code'] === 'MB' && $body['account_number'] === '0012345678'
            && $body['amount'] === 120000 && $body['expires_in_minutes'] === 30, 'Correct checkout body' );
        if ( isset( $links[ $code ] ) ) { return [ 409, null ]; }
        $slug = substr( hash( 'sha256', $code ), 0, 12 );
        $created = time() * 1000;
        $links[ $code ] = [
            'order_code' => $code, 'slug' => $slug, 'checkout_url' => PPLP_ORIGIN . '/pay/' . $slug,
            'discount' => 0, 'expected_amount' => 120000, 'paid_amount' => 0, 'remaining_amount' => 120000,
            'bank_code' => 'MB', 'account_number' => '0012345678', 'status' => 'pending',
            'matched_tx_id' => null, 'paid_at' => null,
            'created_at' => iso_ms( $created ), 'expires_at' => iso_ms( $created + 1800000 ),
        ];
        if ( $during_create ) { $during_create(); }
        if ( $fail_after_create ) { return [ 503, null ]; }
        return [ 201, $links[ $code ] ];
    }
    $code = basename( $url );
    check( 'GET' === $args['method'] && $url === $base . '/' . $code, 'Authenticated GET' );
    if ( $during_get ) { $during_get(); }
    return [ $http, $links[ $code ] ];
}

require dirname( __DIR__ ) . '/pay-personal-learnpress.php';
$gateways = $hooks['learn-press/payment-methods']( [] );
$class = $gateways['pay-personal-lp'];
check( ! ( new $class() )->is_enabled(), 'Disabled until explicitly enabled' );
$enabled = 'yes';
$gateway = new $class();
function start_order( $id ) {
    global $orders, $meta;
    $orders[ $id ] = new Test_Order( $id );
    $meta[ $id ] = [ '_order_currency' => 'VND', '_payment_method' => 'pay-personal-lp' ];
    return $orders[ $id ];
}
function cron_check( $id ) {
    global $jobs, $hooks;
    unset( $jobs[ $id ] );
    $hooks['pplp_check_payment']( $id );
}
function code_for( $id ) { return get_post_meta( $id, '_pplp_receipt_v1', true )['code']; }
function paid_data() {
    return [
        'status' => 'paid', 'paid_at' => iso_ms( time() * 1000 ), 'matched_tx_id' => 481,
        'paid_amount' => 120000, 'remaining_amount' => 0,
    ];
}
$order = start_order( 100 );
$fail_after_create = true;
expect_failure( fn() => $gateway->process_payment( 100 ) );
$fail_after_create = false;
$code = code_for( 100 );
$result = $gateway->process_payment( 100 );
check( $result === [ 'result' => 'success', 'redirect' => $links[ $code ]['checkout_url'] ], 'Hosted checkout' );
check( isset( $jobs[100] ) && count( $links ) === 1 && code_for( 100 ) === $code, 'Lost response recovery' );
check( $gateway->process_payment( 100 ) === $result && count( $links ) === 1, 'No duplicate create' );
check( ! str_contains( json_encode( $meta ), PPLP_API_KEY ), 'No stored API key' );
$http = 503;
cron_check( 100 );
check( isset( $jobs[100] ) && ! $order->completions, 'Transient failure remains retryable' );
$http = 200;
$original = $links[ $code ];
foreach ( [
    [ 'remaining_amount' => 80000 ], [ 'paid_at' => iso_ms( time() * 1000 ) ], [ 'matched_tx_id' => 481 ],
    [ 'currency' => null ], [ 'created_at' => '2025-02-29T01:30:00.000Z' ],
] as $change ) {
    $links[ $code ] = array_replace( $original, $change );
    expect_failure( fn() => $gateway->process_payment( 100 ) );
}
$links[ $code ] = $original;
unset( $links[ $code ]['paid_at'], $links[ $code ]['matched_tx_id'] );
expect_failure( fn() => $gateway->process_payment( 100 ) );
$links[ $code ] = array_replace( $original, [ 'status' => 'underpaid', 'paid_amount' => 40000, 'remaining_amount' => 80000 ] );
cron_check( 100 );
check( isset( $jobs[100] ) && ! $order->completions, 'Partial remains pending' );
expect_failure( fn() => $gateway->process_payment( 100 ) );
foreach ( [
    'expected_amount' => 90000, 'account_number' => '12345678', 'bank_code' => 'ACB',
    'currency' => 'USD', 'order_code' => 'PAYLP100', 'slug' => 'another', 'matched_tx_id' => null,
    'paid_amount' => 110000, 'remaining_amount' => 1, 'paid_at' => iso_ms( ( time() + 300 ) * 1000 ),
] as $field => $value ) {
    $links[ $code ] = array_replace( $original, paid_data(), [ $field => $value ] );
    cron_check( 100 );
    check( ! $order->completions, 'Mismatched ' . $field . ' must not enroll the learner' );
}
$links[ $code ] = array_replace( $original, paid_data(), [
    'paid_at' => iso_ms( strtotime( $original['created_at'] ) * 1000 - 1 ),
] );
cron_check( 100 );
check( ! $order->completions, 'Payment must not predate link creation, even within the same second' );
$links[ $code ] = array_replace( $original, paid_data() );
$wpdb->busy = true;
cron_check( 100 );
check( ! $order->completions && isset( $jobs[100] ), 'Concurrent check defers' );
$wpdb->busy = false;
cron_check( 100 );
cron_check( 100 );
check( $order->completions === 1 && ! isset( $jobs[100] ), 'Paid once, no duplicate entitlement' );
check( $meta[100]['_transaction_id'] === 'pplp:' . $code . ':481', 'Provider receipt recorded' );

foreach ( [ 'overpaid', 'cancelled', 'expired' ] as $i => $status ) {
    $id = 110 + $i;
    $order = start_order( $id );
    $gateway->process_payment( $id );
    $links[ code_for( $id ) ]['status'] = $status;
    cron_check( $id );
    check( ! $order->completions && ! isset( $jobs[ $id ] ), 'Manual review: ' . $status );
}
$order = start_order( 120 );
$gateway->process_payment( 120 );
$links[ code_for( 120 ) ] = array_replace( $links[ code_for( 120 ) ], paid_data() );
$during_get = static function () use ( $order ) { $order->status = 'cancelled'; };
cron_check( 120 );
check( ! $order->completions, 'Cancelled during provider check' );
$during_get = null;
$order = start_order( 130 );
$order->amount = '123.25';
expect_failure( fn() => $gateway->process_payment( 130 ) );
$order->amount = '120000';
$order->currency = 'USD';
expect_failure( fn() => $gateway->process_payment( 130 ) );
$order->currency = 'VND';
$meta[130]['_payment_method'] = 'other-gateway';
expect_failure( fn() => $gateway->process_payment( 130 ) );

$order = start_order( 140 );
$during_create = static function () use ( $order ) { $order->status = 'cancelled'; };
expect_failure( fn() => $gateway->process_payment( 140 ) );
$during_create = null;
check( ! $order->completions && ! isset( $jobs[140] ), 'No checkout or scheduled enrollment after cancellation' );

$order = start_order( 141 );
$gateway->process_payment( 141 );
$during_get = static function () use ( $order ) { $order->amount = '150000'; };
expect_failure( fn() => $gateway->process_payment( 141 ) );
$during_get = null;
cron_check( 141 );
check( ! $order->completions && ! isset( $jobs[141] ), 'No stale checkout for a revised order' );

// Previously stored receipts pin expiry but not creation. Cron may run after
// expiry; the Worker's recorded payment time decides whether the payment was timely.
$order = start_order( 150 );
$gateway->process_payment( 150 );
$code = code_for( 150 );
$start = time() - 1810;
$expiry = ( $start + 1800 ) * 1000 + 300;
$meta[150]['_pplp_receipt_v1']['started'] = $start;
$meta[150]['_pplp_receipt_v1']['expires'] = iso_ms( $expiry );
unset( $meta[150]['_pplp_receipt_v1']['created'] );
$links[ $code ] = array_replace( $links[ $code ], paid_data(), [
    'created_at' => iso_ms( $expiry - 1800000 ), 'expires_at' => iso_ms( $expiry ), 'paid_at' => iso_ms( $expiry + 1 ),
] );
cron_check( 150 );
check( ! $order->completions, 'One millisecond late requires review' );
$links[ $code ]['paid_at'] = iso_ms( $expiry - 1 );
cron_check( 150 );
check( $order->completions === 1 && ! isset( $jobs[150] ), 'Timely payment survives a delayed cron' );
require __DIR__ . '/review-test.php';
echo "LearnPress offline adapter: $check_count checks passed.\n";
