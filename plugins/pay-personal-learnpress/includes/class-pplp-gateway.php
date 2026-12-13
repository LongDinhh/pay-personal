<?php
defined( 'ABSPATH' ) || exit;

final class PPLP_Gateway extends LP_Gateway_Abstract {
    public $id = PPLP_Payment::METHOD;

    public function __construct() {
        parent::__construct();
        $this->method_title       = 'Pay Personal';
        $this->method_description = 'VietQR qua Pay Personal. Cần cấu hình máy chủ và WP-Cron.';
        $this->title              = 'Chuyển khoản VietQR (Pay Personal)';
        $this->description        = 'Bạn sẽ mở trang thanh toán Pay Personal. Chuyển đúng số tiền và giữ nguyên mã đơn. Sau đó quay lại trang khóa học; xác nhận có thể mất vài phút.';
    }

    public function get_settings(): array {
        return [
            [ 'type' => 'title' ],
            [
                'title'   => 'Bật Pay Personal',
                'id'      => '[enable]',
                'type'    => 'checkbox',
                'default' => 'no',
                'desc'    => PPLP_Payment::configured()
                    ? 'Chỉ dùng cho khóa học thanh toán một lần bằng VND. Cần chạy WP-Cron đều đặn.'
                    : 'Chưa đủ cấu hình. Xem README để đặt PPLP_ORIGIN, PPLP_API_KEY, PPLP_BANK và PPLP_ACCOUNT trên máy chủ.',
            ],
            [ 'type' => 'sectionend' ],
        ];
    }

    public function is_enabled() {
        return parent::is_enabled() && PPLP_Payment::configured() && 'VND' === learn_press_get_currency();
    }

    public function get_payment_form() {
        return esc_html( $this->description );
    }

    public function process_payment( $order_id ) {
        if ( ! $this->is_enabled() ) {
            throw new RuntimeException( 'Pay Personal chưa được cấu hình cho đơn VND.' );
        }
        $redirect = PPLP_Payment::checkout( (int) $order_id );
        return [ 'result' => 'success', 'redirect' => $redirect ];
    }
}
