<?php

declare(strict_types=1);

// Contract test doubles only. Never boot this file from the shop or send an HTTP request.
namespace Illuminate\Http {
    class Request {}
}
namespace Illuminate\Support {
    class ServiceProvider
    {
        public function __construct(public object $app) {}
        public function commands(array $commands): void {}
        public function mergeConfigFrom(string $path, string $key): void {}
    }
}
namespace Botble\Base\Traits {
    trait LoadAndPublishDataTrait
    {
        protected function setNamespace(string $name): self { return $this; }
        protected function loadMigrations(): self { return $this; }
        protected function loadAndPublishViews(): self { return $this; }
    }
}
namespace Botble\Payment\Enums {
    class PaymentMethodEnum {}
    class PaymentStatusEnum { public const COMPLETED = 'completed'; }
}
namespace Botble\Payment\Supports {
    class PaymentFeeHelper
    {
        public static function calculateFee($id, $amount) { return $GLOBALS['fee']; }
    }
}
namespace Illuminate\Http\Client {
    class PendingRequest
    {
        private bool $redirect = true;
        private bool $auth = false;
        public function asJson(): self { return $this; }
        public function withToken($key): self { $this->auth = $key === $GLOBALS['config']['token']; return $this; }
        public function withoutRedirecting(): self { $this->redirect = false; return $this; }
        public function connectTimeout($s): self { return $this; }
        public function timeout($s): self { return $this; }

        public function post(string $url, array $payload): Receipt
        {
            $GLOBALS['posts']++;
            if (!$this->auth || $this->redirect || $url !== 'https://checkout.example.test/api/v1/payment-links'
                || $payload['amount'] !== 150000 || $payload['bank_code'] !== 'MB'
                || $payload['account_number'] !== '0012345678' || $payload['expires_in_minutes'] !== 30
                || !preg_match('/^TEST[1-9]\d{11}$/D', $payload['order_code'])) {
                throw new \LogicException('Invalid request.');
            }
            $GLOBALS['link']['order_code'] = $payload['order_code'];
            return new Receipt($GLOBALS['postStatus']);
        }

        public function get(string $url): Receipt
        {
            $GLOBALS['gets']++;
            if (!$this->auth || $this->redirect || $url !== 'https://checkout.example.test/api/v1/payment-links/abcdef123456') {
                throw new \LogicException('Wrong verification endpoint.');
            }
            return new Receipt($GLOBALS['getStatus']);
        }
    }
    class Receipt
    {
        public function __construct(public int $code) {}
        public function status(): int { return $this->code; }
        public function json(string $key): mixed { return $key === 'data' ? $GLOBALS['link'] : null; }
    }
}
namespace Illuminate\Support\Facades {
    class Http
    {
        public static function acceptJson(): \Illuminate\Http\Client\PendingRequest
        {
            return new \Illuminate\Http\Client\PendingRequest();
        }
    }
    class DB
    {
        public static function transaction(callable $f): mixed
        {
            $before = $GLOBALS['rows'];
            try { return $f(); } catch (\Throwable $ex) {
                $GLOBALS['rows'] = $before;
                throw $ex;
            }
        }
        public static function table(string $table): Query { return new Query($table); }
    }
    class Query
    {
        public function __construct(private string $table, private array $filter = []) {}
        public function where(string $name, mixed $value): self { $this->filter[$name] = $value; return $this; }
        public function lockForUpdate(): self { return $this; }
        public function find($id): ?object { return $this->where('id', $id)->first(); }
        public function exists(): bool { return $this->first() !== null; }
        private function matches(): bool
        {
            $data = $GLOBALS['rows'][$this->table] ?? null;
            if (!$data) { return false; }
            foreach ($this->filter as $key => $value) {
                if (($data[$key] ?? null) !== $value) { return false; }
            }
            return true;
        }
        public function first(): ?object
        {
            if (!$this->matches()) { return null; }
            $data = $GLOBALS['rows'][$this->table];
            if ($this->table === 'pp_botble_links') { return (object) $data; }
            return new class($data) {
                public function __construct(public array $data) {}
                public function getAttributes(): array { return $this->data; }
            };
        }
        public function insert(array $data): void
        {
            if (isset($GLOBALS['rows'][$this->table])) { throw new \LogicException('Duplicate binding.'); }
            $GLOBALS['rows'][$this->table] = $data;
        }
        public function update(array $data): int
        {
            if (!$this->matches()) { return 0; }
            $GLOBALS['rows'][$this->table] = $data + $GLOBALS['rows'][$this->table];
            return 1;
        }
    }
}
namespace Botble\Ecommerce\Models {
    class Order {
        public static function query() { return \Illuminate\Support\Facades\DB::table('orders'); }
    }
}
namespace Botble\Payment\Models {
    class Payment {
        public static function query() { return \Illuminate\Support\Facades\DB::table('payments'); }
    }
}
namespace {
    use Botble\PayPersonalBotble\Gateway;
    use Botble\PayPersonalBotble\PaymentLinks;
    use Botble\PayPersonalBotble\Providers\PayPersonalServiceProvider;
    use Illuminate\Http\Request;

