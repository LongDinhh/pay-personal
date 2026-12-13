<?php
/** Standalone: php tests/expiry-test.php. No WordPress, DB or network. */
if ( PHP_SAPI !== 'cli' || defined( 'ABSPATH' ) ) {
	exit;
}
define( 'ABSPATH', __DIR__ );
define( 'PPWC_GATEWAY_ID', 'pay_personal' );

$actions = $filters = $orders = $queue = $cron = array();
$site = 1;
$as_ready = $as_writes = $cron_writes = true;
$reads_locked = true;
$checks = 0;
function check( bool $ok, string $why ): void {
	global $checks;
	++$checks;
	if ( ! $ok ) {
		throw new RuntimeException( $why );
	}
}
function add_action( $hook, $fn, $priority, $args ) { $GLOBALS['actions'][ $hook ] = $fn; }
function add_filter( $hook, $fn, $priority, $args ) { $GLOBALS['filters'][ $hook ] = $fn; }
function __( $s, $domain ) { return $s; }
function get_option( $name, $default ) { return 'ppwc_receiver_ids' === $name ? array( 'counter2', 'wallet1' ) : $default; }
function get_current_blog_id() { return $GLOBALS['site']; }
function did_action( $hook ) { return 'action_scheduler_init' === $hook && $GLOBALS['as_ready'] ? 1 : 0; }
function wc_get_order( $id ) { return $GLOBALS['orders'][ $id ] ?? false; }

final class Fake_DB {
	public string $prefix = 'wp_fixture_';
	public array $events = array();
	public array $held = array();
	public string $mode = 'ok';
	public function prepare( $sql, $key ) {
		return array( str_contains( $sql, 'GET_LOCK' ) ? 'take' : 'release', $key );
	}
	public function get_var( $query ) {
		[ $op, $key ] = $query;
		$this->events[] = $query;
		if ( 'release' === $op ) {
			unset( $this->held[ $key ] );
			return '1';
		}
		if ( 'unsupported' === $this->mode ) { return null; }
		if ( 'error' === $this->mode ) { throw new RuntimeException( 'DB unavailable' ); }
		if ( 'busy' === $this->mode ) { return '0'; }
		$this->held[ $key ] = true;
		return '1';
	}
}
$wpdb = new Fake_DB();

final class WC_Order {
	public string $method = PPWC_GATEWAY_ID;
	public string $status = 'on-hold';
	public bool $paid = false;
	public bool $date_paid = false;
	public bool $fail_save = false;
	public bool $stock_reduced = true;
	public int $cancelled = 0;
	public int $restocked = 0;
	public array $meta;
	public function __construct( int $deadline ) {
		$this->meta = array( '_ppwc_version' => '1', '_ppwc_expires_at' => (string) $deadline );
	}
	public function get_payment_method() { return $this->method; }
	public function get_status() { return $this->status; }
	public function is_paid() { return $this->paid; }
	public function get_date_paid() { return $this->date_paid; }
	public function get_meta( $key ) { return $this->meta[ $key ] ?? ''; }
	public function read_meta_data( $force ) {
		if ( ! $force || empty( $GLOBALS['wpdb']->held ) ) {
			$GLOBALS['reads_locked'] = false;
		}
	}
	public int $notes = 0;
	public function update_meta_data( $key, $value ) { $this->meta[ $key ] = $value; }
	public function save_meta_data() {}
	public function add_order_note( $note ) { ++$this->notes; }
	public function update_status( $status, $note ) {
		if ( $this->fail_save ) { return false; }
		if ( empty( $GLOBALS['wpdb']->held ) || 'cancelled' !== $status ) {
			throw new RuntimeException( 'Unexpected transition' );
		}
		$this->status = $status;
		++$this->cancelled;
		// Model Woo's cancelled hook, not a separate plugin stock adjustment.
		if ( $this->stock_reduced ) {
			++$this->restocked;
			$this->stock_reduced = false;
		}
		return true;
	}
}
final class PPWC_Webhook {
	public static string $state = 'clear';
	public static function awaiting_projection( int $order_id ): bool {
		return 'pending_receipt' === self::$state;
	}
	public static function blocks_expiry( int $order_id ): bool {
		if ( 'db_error' === self::$state ) { throw new RuntimeException( 'DB unavailable' ); }
		return 'clear' !== self::$state;
	}
}

