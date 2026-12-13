<?php
/** CLI only. No WordPress, network, store, email or real orders. PHP 8.1+ with pdo_sqlite. */
declare(strict_types=1);
if (PHP_SAPI !== 'cli' || defined('ABSPATH')) {
    exit(1);
}
define('ABSPATH', __DIR__ . '/');
define('PPWC_GATEWAY_ID', 'pay_personal');
define('ARRAY_A', 'ARRAY_A');
require_once __DIR__ . '/../includes/class-ppwc-matcher.php';
require_once __DIR__ . '/../includes/class-ppwc-receivers.php';
require_once __DIR__ . '/../includes/class-ppwc-webhook.php';

function verify(bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
}
function get_option(string $name, array $default): array {
    if ($name === 'ppwc_receiver_ids') return ['counter2', 'wallet1'];
    if ($name === 'woocommerce_pay_personal_settings') return ['enabled'=>'no', 'webhook_secret'=>$GLOBALS['secret']];
    return $default;
}
class WP_REST_Request {
    public array $headers;
    public function __construct(public string $raw, int $stamp, string $key) {
        $this->headers = [
            'X-SePay-Timestamp' => (string) $stamp,
            'X-SePay-Signature' => 'sha256=' . hash_hmac('sha256', $stamp . '.' . $raw, $key),
        ];
    }
    public function get_body(): string { return $this->raw; }
    public function get_header(string $key): ?string { return $this->headers[$key] ?? null; }
}
class WP_REST_Response {
    public function __construct(public array $data, public int $status) {}
}
class WP_Error {
    public int $status;
    public function __construct(string $key, string $text, array $error) { $this->status = $error['status']; }
}
class PPWC_Expiry {
    public static array $cancelled = [];
    public static function cancel(int $id): void { self::$cancelled[] = $id; }
}
class PPWC_Order_Lock {
    public static bool $busy = false;
    public static function run(int $id, callable $fn): mixed {
        if (self::$busy) { return null; }
        self::$busy = true;
        try { return $fn(); } finally { self::$busy = false; }
    }
}

/** A small wpdb stand-in. Use actual SQL reads and uniqueness, no canned SELECTs. */
class InboxDB {
    public PDO $db;
    public string $prefix = 'wp_';
    public string $last_error = '';
    public bool $rejectInsert = false;
    public bool $rejectFinal = false;
    public function __construct() {
        $this->db = new PDO('sqlite::memory:');
        $this->db->exec("CREATE TABLE wp_ppwc_receipts (
            id INTEGER PRIMARY KEY, event_key TEXT UNIQUE, receipt_key TEXT UNIQUE, payload_hash TEXT, facts_hash TEXT,
            order_id INTEGER, payment_code TEXT, provider_id TEXT, source TEXT, bank_code TEXT, account_hash TEXT,
            account_last4 TEXT, reference_code TEXT, amount_vnd INTEGER, transaction_date TEXT, status TEXT,
            reason TEXT, order_hash TEXT DEFAULT '', completion_started INTEGER DEFAULT 0, hold_expiry INTEGER DEFAULT 0,
            created_at TEXT, updated_at TEXT)");
    }
    public function prepare(string $sql, mixed ...$args): string {
        $i = 0;
        $out = preg_replace_callback('/%[sd]/', function ($m) use ($args, &$i) {
            $value = $args[$i++];
            return $m[0] === '%d' ? (string) (int) $value : $this->db->quote((string) $value);
        }, $sql);
        verify($i === count($args), 'SQL bind arity');
        return $out;
    }
    public function get_results(string $sql, string $mode): array {
        return $this->db->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    }
    public function query(string $sql): int|false {
        if ($this->rejectInsert) { return false; }
        return $this->db->exec(str_replace('ON DUPLICATE KEY UPDATE id=id', 'ON CONFLICT DO NOTHING', $sql));
    }
    public function update(string $table, array $fields, array $where): int|false {
        if ($this->rejectFinal && ($fields['status'] ?? '') === 'applied') {
            $this->rejectFinal = false;
            return false;
        }
        $set = implode(',', array_map(fn($name) => $name . '=?', array_keys($fields)));
        $filter = implode(' AND ', array_map(fn($name) => $name . '=?', array_keys($where)));
        $statement = $this->db->prepare("UPDATE $table SET $set WHERE $filter");
        $statement->execute([...array_values($fields), ...array_values($where)]);
        return $statement->rowCount();
    }
}

