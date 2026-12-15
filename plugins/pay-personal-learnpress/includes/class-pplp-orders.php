<?php
defined( 'ABSPATH' ) || exit;

/** Local owner-only receipt. No return URL, order key, or payment data accepted from Pay or the browser. */
final class PPLP_Orders {
    public static function profile(): void {
        self::render( LP_Profile::instance()->get_view_order() );
    }

    public static function receipt( $id ): void {
        self::render( learn_press_get_order( (int) $id ) );
    }

    private static function inspect( int $id ): array {
        $gateway = LP_Gateways::instance()->get_gateway( PPLP_Payment::METHOD );
        if ( ! $gateway || ! $gateway->is_enabled() ) {
            return [ 'state' => 'disabled' ];
        }
        if ( 'POST' !== ( $_SERVER['REQUEST_METHOD'] ?? '' ) || ! isset( $_POST['pplp_review'] ) ) {
            return [ 'state' => 'waiting' ];
        }
        $nonce = $_POST['pplp_review'];
        if ( ! is_string( $nonce ) || ! wp_verify_nonce( wp_unslash( $nonce ), 'pplp-review-' . $id ) ) {
            return [ 'state' => 'session' ];
        }
        try {
            return PPLP_Payment::review( $id );
        } catch ( Throwable $e ) {
            return [ 'state' => 'retry' ];
        }
    }

    private static function courses( $order ): array {
        $user = learn_press_get_user( get_current_user_id() );
        $links = [];
        foreach ( $order->get_items() as $item ) {
            $id = (int) ( $item['course_id'] ?? 0 );
            if ( $user && $id > 0 && LP_COURSE_CPT === get_post_type( $id ) && 'publish' === get_post_status( $id )
                && ( $user->has_enrolled_course( $id ) || $user->has_purchased_course( $id ) ) ) {
                $url = get_permalink( $id );
                if ( $url ) {
                    $links[ $id ] = [ 'url' => $url, 'title' => get_the_title( $id ) ];
                }
            }
        }
        return $links;
    }

    private static function render( $order ): void {
        if ( ! PPLP_Payment::owns( $order ) ) {
            return;
        }
        $id = (int) $order->get_id();
        $links = [];
        if ( $order->has_status( 'completed' ) ) {
            $links = self::courses( $order );
            $result = [ 'state' => $links ? 'open' : 'processing' ];
        } elseif ( $order->has_status( 'pending' ) ) {
            $result = self::inspect( $id );
        } else {
            $result = [ 'state' => 'review' ];
        }
        $state = $result['state'];
        [ $heading, $hint ] = self::message( $state );
        ?>
        <section lang="vi" class="pplp-panel" aria-label="Thanh toán khóa học" data-state="<?php echo esc_attr( $state ); ?>">
            <div class="pplp-eyebrow">VietQR · Đơn #<?php echo esc_html( $id ); ?></div>
            <div class="pplp-title" role="heading" aria-level="3"><?php echo esc_html( $heading ); ?></div>
            <p><?php echo esc_html( $hint ); ?></p>
            <?php foreach ( $links as $link ) : ?>
                <a class="pplp-btn" href="<?php echo esc_url( $link['url'] ); ?>">Vào khóa học: <?php echo esc_html( $link['title'] ); ?></a>
            <?php endforeach; ?>
            <?php if ( 'ready' === $state ) : ?>
                <a class="pplp-btn" href="<?php echo esc_url( $result['url'] ); ?>" rel="noopener noreferrer" target="_blank" data-until="<?php echo esc_attr( $result['expires'] ); ?>">
                    Mở lại VietQR (tab mới)
                </a>
                <small>Hạn thanh toán: <?php echo esc_html( wp_date( 'H:i, d/m/Y (P)', $result['expires'] ) ); ?></small>
            <?php endif; ?>
            <?php if ( $order->has_status( 'pending' ) && 'disabled' !== $state ) : ?>
                <form method="post" class="pplp-review">
                    <?php wp_nonce_field( 'pplp-review-' . $id, 'pplp_review', false ); ?>
                    <button class="pplp-btn" type="submit">Kiểm tra thanh toán</button>
                    <span class="pplp-feedback" role="status"></span>
                </form>
            <?php endif; ?>
        </section>
        <?php
    }

    private static function message( string $state ): array {
        return match ( $state ) {
            'waiting'    => [ 'Chờ LearnPress xác nhận', 'Đã chuyển tiền? Đừng chuyển lại. Kiểm tra giao dịch để xem tiến độ hoặc mở lại mã nếu chưa trả.' ],
            'ready'      => [ 'Chưa thấy giao dịch', 'Chỉ mở mã nếu bạn chưa chuyển tiền. Nếu đã bị trừ tiền, hãy chờ vài phút rồi kiểm tra lại.' ],
            'received'   => [ 'Pay đã nhận đủ tiền', 'LearnPress đang xử lý quyền học. Không chuyển thêm. Hãy kiểm tra lại đơn sau vài phút.' ],
            'open'       => [ 'Đơn đã hoàn thành', 'Mở khóa học bên dưới. Nếu thấy nút Ghi danh (Enroll), hãy chọn để bắt đầu.' ],
            'processing' => [ 'Đơn đã hoàn thành', 'Chưa thấy quyền học. Hãy tải lại sau vài phút hoặc gửi số đơn cho nơi bán. Không chuyển lại.' ],
            'partial'    => [ 'Chưa đủ tiền', 'Không quét lại mã toàn giá. Gửi số đơn và biên lai cho nơi bán để đối chiếu phần còn thiếu.' ],
            'extra'      => [ 'Số tiền vượt giá đơn', 'Không chuyển thêm. Gửi số đơn và biên lai cho nơi bán để đối chiếu khoản dư.' ],
            'expired'    => [ 'Mã đã hết hạn', 'Không dùng mã cũ. Nếu đã chuyển, hãy gửi số đơn và biên lai cho nơi bán.' ],
            'slow'       => [ 'Vừa kiểm tra giao dịch', 'Đợi 15 giây rồi kiểm tra lại. Nếu đã chuyển, đừng chuyển thêm.' ],
            'session'    => [ 'Phiên kiểm tra đã hết hạn', 'Mở lại đơn trong Hồ sơ → Đơn hàng rồi thử lại. Không chuyển lại.' ],
            'retry'      => [ 'Chưa kết nối được với Pay', 'Chưa thể xác nhận giao dịch. Không chuyển lại, hãy thử kiểm tra sau vài phút.' ],
            default      => [ 'Cần kiểm tra đơn', 'Tạm ngừng chuyển tiền. Liên hệ nơi bán và cung cấp số đơn để đối chiếu.' ],
        };
    }
}
