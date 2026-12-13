<?php
declare(strict_types=1);

defined('ABSPATH') || exit;

/**
 * A durable, site-local receipt inbox. No raw payload, bank memo or full account
 * is stored. Woo owns order status, mail, stock and refunds; the receipt journal
 * owns contributions. A whole projection can be retried from the journal alone.
 */
final class PPWC_Webhook {
    private const RECOVER = 'ppwc_recover_receipts';
    private const REVIEW = "(status='review' OR (status='applied' AND reason='overpaid'))";
    private const PUBLIC_FIELDS = 'id, order_id, payment_code, provider_id, source, bank_code,
        account_last4, reference_code, amount_vnd, transaction_date, status, reason, created_at, receipt_key';

    private static function table(): string {
        global $wpdb;
        return $wpdb->prefix . 'ppwc_receipts';
    }

    public static function install(): void {
        global $wpdb;
        require_once ABSPATH . 'wp-admin/includes/upgrade.php';
        $table = self::table();
        $collation = $wpdb->get_charset_collate();
        dbDelta("CREATE TABLE {$table} (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            event_key char(64) NOT NULL,
            receipt_key char(64) DEFAULT NULL,
            payload_hash char(64) NOT NULL,
            facts_hash char(64) NOT NULL,
            order_id bigint(20) unsigned NOT NULL DEFAULT 0,
            payment_code varchar(18) NOT NULL DEFAULT '',
            provider_id varchar(20) NOT NULL DEFAULT '',
            source varchar(24) NOT NULL DEFAULT '',
            bank_code varchar(24) NOT NULL DEFAULT '',
            account_hash char(64) NOT NULL,
            account_last4 varchar(4) NOT NULL DEFAULT '',
            reference_code varchar(128) NOT NULL DEFAULT '',
            amount_vnd bigint(20) unsigned NOT NULL DEFAULT 0,
            transaction_date varchar(40) NOT NULL DEFAULT '',
            status varchar(16) NOT NULL,
            reason varchar(64) NOT NULL DEFAULT '',
            order_hash char(64) NOT NULL DEFAULT '',
            completion_started tinyint(1) unsigned NOT NULL DEFAULT 0,
            hold_expiry tinyint(1) unsigned NOT NULL DEFAULT 0,
            created_at datetime NOT NULL,
            updated_at datetime NOT NULL,
            PRIMARY KEY  (id),
            UNIQUE KEY event_key (event_key),
            UNIQUE KEY receipt_key (receipt_key),
            KEY retry_queue (status,updated_at),
            KEY order_state (order_id,status)
        ) ENGINE=InnoDB {$collation};");
        // Fail installation instead of operating with a missing uniqueness fence.
        $indexes = self::rows("SHOW INDEX FROM {$table}");
        foreach (['event_key', 'receipt_key'] as $required) {
            $columns = array_filter($indexes, static fn($i) =>
                $i['Key_name'] === $required && (int) $i['Non_unique'] === 0);
            if (count($columns) !== 1 || reset($columns)['Column_name'] !== $required) {
                throw new RuntimeException('Pay Personal: chưa tạo được chỉ mục đối soát.');
            }
        }
    }

    public static function register(): void {
        add_action('rest_api_init', static function (): void {
            register_rest_route('pay-personal/v1', '/webhook', [
                'methods' => 'POST',
                'permission_callback' => [self::class, 'authorize'],
                'callback' => [self::class, 'receive'],
            ]);
        });
        add_filter('cron_schedules', static function (array $schedules): array {
            $schedules['ppwc_five_minutes'] = ['interval' => 300, 'display' => 'Pay Personal (5 min)'];
            return $schedules;
        });
        add_action('init', static function (): void {
            if (!wp_next_scheduled(self::RECOVER)) {
                wp_schedule_event(time() + 60, 'ppwc_five_minutes', self::RECOVER);
            }
        });
        add_action(self::RECOVER, [self::class, 'recover']);
        register_deactivation_hook(PPWC_FILE, static function (): void {
            wp_clear_scheduled_hook(self::RECOVER);
        });
    }

