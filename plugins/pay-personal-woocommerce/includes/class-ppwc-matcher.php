<?php
/**
 * Pure Pay Personal v1 validation. Call parse() only after verifying the raw
 * body and signature. Neither this class nor a successful parse pays an order.
 */
declare(strict_types=1);

final class PPWC_Matcher {
    /** Pay Personal src/shared/banks.ts, excluding wallets (no amount-only matching). */
    public const BANKS = [
        'VCB' => '970436', 'MB' => '970422', 'TCB' => '970407', 'ACB' => '970416',
        'ICB' => '970415', 'BIDV' => '970418', 'TPB' => '970423', 'VPB' => '970432',
        'CAKE' => '546034', 'TIMO' => '963388', 'STB' => '970403', 'VIB' => '970441',
        'MSB' => '970426', 'HDB' => '970437', 'SHB' => '970443', 'VBA' => '970405',
        'OCB' => '970448', 'LPB' => '970449', 'SEAB' => '970440', 'EIB' => '970431',
        'ABB' => '970425', 'BAB' => '970409', 'NAB' => '970428', 'NCB' => '970419',
        'PVCB' => '970412', 'VCCB' => '970454', 'VAB' => '970427', 'VIETBANK' => '970433',
        'KLB' => '970452', 'BVB' => '970438', 'SGICB' => '970400', 'SCB' => '970429',
        'SHBVN' => '970424', 'UBANK' => '546035', 'VIKKI' => '970406', 'WVN' => '970457',
        'PGB' => '970430',
    ];

    // Provider identifiers only, NOT VietQR or feed certification. Always manual.
    public const WALLETS = [
        'MOMO' => ['bin' => '971025', 'label' => 'MoMo'],
        'VTLMONEY' => ['bin' => '971005', 'label' => 'Viettel Money'],
        'VNPTMONEY' => ['bin' => '971011', 'label' => 'VNPT Money'],
    ];

    public const MAX_VND = 1000000000000;
    private const CODE = '/\APP([0-9]{10})[0-9]{6}\z/';
    // Bound by Unicode word characters as well as ASCII digits. Do not match
    // numeric substrings, accented prefixes or references with appended letters.
    private const MEMO_CODE = '/(?<![\p{L}\p{M}\p{N}_])PP[0-9]{16}(?![\p{L}\p{M}\p{N}_])/iu';

    private static function order_id(string $code): int {
        if (!preg_match(self::CODE, $code, $m)) {
            return 0;
        }
        $id = (int) $m[1];
        return $id > 0 && sprintf('%010d', $id) === $m[1] ? $id : 0;
    }

