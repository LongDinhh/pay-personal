<?php

declare(strict_types=1);

// Isolated form doubles and template contracts. No Botble, real account or HTTP request.
namespace Botble\Payment\Forms {
    class PaymentMethodForm
    {
        public string $method = '';
        public string $instructions = '';
        public function setup(): void {}
        public function paymentId(string $value): self { $this->method = $value; return $this; }
        public function paymentName(string $value): self { return $this; }
        public function paymentDescription(string $value): self { return $this; }
        public function paymentInstructions(string $value): self { $this->instructions = $value; return $this; }
    }
}
namespace Botble\Payment\Enums {
    class PaymentStatusEnum { public const COMPLETED = 'completed'; }
}
namespace Botble\Payment\Supports {
    class PaymentFeeHelper { public static function calculateFee(): int { return 0; } }
}
namespace Illuminate\Support\Facades {
    class Schema
    {
        public static function hasTable(string $name): bool
        {
            if ($GLOBALS['table'] === null) {
                throw new \RuntimeException('PRIVATE_DATABASE_DETAIL');
            }
            return $name === 'pp_botble_links' && $GLOBALS['table'];
        }
    }
}
namespace {
    use Botble\PayPersonalBotble\Gateway;
    use Botble\PayPersonalBotble\SettingsForm;
    use Botble\PayPersonalBotble\SetupChecklist;

    if (PHP_SAPI !== 'cli') { exit(1); }
    require __DIR__ . '/../src/PaymentLinks.php';
    require __DIR__ . '/../src/Gateway.php';
    require __DIR__ . '/../src/SetupChecklist.php';
    require __DIR__ . '/../src/SettingsForm.php';

    function config(string $key): array|string
    {
        return match ($key) {
            'pay-personal-botble' => $GLOBALS['config'],
            'pay-personal-botble.origin' => $GLOBALS['config']['origin'],
        };
    }
    function get_application_currency(): object { return (object) ['title' => $GLOBALS['currency']]; }
    function get_payment_setting(string $key, string $method): mixed
    {
        return $method === Gateway::METHOD && $key === 'status' ? $GLOBALS['status'] : false;
    }
    function view(string $name, array $data): object
    {
        $GLOBALS['view'] = [$name, $data];
        return new class { public function render(): string { return 'Checklist'; } };
    }
    function verify(bool $value, string $message): void
    {
        if (!$value) { throw new LogicException($message); }
        ++$GLOBALS['passed'];
    }

    $passed = 0;
    $config = ['origin' => 'https://checkout.example.test', 'enabled' => true, 'prefix' => 'TEST',
        'bank' => 'MB', 'account' => '0012345678', 'token' => 'ppk_' . str_repeat('9', 36)];
    $currency = 'VND';
    $table = true;
    $status = '1';
    verify(!SetupChecklist::inspect()['hooks']['ok'], 'missing payment action');
    define('PAYMENT_ACTION_PAYMENT_PROCESSED', 'payment_processed');
    $checks = SetupChecklist::inspect();
    verify(count($checks) === 5 && !in_array(false, array_column($checks, 'ok'), true), 'all local checks');
    $form = new SettingsForm();
    $form->setup();
    verify($form->method === Gateway::METHOD && $form->instructions === 'Checklist', 'registered instructions');
    verify($view === ['plugins/pay-personal-botble::instructions', ['checks' => $checks]], 'admin data only');
    foreach (['token', 'account', 'origin'] as $key) {
        verify(!str_contains(serialize($view), $config[$key]), "do not display $key");
    }
    $table = null;
    $currency = 'USD';
    $status = 'false';
    $config['enabled'] = false;
    $disabled = SetupChecklist::inspect();
    foreach (['table', 'currency', 'method', 'server'] as $item) {
        verify($disabled[$item]['ok'] === false && $disabled[$item]['hint'] !== '', "action for $item");
    }
    verify(!str_contains(serialize($disabled), 'PRIVATE_DATABASE_DETAIL'), 'database exception not shown');
    $table = false;
    verify(!SetupChecklist::inspect()['table']['ok'], 'missing migration');
    $config['enabled'] = true;
    $config['token'] = '';
    verify(!SetupChecklist::inspect()['server']['ok'], 'missing API key');

    $method = file_get_contents(__DIR__ . '/../resources/views/method.blade.php');
    $admin = file_get_contents(__DIR__ . '/../resources/views/instructions.blade.php');
    foreach (['magic-radio js_payment_method', 'name="payment_method"', 'id="payment_pay_personal_botble"',
        'value="pay_personal_botble"', 'for="payment_pay_personal_botble"', '@checked(',
        'payment_pay_personal_botble_wrap payment_collapse_wrap', 'aria-describedby="ppb-notice"',
        'id="ppb-notice"', 'Không chuyển tiền thật', '30 phút', 'không chuyển lại'] as $marker) {
        verify(str_contains($method, $marker), "checkout: $marker");
    }
    foreach (['pay-personal:reconcile', '10', 'mỗi phút', 'review', 'không phải'] as $marker) {
        verify(str_contains($admin, $marker), "admin: $marker");
    }
    foreach ([$method, $admin] as $template) {
        verify(!preg_match('/<script|\{!!|\$token\b|\$account\b|\bppk_|\bonclick\s*=/i', $template), 'safe markup');
        verify(str_contains($template, '<summary') && str_contains($template, 'overflow-wrap:anywhere'), 'mobile help');
    }
    echo "$passed UI checks passed (form doubles + static Blade contracts)\n";
}