    /** Sign the exact body bytes, not a re-encoded JSON document. */
    public static function authorize(WP_REST_Request $request): bool|WP_Error {
        $key = PPWC_Receivers::secret();
        if (!is_string($key) || strlen($key) < 32 || trim($key) !== $key) {
            return new WP_Error('ppwc_unavailable', 'Webhook chưa sẵn sàng.', ['status' => 503]);
        }
        $body = (string) $request->get_body();
        if (strlen($body) > 65536) {
            return new WP_Error('ppwc_large', 'Payload quá lớn.', ['status' => 413]);
        }
        $stamp = (string) $request->get_header('X-SePay-Timestamp');
        $signature = (string) $request->get_header('X-SePay-Signature');
        if (!preg_match('/^[0-9]{10}$/D', $stamp) || abs(time() - (int) $stamp) > 300
            || !hash_equals('sha256=' . hash_hmac('sha256', $stamp . '.' . $body, $key), $signature)) {
            return new WP_Error('ppwc_signature', 'Chữ ký không hợp lệ.', ['status' => 401]);
        }
        return true;
    }

    public static function receive(WP_REST_Request $request): WP_REST_Response|WP_Error {
        // Also protect callers that invoke the callback outside WP's REST dispatcher.
        $auth = self::authorize($request);
        if ($auth !== true) {
            return $auth;
        }
        try {
            $raw = (string) $request->get_body();
            $payload = json_decode($raw, true, 16, JSON_THROW_ON_ERROR | JSON_BIGINT_AS_STRING);
            if (!is_array($payload) || array_is_list($payload)) {
                throw new JsonException();
            }
            $parsed = PPWC_Matcher::parse($payload);
            $row = self::record($parsed, hash('sha256', $raw));
            $result = self::process($row);
            return new WP_REST_Response($result, 200);
        } catch (JsonException $ignored) {
            return new WP_Error('ppwc_json', 'Cần một đối tượng JSON hợp lệ.', ['status' => 400]);
        } catch (Throwable $ignored) {
            // Never acknowledge a failed insert or a contended / incomplete projection.
            return new WP_Error('ppwc_retry', 'Chưa hoàn tất đối soát. Vui lòng thử lại.', ['status' => 503]);
        }
    }

    private static function rows(string $sql): array {
        global $wpdb;
        $rows = $wpdb->get_results($sql, ARRAY_A);
        if ($wpdb->last_error !== '' || !is_array($rows)) {
            throw new RuntimeException('Receipt read unavailable.');
        }
        return $rows;
    }

    private static function execute(string $sql): void {
        global $wpdb;
        if ($wpdb->query($sql) === false) {
            throw new RuntimeException('Receipt write unavailable.');
        }
    }

    private static function fingerprint(string ...$parts): string {
        return hash('sha256', implode("\0", $parts));
    }

