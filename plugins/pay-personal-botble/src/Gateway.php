<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use Botble\Ecommerce\Models\Order;
use Botble\Payment\Enums\PaymentStatusEnum;
use Botble\Payment\Models\Payment;
use Illuminate\Support\Facades\DB;
use RuntimeException;

final class Gateway
{
    public const METHOD = 'pay_personal_botble';
    public const TABLE = 'pp_botble_links';

    public function __construct(private readonly PaymentLinks $links) {}

    public static function amount(mixed $value): int
    {
        if (is_float($value) && is_finite($value) && floor($value) === $value) {
            $value = sprintf('%.0f', $value);
        }
        if ((!is_int($value) && !is_string($value))
            || !preg_match('/^[1-9]\d{0,10}(?:\.0+)?$/D', (string) $value)
            || (int) $value > 10000000000) {
            throw new RuntimeException('Require a positive integral VND total.');
        }
        return (int) $value;
    }

    private static function id(mixed $value): int
    {
        if (!is_int($value) && !is_string($value) || (string)(int) $value !== (string) $value || (int) $value <= 0) {
            throw new RuntimeException('Require one numeric order ID.');
        }
        return (int) $value;
    }

    public static function noFee(mixed $fee): bool
    {
        return $fee === 0 || $fee === 0.0 || (is_string($fee) && preg_match('/^0(?:\.0+)?$/D', $fee) === 1);
    }

    private static function metadata(array $data): array
    {
        $ids = $data['order_id'] ?? null;
        if (!is_array($ids)) {
            $ids = [$ids];
        }
        if (!array_is_list($ids) || count($ids) !== 1 || ($data['currency'] ?? null) !== 'VND'
            || !self::noFee($data['payment_fee'] ?? 0)
            || !is_string($data['checkout_token'] ?? null) || trim($data['checkout_token']) === '') {
            throw new RuntimeException('Single VND checkout without fees required.');
        }
        // Shofy documents the customer FQCN, but not a universal guest encoding.
        // Restrict the staging plugin to signed-in customers; never infer a guest identity.
        $customer = self::id($data['customer_id'] ?? null);
        $type = $data['customer_type'] ?? null;
        if ($type !== \Botble\Ecommerce\Models\Customer::class) {
            throw new RuntimeException('Unsupported customer.');
        }
        return [
            'order_id' => [self::id($ids[0])],
            'amount' => self::amount($data['amount'] ?? null),
            'currency' => 'VND',
            'customer_id' => $customer,
            'customer_type' => $type,
            'payment_fee' => 0,
            'checkout_hash' => hash('sha256', $data['checkout_token']),
        ];
    }

    /** Require the same fresh, unpaid order at reservation and at final settlement. */
    private static function lockOrder(array $meta): void
    {
        $order = Order::query()->lockForUpdate()->find($meta['order_id'][0]);
        $raw = $order?->getAttributes() ?? [];
        if (get_application_currency()->title !== 'VND'
            || self::id($raw['id'] ?? null) !== $meta['order_id'][0]
            || self::amount($raw['amount'] ?? null) !== $meta['amount']
            || ($raw['status'] ?? null) !== 'pending'
            || !array_key_exists('payment_id', $raw) || !in_array($raw['payment_id'], [0, '0', null], true)
            || !array_key_exists('user_id', $raw)
            || !in_array($raw['user_id'], [$meta['customer_id'], (string) $meta['customer_id']], true)
            || !is_string($raw['token'] ?? null) || hash('sha256', $raw['token']) !== $meta['checkout_hash']
            || !empty($raw['deleted_at']) || !empty($raw['canceled_at'])
            || (isset($raw['currency']) && $raw['currency'] !== 'VND')
            || (isset($raw['payment_method']) && $raw['payment_method'] !== self::METHOD)) {
            throw new RuntimeException('Order changed, already paid, or incompatible.');
        }
    }

