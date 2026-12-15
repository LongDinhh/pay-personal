<?php
/**
 * php tests/gateway-test.php
 * Isolated Woo CRUD doubles; no WordPress database, network or real payments.
 */
declare(strict_types=1);

if ( 'cli' !== PHP_SAPI ) {
	exit;
}
define( 'ABSPATH', __DIR__ . '/' );
define( 'PPWC_GATEWAY_ID', 'pay_personal' );
define( 'PPWC_FILE', __FILE__ );
$extra_options = array();
function get_option( $name, $default ) {
	return 'woocommerce_pay_personal_settings' === $name ? $GLOBALS['settings'] : ( $GLOBALS['extra_options'][ $name ] ?? $default );
}
function plugins_url( $file, $plugin ) { return '/plugin/' . $file; }
function wp_strip_all_tags( $value ) { return strip_tags( $value ); }

$checks = 0;
function check( bool $test, string $description ): void {
	global $checks;
	++$checks;
	if ( ! $test ) {
		throw new RuntimeException( $description );
	}
}

$currency = 'VND';
$settings = array();
$hooks    = array();
$notices  = array();
$orders   = array();
function add_filter( $hook, $callback ) { $GLOBALS['hooks'][ $hook ] = $callback; }
function add_action( $hook, $callback ) { add_filter( $hook, $callback ); }
function get_woocommerce_currency() { return $GLOBALS['currency']; }
function wc_add_notice( $message, $type ) { $GLOBALS['notices'][] = $message; }
function sanitize_text_field( $input ) { return trim( strip_tags( $input ) ); }
function wp_unslash( $input ) { return stripslashes( $input ); }

abstract class WC_Payment_Gateway {
	public $id, $icon, $method_title, $method_description, $has_fields, $supports, $max_amount, $form_fields, $settings, $title, $description;
	private array $errors = array();
	public function init_settings() { $this->settings = get_option( 'woocommerce_' . $this->id . '_settings', array() ); }
	public function is_available() { return 'yes' === ( $this->settings['enabled'] ?? 'no' ); }
	public function get_option( $key, $empty_value = null ) { return $this->settings[ $key ] ?? $this->form_fields[ $key ]['default'] ?? $empty_value; }
	public function get_return_url( $order ) { return '/order-received/' . $order->id; }
	public function get_errors() { return $this->errors; }
	public function add_error( $error ) { $this->errors[] = $error; }
	public function process_admin_options() {}
}

$woo = (object) array(
	'cart' => new class {
		public int $emptied = 0;
		public function get_cart_hash() { return 'this-cart'; }
		public function empty_cart() { ++$this->emptied; }
	},
);
function WC() { return $GLOBALS['woo']; }

final class PPWC_Order_Lock {
	public static ?int $held = null;
	public static bool $busy = false;
	public static function run( int $id, callable $fn ) {
		if ( self::$busy || null !== self::$held ) {
			return null;
		}
		self::$held = $id;
		try {
			return $fn();
		} finally {
			self::$held = null;
		}
	}
}

function wc_get_order( $id ) {
	check( PPWC_Order_Lock::$held === $id, 'fresh read must be under order lock' );
	return isset( $GLOBALS['orders'][ $id ] ) ? clone $GLOBALS['orders'][ $id ] : false;
}

// Re-read saved metadata as strings, like WP post meta / HPOS.
class WC_Order {
	public string $method = PPWC_GATEWAY_ID, $currency = 'VND', $status = 'pending', $cart = 'this-cart';
	public mixed $total = '150000.00000000';
	public array $meta = array(), $notes = array();
	public int $transitions = 0;
	public bool $fail_save = false, $fail_transition = false;
	public bool $previously_paid = false;
	public function __construct( public int $id ) {}
	public function get_date_paid() { return $this->previously_paid ? new DateTimeImmutable() : null; }
	public function get_total() { return $this->total; }
	public function get_currency() { return $this->currency; }
	public function get_payment_method() { return $this->method; }
	public function get_cart_hash() { return $this->cart; }
	public function has_cart_hash( $hash ) { return $hash === $this->cart; }
	public function is_paid() { return in_array( $this->status, array( 'processing', 'completed' ), true ); }
	public function has_status( $status ) { return in_array( $this->status, (array) $status, true ); }
	public function meta_exists( $key ) { return array_key_exists( $key, $this->meta ); }
	public function read_meta_data( $force ) { $this->meta = $GLOBALS['orders'][ $this->id ]->meta; }
	public function get_meta( $key ) { return $this->meta[ $key ] ?? ''; }
	public function update_meta_data( $key, $value ) { $this->meta[ $key ] = is_int( $value ) ? (string) $value : $value; }
	public function add_order_note( $note ) { $this->notes[] = $note; }
	public function save_meta_data() { $this->save(); }
	public function save() {
		check( PPWC_Order_Lock::$held === $this->id, 'write outside lock' );
		if ( $this->fail_save ) {
			throw new RuntimeException( 'PRIVATE_DATABASE_FAILURE' );
		}
		$GLOBALS['orders'][ $this->id ] = clone $this;
		return $this->id;
	}
	public function update_status( $status, $note ) {
		check( 'on-hold' === $status && 'on-hold' !== $this->status, 'single Woo on-hold transition only' );
		check( $GLOBALS['orders'][ $this->id ]->meta === $this->meta && ( PPWC_GATEWAY_ID === $this->method ? 5 : 6 ) === count( $this->meta ), 'complete snapshot before email' );
		if ( $this->fail_transition ) {
			return false;
		}
		++$this->transitions;
		$this->status = $status;
		$this->save();
		return true;
	}
}

