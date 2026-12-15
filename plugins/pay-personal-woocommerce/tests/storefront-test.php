<?php
/** php tests/storefront-test.php — synthetic snapshot, no network, no WordPress bootstrap. */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') exit;
define('ABSPATH', __DIR__);
define('PPWC_FILE', __FILE__);
define('PPWC_VERSION', 'test');
define('PPWC_GATEWAY_ID', 'pay_personal');

$hooks = $routes = $scripts = [];
$uid = 0;
$admin = false;
$currency = 'VND';
$settings = [
    'title' => 'Pay Personal', 'enabled' => 'yes', 'description' => '<b>Chuyển khoản</b>',
    'bank_code' => 'VCB', 'bank_bin' => '970436', 'account_number' => '0001236789',
    'account_holder' => 'TEST & SHOP', 'webhook_secret' => str_repeat('not-a-real-secret', 3),
];
function get_woocommerce_currency() { return $GLOBALS['currency']; }
function add_action($name, $cb) { $GLOBALS['hooks'][$name] = $cb; }
function add_filter($name, $cb) { add_action($name, $cb); }
function register_rest_route($ns, $path, $options) { $GLOBALS['routes'][$ns . $path] = $options; }
function plugins_url($name, $file) { return '/plugin/' . $name; }
function wp_register_script($name, $url, $deps, $version, $footer) { $GLOBALS['scripts'][$name] = $deps; }
function wp_enqueue_script(...$args) { wp_register_script(...$args); }
function rest_url($name) { return 'https://shop.example/wp-json/' . $name; }
function home_url($path) { return 'https://shop.example' . $path; }
function get_option($name, $default) {
    return $name === 'woocommerce_pay_personal_settings' ? $GLOBALS['settings'] : ($GLOBALS['other_options'][$name] ?? $default);
}
function wp_add_inline_script($id, $script, $where) { $GLOBALS['inline'][] = $script; }
function wp_json_encode($value) { return json_encode($value); }
function wp_unslash($str) { return stripslashes($str); }
function esc_html($value) { return htmlspecialchars($value, ENT_QUOTES, 'UTF-8'); }
function esc_attr($value) { return esc_html($value); }
function esc_url($value) { return esc_html($value); }
function esc_url_raw($value) { return $value; }
function wp_strip_all_tags($value) { return strip_tags($value); }
function wp_parse_url($value) { return parse_url($value); }
function wp_date($format, $at, $zone) { return (new DateTimeImmutable('@' . $at))->setTimezone($zone)->format($format); }
function get_current_user_id() { return $GLOBALS['uid']; }
function current_user_can($permission) { return $GLOBALS['admin'] && $permission === 'manage_woocommerce'; }
function wp_create_nonce($operation) { return 'test_nonce'; }
function wp_verify_nonce($nonce, $operation) { return $nonce === 'test_nonce' && $operation === 'wp_rest'; }
function wc_get_order($id) { return $id === 42 ? $GLOBALS['order'] : false; }

