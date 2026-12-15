<?php
/** Synthetic registry, Media and admin request tests. No WordPress or network. */
declare(strict_types=1);

if (PHP_SAPI !== 'cli' || defined('ABSPATH')) exit(1);
define('ABSPATH', __DIR__ . '/');
define('PPWC_GATEWAY_ID', 'pay_personal');
define('PPWC_FILE', __FILE__);
require_once __DIR__ . '/../includes/class-ppwc-matcher.php';
require_once __DIR__ . '/../includes/class-ppwc-receivers.php';
require_once __DIR__ . '/../includes/class-ppwc-receiver-admin.php';
class WC_Payment_Gateway {}
require_once __DIR__ . '/../includes/class-ppwc-gateway.php';

$options = $hooks = [];
$cap = false;
$checks = 0;
function check($test, $message) {
    ++$GLOBALS['checks'];
    if (!$test) throw new RuntimeException($message);
}
function get_option($key, $default = false) { return $GLOBALS['options'][$key] ?? $default; }
function update_option($key, $value) { $GLOBALS['options'][$key] = $value; return true; }
function add_action($hook, $callback) { $GLOBALS['hooks'][$hook] = $callback; }
function current_user_can($cap) { return $GLOBALS['cap'] && $cap === 'manage_woocommerce'; }
function check_admin_referer($action, $key) { return ($_POST[$key] ?? '') === 'nonce-' . $action; }
function admin_url($path) { return 'https://shop.example/wp-admin/' . $path; }
function rest_url($path) { return 'https://shop.example/?rest_route=/' . $path; }
function get_woocommerce_currency() { return $GLOBALS['currency'] ?? 'VND'; }
function wp_unslash($text) { return stripslashes($text); }
function esc_html($text) { return htmlspecialchars((string) $text); }
function esc_textarea($text) { return esc_html($text); }
function esc_attr($text) { return esc_html($text); }
function esc_url($url) { return esc_html($url); }
function wp_strip_all_tags($text) { return strip_tags($text); }
function wp_nonce_field($action, $name, $referer) { echo 'nonce-' . $action; }
function plugins_url($path, $file) { return 'https://shop.example/plugin/' . $path; }
function get_post_type($id) { return $id === 7 ? 'post' : 'attachment'; }
function get_post_status($id) { return $id === 6 ? 'private' : 'publish'; }
function get_post_mime_type($id) { return $id === 5 ? 'image/svg+xml' : 'image/png'; }
function home_url($path) { return 'https://shop.example' . $path; }
function wp_parse_url($url) { return parse_url($url); }
function wp_get_upload_dir() { return ['baseurl'=>'https://shop.example/uploads']; }
function wp_get_attachment_image_url($id, $size) {
    return match ($id) {
        1 => 'https://shop.example/uploads/merchant.png',
        2 => 'https://elsewhere.example/uploads/icon.png',
        3 => 'https://shop.example/uploads/../private/icon.png',
        4 => 'https://shop.example/uploads/icon.png?secret=do-not-include',
        default => 'https://shop.example/uploads/icon.png',
    };
}
final class Response extends RuntimeException {}
function wp_die($message, $title, $opts) { throw new Response($message, $opts['response']); }
function wp_safe_redirect($url, $status) { throw new Response($url, $status); }
function attempt(callable $callback, int $status): string {
    try { $callback(); } catch (Response $r) {
        check($r->getCode() === $status, 'unexpected response: ' . $r->getMessage());
        return $r->getMessage();
    }
    throw new RuntimeException('missing expected response');
}

PPWC_Receiver_Admin::register();
$save = $hooks['admin_post_ppwc_receivers'];
$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST = ['ppwc_id'=>'counter2', 'ppwc_operation'=>'add', 'ppwc_nonce'=>'nonce-ppwc_receivers'];
attempt($save, 403);
attempt([PPWC_Receiver_Admin::class, 'render'], 403);
$cap = true;
$_SERVER['REQUEST_METHOD'] = 'GET';
attempt($save, 403);
$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST['ppwc_nonce'] = 'other';
attempt($save, 403);
check($options === [], 'unauthorized mutations');
$_POST['ppwc_nonce'] = 'nonce-ppwc_receivers';
foreach (['', 'Counter', '../bacs', '123', 'a-b', str_repeat('a', 25), ['nested']] as $unsafe) {
    $_POST['ppwc_id'] = $unsafe;
    attempt($save, 400);
}
$_POST['ppwc_id'] = 'counter2';
check(str_ends_with(attempt($save, 303), 'section=pay_personal_counter2'), 'new method redirect');
attempt($save, 409);
$_POST['ppwc_id'] = 'wallet1';
attempt($save, 303);
check(PPWC_Receivers::ids() === ['pay_personal', 'pay_personal_counter2', 'pay_personal_wallet1'], 'stable registry');
$options['woocommerce_gateway_order'] = ['bacs'=>0, 'pay_personal'=>1, 'cod'=>2, 'pay_personal_counter2'=>3, 'pay_personal_wallet1'=>4];
$_POST['ppwc_id'] = 'pay_personal_counter2';
$_POST['ppwc_operation'] = 'up';
attempt($save, 303);
check(PPWC_Receivers::ids()[0] === 'pay_personal_counter2', 'move up');
check($options['woocommerce_gateway_order']['bacs'] === 0 && $options['woocommerce_gateway_order']['cod'] === 2, 'do not move other gateways');
$_POST['ppwc_operation'] = 'down';
attempt($save, 303);
check(PPWC_Receivers::ids()[0] === 'pay_personal', 'move down');
$_POST['ppwc_operation'] = 'delete';
attempt($save, 400);
check(PPWC_Receivers::registered('pay_personal_counter2'), 'cannot delete historic method');
check(!PPWC_Receivers::registered('pay_personal_guess'), 'unknown prefix not sufficient');
check(PPWC_Receivers::media_icon('1') === 'https://shop.example/uploads/merchant.png', 'local attachment accepted');
foreach ([2, 3, 4, 5, 6, 7, 'https://example.invalid/fake.png', [], 0] as $bad) {
    check(PPWC_Receivers::media_icon($bad) === null, 'off-site or unsafe icon rejected');
}
$options['woocommerce_pay_personal_settings'] = ['enabled'=>'no', 'webhook_secret'=>str_repeat('S', 36)];
$options['woocommerce_pay_personal_counter2_settings'] = [
    'enabled'=>'yes', 'bank_code'=>'VCB', 'bank_bin'=>'970436', 'account_number'=>'0000012345',
    'account_holder'=>'SYNTHETIC CUSTOMER', 'title'=>'<b>Quầy 2</b>',
];
ob_start();
PPWC_Receiver_Admin::render();
$body = ob_get_clean();
check(str_contains($body, '••••2345') && str_contains($body, 'Quầy 2') && str_contains($body, 'Đã bật'), 'masked settings summary and shop secret');
check(!str_contains($body, '0000012345') && !str_contains($body, 'SYNTHETIC CUSTOMER') && !str_contains($body, str_repeat('S', 32)), 'no full account, name or secret');
check(str_contains($body, 'https://shop.example/?rest_route=/pay-personal/v1/webhook')
    && str_contains($body, 'ppwc-review') && str_contains($body, 'HMAC'), 'Setup shows actual site callback, signing and review link');
$currency = 'USD';
ob_start();
PPWC_Receiver_Admin::render();
check(str_contains(ob_get_clean(), 'Cần đổi sang VND'), 'Wrong currency action');
echo "Receiver admin: {$checks} checks passed.\n";