final class PPWC_Expiry {
	public static array $jobs = array();
	public static bool $available = true;
	public static function schedule( int $id, int $deadline ): bool {
		$persisted = wc_get_order( $id );
		check( 'on-hold' === $persisted->status, 'schedule after persisted status only' );
		check( (string) $deadline === $persisted->get_meta( '_ppwc_expires_at' ), 'schedule immutable deadline' );
		if ( ! self::$available ) {
			return false;
		}
		self::$jobs[ $id . ':' . $deadline ] = true;
		return true;
	}
}

require_once __DIR__ . '/../includes/class-ppwc-matcher.php';
require_once __DIR__ . '/../includes/class-ppwc-receivers.php';
require_once __DIR__ . '/../includes/class-ppwc-gateway.php';

PPWC_Gateway::register();
check( array( 'other', 'PPWC_Gateway' ) === $hooks['woocommerce_payment_gateways']( array( 'other' ) ), 'register gateway without replacing others' );
check( ! ( new PPWC_Gateway() )->is_available(), 'off by default' );
$settings = array(
	'enabled'        => 'yes',
	'bank_code'      => 'VCB',
	'bank_bin'       => '970436',
	'account_number' => '0011223344',
	'account_holder' => 'SHOP TEST',
	'webhook_secret' => str_repeat( 'x', 32 ),
);
$gateway = new PPWC_Gateway();
check( $gateway->is_available() && $gateway->id === PPWC_GATEWAY_ID, 'VND gateway enabled' );
check( is_callable( $hooks['woocommerce_update_options_payment_gateways_pay_personal'] ), 'Woo settings save hooked' );
check( '' === $gateway->get_option( 'webhook_secret' ), 'secret not prefilled' );
$response = new class {
	public array $data = array();
	public function get_data() { return $this->data; }
	public function set_data( $data ) { $this->data = $data; }
};
$response->data = array( 'settings' => array( 'webhook_secret' => array( 'value' => $settings['webhook_secret'] ), 'title' => 'Pay Personal' ) );
$hooks['woocommerce_rest_prepare_payment_gateway']( $response, $gateway );
check( array( 'title' => 'Pay Personal' ) === $response->data['settings'], 'never expose key through gateway settings API' );
check( $settings['webhook_secret'] === $gateway->validate_webhook_secret_field( 'webhook_secret', '' ), 'empty password keeps old secret' );
check( '970422' === $gateway->validate_settings( array_replace( $settings, array( 'bank_code' => 'MB' ) ) )['bank_bin'], 'BIN derived from selected bank' );
$rejected = false;
try {
	$gateway->validate_webhook_secret_field( 'webhook_secret', 'short' );
} catch ( Exception $error ) {
	$rejected = true;
	check( ! str_contains( $error->getMessage(), 'short' ), 'secret omitted from admin error' );
}
check( $rejected, 'weak key must not be accepted' );
foreach ( array(
	array( 'enabled', 'no' ), array( 'bank_code', 'vcb' ), array( 'bank_code', 'MOMO' ),
	array( 'bank_bin', '970422' ), array( 'account_number', 11223344 ), array( 'account_number', '*****3344' ),
	array( 'account_number', '12345' ), array( 'account_number', '12345678901234567890' ),
	array( 'account_holder', '  ' ), array( 'expiry_minutes', 0 ), array( 'expiry_minutes', '1441' ),
	array( 'expiry_minutes', '1.5' ), array( 'webhook_secret', str_repeat( 's', 31 ) ),
	array( 'webhook_secret', ' ' . str_repeat( 's', 32 ) ),
) as [ $key, $value ] ) {
	check( ! PPWC_Gateway::configured( array_replace( $settings, array( $key => $value ) ) ), 'invalid: ' . $key );
}
$currency = 'USD';
check( ! $gateway->is_available(), 'no checkout in USD' );
$currency = 'VND';
foreach ( array( 0, -10, '01', '150000.1', '1e4', '12,000', 10.0, true, '1000000000001', '99999999999999999999999' ) as $value ) {
	check( null === PPWC_Gateway::amount_vnd( $value ), 'reject rounding, floats, scientific notation and overflow' );
}
check( 1 === PPWC_Gateway::amount_vnd( '1.00' ) && 1000000000000 === PPWC_Gateway::amount_vnd( '1000000000000' ), 'valid exact VND bounds' );