class WP_Error {
    public function __construct(public string $code, public string $message, public array $data) {}
}
class WP_REST_Response {
    public function __construct(public array $data, public int $status, public array $headers) {}
    public function header($key, $value) { $this->headers[$key] = $value; }
}
class WP_REST_Request {
    public function __construct(public array $body, public array $headers = []) {}
    public function get_header($key) { return $this->headers[$key] ?? ''; }
    public function get_json_params() { return $this->body; }
    public function get_route() { return '/pay-personal/v1/status'; }
}
class WC_Payment_Gateway {}
class WC_Order {
    public array $meta = [];
    public string $key = 'wc_order_synthetic_key';
    public string $status = 'on-hold';
    public string $gateway = 'pay_personal';
    public string $total = '150000.00';
    public string $currency = 'VND';
    public int $customer = 0;
    public string $site = 'https://shop.example';
    public function get_order_key() { return $this->key; }
    public function get_id() { return 42; }
    public function get_meta($name) { return $this->meta[$name] ?? ''; }
    public function get_currency() { return $this->currency; }
    public function get_total() { return $this->total; }
    public function get_customer_id() { return $this->customer; }
    public function get_payment_method() { return $this->gateway; }
    public function get_date_paid() { return null; }
    public function has_status($value) { return in_array($this->status, (array) $value, true); }
    public function is_paid() { return $this->status === 'processing'; }
    public function get_checkout_order_received_url() { return $this->site . '/order-received/42/?key=' . $this->key; }
}
class PPWC_Webhook {
    public static bool $busy = false;
    public static function has_pending(int $id): bool { return self::$busy; }
}
class BlocksBase {
    protected $name, $settings = [];
    public function get_setting($name, $default) { return $this->settings[$name] ?? $default; }
    public function get_supported_features() { return ['products']; }
    public function get_name() { return $this->name; }
}
class_alias(BlocksBase::class, 'Automattic\WooCommerce\Blocks\Payments\Integrations\AbstractPaymentMethodType');
foreach (['matcher', 'receivers', 'gateway', 'storefront', 'blocks'] as $module) {
    require_once __DIR__ . '/../includes/class-ppwc-' . $module . '.php';
}
$count = 0;
function check($ok, $reason) {
    if (!$ok) throw new RuntimeException($reason);
    ++$GLOBALS['count'];
}
function page(): string {
    ob_start();
    PPWC_Storefront::render(42);
    return ob_get_clean();
}
function email(bool $plain = false, bool $admin = false, string $type = 'customer_on_hold_order'): string {
    ob_start();
    PPWC_Storefront::email($GLOBALS['order'], $admin, $plain, (object) ['id' => $type]);
    return ob_get_clean();
}
$order = new WC_Order();
$order->meta = [
    '_ppwc_version' => '1', '_ppwc_payment_code' => 'PP0000000042123456',
    '_ppwc_account' => array_intersect_key($settings, array_flip(['bank_code','bank_bin','account_number','account_holder'])),
    '_ppwc_amount_vnd' => '150000', '_ppwc_expires_at' => time()+1800,
];
$wallet = ['bank_code'=>'MOMO', 'bank_bin'=>'971025', 'account_number'=>'0901234567', 'account_holder'=>'SHOP TEST'];
if (in_array('--wallet-html', $argv, true)) {
    $other_options['ppwc_receiver_ids'] = ['wallet1'];
    $order->gateway = $order->meta['_ppwc_gateway_id'] = 'pay_personal_wallet1';
    $order->meta['_ppwc_account'] = $wallet;
    $_GET['key'] = $order->key;
    echo page();
    exit;
}
PPWC_Storefront::register();
PPWC_Blocks::register();
if (in_array('--html', $argv, true)) {
    $_GET['key'] = $order->key;
    echo page();
    exit;
}

$hooks['rest_api_init']();
$route = $routes['pay-personal/v1/status'];
check($route['methods'] === 'POST', 'Only POST to avoid credential URLs');
check(isset($hooks['woocommerce_thankyou_pay_personal'], $hooks['woocommerce_view_order'], $hooks['woocommerce_email_before_order_table']), 'Missing Woo hooks');
$registry = new class {
    public $method;
    function register($integration) { $this->method = $integration; }
};
$hooks['woocommerce_blocks_payment_method_type_registration']($registry);
$method = $registry->method;
$method->initialize();
check($method->get_name() === 'pay_personal' && $method->is_active(), 'Blocks should register configured VND');
check($method->get_payment_method_script_handles() === ['ppwc-blocks'] && in_array('wc-blocks-registry', $scripts['ppwc-blocks']), 'Blocks assets');
check($method->get_payment_method_data() === ['title'=>'Pay Personal', 'description'=>'Chuyển khoản', 'icon'=>'/plugin/assets/bank.svg', 'supports'=>['products']], 'Public settings allowlist');
$currency = 'USD';
check(!$method->is_active(), 'Non-VND checkout');
$currency = 'VND';
$settings['enabled'] = 'no';
$method->initialize();
check(!$method->is_active(), 'Disabled gateway');