    /**
     * The provider event ID and real bank reference are independent guards.
     * Never upsert mutable fields on a collision. Keep conflicting evidence in a
     * separate review row without blocking a real receipt with a legacy/test ID.
     */
    private static function record(array $parsed, string $hash, string $conflict = ''): array {
        global $wpdb;
        $t = self::table();
        $event = $parsed['event'] ?? [];
        $reason = $conflict !== '' ? $conflict : (string) ($parsed['reason'] ?? 'unsupported');
        $trusted = ($parsed['ok'] ?? false) === true && $conflict === '';
        if ($trusted && (int) $event['timestamp'] > time() + 300) {
            $trusted = false;
            $reason = 'future_receipt';
        }
        $id = (string) ($event['id'] ?? '');
        $bank = (string) ($event['bank_code'] ?? '');
        $account = (string) ($event['account_number'] ?? '');
        $source = (string) ($event['source'] ?? '');
        $ref = (string) ($event['reference_code'] ?? '');
        $date = (string) ($event['transaction_date'] ?? '');
        $amount = max(0, (int) ($event['amount'] ?? 0));
        $code = (string) ($parsed['code'] ?? '');
        $orderId = (int) ($parsed['order_id'] ?? 0);
        $eventKey = $trusted ? self::fingerprint('v1', $id) : self::fingerprint('review', $hash);
        $accountHash = self::fingerprint($bank, $account);
        $receiptKey = $trusted ? self::fingerprint($bank, $account, strtoupper(trim($ref))) : '';
        $facts = self::fingerprint($receiptKey, $code, (string) $amount, $date);
        $now = gmdate('Y-m-d H:i:s');
        $status = $trusted ? 'pending' : 'review';
        $reason = $trusted ? '' : (preg_match('/^[a-z0-9_]{1,64}$/D', $reason) ? $reason : 'unsupported');

        self::execute($wpdb->prepare(
            "INSERT INTO {$t}
             (event_key,receipt_key,payload_hash,facts_hash,order_id,payment_code,provider_id,source,
              bank_code,account_hash,account_last4,reference_code,amount_vnd,transaction_date,
              status,reason,created_at,updated_at)
             VALUES (%s,NULLIF(%s,''),%s,%s,%d,%s,%s,%s,%s,%s,%s,%s,%d,%s,%s,%s,%s,%s)
             ON DUPLICATE KEY UPDATE id=id",
            $eventKey, $receiptKey, $hash, $facts, max(0, $orderId),
            preg_match('/^PP[0-9]{16}$/D', $code) ? $code : '',
            preg_match('/^[1-9][0-9]{0,19}$/D', $id) ? $id : '',
            preg_match('/^[a-z0-9_]{1,24}$/D', $source) ? $source : '',
            preg_match('/^[A-Z0-9]{1,24}$/D', $bank) ? $bank : '',
            $accountHash, ctype_digit($account) ? substr($account, -4) : '',
            preg_match('/^[ -~]{1,128}$/D', $ref) ? $ref : '', $amount,
            preg_match('/^[0-9TZ:.+-]{1,40}$/D', $date) ? $date : '',
            $status, $reason, $now, $now
        ));
        $rows = self::rows($wpdb->prepare(
            "SELECT * FROM {$t} WHERE event_key=%s OR receipt_key=%s LIMIT 2",
            $eventKey, $receiptKey
        ));
        if (!$rows) {
            throw new RuntimeException('Receipt not stored.');
        }
        if (!$trusted) {
            return $rows[0];
        }
        $canonical = null;
        $knownId = false;
        foreach ($rows as $row) {
            if (!hash_equals($row['facts_hash'], $facts)) {
                return self::record($parsed, $hash, 'receipt_conflict');
            }
            if ($row['receipt_key'] === $receiptKey) {
                $canonical = $row;
            }
            $knownId = $knownId || $row['event_key'] === $eventKey;
        }
        if (!$canonical) {
            return self::record($parsed, $hash, 'receipt_conflict');
        }
        if (!$knownId) {
            // The same bank transfer was reported under a second event ID.
            // Bind that ID as well, so a later edit cannot replay it with a
            // different reference. An alias owns no receipt, order or amount.
            self::execute($wpdb->prepare(
                "INSERT INTO {$t} (event_key,payload_hash,facts_hash,provider_id,source,account_hash,
                    order_id,amount_vnd,status,created_at,updated_at)
                 VALUES (%s,%s,%s,%s,%s,%s,0,0,'alias',%s,%s) ON DUPLICATE KEY UPDATE id=id",
                $eventKey, $hash, $facts, $id, $source, $accountHash, $now, $now
            ));
            $bound = self::rows($wpdb->prepare("SELECT facts_hash FROM {$t} WHERE event_key=%s", $eventKey));
            if (!$bound) {
                throw new RuntimeException('Event ID not stored.');
            }
            if (!hash_equals($bound[0]['facts_hash'], $facts)) {
                return self::record($parsed, $hash, 'receipt_conflict');
            }
        }
        return $canonical;
    }

    /** Only transition pending rows. A failed write remains retryable. */
    private static function change(int $id, array $fields): void {
        global $wpdb;
        $fields['updated_at'] = gmdate('Y-m-d H:i:s');
        $count = $wpdb->update(self::table(), $fields, ['id' => $id, 'status' => 'pending']);
        if ($count !== 1) {
            throw new RuntimeException('Stale receipt projection.');
        }
    }

    private static function review(array $row, string $reason, bool $hold = false): array {
        self::change((int) $row['id'], [
            'status' => 'review',
            'reason' => $reason,
            'hold_expiry' => (int) ($hold || $row['order_hash'] !== ''),
        ]);
        return ['status' => 'review', 'reason' => $reason];
    }

    private static function process(array $row): array {
        global $wpdb;
        if ($row['status'] !== 'pending') {
            return ['status' => $row['status'], 'reason' => $row['reason']];
        }
        $t = self::table();
        $orderId = (int) $row['order_id'];
        $result = PPWC_Order_Lock::run($orderId, static function () use ($wpdb, $row, $t, $orderId): array {
            $current = self::rows($wpdb->prepare("SELECT * FROM {$t} WHERE id=%d", $row['id']))[0] ?? null;
            if (!$current) {
                throw new RuntimeException('Receipt missing.');
            }
            if ($current['status'] !== 'pending') {
                return ['status' => $current['status'], 'reason' => $current['reason']];
            }
            // One projector per order. Never advance past an interrupted write.
            $first = self::rows($wpdb->prepare(
                "SELECT id FROM {$t} WHERE order_id=%d AND status='pending' ORDER BY id LIMIT 1", $orderId
            ));
            if ((int) ($first[0]['id'] ?? 0) !== (int) $row['id']) {
                throw new RuntimeException('Earlier receipt pending.');
            }
            return self::project($current);
        });
        if (!is_array($result)) {
            throw new RuntimeException('Order lock unavailable.');
        }
        return $result;
    }

    private static function snapshot(WC_Order $order): array {
        return [
            'gateway_id' => $order->get_payment_method('edit'),
            'order_id' => $order->get_id(),
            'version' => $order->get_meta('_ppwc_version', true, 'edit'),
            'code' => $order->get_meta('_ppwc_payment_code', true, 'edit'),
            'account' => $order->get_meta('_ppwc_account', true, 'edit'),
            'amount_vnd' => $order->get_meta('_ppwc_amount_vnd', true, 'edit'),
            'expires_at' => $order->get_meta('_ppwc_expires_at', true, 'edit'),
            'created_at' => $order->get_date_created('edit')?->getTimestamp() ?? 0,
            'currency' => $order->get_currency('edit'),
            'total' => $order->get_total('edit'),
        ];
    }

    private static function projection_amount(WC_Order $order, string $key): ?int {
        $raw = $order->get_meta($key, true, 'edit');
        if ($raw === '') {
            return 0;
        }
        return (is_int($raw) || is_string($raw)) && preg_match('/^(?:0|[1-9][0-9]{0,12})$/D', (string) $raw)
            ? (int) $raw : null;
    }

    private static function project(array $row): array {
        global $wpdb;
        $id = (int) $row['id'];
        $orderId = (int) $row['order_id'];
        $order = wc_get_order($orderId);
        if (!$order instanceof WC_Order) {
            return self::review($row, 'order_not_found');
        }
        $order->read_meta_data(true);
        if (!PPWC_Receivers::owns($order)) {
            return self::review($row, 'order_not_found');
        }
        $snapshot = self::snapshot($order);
        if (!is_array($snapshot['account'])) {
            return self::review($row, 'invalid_account_snapshot');
        }
        $account = $snapshot['account']['account_number'] ?? '';
        if (!is_string($account) || !hash_equals($row['account_hash'], self::fingerprint($row['bank_code'], $account))) {
            return self::review($row, 'account_mismatch');
        }
        $parsed = [
            'ok' => true, 'order_id' => $orderId, 'code' => $row['payment_code'],
            'codes' => [$row['payment_code']],
            'event' => [
                'order_id' => $row['payment_code'], 'source' => $row['source'],
                'id' => (int) $row['provider_id'], 'transaction_type' => 'credit',
                'reference_code' => $row['reference_code'],
                'bank_code' => $row['bank_code'], 'account_number' => $account,
                'amount' => (int) $row['amount_vnd'], 'timestamp' => strtotime($row['transaction_date']),
                'transaction_date' => $row['transaction_date'],
            ],
        ];
        $reason = PPWC_Matcher::match($parsed, $snapshot);
        if ($reason !== '') {
            return self::review($row, $reason);
        }
        $due = (int) $snapshot['amount_vnd'];
        $orderHash = self::fingerprint($row['payment_code'], $row['account_hash'], (string) $due, (string) $snapshot['expires_at']);
        // Preserve the v0.1 hash for legacy partial payments and in-flight retries.
        if ($snapshot['gateway_id'] !== PPWC_GATEWAY_ID) {
            $orderHash = self::fingerprint($orderHash, $snapshot['gateway_id']);
        }
        $paymentId = 'ppwc_' . $row['receipt_key'];
        $recoveringPaid = (bool) $row['completion_started'] && $order->is_paid()
            && hash_equals($paymentId, (string) $order->get_transaction_id('edit'));
        if (!$recoveringPaid) {
            if ((bool) $row['completion_started']) {
                // Woo may have run hooks before an exception. Never invoke them twice.
                return self::review($row, 'completion_uncertain', true);
            }
            if ($order->is_paid() || $order->get_date_paid('edit') || (string) $order->get_transaction_id('edit') !== ''
                || !in_array($order->get_status('edit'), ['pending', 'on-hold'], true)) {
                return self::review($row, 'order_not_payable');
            }
            if ($order->get_meta('_ppwc_review', true, 'edit')) {
                return self::review($row, 'manual_hold', true);
            }
        }
        $t = self::table();
        $prior = self::rows($wpdb->prepare(
            "SELECT COALESCE(SUM(CASE WHEN status='applied' THEN amount_vnd ELSE 0 END),0) AS total,
                    COUNT(CASE WHEN (status='applied' AND order_hash<>%s)
                        OR (status='review' AND hold_expiry=1) THEN 1 END) AS blocked
             FROM {$t} WHERE order_id=%d", $orderHash, $orderId
        ))[0];
        $before = (int) $prior['total'];
        $received = $before + (int) $row['amount_vnd'];
        $excess = max(0, $received - $due);
        $stored = self::projection_amount($order, '_ppwc_received_vnd');
        $recordedExcess = self::projection_amount($order, '_ppwc_overpaid_vnd');
        if ((int) $prior['blocked'] || $before >= $due ||
            ($recordedExcess !== 0 && ($row['order_hash'] === '' || $recordedExcess !== $excess)) ||
            ($row['order_hash'] !== '' && !hash_equals($row['order_hash'], $orderHash)) ||
            ($stored !== $before && ($row['order_hash'] === '' || $stored !== $received))) {
            return self::review($row, 'projection_mismatch', true);
        }
        if ($row['order_hash'] === '') {
            self::change($id, ['order_hash' => $orderHash]);
        }
        if ($stored !== $received || $recordedExcess !== $excess) {
            $order->update_meta_data('_ppwc_received_vnd', $received);
            $order->update_meta_data('_ppwc_overpaid_vnd', $excess);
            if (!$order->save()) {
                throw new RuntimeException('Projection save failed.');
            }
        }

        $order = wc_get_order($orderId);
        if (!$order instanceof WC_Order) {
            throw new RuntimeException('Unable to verify projected order.');
        }
        $order->read_meta_data(true);
        if (self::projection_amount($order, '_ppwc_received_vnd') !== $received ||
            self::projection_amount($order, '_ppwc_overpaid_vnd') !== $excess) {
            throw new RuntimeException('Projection not persisted.');
        }
        if (!PPWC_Receivers::owns($order) || self::snapshot($order) !== $snapshot
            || (!$recoveringPaid && ($order->is_paid() || $order->get_date_paid('edit')
                || (string) $order->get_transaction_id('edit') !== ''
                || !in_array($order->get_status('edit'), ['pending', 'on-hold'], true)
                || $order->get_meta('_ppwc_review', true, 'edit')))) {
            return self::review($row, 'order_changed', true);
        }
        if ($received >= $due && !$recoveringPaid) {
            // Durable intent precedes the only call. If Woo persisted payment and
            // the process crashed, the stable transaction ID establishes success.
            self::change($id, ['completion_started' => 1]);
            $order->payment_complete($paymentId);
            $fresh = wc_get_order($orderId);
            if (!$fresh instanceof WC_Order || !$fresh->is_paid()
                || !hash_equals($paymentId, (string) $fresh->get_transaction_id('edit'))) {
                throw new RuntimeException('Woo completion not confirmed.');
            }
        }
        $reason = $received < $due ? 'partial' : ($excess ? 'overpaid' : 'paid');
        self::change($id, ['status' => 'applied', 'reason' => $reason]);
        if ($received >= $due) {
            PPWC_Expiry::cancel($orderId);
        }
        return ['status' => 'applied', 'reason' => $reason];
    }

    /** WP-Cron complements delivery retries; no user-supplied URL or payload is replayed. */
    public static function recover(): void {
        global $wpdb;
        $t = self::table();
        try {
            $rows = self::rows($wpdb->prepare(
                "SELECT * FROM {$t} WHERE status='pending' AND updated_at<=%s ORDER BY updated_at,id LIMIT 20",
                gmdate('Y-m-d H:i:s', time() - 30)
            ));
            foreach ($rows as $row) {
                try {
                    self::process($row);
                } catch (Throwable $ignored) {
                    // Rotate blocked rows so one busy order cannot starve the queue.
                    $wpdb->update($t, ['updated_at' => gmdate('Y-m-d H:i:s')], ['id' => $row['id'], 'status' => 'pending']);
                }
            }
        } catch (Throwable $ignored) {
            // The recurring job remains scheduled. No unverified completion or deletion.
        }
    }

    public static function awaiting_projection(int $order_id): bool {
        global $wpdb;
        $t = self::table();
        return (bool) self::rows($wpdb->prepare(
            "SELECT id FROM {$t} WHERE order_id=%d AND status='pending' LIMIT 1", $order_id
        ));
    }

    public static function blocks_expiry(int $order_id): bool {
        global $wpdb;
        $t = self::table();
        return (bool) self::rows($wpdb->prepare(
            "SELECT id FROM {$t} WHERE order_id=%d AND (status IN ('pending','applied') OR hold_expiry=1) LIMIT 1",
            $order_id
        ));
    }

    public static function has_pending(int $order_id): bool {
        global $wpdb;
        $t = self::table();
        try {
            return (bool) self::rows($wpdb->prepare(
                "SELECT id FROM {$t} WHERE order_id=%d AND (status='pending' OR hold_expiry=1) LIMIT 1",
                $order_id
            ));
        } catch (Throwable $ignored) {
            return true;
        }
    }

    public static function review_count(): int {
        $rows = self::rows('SELECT COUNT(*) AS total FROM ' . self::table() . ' WHERE ' . self::REVIEW);
        return (int) $rows[0]['total'];
    }

    public static function review_items(int $limit = 50, int $offset = 0): array {
        global $wpdb;
        return self::rows($wpdb->prepare('SELECT ' . self::PUBLIC_FIELDS . ' FROM ' . self::table()
            . ' WHERE ' . self::REVIEW . ' ORDER BY id DESC LIMIT %d OFFSET %d',
            max(1, min($limit, 100)), max(0, $offset)));
    }

    public static function events_for_order(int $order_id, int $limit = 50): array {
        global $wpdb;
        return self::rows($wpdb->prepare('SELECT ' . self::PUBLIC_FIELDS . ' FROM ' . self::table()
            . ' WHERE order_id=%d ORDER BY id DESC LIMIT %d', $order_id, max(1, min($limit, 100))));
    }
}