$orders[42] = new WC_Order( 42 );
PPWC_Order_Lock::$busy = true;
check( 'failure' === $gateway->process_payment( 42 )['result'] && ! $orders[42]->meta, 'never provision unlocked' );
PPWC_Order_Lock::$busy = false;
$start = time();
check( array( 'result' => 'success', 'redirect' => '/order-received/42#ppwc-payment' ) === $gateway->process_payment( '42' ), 'thank-you destination' );
check( '/checkout/?key=abc#custom' === PPWC_Gateway::payment_url( '/checkout/?key=abc#custom' ), 'keep existing Woo fragments' );
check( '/checkout/?key=abc#ppwc-payment' === PPWC_Gateway::payment_url( '/checkout/?key=abc' ), 'do not alter order key' );
$original = $orders[42]->meta;
check( 1 === preg_match( '/^PP0000000042[0-9]{6}$/D', $original['_ppwc_payment_code'] ), 'fixed 10+6 code' );
check( '150000' === $original['_ppwc_amount_vnd'] && '0011223344' === $original['_ppwc_account']['account_number'], 'integer amount and leading zero account' );
check( $original['_ppwc_expires_at'] >= $start + 1800 && $original['_ppwc_expires_at'] <= time() + 1800, '30-minute default' );
check( ! str_contains( serialize( $original ), $settings['webhook_secret'] ), 'secret never in order' );
check( 1 === $woo->cart->emptied && 1 === count( PPWC_Expiry::$jobs ), 'matching cart and expiry' );

$orders[42]->cart = 'other-cart';
$settings['account_number'] = '555666777';
$settings['expiry_minutes'] = '15';
$gateway = new PPWC_Gateway();
check( 'success' === $gateway->process_payment( 42 )['result'] && $orders[42]->meta === $original, 'retry never rotates account, code, deadline or amount' );
check( 1 === $orders[42]->transitions && 1 === $woo->cart->emptied && 1 === count( PPWC_Expiry::$jobs ), 'idempotent status, jobs, cart' );
$orders[42]->meta['_ppwc_received_vnd'] = '50000';
check( 'success' === $gateway->process_payment( 42 )['result'] && '50000' === $orders[42]->meta['_ppwc_received_vnd'], 'preserve reconciled projection' );
$orders[42]->status = 'processing';
check( 'success' === $gateway->process_payment( 42 )['result'] && 'processing' === $orders[42]->status, 'paid retry never reopens order' );
$orders[42]->status = 'on-hold';
foreach ( array(
	array( '_ppwc_payment_code', 'PP0000000043888888' ), array( '_ppwc_version', '2' ),
	array( '_ppwc_amount_vnd', '150001' ), array( '_ppwc_expires_at', (string) time() ),
	array( '_ppwc_account', array( 'account_number' => '0011223344' ) ),
) as [ $key, $value ] ) {
	$orders[42]->meta = array_replace( $original, array( $key => $value ) );
	check( 'failure' === $gateway->process_payment( 42 )['result'] && $orders[42]->meta[ $key ] === $value, 'stale snapshot: ' . $key );
}
$orders[42]->meta = $original;
$orders[42]->total = '150001.00';
check( 'failure' === $gateway->process_payment( 42 )['result'] && $orders[42]->meta === $original, 'edited total invalidates previous instructions' );
foreach ( array(
	array( 'status', 'checkout-draft' ), array( 'status', 'cancelled' ), array( 'status', 'completed' ),
	array( 'status', 'on-hold' ), array( 'method', 'bacs' ), array( 'currency', 'USD' ), array( 'total', '99.99' ),
	array( 'previously_paid', true ), array( 'meta', array( '_ppwc_review' => 1 ) ),
	array( 'meta', array( '_ppwc_payment_code' => 'existing' ) ), array( 'fail_save', true ),
) as [ $property, $value ] ) {
	$orders[43] = new WC_Order( 43 );
	$orders[43]->$property = $value;
	check( 'failure' === $gateway->process_payment( 43 )['result'] && ! $orders[43]->meta_exists( '_ppwc_version' ), 'no unsafe checkout: ' . $property );
}
check( ! str_contains( implode( ' ', $notices ), 'PRIVATE_DATABASE_FAILURE' ), 'no internals in customer notices' );
foreach ( array( 0, -1, 42.1, '42x', 10000000000, '9999' ) as $id ) {
	check( 'failure' === $gateway->process_payment( $id )['result'], 'invalid or unknown ID' );
}