$valid = new WP_REST_Request(['order_id'=>42], ['X-PPWC-Order-Key'=>$order->key]);
$owner = new WP_REST_Request(['order_id'=>42], ['X-WP-Nonce'=>'test_nonce']);
$none = new WP_REST_Request(['order_id'=>42]);
foreach ([$none, $owner, new WP_REST_Request(['order_id'=>42], ['X-PPWC-Order-Key'=>'not-this-key']),
    new WP_REST_Request(['order_id'=>77], $valid->headers), new WP_REST_Request(['order_id'=>42,'paid'=>true], $valid->headers)] as $invalid) {
    check($route['permission_callback']($invalid) instanceof WP_Error && $route['callback']($invalid) instanceof WP_Error, 'Unauthorized status');
}
check(page() === '', 'Order owner zero cannot match an anonymous visitor');
$uid = 8;
$order->customer = 9;
check($route['permission_callback']($owner) instanceof WP_Error && page() === '', 'Wrong customer');
$uid = 9;
check($route['permission_callback']($owner) === true && str_contains(page(), 'test_nonce'), 'Owner and nonce');
check($route['permission_callback']($none) instanceof WP_Error, 'Missing nonce');
$uid = 8;
$admin = true;
check($route['permission_callback']($owner) === true, 'Store administrator');
$admin = false;
$uid = $order->customer = 0;
$_GET['key'] = $order->key;
check($route['permission_callback']($valid) === true, 'Correct guest key');
$response = $route['callback']($valid);
check(array_keys($response->data) === ['state','remaining_vnd','expires_at','server_now'], 'No customer fields, order key or secrets');
check($response->data['remaining_vnd'] === 150000 && $response->data['state'] === 'waiting', 'Initial amount');
check(str_contains($response->headers['Cache-Control'], 'no-store'), 'No caching');
check(str_contains(page(),'0001236789') && str_contains(page(), 'TEST &amp; SHOP') && !str_contains(page(),$order->key), 'Authorized snapshot, no embedded key');
check(isset($hooks['woocommerce_before_thankyou']), 'Early hook registered for Classic and Blocks');
function hook_page(string $hook): string {
    ob_start();
    ($GLOBALS['hooks'][$hook])(42);
    return (string) ob_get_clean();
}
$_GET['key'] = 'wrong-order-key';
check(hook_page('woocommerce_before_thankyou') === '', 'Unapproved early renderer does not expose the card');
$_GET['key'] = $order->key;
$early = hook_page('woocommerce_before_thankyou');
check(substr_count($early, 'data-field="amount"') === 1
    && strpos($early, 'data-field="amount"') < strpos($early, 'data-ppwc-qr')
    && strpos($early, 'data-ppwc-timer') < strpos($early, 'data-ppwc-qr'), 'One amount and timer before QR');
check(str_contains($early, 'id="ppwc-payment"') && str_contains($early, 'lang="vi"')
    && str_contains($early, 'data-ppwc-refresh') && str_contains(email(true), $order->key . '#ppwc-payment'),
    'Panel anchor and email shortcut; read-only refresh in active state');