    public function checkout(array $data): string
    {
        $meta = self::metadata($data);
        $id = $meta['order_id'][0];
        $binding = $this->links->binding();
        $encoded = json_encode($meta, JSON_THROW_ON_ERROR);
        // Persist the reservation before the remote POST. Never recreate on an uncertain reply.
        [$row, $new] = DB::transaction(function () use ($meta, $id, $binding, $encoded): array {
            self::lockOrder($meta);
            $existing = DB::table(self::TABLE)->where('order_id', $id)->lockForUpdate()->first();
            if ($existing) {
                if ($existing->state !== 'waiting' || $existing->metadata !== $encoded
                    || $existing->binding !== $binding || (int) $existing->amount !== $meta['amount']) {
                    throw new RuntimeException('Order has an unresolved or completed payment.');
                }
                return [$existing, false];
            }
            $entry = [
                'order_id' => $id, 'order_code' => $this->links->newCode(), 'amount' => $meta['amount'],
                'binding' => $binding, 'metadata' => $encoded, 'state' => 'creating',
                'created_at' => now(), 'updated_at' => now(),
            ];
            DB::table(self::TABLE)->insert($entry);
            return [(object) $entry, true];
        });
        $link = $new ? $this->links->create($row) : $this->links->read($row);
        if (!PaymentLinks::pending($link)) {
            throw new RuntimeException('Payment is no longer open.');
        }
        DB::transaction(function () use ($meta, $row, $new, $link): void {
            self::lockOrder($meta);
            $query = DB::table(self::TABLE)->where('order_id', $row->order_id)
                ->where('order_code', $row->order_code)->where('state', $row->state);
            if ($new) {
                if ($query->update(['slug' => $link['slug'], 'expires_at' => $link['expires_at'],
                    'state' => 'waiting', 'updated_at' => now()]) !== 1) {
                    throw new RuntimeException('Payment reservation changed.');
                }
            } elseif (!$query->lockForUpdate()->first()) {
                throw new RuntimeException('Checkout closed.');
            }
        });
        return $link['checkout_url'];
    }

    /** Local scheduler only. No public return URL, webhook or browser redirect can mark an order paid. */
    public function reconcile(int $id): string
    {
        $row = DB::table(self::TABLE)->where('order_id', $id)->where('state', 'waiting')->first();
        if (!$row) {
            return 'skipped';
        }
        DB::table(self::TABLE)->where('order_id', $id)->update(['checked_at' => time()]);
        $link = $this->links->read($row);
        if (PaymentLinks::pending($link)) {
            return 'waiting';
        }
        $exact = PaymentLinks::exact($link);
        $meta = json_decode($row->metadata, true, 16, JSON_THROW_ON_ERROR);
        if ($meta['order_id'] !== [$id] || $meta['currency'] !== 'VND'
            || $meta['customer_type'] !== \Botble\Ecommerce\Models\Customer::class
            || self::id($meta['customer_id']) !== $meta['customer_id']
            || $meta['amount'] !== self::amount($row->amount) || $meta['payment_fee'] !== 0) {
            throw new RuntimeException('Invalid order binding.');
        }

        // The durable claim prevents a second hook if the process stops during external side effects.
        $claimed = DB::table(self::TABLE)->where('order_id', $id)->where('state', 'waiting')
            ->where('order_code', $row->order_code)->where('slug', $row->slug)
            ->where('binding', $row->binding)->where('metadata', $row->metadata)->where('amount', $row->amount)
            ->update(['state' => $exact ? 'processing' : 'review', 'updated_at' => now()]);
        if ($claimed !== 1) {
            return 'skipped';
        }
        if (!$exact) {
            return 'review';
        }
        DB::transaction(function () use ($meta, $id, $row): void {
            self::lockOrder($meta);
            $charge = 'ppb-' . $row->order_code;
            if (Payment::query()->where('charge_id', $charge)->exists()) {
                throw new RuntimeException('Payment already recorded.');
            }
            unset($meta['checkout_hash']);
            do_action(PAYMENT_ACTION_PAYMENT_PROCESSED, $meta + [
                'charge_id' => $charge,
                'payment_channel' => self::METHOD,
                'status' => PaymentStatusEnum::COMPLETED,
            ]);
            $payment = Payment::query()->where('charge_id', $charge)->first()?->getAttributes() ?? [];
            $savedOrder = Order::query()->find($id)?->getAttributes() ?? [];
            if (($payment['status'] ?? null) !== PaymentStatusEnum::COMPLETED
                || self::id($payment['id'] ?? null) !== self::id($savedOrder['payment_id'] ?? null)
                || self::id($payment['order_id'] ?? null) !== $id
                || self::id($payment['customer_id'] ?? null) !== $meta['customer_id']
                || ($payment['customer_type'] ?? null) !== $meta['customer_type']
                || !self::noFee($payment['payment_fee'] ?? null)
                || ($payment['currency'] ?? null) !== 'VND'
                || ($payment['payment_channel'] ?? null) !== self::METHOD
                || self::amount($payment['amount'] ?? null) !== $meta['amount']) {
                throw new RuntimeException('Shop did not confirm the payment.');
            }
            if (DB::table(self::TABLE)->where('order_id', $id)->where('state', 'processing')
                ->update(['state' => 'done', 'updated_at' => now()]) !== 1) {
                throw new RuntimeException('Cannot close the payment binding.');
            }
        });
        return 'done';
    }
}