    if (PHP_SAPI !== 'cli') { exit(1); }
    require __DIR__ . '/../src/PaymentLinks.php';
    require __DIR__ . '/../src/Gateway.php';
    require __DIR__ . '/../src/Providers/PayPersonalServiceProvider.php';
    foreach (['BASE_FILTER_ENUM_ARRAY', 'BASE_FILTER_ENUM_LABEL', 'PAYMENT_METHODS_SETTINGS_PAGE',
        'PAYMENT_FILTER_ADDITIONAL_PAYMENT_METHODS', 'PAYMENT_FILTER_AFTER_POST_CHECKOUT',
        'PAYMENT_FILTER_PAYMENT_DATA', 'PAYMENT_ACTION_PAYMENT_PROCESSED'] as $filter) {
        define($filter, $filter);
    }
    function get_application_currency() { return (object) ['title' => $GLOBALS['shopCurrency']]; }
    function get_payment_setting($key, $gateway) { return 1; }
    function is_plugin_active($name) { return true; }
    function add_filter($name, $fn, ...$args) { $GLOBALS['hooks'][$name] = $fn; }
    function apply_filters($key, $input, $request) { return $GLOBALS['input']; }
    function config($key) { return $GLOBALS['config']; }
    function now() { return time(); }
    function do_action($key, array $data): void
    {
        $GLOBALS['events'][] = $data;
        if ($key !== PAYMENT_ACTION_PAYMENT_PROCESSED || $data['order_id'] !== [42]
            || $data['payment_channel'] !== Gateway::METHOD || $data['amount'] !== 150000
            || $data['currency'] !== 'VND' || $data['charge_id'] !== 'ppb-' . $GLOBALS['link']['order_code']
            || $data['customer_id'] !== 9 || isset($data['checkout_hash'])) {
            throw new LogicException('Wrong action data.');
        }
        if (!$GLOBALS['writeReceipt']) { return; }
        $GLOBALS['rows']['payments'] = $GLOBALS['override'] + ['id' => 504, 'order_id' => 42] + $data;
        $GLOBALS['rows']['orders']['payment_id'] = 504;
    }
    $app = new class {
        public function runningInConsole() { return true; }
        public function booted($fn) { $fn(); }
        public function make(string $name) { return new $name(new PaymentLinks(config('pay-personal-botble'))); }
    };
    $provider = new PayPersonalServiceProvider($app);
    $provider->boot();
    function iso(int $delta): string { return gmdate('Y-m-d\TH:i:s.000\Z', time() + $delta); }
    function setupFixture(): void
    {
        global $config, $input, $link, $rows, $shopCurrency, $fee, $events, $posts, $gets, $postStatus, $getStatus, $writeReceipt;
        $events = [];
        $GLOBALS['override'] = [];
        $posts = $gets = $fee = 0;
        $postStatus = 201;
        $getStatus = 200;
        $writeReceipt = true;
        $shopCurrency = 'VND';
        $config = ['origin' => 'https://checkout.example.test', 'enabled' => true,
            'prefix' => 'TEST', 'token' => 'ppk_' . str_repeat('0', 36), 'bank' => 'MB', 'account' => '0012345678'];
        $input = ['order_id' => [42], 'amount' => 150000.0, 'currency' => 'VND', 'customer_id' => 9,
            'customer_type' => \Botble\Ecommerce\Models\Customer::class, 'checkout_token' => 'sample-checkout'];
        $rows = ['orders' => ['id' => 42, 'status' => 'pending', 'payment_id' => null, 'token' => 'sample-checkout',
            'amount' => '150000.00', 'user_id' => 9]];
        $link = ['slug' => 'abcdef123456', 'expected_amount' => 150000, 'status' => 'pending',
            'discount' => 0, 'paid_amount' => 0, 'remaining_amount' => 150000,
            'bank_code' => 'MB', 'account_number' => '0012345678', 'checkout_url' => 'https://checkout.example.test/pay/abcdef123456',
            'created_at' => iso(-60), 'expires_at' => iso(1740), 'paid_at' => null, 'matched_tx_id' => null];
    }
    function pay(): void
    {
        $GLOBALS['link'] = ['status' => 'paid', 'paid_amount' => 150000, 'remaining_amount' => 0,
            'paid_at' => iso(-12), 'matched_tx_id' => 32] + $GLOBALS['link'];
    }
    function checkout(): bool
    {
        $result = $GLOBALS['hooks'][PAYMENT_FILTER_AFTER_POST_CHECKOUT](['type' => Gateway::METHOD], new Request());
        return empty($result['error']) && ($result['checkoutUrl'] ?? '') === 'https://checkout.example.test/pay/abcdef123456';
    }
    function reconcile(): string
    {
        try { return $GLOBALS['app']->make(Gateway::class)->reconcile(42); }
        catch (RuntimeException) { return 'blocked'; }
    }
    $passed = 0;
    function check(bool $ok, string $label): void
    {
        if (!$ok) { throw new LogicException("FAILED: $label"); }
        ++$GLOBALS['passed'];
    }
    setupFixture();
    check(checkout() && checkout() && $posts === 1 && $gets === 1, 'one reservation, repeat checkout');
    check(reconcile() === 'waiting' && !$events, 'unpaid');
    pay();
    check(reconcile() === 'done' && $rows['orders']['payment_id'] === 504, 'paid verified');
    check(reconcile() === 'skipped' && count($events) === 1, 'do not repeat');
    foreach (['status' => 'canceled', 'payment_id' => 17, 'user_id' => 10, 'amount' => 170000,
        'token' => 'another-order', 'currency' => 'USD', 'payment_method' => 'other'] as $name => $value) {
        setupFixture(); checkout(); pay();
        $rows['orders'][$name] = $value;
        check(reconcile() === 'blocked' && !$events, "fresh order: $name");
    }
    foreach (['slug' => '111111111111', 'order_code' => 'OTHER42', 'bank_code' => 'VCB', 'account_number' => '12345678',
        'expected_amount' => 140000, 'discount' => 10, 'currency' => 'USD',
        'checkout_url' => 'https://other.example.test/pay/abcdef123456', 'expires_at' => iso(7300)] as $name => $value) {
        setupFixture(); checkout(); pay();
        $link[$name] = $value;
        check(reconcile() === 'blocked' && !$events, "payment binding: $name");
    }
    foreach (['status' => 'underpaid', 'paid_amount' => 149000, 'remaining_amount' => 1000,
        'matched_tx_id' => null, 'paid_at' => iso(1900)] as $name => $value) {
        setupFixture(); checkout(); pay();
        $link[$name] = $value;
        check(reconcile() === 'review' && !$events, "manual review: $name");
    }
    foreach (['amount' => 150000.5, 'order_id' => [42, 43], 'currency' => 'USD', 'checkout_token' => 'wrong'] as $key => $v) {
        setupFixture(); $input[$key] = $v;
        check(!checkout() && !$posts, "refuse checkout: $key");
    }
    setupFixture(); $fee = 500;
    check(!checkout() && !$posts, 'nonzero fee');
    setupFixture(); $config['enabled'] = false;
    check(!checkout() && !$posts, 'disabled');
    setupFixture(); $postStatus = 409;
    check(!checkout() && !checkout() && $posts === 1 && !$events, 'creation conflict not adopted');
    setupFixture(); $link['checkout_url'] = 'https://other.example.test/pay/abcdef123456';
    check(!checkout() && !$events, 'different checkout origin');
    setupFixture(); checkout(); pay(); $writeReceipt = false;
    check(reconcile() === 'blocked' && reconcile() === 'skipped' && count($events) === 1, 'uncertain hook not repeated');
    setupFixture(); checkout(); pay(); $getStatus = 503;
    check(reconcile() === 'blocked' && !$events, 'transient outage');
    $getStatus = 200;
    check(reconcile() === 'done', 'retry failed read');
    foreach (['order_id' => 109, 'customer_id' => 234, 'customer_type' => 'Guest',
        'payment_fee' => 700, 'payment_fee_missing' => null] as $field => $unexpected) {
        setupFixture(); checkout(); pay();
        $override[$field === 'payment_fee_missing' ? 'payment_fee' : $field] = $unexpected;
        check(reconcile() === 'blocked' && !isset($rows['payments']) && reconcile() === 'skipped'
            && count($events) === 1, "receipt conflict: $field");
    }
    foreach (['matched_tx_id' => 11, 'paid_at' => iso(-1)] as $field => $value) {
        setupFixture(); $link[$field] = $value;
        check(!checkout() && !$events, "inconsistent pending on create: $field");
        setupFixture(); checkout(); $link[$field] = $value;
        check(!checkout() && reconcile() === 'review' && !$events, "inconsistent pending on reload: $field");
    }
    foreach (['customer_type' => 'OtherModel', 'customer_id' => null, 'payment_fee' => 290] as $key => $value) {
        setupFixture(); $input[$key] = $value;
        if ($key === 'customer_id') { $rows['orders']['user_id'] = null; }
        check(!checkout() && !$posts, "unsupported identity or fee: $key");
    }
    echo "$passed contract checks passed (test doubles only)\n";
}
