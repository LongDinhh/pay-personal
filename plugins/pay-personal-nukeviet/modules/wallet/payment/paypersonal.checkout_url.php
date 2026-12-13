<?php
defined('NV_IS_MOD_WALLET') || exit;
require_once __DIR__ . '/paypersonal.gateway.php';
try {
    if (($module_data ?? '') !== 'wallet' || ($op ?? '') !== 'pay' || ($payment ?? '') !== 'paypersonal'
        || ($post['money_unit'] ?? null) !== 'VND' || !isset($order_info['id'], $transaction['id'], $post['ReturnURL'])
        || (int) $order_id !== (int) $order_info['id']) {
        throw new RuntimeException();
    }
    $ppnv = new PayPersonalNukeViet($db, $db_config['prefix'], $order_info, (int) $user_info['userid']);
    $html = $ppnv->checkout((int) $transaction['id'], $post['ReturnURL']);
    header('Content-Type: text/html; charset=UTF-8');
    header('Referrer-Policy: no-referrer');
    header('Cache-Control: private, no-store');
    header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    exit($html);
} catch (Throwable $e) {
    $url = '';
    $error = 'Pay Personal chỉ nhận thanh toán đơn Shops bằng VND. Kiểm tra cấu hình và trạng thái đơn.';
}