class WC_Order {
    public string $status = 'on-hold';
    public string $method = PPWC_GATEWAY_ID;
    public string $paymentId = '';
    public string $total = '150000.00';
    public string $currency = 'VND';
    public array $meta;
    public int $created;
    public function __construct(public int $id) {
        $this->created = time() - 120;
        $this->meta = [
            '_ppwc_version' => '1',
            '_ppwc_payment_code' => sprintf('PP%010d123456', $id),
            '_ppwc_amount_vnd' => '150000',
            '_ppwc_account' => ['bank_code' => 'ACB', 'bank_bin' => '970416', 'account_number' => '001234567890'],
            '_ppwc_expires_at' => time() + 1800,
        ];
    }
    public function read_meta_data(bool $force): void {}
    public function get_id(): int { return $this->id; }
    public function get_payment_method(): string { return $this->method; }
    public function get_date_created(): DateTimeImmutable { return new DateTimeImmutable('@' . $this->created); }
    public function get_date_paid(): ?DateTimeImmutable { return $this->is_paid() ? new DateTimeImmutable() : null; }
    public function get_currency(): string { return $this->currency; }
    public function get_total(): string { return $this->total; }
    public function get_status(): string { return $this->status; }
    public function get_transaction_id(): string { return $this->paymentId; }
    public function is_paid(): bool { return $this->status === 'processing'; }
    public function get_meta(string $key): mixed { return $this->meta[$key] ?? ''; }
    public function update_meta_data(string $key, mixed $value): void { $this->meta[$key] = $value; }
    public function save(): int {
        if ($GLOBALS['saveFails']) {
            $GLOBALS['saveFails'] = false;
            throw new RuntimeException('Synthetic projection failure');
        }
        $GLOBALS['orders'][$this->id] = clone $this;
        return $this->id;
    }
    public function payment_complete(string $id): bool {
        verify(PPWC_Order_Lock::$busy, 'payment outside lock');
        $GLOBALS['completions'][] = $this->id;
        if ($GLOBALS['hookFails']) {
            throw new RuntimeException('Uncertain Woo hook');
        }
        $this->paymentId = $id;
        $this->status = 'processing';
        $this->save();
        return true;
    }
}
function wc_get_order(int $id): WC_Order|false {
    return isset($GLOBALS['orders'][$id]) ? clone $GLOBALS['orders'][$id] : false;
}

$secret = str_repeat('synthetic.local.only.', 2);
$wpdb = new InboxDB();
$orders = $completions = [];
$saveFails = $hookFails = false;
foreach (range(42, 53) as $id) { $orders[$id] = new WC_Order($id); }
function event(int $orderId, int $providerId, int $amount = 75000): array {
    $code = sprintf('PP%010d123456', $orderId);
    return [
        'ppwc_version' => 1, 'id' => $providerId, 'source' => 'webhook', 'transaction_type' => 'credit',
        'bank_code' => 'ACB', 'account_number' => '001234567890', 'amount' => $amount,
        'reference_code' => 'BANK-REF-' . $providerId, 'transaction_date' => gmdate('Y-m-d\TH:i:s\Z', time() - 10),
        'order_id' => $code, 'description' => 'Synthetic memo ' . $code,
    ];
}
function request(array $data, int $age = 0): WP_REST_Request {
    return new WP_REST_Request(json_encode($data, JSON_THROW_ON_ERROR), time() - $age, $GLOBALS['secret']);
}
function send(array $data, string $result, int $status = 200): void {
    $res = PPWC_Webhook::receive(request($data));
    verify($res->status === $status, "unexpected status {$res->status} expecting $status: $result");
    if ($status === 200) {
        verify($res->data['reason'] === $result, 'unexpected reason ' . $res->data['reason'] . ', wanted ' . $result);
    }
}