// Track exact hook + positional arguments + group, including a running action.
function as_get_scheduled_actions( $params, $format ) {
	global $queue;
	return array_keys( array_filter( $queue, static fn( $job ) =>
		$job['args'] === $params['args'] && $job['hook'] === $params['hook']
		&& $job['group'] === $params['group'] && $job['status'] === $params['status']
	) );
}
function as_schedule_single_action( $at, $hook, $args, $group, $unique = false ) {
	global $queue, $as_writes;
	if ( ! $as_writes ) { return 0; }
	foreach ( $queue as $job ) {
		if ( $unique && $job['args'] === $args ) { return 0; }
	}
	$status = 'pending';
	$queue[] = compact( 'at', 'hook', 'args', 'group', 'status' );
	return count( $queue );
}
function as_unschedule_all_actions( $hook, $args, $group ) {
	global $queue;
	foreach ( $queue as $key => $job ) {
		if ( $job['hook'] === $hook && $job['args'] === $args && $job['group'] === $group && 'pending' === $job['status'] ) {
			unset( $queue[ $key ] );
		}
	}
}
function wp_next_scheduled( $hook, $args ) { return $GLOBALS['cron'][ $hook ][ $args[0] ] ?? false; }
function wp_schedule_single_event( $at, $hook, $args ) {
	if ( ! $GLOBALS['cron_writes'] ) { return false; }
	$GLOBALS['cron'][ $hook ][ $args[0] ] = $at;
	return true;
}
function wp_clear_scheduled_hook( $hook, $args ) { unset( $GLOBALS['cron'][ $hook ][ $args[0] ] ); }
function fire_job(): void {
	global $queue, $actions;
	$key = array_key_first( $queue );
	$queue[ $key ]['status'] = 'running';
	$job = $queue[ $key ];
	$actions[ $job['hook'] ]( ...$job['args'] );
	unset( $queue[ $key ] );
}

require_once dirname( __DIR__ ) . '/includes/class-ppwc-matcher.php';
require_once dirname( __DIR__ ) . '/includes/class-ppwc-receivers.php';
require_once dirname( __DIR__ ) . '/includes/class-ppwc-order-lock.php';
require_once dirname( __DIR__ ) . '/includes/class-ppwc-expiry.php';
PPWC_Expiry::register();

foreach ( array( 'busy', 'unsupported', 'error' ) as $mode ) {
	$wpdb->mode = $mode;
	check( null === PPWC_Order_Lock::run( 77, static fn() => 123 ), 'Lock must fail closed: ' . $mode );
}
$wpdb->mode = 'ok';
check( null === PPWC_Order_Lock::run( 0, static fn() => 123 ), 'Invalid order ID rejected' );
try {
	PPWC_Order_Lock::run( 77, static function () {
		check( null === PPWC_Order_Lock::run( 77, static fn() => 123 ), 'Reentry must not bypass mutex' );
		throw new LogicException( 'rollback' );
	} );
	throw new RuntimeException( 'Swallowed callback exception' );
} catch ( LogicException $e ) {
	check( 'rollback' === $e->getMessage() && ! $wpdb->held, 'Exception releases lock' );
}
$key1 = end( $wpdb->events )[1];
$site = 2;
check( 'done' === PPWC_Order_Lock::run( 77, static fn() => 'done' ), 'Callback return value' );
$key2 = end( $wpdb->events )[1];
PPWC_Order_Lock::run( 78, static fn() => true );
check( $key1 !== $key2 && $key2 !== end( $wpdb->events )[1] && strlen( $key1 ) <= 64, 'Site and order scoped' );

$future = time() + 1800;
$past = time() - 300;
$order = $orders[77] = new WC_Order( $future );
$filter = $filters['woocommerce_cancel_unpaid_order'];
check( ! $filter( true, $order ), 'Native unpaid timer excluded for our gateway' );
$order->method = 'bacs';
check( $filter( true, $order ) && ! $filter( false, $order ), 'Other gateways preserve input' );
check( ! PPWC_Expiry::schedule( 77, $future ), 'No timer for other gateways' );
$order->method = PPWC_GATEWAY_ID;
$order->status = 'checkout-draft';
check( ! PPWC_Expiry::schedule( 77, $future ) && ! $queue, 'Never schedule a draft' );
$order->status = 'on-hold';
check( ! PPWC_Expiry::schedule( 77, $future + 1 ), 'Reject non-authoritative deadline' );
check( PPWC_Expiry::schedule( 77, $future ) && PPWC_Expiry::schedule( 77, $future ) && count( $queue ) === 1, 'Checkout replay schedules once' );
fire_job();
check( ! $order->cancelled && count( $queue ) === 1 && reset( $queue )['at'] === $future, 'Early callback requeues at actual deadline' );

$order->meta['_ppwc_expires_at'] = $past;
$wpdb->mode = 'busy';
fire_job();
check( ! $order->cancelled && count( $queue ) === 1 && reset( $queue )['at'] > time(), 'Running action can retry lock contention' );
$wpdb->mode = 'ok';
PPWC_Webhook::$state = 'db_error';
fire_job();
check( ! $order->cancelled && count( $queue ) === 1 && ! $wpdb->held, 'Ledger error retries without cancellation' );
PPWC_Webhook::$state = 'pending_receipt';
fire_job();
check( ! $order->cancelled && count( $queue ) === 1, 'Allow pending projection to finish before expiry' );
// A wrong-account event has now been classified. This order remains genuinely unpaid.
PPWC_Webhook::$state = 'clear';
$order->fail_save = true;
fire_job();
check( count( $queue ) === 1 && ! $order->cancelled, 'Failed status write can be retried' );
$order->fail_save = false;
fire_job();
check( 1 === $order->cancelled && ! $queue, 'Unrelated receipt must not strand an unpaid order' );
PPWC_Expiry::expire( 77 );
check( 1 === $order->cancelled && 1 === $order->restocked && ! $queue, 'Delayed and repeated jobs cause exactly one native restoration' );

