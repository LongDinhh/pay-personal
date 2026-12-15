<?php
require __DIR__ . '/gateway-fixture.php';
verify(str_contains((string) $xml->config->setup['note_vi'], 'Không nhập khóa tại đây')
    && str_contains((string) $xml->config->setup['note_vi'], 'VND'), 'Wallet admin configuration guardrails');
$gateway = new PayPersonalNukeViet($db,'nv',$order_info,9);
$html = $gateway->checkout(88, $return);
verify(str_contains($html, 'https://pay.example.test/pay/abcdef123456')
    && !str_contains($html, getenv('PPNV_API_KEY')) && !str_contains($html, getenv('PPNV_ORDER_KEY')), 'Clean hosted checkout');
verify((bool) preg_match('/name="ppnv" value="([^"]+)"/', $html, $m), 'Check-transfer button');
$ticket = $m[1];
verify(str_contains($html, 'target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"'), 'Separate, private Pay tab');
verify(str_contains($html, 'data-value="145000"') && str_contains($html, '145.000 ₫')
    && str_contains($html, 'data-value="' . $provider['order_code'] . '"'), 'Copy exact amount and reference');
verify(str_contains($html, 'action="' . htmlspecialchars($return, ENT_QUOTES, 'UTF-8') . '"')
    && substr_count($html, 'name="ppnv"') === 1, 'Manual Wallet form only');
verify(str_contains($html, 'Kiểm tra thanh toán') && str_contains($html, 'Không chuyển thêm tiền'), 'Explain manual confirmation');
refused(fn() => $gateway->checkout(88, 'https://shop.example.test.invalid/'));
refused(fn() => $gateway->complete($ticket . 'a'));

$repeat = $gateway->checkout(89, $return);
verify(str_contains($repeat, 'https://pay.example.test/pay/abcdef123456'), '409 recovery');
refused(fn() => $gateway->complete($ticket));
refused(fn() => new PayPersonalNukeViet($db,'nv',array_replace($order_info, ['order_mod' => 'wallet']),9));
refused(fn() => new PayPersonalNukeViet($db,'nv',array_replace($order_info, ['money_unit' => 'USD']),9));
refused(fn() => (new PayPersonalNukeViet($db,'nv',$order_info,8))->checkout(88, $return));
$pending = $provider;
foreach (['remaining_amount' => 130000, 'matched_tx_id' => 17, 'paid_at' => $pending['created_at']] as $key => $value) {
    $provider = array_replace($pending, [$key => $value]);
    verify(!str_contains($gateway->checkout(88, $return), 'href='), 'No ambiguous QR');
    unset($provider[$key]);
    verify(!str_contains($gateway->checkout(88, $return), 'href='), 'No incomplete QR');
}
foreach ([
    ['status' => 'underpaid', 'paid_amount' => 50000, 'remaining_amount' => 95000],
    ['status' => 'pending', 'paid_amount' => 10],
    ['expires_at' => gmdate('Y-m-d\TH:i:s.000\Z', time() - 3)],
    ['status' => 'expired'],
] as $changes) {
    $provider = array_replace($pending, $changes);
    $review = $gateway->checkout(88, $return);
    verify(!str_contains($review, 'href=') && !str_contains($review, 'data-value=')
        && !str_contains($review, $provider['checkout_url']) && str_contains($review, 'Không chuyển thêm tiền')
        && str_contains($review, 'name="ppnv"'), 'No payment action during review');
}
$paid = array_replace($pending, ['paid_amount' => 145000, 'remaining_amount' => 0, 'status' => 'paid',
    'matched_tx_id' => 17, 'paid_at' => gmdate('Y-m-d\TH:i:s.000\Z')]);
foreach (['status' => 'underpaid', 'remaining_amount' => 10, 'currency' => 'USD', 'bank_code' => 'VCB',
    'account_number' => '12345678', 'matched_tx_id' => null, 'expected_amount' => 100, 'slug' => 'changed',
    'paid_at' => gmdate('Y-m-d\TH:i:s.000\Z', time()+4500), 'order_code' => 'PAYNV100'] as $field => $value) {
    $provider = array_replace($paid, [$field => $value]);
    refused(fn() => $gateway->complete($ticket));
}
$early = str_replace('.123Z', '.122Z', $paid['created_at']);
foreach ([
    ['created_at' => null],
    ['created_at' => gmdate('Y-m-d\TH:i:s.000\Z', time()-300), 'expires_at' => $paid['paid_at']],
    ['created_at' => gmdate('Y-m-d\TH:i:s.000\Z', time()+50)],
    ['expires_at' => $paid['created_at']],
    ['expires_at' => $early],
    ['expires_at' => str_replace('.123Z', '.124Z', $paid['expires_at'])],
    ['paid_at' => $early],
    ['expires_at' => str_replace('.123Z', '.124Z', $paid['created_at'])],
] as $changes) {
    $provider = array_replace($paid, $changes);
    refused(fn() => $gateway->complete($ticket));
}
$provider = $paid;
$review = $gateway->checkout(88, $return);
verify(!str_contains($review, 'href=') && !str_contains($review, 'data-value=')
    && str_contains($review, 'name="ppnv"') && !str_contains($review, 'Đã thanh toán'),
    'Existing payment still requires Wallet confirmation');
$unavailable = true;
refused(fn() => $gateway->complete($ticket));
$unavailable = false;
$locked = true;
refused(fn() => $gateway->complete($ticket));
$locked = false;
$afterRequest = static fn() => $db->exec('UPDATE nv_shops_orders SET transaction_status=3');
refused(fn() => $gateway->complete($ticket));
$db->exec('UPDATE nv_shops_orders SET transaction_status=1');
$afterRequest = null;
$locked = false;
$_SERVER['REQUEST_METHOD'] = 'POST';
$nv_Request = new class($ticket) {
    public function __construct(public string $ticket) {}
    public function get_title($name, $source, $default) { return $name === 'ppnv' ? $this->ticket : $default; }
};
$error = '';
$responseData = [];
require $root . 'paypersonal.complete.php';
verify($error === '' && $responseData['ordertype'] === 'pay' && $responseData['orderid'] === '88'
    && $responseData['transaction_status'] === 4 && $responseData['amount'] === 145000
    && $responseData['transaction_id'] === 'ppnv:17', 'Native Wallet completion payload');

// Fake both sides of Wallet's signed return. No production checksum is minted by the gateway.
$walletFixture = new class {
    private string $key = 'test-only-return-identity';
    public function getResponseChecksum($order, $status, $at) {
        return hash_hmac('sha256', json_encode([$order['id'], $order['order_id'], $status, $at]), $this->key);
    }
    public function getOrderPaid($order, $status, $at, $checksum) {
        return hash_equals($this->getResponseChecksum($order, $status, $at), $checksum) ? [$status, $at] : false;
    }
};
$db->exec("UPDATE nv_wallet_transaction SET transaction_status=4 WHERE id=88; UPDATE nv_wallet_orders SET paid_status='4' WHERE id=40");
$at = $responseData['transaction_time'];
$signed = $walletFixture->getResponseChecksum($order_info, $responseData['transaction_status'], $at);
verify($walletFixture->getOrderPaid($order_info, 4, $at, $signed) === [4, $at], 'Signed return fixture');
verify($walletFixture->getOrderPaid($order_info, 4, $at+1, $signed) === false, 'Return mismatch');
refused(fn() => $gateway->complete($ticket));
echo "NukeViet offline adapter: $count checks passed.\n";