    /** Require calendar-valid ISO 8601, never use the PHP/server default zone. */
    private static function booked(string $value): ?DateTimeImmutable {
        if (!preg_match('/\A([0-9]{4})-([0-9]{2})-([0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,6})?(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))\z/', $value, $m)
            || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])
            || str_ends_with($value, '-00:00')) {
            return null;
        }
        return (new DateTimeImmutable($value))->setTimezone(new DateTimeZone('UTC'));
    }

    /**
     * Only the adapter can attest that the bank supplied a reference. Block
     * known synthetic, order-derived and placeholder values even on signed v1.
     */
    private static function reference(string $raw, int $id): string {
        $ref = strtoupper(trim($raw, ' '));
        if (!preg_match('~\A[A-Z0-9][A-Z0-9._:/-]{3,127}\z~', $ref)
            || !preg_match('/[0-9]/', $ref)
            || preg_match('/\A(?:PP[0-9]+|0+|(?:DEMO|TEST|SAMPLE|SIMULATION)(?:[-_:.]?[0-9]+)?)\z/', $ref)
            || preg_match('/\A(?:FT)?0*' . $id . '\z/', $ref)) {
            return '';
        }
        return $ref;
    }

    /**
     * Return a fixed shape even on review. "order_id" outside event is only
     * a Woo lookup hint; compare the stored full random code under the lock.
     *
     * @return array{ok:bool,reason:string,event:array,code:string,order_id:int,codes:array}
     */
    public static function parse(array $payload): array {
        $event = [
            'id' => 0, 'source' => '', 'transaction_type' => '', 'bank_code' => '',
            'account_number' => '', 'reference_code' => '', 'transaction_date' => '',
            'timestamp' => 0, 'amount' => 0, 'order_id' => '', 'description' => '',
        ];
        $codes = [];
        $review = static function (string $reason) use (&$event, &$codes): array {
            return ['ok' => false, 'reason' => $reason, 'event' => $event,
                'code' => '', 'order_id' => 0, 'codes' => $codes];
        };

        if (($payload['ppwc_version'] ?? null) !== 1) {
            return $review('unsupported_version');
        }
        if (!is_int($payload['id'] ?? null) || $payload['id'] < 1 || $payload['id'] > 9007199254740991) {
            return $review('invalid_event_id');
        }
        $event['id'] = $payload['id'];
        if (!in_array($payload['source'] ?? null, ['email', 'webhook'], true)) {
            return $review('unsupported_source');
        }
        $event['source'] = $payload['source'];
        if (($payload['transaction_type'] ?? null) !== 'credit'
            || (array_key_exists('transferType', $payload) && $payload['transferType'] !== 'in')
            || (array_key_exists('transfer_type', $payload) && $payload['transfer_type'] !== 'in')
            || (array_key_exists('direction', $payload) && $payload['direction'] !== 'credit')) {
            return $review('not_credit');
        }
        $event['transaction_type'] = 'credit';
        if (array_key_exists('currency', $payload) && $payload['currency'] !== 'VND') {
            return $review('unsupported_currency');
        }
        if (!is_int($payload['amount'] ?? null) || $payload['amount'] <= 0 || $payload['amount'] > self::MAX_VND) {
            return $review('invalid_amount');
        }
        $event['amount'] = $payload['amount'];
        $bank = $payload['bank_code'] ?? null;
        $number = $payload['account_number'] ?? null;
        if (is_string($bank) && isset(self::WALLETS[$bank])) {
            $event['bank_code'] = $bank;
            if (is_string($number) && preg_match('/^0[0-9]{9}$/D', $number)) {
                $event['account_number'] = $number;
            }
            return $review('wallet_manual_review');
        }
        if (!is_string($bank) || !isset(self::BANKS[$bank])) {
            return $review('unsupported_bank');
        }
        if (!is_string($number) || !preg_match('/\A[0-9]{6,19}\z/', $number)) {
            return $review('invalid_account');
        }
        $event['bank_code'] = $bank;
        $event['account_number'] = $number;
        $ref = $payload['reference_code'] ?? null;
        $reference = is_string($ref) ? self::reference($ref, $event['id']) : '';
        if ($reference === '' || $reference === $number || $reference === (string) $event['amount']) {
            return $review('untrusted_reference');
        }
        $event['reference_code'] = $reference;
        $rawDate = $payload['transaction_date'] ?? null;
        $booked = is_string($rawDate) ? self::booked($rawDate) : null;
        if (!$booked || $booked->getTimestamp() <= 0) {
            return $review('invalid_transaction_date');
        }
        $event['timestamp'] = $booked->getTimestamp();
        $fraction = rtrim($booked->format('u'), '0');
        $event['transaction_date'] = $booked->format('Y-m-d\TH:i:s') . ($fraction === '' ? '' : '.' . $fraction) . 'Z';

        $memo = $payload['description'] ?? null;
        if (!is_string($memo) || strlen($memo) > 8192 || str_contains($memo, "\0")) {
            return $review('invalid_description');
        }
        $event['description'] = $memo;
        $count = preg_match_all(self::MEMO_CODE, $memo, $matches);
        if (!$count) {
            return $review('missing_code');
        }
        $codes = array_map('strtoupper', $matches[0]);
        // A second truncated or embedded PP code could refer to another order.
        if (preg_match_all('/PP[0-9]+/i', $memo) !== $count) {
            return $review('ambiguous_code');
        }
        $hint = $payload['order_id'] ?? '';
        if (!is_string($hint) || ($hint !== '' && !in_array($hint, $codes, true))) {
            return $review('code_conflict');
        }
        if ($count > 1) {
            return $review('multiple_codes');
        }
        $code = $codes[0];
        $orderId = self::order_id($code);
        if (!$orderId) {
            return $review('invalid_order_id');
        }
        $event['order_id'] = $code;
        return ['ok' => true, 'reason' => '', 'event' => $event,
            'code' => $code, 'order_id' => $orderId, 'codes' => $codes];
    }

    /** Metadata may be an integer or a canonical decimal string returned by Woo. */
    private static function integer(mixed $value): ?int {
        if (is_int($value)) {
            return $value >= 0 ? $value : null;
        }
        if (is_string($value) && preg_match('/\A(?:0|[1-9][0-9]{0,18})\z/', $value)
            && (string) (int) $value === $value) {
            return (int) $value;
        }
        return null;
    }

    /**
     * Compare an authenticated, parsed event with the snapshot re-read under
     * the Woo order lock. An empty reason means eligible, NOT paid. The caller
     * still verifies ownership, order status, replay identity and remaining due.
     * A persisted, validated retry needs no copy of the customer's memo.
     */
    public static function match(array $parsed, array $snapshot): string {
        if (($parsed['ok'] ?? null) !== true || !is_array($parsed['event'] ?? null)) {
            $reason = $parsed['reason'] ?? '';
            return is_string($reason) && preg_match('/\A[a-z0-9_]{1,48}\z/', $reason) ? $reason : 'invalid_event';
        }
        $event = $parsed['event'];
        $code = $parsed['code'] ?? '';
        $id = is_string($code) ? self::order_id($code) : 0;
        if (!$id || ($parsed['order_id'] ?? null) !== $id
            || ($parsed['codes'] ?? null) !== [$code] || ($event['order_id'] ?? null) !== $code) {
            return 'invalid_order_id';
        }
        $iso = $event['transaction_date'] ?? null;
        $booked = is_string($iso) ? self::booked($iso) : null;
        if (!is_int($event['id'] ?? null) || $event['id'] < 1 || $event['id'] > 9007199254740991
            || !is_int($event['amount'] ?? null) || $event['amount'] <= 0 || $event['amount'] > self::MAX_VND
            || !$booked || $booked->getTimestamp() !== ($event['timestamp'] ?? null)
            || !in_array($event['source'] ?? null, ['email', 'webhook'], true)
            || ($event['transaction_type'] ?? null) !== 'credit') {
            return 'invalid_event';
        }
        $ref = $event['reference_code'] ?? null;
        if (!is_string($ref) || $ref === '' || self::reference($ref, $event['id']) !== $ref
            || $ref === ($event['account_number'] ?? null) || $ref === (string) $event['amount']) {
            return 'untrusted_reference';
        }
        return self::check_snapshot($event, $code, $id, $snapshot);
    }

    private static function check_snapshot(array $event, string $code, int $id, array $snapshot): string {
        if (self::integer($snapshot['version'] ?? null) !== 1 || self::integer($snapshot['order_id'] ?? null) !== $id) {
            return 'invalid_order_metadata';
        }
        if (!is_string($snapshot['code'] ?? null) || !hash_equals($snapshot['code'], $code)) {
            return 'code_mismatch';
        }
        $account = $snapshot['account'] ?? null;
        if (!is_array($account)) {
            return 'invalid_account_snapshot';
        }
        $bank = $account['bank_code'] ?? null;
        $number = $account['account_number'] ?? null;
        if (is_string($bank) && isset(self::WALLETS[$bank])) {
            return 'wallet_manual_review';
        }
        if (!is_string($bank) || !isset(self::BANKS[$bank])
            || ($account['bank_bin'] ?? null) !== self::BANKS[$bank]
            || !is_string($number) || !preg_match('/\A[0-9]{6,19}\z/', $number)) {
            return 'invalid_account_snapshot';
        }
        if (($event['bank_code'] ?? null) !== $bank) {
            return 'bank_mismatch';
        }
        if (($event['account_number'] ?? null) !== $number) {
            return 'account_mismatch';
        }
        if (($snapshot['currency'] ?? null) !== 'VND') {
            return 'unsupported_currency';
        }
        $due = self::integer($snapshot['amount_vnd'] ?? null);
        $total = $snapshot['total'] ?? null;
        if (!$due || $due > self::MAX_VND || !(is_int($total) || is_string($total))
            || !preg_match('/\A' . $due . '(?:\.0+)?\z/', (string) $total)) {
            return 'amount_changed';
        }
        $created = self::integer($snapshot['created_at'] ?? null);
        $expires = self::integer($snapshot['expires_at'] ?? null);
        if (!$created || !$expires || $expires <= $created) {
            return 'invalid_order_window';
        }
        $time = $event['timestamp'];
        if ($time < $created) {
            return 'before_order';
        }
        if ($time > $expires || ($time === $expires && is_string($event['transaction_date'] ?? null)
                && preg_match('/\.[0-9]*[1-9]/', $event['transaction_date']))) {
            return 'late_payment';
        }
        return '';
    }

    /**
     * Optional review aid only. No writes, no approval flag, no memo-less
     * fallback. Require every candidate's current state and whole unpaid
     * balance; never invent a proportional or first-order-wins allocation.
     *
     * @return array{review_only:bool,reason:string,allocations:array}
     */
    public static function preview_split(array $payload, array $snapshots): array {
        $parsed = self::parse($payload);
        $reject = static fn(string $why): array => ['review_only' => true, 'reason' => $why, 'allocations' => []];
        if ($parsed['reason'] !== 'multiple_codes') {
            return $reject($parsed['reason'] ?: 'not_multiple_codes');
        }
        $codes = $parsed['codes'];
        if (count($codes) !== count($snapshots) || count($codes) > 20) {
            return $reject('candidate_count');
        }
        $byId = [];
        foreach ($snapshots as $candidate) {
            $id = is_array($candidate) ? self::integer($candidate['order_id'] ?? null) : null;
            if (!$id || isset($byId[$id])) {
                return $reject('duplicate_or_invalid_order');
            }
            $byId[$id] = $candidate;
        }
        $allocations = [];
        $sum = 0;
        foreach ($codes as $code) {
            $id = self::order_id($code);
            if (!$id || !isset($byId[$id]) || isset($allocations[$id])) {
                return $reject('duplicate_or_invalid_order');
            }
            $candidate = $byId[$id];
            $reason = self::check_snapshot($parsed['event'], $code, $id, $candidate);
            if ($reason !== '') {
                return $reject($reason);
            }
            $received = self::integer($candidate['received_vnd'] ?? null);
            if ($received === null || ($candidate['is_paid'] ?? null) !== false
                || !in_array($candidate['status'] ?? null, ['pending', 'on-hold'], true)) {
                return $reject('ineligible_order');
            }
            $remaining = (int) $candidate['amount_vnd'] - $received;
            if ($remaining <= 0) {
                return $reject('no_balance');
            }
            $sum += $remaining;
            $allocations[$id] = ['order_id' => $id, 'code' => $code, 'amount_vnd' => $remaining];
        }
        if ($sum !== $parsed['event']['amount']) {
            return $reject('split_total_mismatch');
        }
        ksort($allocations, SORT_NUMERIC);
        return ['review_only' => true, 'reason' => 'multiple_codes', 'allocations' => array_values($allocations)];
    }
}
