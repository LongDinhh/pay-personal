<?php
declare(strict_types=1);

use PayPersonal\Webhook\Inbox;

require dirname(__DIR__) . '/src/Inbox.php';

$db = new PDO('sqlite::memory:', options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec('CREATE TABLE pay_personal_inbox (
    source_key TEXT, transaction_id INTEGER, direction TEXT, amount_vnd INTEGER,
    order_code TEXT, payload_sha256 TEXT, PRIMARY KEY (source_key, transaction_id)
)');

$secret = bin2hex(random_bytes(32));
$tx = [
    'id' => 24, 'order_id' => 'DH123', 'reference_code' => null, 'amount' => 75000,
    'bank_code' => 'ACB', 'bank_name' => 'ACB', 'account_number' => '0012345678',
    'sender_name' => null, 'transaction_type' => 'credit', 'transaction_date' => '2026-03-15T01:02:03.000Z',
    'description' => 'Thanh toán DH123', 'balance_after' => null,
];

$count = 0;
function check(bool $ok, string $label): void {
    global $count;
    if (!$ok) {
        throw new RuntimeException("Failed: $label");
    }
    ++$count;
}

function request(
    string $body, string $delivery = '14', string $source = 'shop-1',
    int $offset = 0, ?string $signed = null, ?callable $connect = null
): array {
    global $db, $secret;
    $ts = (string) (time() + $offset);
    $sig = 'sha256=' . hash_hmac('sha256', $ts . '.' . ($signed ?? $body), $secret);
    return Inbox::receive($body, $ts, $sig, $delivery, $source, $secret, 'ACB', '0012345678', $connect ?? fn () => $db);
}

$body = json_encode($tx, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
check(request($body, '0')[1]['result'] === 'test_only', 'Send Test is not stored');
check(request($body, offset: -360)[0] === 401, 'stale timestamp');
check(request($body, signed: $body . "\n")[0] === 401, 'signature uses exact bytes');
check(request($body, '')[0] === 400, 'missing delivery');
check(request('{')[0] === 400, 'malformed JSON');
check(request(str_repeat(' ', 65537))[0] === 413, 'body limit');
check(request(json_encode(['amount' => 1.5] + $tx))[0] === 422, 'integer VND');
check(request(json_encode(['account_number' => '12345678'] + $tx))[0] === 422, 'leading zeroes matter');
check(request(json_encode(['bank_code' => 'BIDV'] + $tx))[0] === 422, 'bank binding');
check(request($body, connect: fn () => throw new RuntimeException())[0] === 503, 'storage unavailable');
check((int) $db->query('SELECT COUNT(*) FROM pay_personal_inbox')->fetchColumn() === 0, 'no premature receipt');
check(request($body)[1]['result'] === 'received', 'insert');
check(request($body, '45')[1]['result'] === 'duplicate', 'different delivery, same transaction');
check(request(json_encode(['amount' => 80000] + $tx))[0] === 409, 'same ID, different content');
check(request($body, source: 'shop-2')[1]['result'] === 'received', 'independent sources');
check(request(json_encode(['id' => 25, 'transaction_type' => 'debit', 'order_id' => null] + $tx))[0] === 200, 'debit');
check((int) $db->query('SELECT COUNT(*) FROM pay_personal_inbox')->fetchColumn() === 3, 'three distinct receipts');
check((int) $db->query('SELECT MIN(amount_vnd) FROM pay_personal_inbox')->fetchColumn() === 75000, 'original amount');
$db->beginTransaction();
check(request($body)[0] === 503, 'no ACK in uncommitted outer transaction');
$db->rollBack();
echo "$count checks passed.\n";