$orders[44] = new WC_Order( 44 );
$orders[44]->fail_transition = true;
check( 'failure' === $gateway->process_payment( 44 )['result'], 'transition failure' );
$saved = $orders[44]->meta;
$orders[44]->fail_transition = false;
PPWC_Expiry::$available = false;
check( 'success' === $gateway->process_payment( 44 )['result'], 'do not cause duplicate checkout on scheduler failure' );
$gateway->process_payment( 44 );
check( 1 === count( $orders[44]->notes ), 'only one internal scheduling warning' );
PPWC_Expiry::$available = true;
$gateway->process_payment( 44 );
check( 2 === count( PPWC_Expiry::$jobs ) && 1 === $orders[44]->transitions && $saved['_ppwc_payment_code'] === $orders[44]->meta['_ppwc_payment_code'], 'recover existing snapshot and scheduler' );
check( $saved['_ppwc_expires_at'] <= time() + 900 && '555666777' === $saved['_ppwc_account']['account_number'], 'new orders take updated options' );

// Two receivers at the same bank must never share an order, key or destination.
$extra_options['ppwc_receiver_ids'] = array( 'counter2', 'wallet1' );
$extra_options['woocommerce_pay_personal_counter2_settings'] = array_replace( $settings, array( 'account_number' => '000123777', 'title' => 'Quầy 2' ) );
unset( $extra_options['woocommerce_pay_personal_counter2_settings']['webhook_secret'] );
$extra_options['woocommerce_pay_personal_wallet1_settings'] = array_replace( $settings, array(
	'bank_code' => 'MOMO', 'bank_bin' => '971025', 'account_number' => '0912345678',
) );
$methods = $hooks['woocommerce_payment_gateways']( array() );
check( 3 === count( $methods ) && 'pay_personal_counter2' === $methods[1]->id && 'pay_personal_wallet1' === $methods[2]->id, 'distinct Classic registrations' );
$second = $methods[1];
$wallet = $methods[2];
check( ! isset( $second->form_fields['webhook_secret'] ) && $second->is_available() && 'Quầy 2' === $second->title, 'shared key; own title' );
$settings['enabled'] = 'no';
check( $second->is_available(), 'base disabled does not disable other accounts' );
$settings['webhook_secret'] = 'weak';
check( ! $second->is_available() && ! $wallet->is_available(), 'alternate secret never authenticates the shop' );
$settings['webhook_secret'] = str_repeat( 'x', 32 );
$orders[45] = new WC_Order( 45 );
$orders[45]->method = $second->id;
check( 'failure' === $gateway->process_payment( 45 )['result'] && ! $orders[45]->meta, 'cannot provision through another gateway' );
check( 'success' === $second->process_payment( 45 )['result'] && $second->id === $orders[45]->meta['_ppwc_gateway_id'], 'bind alternate gateway to order' );
$locked = $orders[45]->meta;
check( '000123777' === $locked['_ppwc_account']['account_number'], 'own receiver selected' );
$second->settings['account_number'] = '000123888';
check( 'success' === $second->process_payment( 45 )['result'] && $locked === $orders[45]->meta, 'reconfigured account leaves original snapshot unchanged' );
$orders[45]->method = $wallet->id;
check( 'failure' === $wallet->process_payment( 45 )['result'] && $locked === $orders[45]->meta, 'gateway switch cannot take over an existing order' );
$orders[46] = new WC_Order( 46 );
$orders[46]->method = $wallet->id;
check( 'success' === $wallet->process_payment( 46 )['result'] && 'MoMo' === $orders[46]->meta['_ppwc_account']['label'], 'manual wallet order' );
check( ! str_contains( $wallet->description, 'VietQR' ) && str_contains( $wallet->title, 'thủ công' ), 'wallet advertises manual only' );
$settings['enabled'] = 'yes';
define( 'PPWC_WEBHOOK_SECRET', str_repeat( 'w', 40 ) );
unset( $settings['webhook_secret'] );
check( PPWC_Gateway::configured( $settings ) && ( new PPWC_Gateway() )->form_fields['webhook_secret']['disabled'], 'wp-config secret takes precedence' );
echo "Gateway: {$checks} checks passed.\n";
