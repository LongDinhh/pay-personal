<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use Botble\Payment\Forms\PaymentMethodForm;

final class SettingsForm extends PaymentMethodForm
{
    public function setup(): void
    {
        parent::setup();
        $this->paymentId(Gateway::METHOD)
            ->paymentName('Pay Personal')
            ->paymentDescription('Chuyển khoản VietQR bằng VND trên trang Pay Personal.')
            ->paymentInstructions('Chỉ dùng trên shop thử. Cấu hình máy chủ theo README và chạy pay-personal:reconcile. Không nhập khóa API vào giao diện.');
    }
}