$a = event(42, 1201);
$bad = request($a);
$bad->raw .= ' ';
verify(PPWC_Webhook::receive($bad)->status === 401, 'signature must cover original bytes');
verify(PPWC_Webhook::receive(request($a, 301))->status === 401, 'expired signature');
verify(PPWC_Webhook::receive(request($a, -301))->status === 401, 'future signature');
verify(PPWC_Webhook::events_for_order(42) === [], 'bad signatures wrote rows');
$wpdb->rejectInsert = true;
send($a, 'DB failed', 503);
$wpdb->rejectInsert = false;
verify(PPWC_Webhook::events_for_order(42) === [], 'undurable write was acknowledged');
send(array_replace($a, ['source' => 'simulation']), 'unsupported_source');
send(array_replace($a, ['reference_code' => '']), 'untrusted_reference');
send(['transferType' => 'in', 'referenceCode' => 'FT1201'], 'unsupported_version');
verify(PPWC_Webhook::review_count() === 3 && !PPWC_Webhook::blocks_expiry(42), 'legacy and test isolation');
send($a, 'partial');
verify(!PPWC_Webhook::has_pending(42) && PPWC_Webhook::blocks_expiry(42), 'partial expiry guard');
verify(!$orders[42]->is_paid() && $orders[42]->meta['_ppwc_received_vnd'] === 75000, 'partial amount');
for ($i = 0; $i < 10; $i++) { send($a, 'partial'); }
send(array_replace($a, ['id' => 91201, 'source' => 'email']), 'partial');
send(array_replace($a, ['id' => 91201, 'source' => 'email']), 'partial');
verify(count(PPWC_Webhook::events_for_order(42)) === 1, 'same receipt from two sources must not double');
send(array_replace($a, ['id' => 91201, 'reference_code' => 'BANK-REF-3333']), 'receipt_conflict');
send(array_replace($a, ['amount' => 90000]), 'receipt_conflict');
send(array_replace($a, ['reference_code' => 'BANK-REF-9999']), 'receipt_conflict');
$b = event(42, 1202);
send($b, 'paid');
send($b, 'paid');
verify($completions === [42] && $orders[42]->meta['_ppwc_received_vnd'] === 150000, 'two equal receipts settle once');
send(event(42, 1203), 'order_not_payable');
send(event(43, 1204, 168000), 'overpaid');
verify($orders[43]->meta['_ppwc_overpaid_vnd'] === 18000 && $completions === [42, 43], 'overpayment tracking');
verify(PPWC_Webhook::review_items(1)[0]['reason'] === 'overpaid', 'admin can review excess');
send(array_replace(event(44, 1205), ['account_number' => '991234567890']), 'account_mismatch');
send(array_replace(event(44, 1206), ['bank_code' => 'VCB']), 'bank_mismatch');
$orders[44]->total = '170000';
send(event(44, 1207), 'amount_changed');
$orders[45]->status = 'cancelled';
send(event(45, 1208), 'order_not_payable');
$orders[46]->meta['_ppwc_expires_at'] = time() - 30;
send(event(46, 1209), 'late_payment');
verify($completions === [42, 43], 'mismatched or cancelled receipt mutated paid state');

PPWC_Order_Lock::$busy = true;
$locked = event(47, 1210, 150000);
send($locked, 'lock contention', 503);
verify(PPWC_Webhook::awaiting_projection(47) && PPWC_Webhook::has_pending(47) && PPWC_Webhook::blocks_expiry(47), 'pending covers a pre-projection crash');
PPWC_Order_Lock::$busy = false;
$wpdb->db->exec("UPDATE wp_ppwc_receipts SET updated_at='2000-01-01 00:00:00' WHERE status='pending'");
PPWC_Webhook::recover();
verify($orders[47]->is_paid() && !PPWC_Webhook::has_pending(47), 'cron recovery');

