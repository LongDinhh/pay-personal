<?php
declare(strict_types=1);

namespace PayPersonal\Webhook;

use PDO;
use PDOException;
use Throwable;

/** Receive Pay Personal standard JSON. This is a notification inbox, not proof of settlement. */
final class Inbox
{
    public const MAX_BYTES = 65536;
    private const MAX_SAFE_INTEGER = 9007199254740991;

    /**
     * @param callable(): PDO $connection Lazy: no database work until the signature is valid.
     * @return array{0:int,1:array{success:bool,result:string}}
     */
    public static function receive(
        string $body,
        string $timestamp,
        string $signature,
        string $deliveryId,
        string $source,
        string $secret,
        string $bank,
        string $account,
        callable $connection,
    ): array {
        if (!preg_match('/\A[a-zA-Z0-9._-]{1,64}\z/', $source)
            || strlen($secret) < 32 || trim($secret) !== $secret
            || trim($bank) === '' || !preg_match('/\A[0-9]{6,19}\z/', $account)
            || PHP_INT_SIZE < 8) {
            return self::result(503, 'configuration');
        }
        if (strlen($body) > self::MAX_BYTES) {
            return self::result(413, 'too_large');
        }
        if (!preg_match('/\A[1-9][0-9]{9}\z/', $timestamp) || abs(time() - (int) $timestamp) > 300
            || !hash_equals('sha256=' . hash_hmac('sha256', $timestamp . '.' . $body, $secret), $signature)) {
            return self::result(401, 'signature');
        }
        // Pay Personal uses delivery 0 for its Send Test button. This header is
        // NOT signed and is never used as a transaction identity or proof of funds.
        if ($deliveryId === '0') {
            return self::result(200, 'test_only');
        }
        if (!preg_match('/\A[1-9][0-9]{0,15}\z/', $deliveryId)) {
            return self::result(400, 'delivery');
        }

        try {
            $data = json_decode($body, true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return self::result(400, 'json');
        }
        if (!is_array($data) || !self::positiveInteger($data['id'] ?? null)
            || !self::positiveInteger($data['amount'] ?? null)
            || !in_array($data['transaction_type'] ?? null, ['credit', 'debit'], true)
            || (isset($data['order_id']) && (!is_string($data['order_id']) || strlen($data['order_id']) > 191))) {
            return self::result(422, 'transaction');
        }
        if (($data['bank_code'] ?? null) !== $bank || ($data['account_number'] ?? null) !== $account) {
            return self::result(422, 'account');
        }

        $digest = hash('sha256', $body);
        try {
            $db = $connection();
            if ($db->inTransaction() || $db->getAttribute(PDO::ATTR_ERRMODE) !== PDO::ERRMODE_EXCEPTION
                || ($db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' && !$db->getAttribute(PDO::ATTR_AUTOCOMMIT))) {
                return self::result(503, 'configuration');
            }
            // One autocommitted INSERT arbitrates concurrent attempts. Never
            // replace an earlier receipt or acknowledge an unrelated SQL error.
            try {
                $stmt = $db->prepare(
                    'INSERT INTO pay_personal_inbox
                     (source_key, transaction_id, direction, amount_vnd, order_code, payload_sha256)
                     VALUES (?, ?, ?, ?, ?, ?)'
                );
                $stmt->execute([$source, $data['id'], $data['transaction_type'],
                    $data['amount'], $data['order_id'] ?? null, $digest]);
                return self::result(200, 'received');
            } catch (PDOException $e) {
                $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
                $code = $e->errorInfo[1] ?? null;
                if (!(($driver === 'mysql' && $code === 1062) || ($driver === 'sqlite' && $code === 19))) {
                    throw $e;
                }
            }
            $stmt = $db->prepare(
                'SELECT payload_sha256 FROM pay_personal_inbox WHERE source_key = ? AND transaction_id = ?'
            );
            $stmt->execute([$source, $data['id']]);
            $saved = $stmt->fetchColumn();
            if (!is_string($saved)) {
                return self::result(503, 'storage');
            }
            return hash_equals($saved, $digest)
                ? self::result(200, 'duplicate')
                : self::result(409, 'conflicting_receipt');
        } catch (Throwable) {
            // Do not include signed payloads, SQL, server paths or secrets in delivery logs.
            return self::result(503, 'storage');
        }
    }

    private static function positiveInteger(mixed $value): bool
    {
        return is_int($value) && $value > 0 && $value <= self::MAX_SAFE_INTEGER;
    }

    private static function result(int $status, string $result): array
    {
        return [$status, ['success' => $status === 200, 'result' => $result]];
    }
}