check(hook_page('woocommerce_thankyou_pay_personal') === '', 'Late fallback does not render a duplicate');
check(str_contains(email(), 'Xem lại thanh toán') && str_contains(email(true), 'PP0000000042123456') && !str_contains(email(true), '<a'), 'Both email formats');
check(email(false, true) === '' && email(false, false, 'customer_processing_order') === '', 'No unrelated emails');
$order->site = 'https://other.example';
check(!str_contains(email(), $order->key) && !str_contains(email(true), 'other.example'), 'No cross-origin email URL');
$order->site = 'https://shop.example';
$order->meta['_ppwc_received_vnd'] = '100000';
check($route['callback']($valid)->data['state'] === 'partial' && $route['callback']($valid)->data['remaining_vnd'] === 50000, 'Remaining amount only');
check(str_contains(page(), '50.000 ₫') && str_contains(email(true), '50.000 ₫'), 'Partial instructions');
PPWC_Webhook::$busy = true;
check($route['callback']($valid)->data['state'] === 'checking' && email() === '' && !str_contains(page(),'0001236789'), 'No QR while pending');
PPWC_Webhook::$busy = false;
$order->meta['_ppwc_received_vnd'] = 150000;
check($route['callback']($valid)->data['state'] === 'checking' && email() === '', 'Projection is not payment');
$order->meta['_ppwc_received_vnd'] = 0;
$order->total = '149999';
check($route['callback']($valid)->data['state'] === 'review' && email() === '', 'Changed total');
$order->total = '150000';
$order->meta['_ppwc_review'] = 'yes';
check($route['callback']($valid)->data['state'] === 'review' && !str_contains(page(),'0001236789'), 'Held for review');
unset($order->meta['_ppwc_review']);
$order->meta['_ppwc_expires_at'] = time();
check($route['callback']($valid)->data['state'] === 'expired' && email(true) === '', 'Server expiry');
$order->status = 'processing';
check($route['callback']($valid)->data['state'] === 'paid' && str_contains(page(), 'Đã thanh toán') && email() === '', 'Woo paid, no further transfer');
check(!str_contains(page(), 'data-ppwc-refresh') && !str_contains(page(), 'data-ppwc-details'), 'No payment tools on paid page');
$order->gateway = 'cod';
check(page() === '' && $route['permission_callback']($valid) instanceof WP_Error, 'Different gateway');
$other_options = [
    'ppwc_receiver_ids' => ['counter2', 'wallet1'],
    'woocommerce_pay_personal_counter2_settings' => ['enabled'=>'yes', 'title'=>'Quầy 2'] + $settings,
    'woocommerce_pay_personal_wallet1_settings' => ['enabled'=>'yes'] + $wallet,
];
$other_options['woocommerce_pay_personal_counter2_settings']['account_number'] = '0009876789';
PPWC_Storefront::register();
check(isset($hooks['woocommerce_thankyou_pay_personal_counter2'], $hooks['woocommerce_receipt_pay_personal_wallet1']), 'Other account hooks');
$registry = new class {
    public array $methods = [];
    function register($method) { $method->initialize(); $this->methods[$method->get_name()] = $method; }
};
PPWC_Blocks::payment_method($registry);
check(count($registry->methods) === 3 && !$registry->methods['pay_personal']->is_active(), 'independent Blocks IDs');
foreach (['pay_personal_counter2', 'pay_personal_wallet1'] as $id) {
    $method = $registry->methods[$id];
    $data = json_encode($method->get_payment_method_data());
    check($method->is_active() && !str_contains($data, 'webhook_secret') && !str_contains($data, 'account_number'), 'Only checkout labels and local icon data');
    $method->get_payment_method_script_handles();
    check(str_contains(end($inline), $id), 'shared JS knows active IDs');
}
$order->gateway = $order->meta['_ppwc_gateway_id'] = 'pay_personal_wallet1';
$order->meta['_ppwc_account'] = $wallet;
$order->meta['_ppwc_expires_at'] = time()+600;
$order->status = 'on-hold';
$scripts = [];
check(str_contains(page(), 'Số ví') && !str_contains(page(), 'VietQR') && !str_contains(page(), 'canvas') && !isset($scripts['ppwc-qr']), 'wallet has no bank QR or bank assets');
check(str_contains(email(true), 'Xác nhận thủ công') && str_contains(email(), 'MoMo'), 'wallet email is explicit');
check($route['permission_callback']($none) instanceof WP_Error && $route['permission_callback']($valid) === true, 'variant still requires guest key');
$order->gateway = 'pay_personal_counter2';
check($route['permission_callback']($valid) instanceof WP_Error && page() === '' && email() === '', 'reject cross-bound gateway');
$order->gateway = $order->meta['_ppwc_gateway_id'] = 'pay_personal_unknown';
check($route['permission_callback']($valid) instanceof WP_Error && page()==='', 'reject unregistered lookalike');
echo "Storefront: {$count} checks passed.\n";