$saveFails = true;
$interrupted = event(48, 1211, 150000);
send($interrupted, 'projection interrupted', 503);
send($interrupted, 'paid');
$wpdb->rejectFinal = true;
$lostAck = event(49, 1212, 150000);
send($lostAck, 'lost final update', 503);
verify($orders[49]->is_paid() && PPWC_Webhook::has_pending(49), 'receipt retained after post-completion crash');
send($lostAck, 'paid');
verify($completions === [42, 43, 47, 48, 49], 'replayed payment_complete');
$hookFails = true;
$uncertain = event(50, 1213, 150000);
send($uncertain, 'hook interrupted', 503);
$hookFails = false;
send($uncertain, 'completion_uncertain');
verify(!PPWC_Webhook::awaiting_projection(50) && PPWC_Webhook::has_pending(50) && PPWC_Webhook::blocks_expiry(50), 'hold uncertain finality');
verify($completions === [42, 43, 47, 48, 49, 50], 'called a possibly executed hook twice');
$orders[51]->meta['_ppwc_received_vnd'] = 'not-money';
send(event(51, 1214), 'projection_mismatch');
verify(PPWC_Webhook::blocks_expiry(51), 'unexplained projection must be held');
$orders[52]->paymentId = 'another-reference';
send(event(52, 1215, 150000), 'order_not_payable');
$wpdb->rejectFinal = true;
$partial = event(53, 1216);
$last = event(53, 1217);
send($partial, 'partial acknowledgment interrupted', 503);
send($last, 'do not overtake interrupted projection', 503);
send($partial, 'partial');
send($last, 'paid');
verify($orders[53]->meta['_ppwc_received_vnd'] === 150000, 'two pending receipts counted once each');
// Same ACB bank + same last four, different full numbers; base now disabled.
$orders[54] = new WC_Order(54);
$orders[54]->method = $orders[54]->meta['_ppwc_gateway_id'] = 'pay_personal_counter2';
$orders[54]->meta['_ppwc_account']['account_number'] = '007654327890';
send(event(54, 1218, 150000), 'account_mismatch');
verify(!$orders[54]->is_paid(), 'other account must not confirm');
$alternate = array_replace(event(54, 1219, 150000), ['account_number'=>'007654327890', 'reference_code'=>$a['reference_code']]);
send($alternate, 'paid');
send($alternate, 'paid');
verify($orders[54]->is_paid() && count(array_keys($completions, 54, true))===1, 'receipt scope per account and disabled method history');
$orders[55] = new WC_Order(55);
$orders[55]->method = 'pay_personal_counter2';
send(event(55, 1220, 150000), 'order_not_found');
$orders[55]->meta['_ppwc_gateway_id'] = 'pay_personal_wallet1';
send(event(55, 1221, 150000), 'order_not_found');
$orders[55]->method = 'pay_personal_wallet1';
$orders[55]->meta['_ppwc_account'] = ['bank_code'=>'MOMO','bank_bin'=>'971025','account_number'=>'0911112345'];
send(array_replace(event(55, 1222, 150000), ['bank_code'=>'MOMO','account_number'=>'0911112345']), 'wallet_manual_review');
send(array_replace(event(55, 1223, 150000), ['account_number'=>'0911112345']), 'wallet_manual_review');
verify(!$orders[55]->is_paid() && !isset($orders[55]->meta['_ppwc_received_vnd']), 'wallet must never be auto-confirmed');
$all = json_encode($wpdb->db->query('SELECT * FROM wp_ppwc_receipts')->fetchAll(PDO::FETCH_ASSOC));
verify(!str_contains($all, '001234567890') && !str_contains($all, 'Synthetic memo') && !str_contains($all, $secret), 'sensitive fields in persistent inbox');
echo "OK: signed inbox, distinct instalments, identity conflicts, review, late/partial/overpaid, lock and interrupted projection recovery\n";
