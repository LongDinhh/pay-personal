<?php
// Wallet exits after rendering. Never serve this fixture from the website.
if (PHP_SAPI === 'cli-server' && getenv('PPNV_LOCAL_BROWSER_TEST') === '1'
    && ($_SERVER['REMOTE_ADDR'] ?? '') === '127.0.0.1') {
    define('PPNV_LOCAL_BROWSER_FIXTURE', true);
}
require __DIR__ . '/gateway-fixture.php';
$transaction = ['id' => 88];
$post = ['money_unit' => 'VND', 'ReturnURL' => htmlspecialchars($return, ENT_QUOTES, 'UTF-8')];
$mode = PHP_SAPI === 'cli' ? ($argv[1] ?? 'pending') : ($_GET['mode'] ?? 'pending');
if ($mode !== 'pending') {
    (new PayPersonalNukeViet($db, 'nv', $order_info, 9))->checkout(88, $return);
    $provider = array_replace($provider, match ($mode) {
        'partial' => ['paid_amount' => 50000, 'remaining_amount' => 95000, 'status' => 'underpaid'],
        'expired' => ['expires_at' => gmdate('Y-m-d\TH:i:s.000\Z', time() - 3)],
        'paid' => ['paid_amount' => 145000, 'remaining_amount' => 0, 'status' => 'paid',
            'matched_tx_id' => 17, 'paid_at' => gmdate('Y-m-d\TH:i:s.000\Z')],
        default => throw new InvalidArgumentException('Expected pending, partial, expired or paid'),
    });
}
require $root . 'paypersonal.checkout_url.php';
throw new LogicException('Wallet did not render a checkout page.');