foreach ( array( 'paid', 'date_paid', 'partial', 'overpaid', 'review', 'applied', 'held_review',
	'other', 'draft', 'missing', 'invalid', 'uninitialized', 'changed_during_delay' ) as $case ) {
	$order = $orders[77] = new WC_Order( $past );
	switch ( $case ) {
		case 'paid': $order->paid = true; break;
		case 'date_paid': $order->date_paid = true; break;
		case 'partial': $order->meta['_ppwc_received_vnd'] = 50000; break;
		case 'overpaid': $order->meta['_ppwc_overpaid_vnd'] = 1000; break;
		case 'review': $order->meta['_ppwc_review'] = 'yes'; break;
		case 'applied':
		case 'held_review': PPWC_Webhook::$state = $case; break;
		case 'other': $order->method = 'bacs'; break;
		case 'draft': $order->status = 'checkout-draft'; break;
		case 'missing': unset( $order->meta['_ppwc_expires_at'] ); break;
		case 'invalid': $order->meta['_ppwc_expires_at'] = '123x'; break;
		case 'uninitialized': unset( $order->meta['_ppwc_version'] ); break;
		case 'changed_during_delay':
			PPWC_Expiry::schedule( 77, $past );
			$orders[77] = new WC_Order( $past );
			$orders[77]->status = 'processing';
			fire_job();
			break;
	}
	PPWC_Expiry::expire( 77 );
	check( ! $order->cancelled && ! $orders[77]->cancelled && ! $order->restocked && ! $queue, 'Must not cancel or poll a durable hold: ' . $case );
	PPWC_Webhook::$state = 'clear';
}

$order = $orders[77] = new WC_Order( $past );
$order->status = 'pending';
$order->stock_reduced = false;
PPWC_Expiry::expire( 77 );
check( 1 === $order->cancelled && ! $order->restocked, 'Pending non-reduced stock is not increased' );
$orders[77] = new WC_Order( $future );
$orders[78] = new WC_Order( $future );
$as_ready = false;
check( PPWC_Expiry::schedule( 77, $future ) && $future === wp_next_scheduled( PPWC_Expiry::HOOK, array( 77 ) ), 'WP-Cron fallback before AS init' );
$as_ready = true;
check( PPWC_Expiry::schedule( 77, $future ) && ! $queue, 'No duplicate when AS comes online' );
PPWC_Expiry::schedule( 78, $future );
PPWC_Expiry::cancel( 77 );
check( ! wp_next_scheduled( PPWC_Expiry::HOOK, array( 77 ) ) && count( $queue ) === 1, 'Cleanup targets a single order' );
PPWC_Expiry::cancel( 78 );
check( ! $queue, 'Action Scheduler cleanup' );
$as_writes = false;
check( PPWC_Expiry::schedule( 77, $future ) && ! $queue, 'WP-Cron fallback on AS failure' );
$cron_writes = false;
check( ! PPWC_Expiry::schedule( 78, $future ), 'Both schedulers unavailable reported to gateway' );
check( $reads_locked && ! $wpdb->held, 'Force-read order metadata under lock; no leaked locks' );
$orders[79] = new WC_Order( $past );
$orders[79]->method = $orders[79]->meta['_ppwc_gateway_id'] = 'pay_personal_counter2';
$orders[79]->meta['_ppwc_account'] = array( 'bank_code' => 'VCB' );
PPWC_Expiry::expire( 79 );
check( 1 === $orders[79]->cancelled, 'alternate bank expires normally' );
$orders[80] = new WC_Order( $past );
$orders[80]->method = $orders[80]->meta['_ppwc_gateway_id'] = 'pay_personal_wallet1';
$orders[80]->meta['_ppwc_account'] = array( 'bank_code' => 'MOMO' );
PPWC_Expiry::expire( 80 );
PPWC_Expiry::expire( 80 );
check( ! $orders[80]->cancelled && 1 === $orders[80]->notes && 'wallet_expired' === $orders[80]->meta['_ppwc_review'], 'manual wallet requires a single human check' );
$orders[81] = new WC_Order( $past );
$orders[81]->method = 'pay_personal_counter2';
$orders[81]->meta['_ppwc_gateway_id'] = 'pay_personal_wallet1';
PPWC_Expiry::expire( 81 );
check( ! $orders[81]->cancelled, 'wrong receiver binding blocks expiry' );
echo "Expiry/lock: {$checks} checks passed.\n";
