<?php
/** Synthetic, pure PHP only. Run: php tests/matcher-test.php */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') {
    exit;
}
require_once __DIR__ . '/../includes/class-ppwc-matcher.php';

(static function (): void {
    $checks = 0;
    $check = static function (bool $ok, string $label) use (&$checks): void {
        ++$checks;
        if (!$ok) {
            throw new RuntimeException('Matcher failed: ' . $label);
        }
    };
    $code = 'PP0000000042123456';
    $other = 'PP0000000069789012';
    $payload = [
        'ppwc_version' => 1, 'id' => 85421, 'source' => 'webhook', 'transaction_type' => 'credit',
        'bank_code' => 'ACB', 'account_number' => '001234567890', 'reference_code' => 'BANK-REF-00012345',
        'transaction_date' => '2026-12-13T09:59:00+07:00', 'amount' => 75000,
        'order_id' => $code, 'description' => 'Thanh toán: ' . $code . '.',
    ];
    $account = ['bank_code' => 'ACB', 'bank_bin' => '970416', 'account_number' => '001234567890', 'account_holder' => 'QUAY A'];
    $order = [
        'order_id' => 42, 'version' => '1', 'code' => $code, 'account' => $account,
        'amount_vnd' => '150000', 'currency' => 'VND', 'total' => '150000.00',
        'created_at' => strtotime('2026-12-13T02:45:00Z'), 'expires_at' => (string) strtotime('2026-12-13T03:00:00Z'),
        'is_paid' => false, 'received_vnd' => '0', 'status' => 'pending',
    ];
    $parse = static fn(array $patch): array => PPWC_Matcher::parse(array_replace($payload, $patch));
    $event = $parse([]);
    $check($event['ok'] && $event['reason'] === '' && $event['code'] === $code && $event['order_id'] === 42, 'extract exact code');
    $check($event['event']['transaction_date'] === '2026-12-13T02:59:00Z', 'normalize explicit offset');
    $check($event['event']['timestamp'] === strtotime('2026-12-13T02:59:00Z'), 'seconds in UTC');
    $check($event['event']['account_number'] === '001234567890', 'preserve leading zeroes');
    $check($parse(['transaction_date' => '2026-12-12T21:59:00.120-05:00'])['event']['transaction_date'] === '2026-12-13T02:59:00.12Z', 'UTC date rollover');
    $check($parse(['source' => 'email', 'order_id' => '', 'description' => strtolower($code)])['ok'], 'unique visible code without extracted order_id');
    $uncoded = $payload;
    unset($uncoded['order_id']);
    $check(PPWC_Matcher::parse($uncoded)['event']['order_id'] === $code, 'adapter may omit parsed hint');
    $check($parse(['reference_code' => 'ft2633099887766'])['event']['reference_code'] === 'FT2633099887766', 'genuine FT reference');
    $check($parse(['reference_code' => '0000083224'])['event']['reference_code'] === '0000083224', 'numeric opaque reference');
    $check($parse(['currency' => 'VND', 'amount' => 1000000000000])['ok'], 'exact integer upper bound');
    $legacy = ['id' => 85421, 'gateway' => 'ACB', 'code' => $code, 'transferType' => 'in', 'transferAmount' => 75000,
        'accountNumber' => '001234567890', 'referenceCode' => 'FT85421', 'content' => $code];
    $check(!PPWC_Matcher::parse($legacy)['ok'], 'SePay fallback never approves');
    $old = $payload;
    unset($old['source'], $old['ppwc_version']);
    $check(!PPWC_Matcher::parse($old)['ok'], 'legacy JSON never approves');

    $invalid = [
        'ppwc_version' => [null, '1', 1.0, true, 2],
        'id' => [0, -1, 45.5, '85421', 9007199254740992],
        'source' => ['simulation', 'manual', 'import', 'debt', '', 'WEBHOOK', null],
        'transaction_type' => ['debit', 'out', 'in', 'CREDIT', null],
        'transferType' => ['out'], 'transfer_type' => ['out'], 'direction' => ['debit'],
        'amount' => [0, -1, 1.01, 75000.0, '75000', '7.5e4', true, 1000000000001],
        'currency' => ['USD', 'vnd', null],
        'transaction_date' => ['2026-12-13T02:59:00', '2026-02-29T02:59:00Z', '2026-12-13T24:00:00Z',
            '2026-12-13T02:59:60Z', '2026-12-13T02:59:00+14:01', '2026-12-13T02:59:00-00:00', 'tomorrow', 1, null],
        'bank_code' => ['acb', 'MOMO', 'UNKNOWN', ' ACB', 970416],
        'account_number' => ['12345', '***7890', '000 123456', '00123456789012345678', 1234567890],
        'reference_code' => ['', '  ', 'NA', 'unknown', 'null', '0', '000000', $code, 'FT85421', 'ft00085421',
            '85421', '75000', '001234567890', 'TEST-12345', '{{bank_reference}}', "Ref1\n", 'REF 9911', str_repeat('X', 128) . '1', 12345],
        'order_id' => [$other, 42, 'PP42', $code . ' '],
        'description' => ['', 'Đã chuyển', 'X' . $code, $code . '1', $code . 'a', $code . '_1', 'Đ' . $code, "X\0 " . $code,
            $code . ' ' . $other, $code . ' ' . $code, $code . ' PP123456', substr($code, 0, -1), str_repeat(' ', 8192) . $code],
    ];
    foreach ($invalid as $key => $values) {
        foreach (array_merge($values, [[], new stdClass()]) as $index => $value) {
            $got = $parse([$key => $value]);
            $check(!$got['ok'] && $got['order_id'] === 0 && (bool) preg_match('/^[a-z0-9_]+$/D', $got['reason']), "review $key #$index");
        }
    }
    $check(!$parse(['order_id' => '', 'description' => 'PP0000000000123456'])['ok'], 'zero Woo ID invalid');
    foreach ([75000, 150000, 175000] as $amount) {
        $check(PPWC_Matcher::match($parse(['amount' => $amount]), $order) === '', 'eligible partial, full, excess ' . $amount);
    }
    $retry = $event;
    unset($retry['event']['description']);
    $check(PPWC_Matcher::match($retry, $order) === '', 'trusted retry without memo');
    foreach (['id' => 0, 'source' => 'manual', 'transaction_type' => 'debit', 'amount' => 0,
        'reference_code' => 'FT85421', 'order_id' => $other, 'timestamp' => 123] as $key => $bad) {
        $changed = $retry;
        $changed['event'][$key] = $bad;
        $check(PPWC_Matcher::match($changed, $order) !== '', "retry rejects inconsistent $key");
    }
    $check(PPWC_Matcher::match($parse(['transaction_date' => '2026-12-13T02:45:00Z']), $order) === '', 'inclusive opening');
    $check(PPWC_Matcher::match($parse(['transaction_date' => '2026-12-13T03:00:00Z']), $order) === '', 'inclusive deadline');
    $check(PPWC_Matcher::match($parse(['transaction_date' => '2026-12-13T03:00:00.001Z']), $order) === 'late_payment', 'one millisecond late');
    $check(PPWC_Matcher::match($parse(['transaction_date' => '2026-12-13T02:44:59.999Z']), $order) === 'before_order', 'before creation');
    $check(PPWC_Matcher::match($parse(['account_number' => '009934567890']), $order) === 'account_mismatch', 'same bank, same suffix');
    $check(PPWC_Matcher::match($parse(['bank_code' => 'VCB']), $order) === 'bank_mismatch', 'same account digits, different bank');
    foreach ([
        'version' => [0, true, '01', 2], 'code' => ['PP0000000042123457', $other],
        'order_id' => [0, 43, '42foo'], 'account' => [null, new stdClass(), ['bank_code' => 'ACB'], array_replace($account, ['bank_bin' => '970436'])],
        'amount_vnd' => ['0', 1.1, '150000x', 123000], 'currency' => ['USD'], 'total' => ['150000.01', '1.5e5', 150000.0, '150001'],
        'created_at' => [0, null, $order['expires_at']], 'expires_at' => [null, 'forever', 0],
    ] as $key => $values) {
        foreach ($values as $index => $value) {
            $check(PPWC_Matcher::match($event, array_replace($order, [$key => $value])) !== '', "reject changed metadata $key #$index");
        }
    }
    $two = array_replace($payload, ['description' => "$other / $code", 'amount' => 180000]);
    $first = array_replace($order, ['received_vnd' => 50000]);
    $second = array_replace($order, ['order_id' => 69, 'code' => $other, 'amount_vnd' => '80000', 'total' => '80000.00']);
    $check(PPWC_Matcher::match(PPWC_Matcher::parse($two), $first) === 'multiple_codes', 'multiple codes never auto-approve');
    $preview = PPWC_Matcher::preview_split($two, [$second, $first]);
    $check($preview['review_only'] && $preview['allocations'] === [
        ['order_id' => 42, 'code' => $code, 'amount_vnd' => 100000],
        ['order_id' => 69, 'code' => $other, 'amount_vnd' => 80000],
    ], 'deterministic review-only unpaid balances');
    $check($preview === PPWC_Matcher::preview_split($two, [$first, $second]), 'stable regardless of lookup order');
    $check(PPWC_Matcher::preview_split(array_replace($two, ['amount'=>180001]), [$first, $second])['allocations'] === [], 'never guess proportions');
    foreach ([['is_paid' => true], ['status' => 'cancelled'], ['received_vnd' => null], ['order_id' => 42],
        ['account' => array_replace($account, ['account_number' => '009934567890'])]] as $index => $patch) {
        $check(PPWC_Matcher::preview_split($two, [$first, array_replace($second, $patch)])['allocations'] === [], 'ineligible split ' . $index);
    }
    echo "matcher: $checks checks passed\n";
})();
