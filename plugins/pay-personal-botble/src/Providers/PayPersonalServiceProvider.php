<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble\Providers;

use Botble\Base\Traits\LoadAndPublishDataTrait;
use Botble\PayPersonalBotble\Gateway;
use Botble\PayPersonalBotble\PaymentLinks;
use Botble\PayPersonalBotble\Reconcile;
use Botble\Payment\Enums\PaymentMethodEnum;
use Botble\Payment\Enums\PaymentStatusEnum;
use Botble\Payment\Facades\PaymentMethods;
use Botble\Payment\Supports\PaymentFeeHelper;
use Illuminate\Http\Request;
use Illuminate\Support\ServiceProvider;
use Throwable;

final class PayPersonalServiceProvider extends ServiceProvider
{
    use LoadAndPublishDataTrait;

    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../../config/pay-personal-botble.php', 'pay-personal-botble');
        $this->app->bind(PaymentLinks::class, fn () => new PaymentLinks(config('pay-personal-botble')));
    }

    public function boot(): void
    {
        if (!is_plugin_active('payment') || !is_plugin_active('ecommerce')) {
            return;
        }
        $this->setNamespace('plugins/pay-personal-botble')->loadMigrations()->loadAndPublishViews();
        if ($this->app->runningInConsole()) {
            $this->commands([Reconcile::class]);
        }
        add_filter(BASE_FILTER_ENUM_ARRAY, static function (array $values, string $class): array {
            if ($class === PaymentMethodEnum::class) {
                $values['PAY_PERSONAL_BOTBLE'] = Gateway::METHOD;
            }
            return $values;
        }, 73, 2);
        add_filter(BASE_FILTER_ENUM_LABEL, static function ($value, $class) {
            return $class === PaymentMethodEnum::class && $value === Gateway::METHOD ? 'Pay Personal' : $value;
        }, 73, 2);
        add_filter(PAYMENT_METHODS_SETTINGS_PAGE, static function (?string $html): string {
            return $html . \Botble\PayPersonalBotble\SettingsForm::create()->renderForm();
        }, 73);
        add_filter(PAYMENT_FILTER_ADDITIONAL_PAYMENT_METHODS, function (?string $html, array $data): string {
            if (self::available()) {
                PaymentMethods::method(Gateway::METHOD, [
                    'html' => view('plugins/pay-personal-botble::method', $data)->render(),
                ]);
            }
            return $html ?? '';
        }, 73, 2);
        $this->app->booted(function (): void {
            add_filter(PAYMENT_FILTER_AFTER_POST_CHECKOUT, [$this, 'checkout'], 73, 2);
        });
    }

    public static function available(): bool
    {
        try {
            if (!defined(PaymentStatusEnum::class . '::COMPLETED')
                || !defined('PAYMENT_ACTION_PAYMENT_PROCESSED')
                || !in_array(get_payment_setting('status', Gateway::METHOD), [1, '1', true], true)
                || get_application_currency()->title !== 'VND') {
                return false;
            }
            new PaymentLinks(config('pay-personal-botble'));
            return true;
        } catch (Throwable) {
            return false;
        }
    }

    public function checkout(array $data, Request $request): array
    {
        if (($data['type'] ?? null) !== Gateway::METHOD || !empty($data['error'])) {
            return $data;
        }
        unset($data['checkoutUrl'], $data['charge_id']);
        try {
            if (self::available()) {
                $input = apply_filters(PAYMENT_FILTER_PAYMENT_DATA, [], $request);
                if ((array_key_exists('payment_fee', $input) && !Gateway::noFee($input['payment_fee']))
                    || (array_key_exists('payment_fee', $data) && !Gateway::noFee($data['payment_fee']))) {
                    throw new \RuntimeException('Nonzero fees are not supported.');
                }
                $input['payment_fee'] = PaymentFeeHelper::calculateFee(Gateway::METHOD, $input['amount'] ?? 0);
                if (!Gateway::noFee($input['payment_fee'])) {
                    throw new \RuntimeException('Unexpected fee.');
                }
                $data['checkoutUrl'] = $this->app->make(Gateway::class)->checkout($input);
                return $data;
            }
        } catch (Throwable) {
            // Do not expose API keys, HTTP responses or merchant data in checkout errors.
        }
        $data['error'] = true;
        $data['message'] = 'Chưa mở được trang VietQR. Vui lòng liên hệ cửa hàng trước khi chuyển khoản.';
        return $data;
    }
}
