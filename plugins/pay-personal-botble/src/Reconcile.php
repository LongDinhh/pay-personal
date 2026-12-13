<?php

declare(strict_types=1);

namespace Botble\PayPersonalBotble;

use Botble\PayPersonalBotble\Providers\PayPersonalServiceProvider;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Throwable;

final class Reconcile extends Command
{
    protected $signature = 'pay-personal:reconcile {order? : ID đơn Botble; bỏ trống để kiểm tra tối đa 10 đơn}';
    protected $description = 'Đối chiếu đơn Pay Personal trên shop thử qua API phía máy chủ';

    public function handle(): int
    {
        if (!PayPersonalServiceProvider::available()) {
            $this->error('Kết nối chưa bật hoặc phiên bản không tương thích.');
            return self::FAILURE;
        }
        $gateway = app(Gateway::class);
        $orders = DB::table(Gateway::TABLE)->where('state', 'waiting');
        $id = $this->argument('order');
        if ($id !== null) {
            if ((string) (int) $id !== $id || (int) $id < 1) {
                $this->error('ID đơn không hợp lệ.');
                return self::FAILURE;
            }
            $orders->where('order_id', (int) $id);
        }
        $failed = false;
        foreach ($orders->orderBy('checked_at')->orderBy('order_id')->limit(10)->pluck('order_id') as $order) {
            try {
                $result = $gateway->reconcile((int) $order);
                $this->line("#$order: $result");
                $failed = $failed || $result === 'review';
            } catch (Throwable) {
                $this->error("#$order: Chưa thể xác nhận. Kiểm tra trạng thái đối soát trước khi xử lý tiếp.");
                $failed = true;
            }
        }
        return $failed ? self::FAILURE : self::SUCCESS;
    }
}
