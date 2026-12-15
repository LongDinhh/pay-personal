<?php
defined( 'ABSPATH' ) || exit;

final class PPLP_Gateway extends LP_Gateway_Abstract {
    public $id = PPLP_Payment::METHOD;

    public function __construct() {
        parent::__construct();
        $this->method_title       = 'Pay Personal';
        $this->method_description = 'VietQR qua Pay Personal. Cần cấu hình máy chủ và WP-Cron.';
        $this->title              = 'Chuyển khoản VietQR';
        $this->order_button_text  = 'Tạo đơn và mở VietQR';
        $this->description        = 'Quét mã trên Pay Personal trong 30 phút. Giữ nguyên số tiền và nội dung.';
    }

    public function get_settings(): array {
        $config = PPLP_Payment::configured()
            ? 'Đã có cấu hình máy chủ. Chưa kiểm tra kết nối hoặc quyền của khóa.'
            : 'Chưa đủ cấu hình hợp lệ. Kiểm tra PPLP_ORIGIN, PPLP_API_KEY, PPLP_BANK và PPLP_ACCOUNT trong wp-config.php.';
        $currency = 'VND' === learn_press_get_currency()
            ? 'Đang dùng VND.'
            : 'Cổng sẽ ẩn: cần chọn VND ở cài đặt tiền tệ LearnPress.';
        $cron = defined( 'DISABLE_WP_CRON' ) && DISABLE_WP_CRON
            ? 'WP-Cron không chạy theo lượt truy cập. Cần lịch máy chủ gọi WP-Cron mỗi phút.'
            : 'Đặt lịch chạy WP-Cron mỗi phút để học viên không phải chờ lâu.';
        return [
            [
                'type'  => 'title',
                'title' => 'Cài VietQR cho khóa học trả một lần',
                'desc'  => '<ol><li>' . $config . ' Khóa riêng cần links:read, links:write và tiền tố PAYLP1.</li>'
                         . '<li>' . $currency . ' ' . $cron . '</li>'
                         . '<li>Bật cổng, lưu và thử một đơn trên môi trường thử. Xác minh cả trạng thái đơn và quyền học.</li></ol>',
            ],
            [
                'title'   => 'Bật Pay Personal',
                'id'      => '[enable]',
                'type'    => 'checkbox',
                'default' => 'no',
                'desc'    => 'Cho học viên chọn chuyển khoản VietQR. Không thay đổi cổng mặc định.',
            ],
            [ 'type' => 'sectionend' ],
        ];
    }

    public function is_enabled() {
        return parent::is_enabled() && PPLP_Payment::configured() && 'VND' === learn_press_get_currency();
    }

    public function get_payment_form() {
        $cart = LearnPress::instance()->cart;
        $total = $cart ? wp_strip_all_tags( $cart->get_total() ) : '';
        $after = is_user_logged_in()
            ? 'Sau khi chuyển, vào Hồ sơ → Đơn hàng (My Orders) để xem quyền học. Có thể mất vài phút.'
            : 'Sau khi chuyển, giữ biên lai và quay lại trang khóa học. Xác nhận có thể mất vài phút.';
        return '<div class="pplp-guide" lang="vi">'
            . ( '' !== $total ? '<div class="pplp-total">Học phí <strong>' . esc_html( $total ) . '</strong></div>' : '' )
            . '<ol><li>' . esc_html( $this->description ) . '</li><li>' . esc_html( $after ) . '</li></ol>'
            . '<span class="pplp-feedback" role="status"></span></div>';
    }

    public function process_payment( $order_id ) {
        if ( ! $this->is_enabled() ) {
            throw new RuntimeException( 'Pay Personal chưa được cấu hình cho đơn VND.' );
        }
        $redirect = PPLP_Payment::checkout( (int) $order_id );
        return [ 'result' => 'success', 'redirect' => $redirect ];
    }
}
