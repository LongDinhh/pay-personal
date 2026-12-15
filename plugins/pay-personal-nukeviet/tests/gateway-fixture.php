<?php
// Offline contract harness. Run with php -n and pdo_sqlite; no cURL/network needed.
if (PHP_SAPI !== 'cli' && !defined('PPNV_LOCAL_BROWSER_FIXTURE')) {
    exit;
}
if (extension_loaded('curl') || !extension_loaded('pdo_sqlite')) {
    fwrite(STDERR, "Use php -n with pdo_sqlite only (no cURL).\n");
    exit(1);
}
define('NV_IS_USER', true);
define('NV_IS_MOD_WALLET', true);
define('NV_MY_DOMAIN', 'https://shop.example.test');
define('NV_CHECK_SESSION', 'test_session');
putenv('PPNV_API_KEY=ppk_fixture_only_0001');
putenv('PPNV_ORIGIN=https://pay.example.test');
putenv('PPNV_BANK=MB');
putenv('PPNV_ACCOUNT=0012345678');
putenv('PPNV_ORDER_KEY=' . str_repeat('F', 40));
$root = dirname(__DIR__) . '/modules/wallet/payment/';
require $root . 'paypersonal.gateway.php';
$count = 0;
function verify($ok, $message) {
    global $count;
    if (!$ok) {
        throw new LogicException($message);
    }
    ++$count;
}
function refused($callback) {
    try {
        $callback();
    } catch (RuntimeException $e) {
        verify(!str_contains($e->getMessage(), 'ppk_fixture'), 'No credentials in message');
        return;
    }
    throw new LogicException('Expected manual review');
}
$xml = simplexml_load_file($root . 'paypersonal.config.ini');
verify((string) $xml->currency === 'VND' && (int) $xml->optional === 1, 'VND gateway manifest');
$provider = null;
$unavailable = false;
$afterRequest = null;
foreach (['CURLOPT_HTTPHEADER', 'CURLOPT_RETURNTRANSFER', 'CURLOPT_FOLLOWLOCATION', 'CURLOPT_TIMEOUT',
    'CURLOPT_CONNECTTIMEOUT', 'CURLOPT_SSL_VERIFYPEER', 'CURLOPT_SSL_VERIFYHOST', 'CURLOPT_POSTFIELDS',
    'CURLINFO_RESPONSE_CODE'] as $index => $constant) {
    define($constant, $index + 1);
}
if (!extension_loaded('curl')) {
    function curl_init($url) { return (object) ['url' => $url]; }
    function curl_setopt_array($handle, $options) { $handle->opts = $options; return true; }
    function curl_getinfo($handle, $info) { return $handle->status; }
    function curl_exec($handle) {
        global $provider, $unavailable, $afterRequest;
        $opts = $handle->opts;
        verify($opts[CURLOPT_FOLLOWLOCATION] === false && $opts[CURLOPT_SSL_VERIFYPEER] === true
            && $opts[CURLOPT_SSL_VERIFYHOST] === 2, 'HTTPS checks');
        verify($opts[CURLOPT_HTTPHEADER][0] === 'Authorization: Bearer ' . getenv('PPNV_API_KEY'), 'Scoped API key');
        $base = getenv('PPNV_ORIGIN') . '/api/v1/payment-links';
        if (isset($opts[CURLOPT_POSTFIELDS])) {
            verify($handle->url === $base, 'Create API');
            $body = json_decode($opts[CURLOPT_POSTFIELDS], true);
            verify($body['amount'] === 145000 && $body['account_number'] === '0012345678'
                && $body['bank_code'] === 'MB' && preg_match('/^PAYNV1[A-F0-9]{18}$/D', $body['order_code']), 'Bound payment');
            if ($provider) {
                verify($provider['order_code'] === $body['order_code'], 'Same link after repeat checkout');
                $handle->status = 409;
                return '{}';
            }
            $created = time() - 10;
            $provider = [
                'order_code' => $body['order_code'], 'expected_amount' => 145000, 'bank_code' => 'MB',
                'account_number' => '0012345678', 'discount' => 0, 'paid_amount' => 0,
                'slug' => 'abcdef123456', 'checkout_url' => getenv('PPNV_ORIGIN') . '/pay/abcdef123456',
                'created_at' => gmdate('Y-m-d\TH:i:s.123\Z', $created), 'status' => 'pending',
                'expires_at' => gmdate('Y-m-d\TH:i:s.123\Z', $created+1800),
                'remaining_amount' => 145000, 'matched_tx_id' => null, 'paid_at' => null,
            ];
            $handle->status = 201;
        } else {
            verify(str_starts_with($handle->url, $base . '/PAYNV1'), 'Server-side readback');
            $handle->status = $unavailable ? 503 : 200;
            if ($afterRequest) { $afterRequest(); }
        }
        return json_encode(['data' => $provider]);
    }
}

$db = new PDO('sqlite::memory:');
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$locked = false;
$db->sqliteCreateFunction('GET_LOCK', static function () use (&$locked) {
    if ($locked) { return 0; }
    $locked = true;
    return 1;
}, 2);
$db->sqliteCreateFunction('RELEASE_LOCK', static function () use (&$locked) {
    $locked = false;
    return 1;
}, 1);
$db->exec("CREATE TABLE nv_wallet_orders (id INTEGER, order_id TEXT, order_mod TEXT, money_amount INTEGER, money_unit TEXT, paid_status TEXT, add_time INTEGER);
    CREATE TABLE nv_wallet_transaction (id INTEGER, order_id INTEGER, userid INTEGER, money_net INTEGER, payment TEXT, transaction_status INTEGER, money_unit TEXT);
    CREATE TABLE nv_shops_orders (order_id INTEGER, order_time INTEGER, order_total INTEGER, user_id INTEGER, transaction_status INTEGER, transaction_id INTEGER, unit_total TEXT);
    CREATE TABLE nv_shops_transaction (transaction_id INTEGER, order_id INTEGER, payment TEXT, transaction_status INTEGER, userid INTEGER);
    INSERT INTO nv_wallet_orders VALUES (40,'15','shops',145000,'VND','0',unixepoch()-60);
    INSERT INTO nv_wallet_transaction VALUES (88,40,9,145000,'paypersonal',0,'VND'), (89,40,9,145000,'paypersonal',0,'VND');
    INSERT INTO nv_shops_orders VALUES (5,unixepoch()-90,145000,9,1,15,'VND');
    INSERT INTO nv_shops_transaction VALUES (15,5,'wallet',1,9)");
$order_info = $db->query('SELECT * FROM nv_wallet_orders')->fetch(PDO::FETCH_ASSOC);
$payment = 'paypersonal';
$user_info = ['userid' => 9];
$db_config = ['prefix' => 'nv'];
$module_data = 'wallet';
$order_id = 40;
$op = 'pay';
$return = NV_MY_DOMAIN . '/wallet?wpay=40&payment=paypersonal&wpayportres=true';
