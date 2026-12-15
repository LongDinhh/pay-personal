<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use Botble\Payment\Enums\PaymentStatusEnum;
use Botble\Payment\Supports\PaymentFeeHelper;
use Illuminate\Support\Facades\Schema;
use Throwable;

/** Read-only admin diagnostics, never used to authorize a payment. */
final class SetupChecklist
{
    /** @return array<string, array{title: string, ok: bool, hint: string}> */
    public static function inspect(): array
    {
        return [
            'hooks' => self::item(
                'Tích hợp thanh toán',
                static fn () => defined(PaymentStatusEnum::class . '::COMPLETED')
                    && defined('PAYMENT_ACTION_PAYMENT_PROCESSED')
                    && is_callable([PaymentFeeHelper::class, 'calculateFee']),
                'Kiểm tra phiên bản Payment và Ecommerce theo README trước khi bật.',
            ),
            'table' => self::item(
                'Bảng liên kết đơn',
                static fn () => Schema::hasTable(Gateway::TABLE),
                'Kiểm tra kết nối cơ sở dữ liệu và migration pp_botble_links trong README.',
            ),
            'currency' => self::item(
                'Tiền tệ VND',
                static fn () => get_application_currency()->title === 'VND',
                'Chỉ thử trên cửa hàng dùng VND, không quy đổi tiền tệ.',
            ),
            'server' => self::item(
                'Cấu hình máy chủ',
                static function (): bool {
                    // Reuse the gateway's format checks without making a request or exposing values.
                    new PaymentLinks(config('pay-personal-botble'));
                    return true;
                },
                'Kiểm tra PP_BOTBLE_ENABLED và 5 biến còn lại trên máy chủ. Nạp lại cấu hình web và CLI.',
            ),
            'method' => self::item(
                'Bật tại cửa hàng',
                static fn () => in_array(get_payment_setting('status', Gateway::METHOD), [1, '1', true], true),
                'Khi các bước trên đã đạt, bật Pay Personal, lưu rồi tải lại trang này.',
            ),
        ];
    }

    /** @return array{title: string, ok: bool, hint: string} */
    private static function item(string $title, callable $test, string $hint): array
    {
        try {
            $ok = $test() === true;
        } catch (Throwable) {
            $ok = false;
        }
        return compact('title', 'ok', 'hint');
    }
}
