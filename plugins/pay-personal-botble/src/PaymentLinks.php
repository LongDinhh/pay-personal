<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use DateTimeImmutable;
use Illuminate\Support\Facades\Http;
use RuntimeException;

/** Server-to-server, VND only. No callback supplied by the buyer is used. */
final class PaymentLinks
{
    private const PATH = '/api/v1/payment-links';

    public function __construct(private readonly array $config)
    {
        $url = $config['origin'] ?? '';
        if (($config['enabled'] ?? null) !== true || !is_string($url)
            || !preg_match('~^https://[a-z0-9.-]+$~D', $url)
            || !filter_var(substr($url, 8), FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)
            || !str_contains(substr($url, 8), '.')
            || !preg_match('/^ppk_[a-zA-Z0-9_-]{12,96}$/D', $config['token'] ?? '')
            || !preg_match('/^[A-Z][A-Z0-9]{1,15}$/D', $config['bank'] ?? '')
            || !is_string($config['account'] ?? null)
            || !preg_match('/^[0-9]{4,32}$/D', $config['account'])
            || !preg_match('/^[A-Z]{2,8}$/D', $config['prefix'] ?? '')) {
            throw new RuntimeException('Invalid Pay Personal settings.');
        }
    }

    public function binding(): string
    {
        // Rotating the API key is safe. Changing the receiver requires manual review.
        return hash('sha256', implode('|', [
            $this->config['origin'], $this->config['bank'], $this->config['account'], $this->config['prefix'],
        ]));
    }

    public function newCode(): string
    {
        return $this->config['prefix'] . random_int(100000000000, 999999999999);
    }

    public function create(object $row): array
    {
        $this->guard($row);
        $response = $this->client()->post($this->config['origin'] . self::PATH, [
            'amount' => (int) $row->amount,
            'bank_code' => $this->config['bank'],
            'account_number' => $this->config['account'],
            'order_code' => $row->order_code,
            'title' => 'VietQR ' . $row->order_code,
            'expires_in_minutes' => 30,
        ]);
        if ($response->status() !== 201) {
            throw new RuntimeException('Create result uncertain. Check the saved order code.');
        }
        $data = $this->verify($row, $response->json('data'), true);
        if (!self::pending($data)) {
            throw new RuntimeException('Cannot start an inactive payment.');
        }
        return $data;
    }

    public function read(object $row): array
    {
        $this->guard($row);
        if (!is_string($row->slug) || !preg_match('/^[a-f0-9]{12}$/D', $row->slug)) {
            throw new RuntimeException('Missing local payment link.');
        }
        $response = $this->client()->get($this->config['origin'] . self::PATH . '/' . $row->slug);
        if ($response->status() !== 200) {
            throw new RuntimeException('Cannot verify Pay Personal link.');
        }
        return $this->verify($row, $response->json('data'), false);
    }

    public static function pending(array $data): bool
    {
        return $data['status'] === 'pending' && $data['paid_amount'] === 0
            && array_key_exists('paid_at', $data) && $data['paid_at'] === null
            && array_key_exists('matched_tx_id', $data) && $data['matched_tx_id'] === null
            && $data['remaining_amount'] === $data['expected_amount']
            && self::timestamp($data['expires_at']) > (int) (microtime(true) * 1000);
    }

    public static function exact(array $data): bool
    {
        return $data['status'] === 'paid' && $data['paid_amount'] === $data['expected_amount']
            && $data['remaining_amount'] === 0
            && is_int($data['matched_tx_id'] ?? null) && $data['matched_tx_id'] > 0
            && self::timestamp($data['paid_at'] ?? null) >= self::timestamp($data['created_at'] ?? null)
            && self::timestamp($data['paid_at']) <= min((time() + 60) * 1000, self::timestamp($data['expires_at']));
    }

    private static function timestamp(mixed $iso): int
    {
        if (!is_string($iso) || !preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/D', $iso)) {
            throw new RuntimeException('Invalid time in payment receipt.');
        }
        $time = new DateTimeImmutable($iso);
        if ($time->format('Y-m-d\TH:i:s.v\Z') !== $iso) {
            throw new RuntimeException('Inconsistent payment time.');
        }
        return $time->getTimestamp() * 1000 + (int) $time->format('v');
    }

    private function client(): \Illuminate\Http\Client\PendingRequest
    {
        return Http::acceptJson()->asJson()->withToken($this->config['token'])
            ->withoutRedirecting()->connectTimeout(3)->timeout(8);
    }

    private function guard(object $row): void
    {
        if ($row->binding !== $this->binding()
            || !preg_match('/^' . $this->config['prefix'] . '[1-9][0-9]{11}$/D', $row->order_code)) {
            throw new RuntimeException('Merchant configuration changed.');
        }
    }

    private function verify(object $row, mixed $data, bool $creating): array
    {
        // API v1 links are VND by contract and currently omit the currency field.
        if (!is_array($data) || (array_key_exists('currency', $data) && $data['currency'] !== 'VND')
            || !is_string($data['slug'] ?? null) || !preg_match('/^[a-f0-9]{12}$/D', $data['slug'])
            || ($data['order_code'] ?? null) !== $row->order_code
            || ($data['expected_amount'] ?? null) !== (int) $row->amount
            || ($data['discount'] ?? null) !== 0
            || ($data['bank_code'] ?? null) !== $this->config['bank']
            || ($data['account_number'] ?? null) !== $this->config['account']
            || ($data['checkout_url'] ?? null) !== $this->config['origin'] . '/pay/' . $data['slug']
            || !is_int($data['paid_amount'] ?? null) || !is_int($data['remaining_amount'] ?? null)
            || !is_string($data['status'] ?? null) || !is_string($data['expires_at'] ?? null)
            || (!$creating && ($data['slug'] !== $row->slug || $data['expires_at'] !== $row->expires_at))) {
            throw new RuntimeException('Payment link does not match the saved order.');
        }
        return $data;
    }
}
