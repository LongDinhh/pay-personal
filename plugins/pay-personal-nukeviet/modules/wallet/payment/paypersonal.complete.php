<?php
defined('NV_IS_MOD_WALLET') || exit;
require_once __DIR__ . '/paypersonal.gateway.php';
try {
    if (($module_data ?? '') !== 'wallet' || ($op ?? '') !== 'pay' || ($payment ?? '') !== 'paypersonal'
        || ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || !isset($order_info['id'])
        || (int) $order_id !== (int) $order_info['id']) {
        throw new RuntimeException();
    }
    $ppnv = new PayPersonalNukeViet($db, $db_config['prefix'], $order_info, (int) $user_info['userid']);
    // No amount, status, destination or shop order is supplied by the browser.
    $responseData = $ppnv->complete($nv_Request->get_title('ppnv', 'post', ''));
} catch (Throwable $e) {
    $error = 'Chưa xác nhận được thanh toán. Quay lại đơn, chọn Pay Personal để kiểm tra lại. Không chuyển thêm nếu đã thanh toán.';
}
