<?php

// Native NukeViet Wallet 4.6 payment extension for the default Shops module.
defined('NV_IS_MOD_WALLET') || exit;

final class PayPersonalNukeViet
{
    private const ERROR = 'Chưa xác nhận được thanh toán Pay Personal. Kiểm tra đơn trước khi chuyển thêm tiền.';
    private string $origin;
    private string $bank;
    private string $account;
    private string $apiKey;
    private string $bindingKey;
    private string $prefix;
    private int $walletId;
    private int $user;
    private int $shopTransaction;
    private int $amount;

    public function __construct(private object $db, string $prefix, array $order, int $user)
    {
        $this->origin = (string) getenv('PPNV_ORIGIN');
        $this->bank = (string) getenv('PPNV_BANK');
        $this->account = (string) getenv('PPNV_ACCOUNT');
        $this->apiKey = (string) getenv('PPNV_API_KEY');
        $this->bindingKey = (string) getenv('PPNV_ORDER_KEY');
        $this->prefix = $prefix;
        $this->walletId = (int) ($order['id'] ?? 0);
        $this->shopTransaction = (int) ($order['order_id'] ?? 0);
        $this->user = $user;
        $this->amount = (int) ($order['money_amount'] ?? 0);
        if (!defined('NV_IS_USER') || !defined('NV_CHECK_SESSION') || $user <= 0 ||
            !preg_match('/^[a-zA-Z0-9_]+$/D', $prefix) || $this->walletId < 1 || $this->shopTransaction < 1 ||
            ($order['order_mod'] ?? null) !== 'shops' || ($order['money_unit'] ?? null) !== 'VND' ||
            (string) ($order['paid_status'] ?? '') !== '0' ||
            !preg_match('/^[0-9]+(?:\.0+)?$/D', (string) $order['money_amount']) ||
            $this->amount < 1 || $this->amount > 10000000000 ||
            !preg_match('~^https://[a-z0-9.-]+$~D', $this->origin) ||
            !preg_match('/^[A-Z0-9]{2,20}$/D', $this->bank) ||
            !preg_match('/^\d{4,30}$/D', $this->account) ||
            !preg_match('/^ppk_[a-zA-Z0-9_-]{12,96}$/D', $this->apiKey) ||
            strlen($this->bindingKey) < 32 || $this->bindingKey === $this->apiKey) {
            throw new RuntimeException(self::ERROR);
        }
    }

    // Read the same live Wallet and Shops records before and after checking payment.
    // Never infer ownership from an incoming transaction number alone.
    private function context(int $tx): array
    {
        $p = $this->prefix;
        $query = $this->db->prepare(
            "SELECT s.order_id AS shop_id, s.order_time AS shop_time, w.add_time AS wallet_time
             FROM {$p}_wallet_transaction t
             JOIN {$p}_wallet_orders w ON w.id = t.order_id
             JOIN {$p}_shops_transaction st ON st.transaction_id = w.order_id
             JOIN {$p}_shops_orders s ON s.order_id = st.order_id AND s.transaction_id = st.transaction_id
             WHERE t.id = ? AND t.payment = 'paypersonal' AND t.transaction_status = 0
               AND t.userid = ? AND t.money_net = ? AND t.money_unit = 'VND'
               AND w.id = ? AND w.order_mod = 'shops' AND w.order_id = ? AND w.paid_status = '0'
               AND w.money_unit = 'VND' AND w.money_amount = t.money_net
               AND st.transaction_status = 1 AND st.payment = 'wallet' AND st.userid = t.userid
               AND s.transaction_status = 1 AND s.user_id = t.userid
               AND s.unit_total = 'VND' AND s.order_total = t.money_net"
        );
        $query->execute([$tx, $this->user, $this->amount, $this->walletId, $this->shopTransaction]);
        $row = $query->fetch(PDO::FETCH_ASSOC);
        if (!$row) {
            throw new RuntimeException(self::ERROR);
        }
        $identity = [$this->origin, $this->prefix, $this->walletId, $this->shopTransaction,
            (int) $row['shop_id'], (int) $row['shop_time'], (int) $row['wallet_time'], $this->user,
            $this->bank, $this->account, $this->amount, 'VND'];
        $code = 'PAYNV1' . strtoupper(substr(hash_hmac('sha256', json_encode($identity, JSON_THROW_ON_ERROR), $this->bindingKey), 0, 18));
        return ['code' => $code, 'created' => (int) $row['wallet_time']];
    }

