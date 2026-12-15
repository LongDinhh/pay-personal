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
            ->paymentDescription('Cửa hàng thử · VietQR bằng VND. Cần đặt lịch đối soát trên máy chủ.')
            ->paymentInstructions(view('plugins/pay-personal-botble::instructions', [
                'checks' => SetupChecklist::inspect(),
            ])->render());
    }
}