    // Worker writes UTC ISO-8601 with milliseconds for link creation, expiry and payment.
    private static function millis(mixed $value): int
    {
        $format = 'Y-m-d\TH:i:s.v\Z';
        $date = is_string($value) ? DateTimeImmutable::createFromFormat($format, $value, new DateTimeZone('UTC')) : false;
        if (!$date || $date->format($format) !== $value) {
            throw new RuntimeException(self::ERROR);
        }
        return (int) $date->format('Uv');
    }

    private function api(string $code, bool $create, int $walletCreated): array
    {
        $url = $this->origin . '/api/v1/payment-links' . ($create ? '' : '/' . rawurlencode($code));
        $handle = curl_init($url);
        $options = [
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $this->apiKey, 'Accept: application/json',
                'Content-Type: application/json', 'Cache-Control: no-cache'],
            CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_TIMEOUT => 10,
            CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2,
        ];
        if ($create) {
            $options[CURLOPT_POSTFIELDS] = json_encode([
                'order_code' => $code, 'amount' => $this->amount, 'title' => 'NukeViet Shops',
                'bank_code' => $this->bank, 'account_number' => $this->account, 'expires_in_minutes' => 30,
            ], JSON_THROW_ON_ERROR);
        }
        if (!$handle || !curl_setopt_array($handle, $options)) {
            throw new RuntimeException(self::ERROR);
        }
        $body = curl_exec($handle);
        $status = curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        if ($create && $status === 409) {
            return $this->api($code, false, $walletCreated);
        }
        if ($status !== ($create ? 201 : 200) || !is_string($body) || strlen($body) > 32768) {
            throw new RuntimeException(self::ERROR);
        }
        $link = json_decode($body, true, 32, JSON_THROW_ON_ERROR)['data'] ?? null;
        if (!is_array($link) || ($link['order_code'] ?? null) !== $code ||
            ($link['bank_code'] ?? null) !== $this->bank || ($link['account_number'] ?? null) !== $this->account ||
            ($link['expected_amount'] ?? null) !== $this->amount || ($link['discount'] ?? null) !== 0 ||
            ($link['currency'] ?? 'VND') !== 'VND' || !is_string($link['slug'] ?? null) ||
            !preg_match('/^[a-z0-9]{1,64}$/D', $link['slug']) ||
            ($link['checkout_url'] ?? null) !== $this->origin . '/pay/' . $link['slug']) {
            throw new RuntimeException(self::ERROR);
        }
        $link['created_ms'] = self::millis($link['created_at'] ?? null);
        $link['expires_ms'] = self::millis($link['expires_at'] ?? null);
        $duration = $link['expires_ms'] - $link['created_ms'];
        if ($walletCreated <= 0 || $link['created_ms'] < $walletCreated * 1000 ||
            $link['created_ms'] > microtime(true) * 1000 || $duration <= 0 || $duration > 1800000) {
            throw new RuntimeException(self::ERROR);
        }
        return $link;
    }

    private function proof(int $tx, string $code, string $slug): string
    {
        return hash_hmac('sha256', implode('|', ['check', NV_CHECK_SESSION, $tx, $code, $slug]), $this->bindingKey);
    }

    public function checkout(int $tx, string $returnUrl): string
    {
        // Keep the signed Wallet URL in the local form; never forward it to Pay Personal.
        $returnUrl = html_entity_decode($returnUrl, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (!str_starts_with($returnUrl, rtrim(NV_MY_DOMAIN, '/') . '/') || !str_starts_with($returnUrl, 'https://')) {
            throw new RuntimeException(self::ERROR);
        }
        $context = $this->context($tx);
        $link = $this->api($context['code'], true, $context['created']);
        if ($this->context($tx) !== $context) {
            throw new RuntimeException(self::ERROR);
        }
        $esc = static fn(string $v): string => htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $ticket = $tx . '.' . $link['slug'] . '.' . $this->proof($tx, $context['code'], $link['slug']);
        $pending = ($link['status'] ?? '') === 'pending' && ($link['paid_amount'] ?? null) === 0
            && ($link['remaining_amount'] ?? null) === $this->amount
            && array_key_exists('paid_at', $link) && $link['paid_at'] === null
            && array_key_exists('matched_tx_id', $link) && $link['matched_tx_id'] === null
            && $link['expires_ms'] > microtime(true) * 1000;
        $action = $pending
            ? '<a target="_blank" rel="noopener noreferrer" href="' . $esc($link['checkout_url']) . '">Mở mã VietQR</a>'
            : '<p>Không chuyển thêm tiền. Hãy kiểm tra giao dịch hoặc liên hệ cửa hàng.</p>';
        return '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<title>Pay Personal · Chuyển khoản</title><main style="max-width:34rem;margin:8vh auto;padding:1.5rem;font:18px/1.55 system-ui;color:#15364b">'
            . '<h1>Chuyển khoản qua Pay Personal</h1><p>' . number_format($this->amount, 0, ',', '.') . ' ₫ · <b>' . $esc($context['code']) . '</b></p>'
            . $action . '<p>Giữ trang này mở. Sau khi chuyển khoản, quay lại đây và kiểm tra để cập nhật đơn hàng.</p>'
            . '<form method="post" action="' . $esc($returnUrl) . '"><input type="hidden" name="ppnv" value="' . $esc($ticket) . '">'
            . '<button style="padding:.8em 1.3em;font:inherit">Kiểm tra thanh toán</button></form></main></html>';
    }

    public function complete(string $ticket): array
    {
        if (!preg_match('/^([1-9][0-9]{0,9})\.([a-z0-9]{1,64})\.([a-f0-9]{64})$/D', $ticket, $parts)) {
            throw new RuntimeException(self::ERROR);
        }
        $tx = (int) $parts[1];
        $context = $this->context($tx);
        if (!hash_equals($this->proof($tx, $context['code'], $parts[2]), $parts[3])) {
            throw new RuntimeException(self::ERROR);
        }
        $link = $this->api($context['code'], false, $context['created']);
        $paidAt = self::millis($link['paid_at'] ?? null);
        if ($link['slug'] !== $parts[2] || ($link['status'] ?? null) !== 'paid' ||
            ($link['paid_amount'] ?? null) !== $this->amount || ($link['remaining_amount'] ?? null) !== 0 ||
            !is_int($link['matched_tx_id'] ?? null) || $link['matched_tx_id'] < 1 ||
            $paidAt < $link['created_ms'] || $paidAt > microtime(true) * 1000 || $paidAt > $link['expires_ms']) {
            throw new RuntimeException(self::ERROR);
        }
        // Serialize only our own completions for this request, not other methods or the Shops redirect.
        $lock = 'ppnv:' . substr(hash('sha256', $this->prefix . ':' . $this->walletId), 0, 48);
        $stmt = $this->db->prepare('SELECT GET_LOCK(?, 0)');
        $stmt->execute([$lock]);
        if ((string) $stmt->fetchColumn() !== '1') {
            throw new RuntimeException(self::ERROR);
        }
        register_shutdown_function(static function ($db, $name) {
            $db->prepare('SELECT RELEASE_LOCK(?)')->execute([$name]);
        }, $this->db, $lock);
        if ($this->context($tx) !== $context) {
            throw new RuntimeException(self::ERROR);
        }
        return [
            'ordertype' => 'pay', 'orderid' => (string) $tx, 'amount' => $this->amount,
            'transaction_id' => 'ppnv:' . $link['matched_tx_id'], 'transaction_status' => 4,
            'transaction_time' => intdiv($paidAt, 1000), 'transaction_data' => json_encode(['code' => $context['code']]),
        ];
    }
}
