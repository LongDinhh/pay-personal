<?php
/**
 * Classic Checkout gateway. The Store API uses the same process_payment().
 * WooCommerce owns payment status, stock transitions and customer email.
 */
declare(strict_types=1);

defined( 'ABSPATH' ) || exit;

final class PPWC_Gateway extends WC_Payment_Gateway {
	public static function register(): void {
		add_filter(
			'woocommerce_payment_gateways',
			static function ( array $methods ): array {
				foreach ( PPWC_Receivers::ids() as $id ) {
					$methods[] = PPWC_GATEWAY_ID === $id ? self::class : new self( $id );
				}
				return $methods;
			}
		);
		// WC REST v2/v3 reads the public settings array directly, bypassing get_option().
		add_filter(
			'woocommerce_rest_prepare_payment_gateway',
			static function ( $response, $gateway ) {
				if ( $gateway instanceof self ) {
					$data = $response->get_data();
					unset( $data['settings']['webhook_secret'] );
					$response->set_data( $data );
				}
				return $response;
			},
			10,
			2
		);
	}

	public function __construct( string $id = PPWC_GATEWAY_ID ) {
		if ( ! PPWC_Receivers::registered( $id ) ) {
			throw new InvalidArgumentException( 'Cổng Pay Personal chưa đăng ký.' );
		}
		$this->id                 = $id;
		$this->method_title       = PPWC_GATEWAY_ID === $id ? 'Pay Personal' : 'Pay Personal · ' . substr( $id, strlen( PPWC_GATEWAY_ID ) + 1 );
		$this->method_description = 'Một cổng cho một tài khoản nhận VND. Ví điện tử chỉ xác nhận thủ công. Để ngừng nhận đơn mới, tắt cổng thay vì xóa. Tất cả cổng dùng chung khóa ký của cổng Pay Personal chính.';
		$this->has_fields         = false;
		$this->supports           = array( 'products' );
		$this->max_amount         = PPWC_Matcher::MAX_VND;
		$this->init_form_fields();
		$this->init_settings();
		$display           = PPWC_Receivers::display( $this->settings, $id );
		$this->title       = $display['title'];
		$this->description = $display['description'];
		$this->icon        = PPWC_Receivers::icon( $this->settings );

		add_action( 'woocommerce_update_options_payment_gateways_' . $this->id, array( $this, 'process_admin_options' ) );
		add_filter( 'woocommerce_settings_api_sanitized_fields_' . $this->id, array( $this, 'validate_settings' ) );
	}

	public function init_form_fields() {
		$banks = array( '' => 'Chọn ngân hàng nhận tiền' );
		foreach ( PPWC_Matcher::BANKS as $code => $bin ) {
			$banks[ $code ] = $code . ' · BIN ' . $bin;
		}
		foreach ( PPWC_Matcher::WALLETS as $code => $wallet ) {
			$banks[ $code ] = $wallet['label'] . ' · Ví, xác nhận thủ công';
		}
		$this->form_fields = array(
			'enabled'        => array(
				'title'   => 'Bật/tắt',
				'type'    => 'checkbox',
				'label'   => 'Bật chuyển khoản qua Pay Personal',
				'default' => 'no',
			),
			'title'          => array(
				'title'   => 'Tên phương thức thanh toán',
				'type'    => 'text',
				'default' => 'Chuyển khoản qua Pay Personal',
			),
			'description'    => array(
				'title'   => 'Mô tả cho chuyển khoản ngân hàng (ví dùng hướng dẫn riêng)',
				'type'    => 'textarea',
				'default' => 'Sau khi đặt hàng, quét mã VietQR hoặc chuyển khoản đúng số tiền và nội dung hiển thị. Đơn sẽ được xác nhận khi cửa hàng nhận đủ tiền.',
			),
			'bank_code'      => array(
				'title'       => 'Ngân hàng hoặc ví nhận',
				'type'        => 'select',
				'options'     => $banks,
				'description' => 'Đối chiếu mã ngân hàng và BIN với tài khoản trong Pay Personal. Thay đổi chỉ áp dụng cho đơn mới.',
			),
			'account_number' => array(
				'title'             => 'Số tài khoản hoặc số ví',
				'type'              => 'text',
				'custom_attributes' => array( 'inputmode' => 'numeric', 'pattern' => '[0-9]{6,19}' ),
				'description'       => 'Ngân hàng: 6–19 chữ số kể cả số 0 ở đầu. Ví: 10 chữ số bắt đầu bằng 0. Không dùng bí danh hoặc số bị che.',
			),
			'account_holder' => array(
				'title' => 'Tên chủ tài khoản hoặc ví',
				'type'  => 'text',
			),
			'icon_id'        => array(
				'title'             => 'Logo riêng (tùy chọn)',
				'type'              => 'number',
				'custom_attributes' => array( 'min' => '1', 'step' => '1' ),
				'description'       => 'Nhập ID ảnh công khai trong Thư viện Media của website (PNG, JPEG hoặc WebP). Để trống dùng biểu tượng ngân hàng hoặc ví mặc định.',
			),
			'expiry_minutes' => array(
				'title'             => 'Hạn chuyển khoản (phút)',
				'type'              => 'number',
				'custom_attributes' => array( 'min' => '1', 'max' => '1440', 'step' => '1' ),
				'default'           => '30',
			),
			'webhook_secret' => array(
				'title'             => 'Khóa ký webhook',
				'type'              => 'password',
				'disabled'          => defined( 'PPWC_WEBHOOK_SECRET' ),
				'custom_attributes' => array( 'autocomplete' => 'new-password' ),
				'description'       => defined( 'PPWC_WEBHOOK_SECRET' )
					? 'Đang dùng PPWC_WEBHOOK_SECRET trong wp-config.php.'
					: 'Dùng khóa ngẫu nhiên riêng cho cửa hàng, tối thiểu 32 ký tự. Để trống để giữ khóa cũ. Ưu tiên đặt PPWC_WEBHOOK_SECRET trong wp-config.php thay vì lưu khóa trong cơ sở dữ liệu.',
			),
		);
		if ( PPWC_GATEWAY_ID !== $this->id ) {
			unset( $this->form_fields['webhook_secret'] );
		}
	}

	/** Never copy an existing signing secret back into the settings form. */
	public function get_option( $key, $empty_value = null ) {
		return 'webhook_secret' === $key ? '' : parent::get_option( $key, $empty_value );
	}

	public function validate_webhook_secret_field( $key, $value ): string {
		if ( defined( 'PPWC_WEBHOOK_SECRET' ) ) {
			return '';
		}
		if ( null === $value || '' === $value ) {
			return $this->settings[ $key ] ?? '';
		}
		$secret = is_string( $value ) ? wp_unslash( $value ) : '';
		if ( ! self::valid_secret( $secret ) ) {
			throw new Exception( 'Khóa ký mới không hợp lệ. Cần ít nhất 32 ký tự, không có khoảng trắng ở hai đầu. Khóa cũ chưa thay đổi.' );
		}
		return $secret;
	}

	public function validate_icon_id_field( $key, $value ): string {
		if ( null === $value || '' === $value ) {
			return '';
		}
		if ( ! PPWC_Receivers::media_icon( $value ) || ! current_user_can( 'edit_post', (int) $value ) ) {
			throw new Exception( 'Logo phải là ID ảnh công khai tại website này mà bạn có quyền chỉnh sửa.' );
		}
		return (string) $value;
	}

	/** The chosen bank controls the BIN, never an independently editable field. */
	public function validate_settings( array $settings ): array {
		$code                       = $settings['bank_code'] ?? '';
		$settings['bank_bin']       = is_string( $code ) ? ( PPWC_Matcher::BANKS[ $code ] ?? PPWC_Matcher::WALLETS[ $code ]['bin'] ?? '' ) : '';
		if ( PPWC_GATEWAY_ID !== $this->id ) {
			unset( $settings['webhook_secret'] );
		}
		$settings['account_holder'] = sanitize_text_field( $settings['account_holder'] ?? '' );
		if ( 'yes' === ( $settings['enabled'] ?? 'no' ) && ( $this->get_errors() || ! self::configured( $settings, $this->id ) ) ) {
			$settings['enabled'] = 'no';
			$this->add_error( 'Pay Personal chưa bật. Hãy kiểm tra ngân hàng, số tài khoản, tên chủ tài khoản, hạn 1–1440 phút và khóa ký webhook.' );
		}
		return $settings;
	}

	private static function valid_secret( mixed $secret ): bool {
		return is_string( $secret ) && strlen( $secret ) >= 32 && trim( $secret ) === $secret;
	}

	public static function valid_account( array $account ): bool {
		$code   = $account['bank_code'] ?? null;
		$number = $account['account_number'] ?? null;
		$holder = $account['account_holder'] ?? null;
		$bin = is_string( $code ) ? ( PPWC_Matcher::BANKS[ $code ] ?? PPWC_Matcher::WALLETS[ $code ]['bin'] ?? null ) : null;
		$pattern = PPWC_Receivers::wallet( $account ) ? '/^0[0-9]{9}$/D' : '/^[0-9]{6,19}$/D';
		return null !== $bin && $bin === ( $account['bank_bin'] ?? null )
			&& is_string( $number ) && preg_match( $pattern, $number )
			&& is_string( $holder ) && '' !== trim( $holder ) && strip_tags( $holder ) === $holder;
	}

	public static function configured( array $settings, string $id = PPWC_GATEWAY_ID ): bool {
		$minutes = $settings['expiry_minutes'] ?? '30';
		$secret  = PPWC_Receivers::secret( PPWC_GATEWAY_ID === $id ? $settings : null );
		return PPWC_Receivers::registered( $id ) && 'yes' === ( $settings['enabled'] ?? 'no' )
			&& self::valid_account( $settings ) && self::valid_secret( $secret )
			&& ( is_string( $minutes ) || is_int( $minutes ) )
			&& preg_match( '/^[1-9][0-9]{0,3}$/D', (string) $minutes ) && (int) $minutes <= 1440;
	}

	public function is_available() {
		return parent::is_available() && 'VND' === get_woocommerce_currency() && self::configured( $this->settings, $this->id );
	}

	/** Woo stores decimals as strings. Never round, truncate or parse a float. */
	public static function amount_vnd( mixed $value ): ?int {
		if ( ! ( is_int( $value ) || is_string( $value ) ) || ! preg_match( '/^([1-9][0-9]{0,12})(?:\.0+)?$/D', (string) $value, $match ) ) {
			return null;
		}
		$amount = (int) $match[1];
		return (string) $amount === $match[1] && $amount <= PPWC_Matcher::MAX_VND ? $amount : null;
	}

	/** Native fragment, not a scroll/focus override. Respect a fragment set by another plugin. */
	public static function payment_url( string $url ): string {
		return '' === $url || str_contains( $url, '#' ) ? $url : $url . '#ppwc-payment';
	}

	public function process_payment( $order_id ) {
		$order = null;
		if ( ( is_int( $order_id ) || is_string( $order_id ) ) && preg_match( '/^[1-9][0-9]{0,9}$/D', (string) $order_id )
			&& (string) (int) $order_id === (string) $order_id && $this->is_available() ) {
			try {
				$order = PPWC_Order_Lock::run( (int) $order_id, fn() => $this->provision( (int) $order_id ) );
			} catch ( Throwable $error ) {
				// No DB errors, signing material or payment information in customer notices.
				$order = null;
			}
		}
		if ( ! $order instanceof WC_Order ) {
			wc_add_notice( 'Chưa thể tạo yêu cầu chuyển khoản. Nếu đã nhận mã hoặc đã chuyển tiền, vui lòng liên hệ cửa hàng và không chuyển lại.', 'error' );
			return array( 'result' => 'failure' );
		}

		$cart = WC()->cart;
		if ( $cart && '' !== $order->get_cart_hash() && $order->has_cart_hash( $cart->get_cart_hash() ) ) {
			$cart->empty_cart();
		}
		return array( 'result' => 'success', 'redirect' => self::payment_url( $this->get_return_url( $order ) ) );
	}

	/** Runs under the same order lock as webhook application and expiry. */
	private function provision( int $id ): ?WC_Order {
		$order = wc_get_order( $id );
		if ( ! $order instanceof WC_Order || $this->id !== $order->get_payment_method( 'edit' )
			|| 'VND' !== $order->get_currency( 'edit' ) ) {
			return null;
		}
		$amount = self::amount_vnd( $order->get_total( 'edit' ) );
		if ( null === $amount ) {
			return null;
		}

		$order->read_meta_data( true );
		$prefix = sprintf( 'PP%010d', $id );
		if ( ! $order->meta_exists( '_ppwc_version' ) ) {
			if ( $order->is_paid() || $order->get_date_paid( 'edit' ) || ! $order->has_status( array( 'pending', 'failed' ) ) ) {
				return null;
			}
			// A torn snapshot or pre-existing receipt must never generate a fresh code.
			foreach ( array( 'gateway_id', 'payment_code', 'account', 'amount_vnd', 'expires_at', 'received_vnd', 'overpaid_vnd', 'review' ) as $field ) {
				if ( $order->meta_exists( '_ppwc_' . $field ) ) {
					return null;
				}
			}
			$account          = array_intersect_key( $this->settings, array_flip( array( 'bank_code', 'bank_bin', 'account_number', 'account_holder' ) ) );
			$account['label'] = PPWC_Matcher::WALLETS[ $account['bank_code'] ]['label'] ?? $account['bank_code'];
			if ( PPWC_GATEWAY_ID !== $this->id ) {
				$order->update_meta_data( '_ppwc_gateway_id', $this->id );
			}
			$order->update_meta_data( '_ppwc_version', 1 );
			$order->update_meta_data( '_ppwc_payment_code', $prefix . sprintf( '%06d', random_int( 0, 999999 ) ) );
			$order->update_meta_data( '_ppwc_account', $account );
			$order->update_meta_data( '_ppwc_amount_vnd', $amount );
			$order->update_meta_data( '_ppwc_expires_at', time() + 60 * (int) ( $this->settings['expiry_minutes'] ?? 30 ) );
			// Persist first, before Woo sends an on-hold email or changes stock.
			if ( ! $order->save() ) {
				return null;
			}
			$order = wc_get_order( $id );
			if ( ! $order instanceof WC_Order || $this->id !== $order->get_payment_method( 'edit' )
				|| 'VND' !== $order->get_currency( 'edit' ) || $amount !== self::amount_vnd( $order->get_total( 'edit' ) ) ) {
				return null;
			}
			$order->read_meta_data( true );
		}

		$code    = $order->get_meta( '_ppwc_payment_code', true, 'edit' );
		$account = $order->get_meta( '_ppwc_account', true, 'edit' );
		$expires = $order->get_meta( '_ppwc_expires_at', true, 'edit' );
		if ( ! PPWC_Receivers::owns( $order ) || ! in_array( $order->get_meta( '_ppwc_version', true, 'edit' ), array( 1, '1' ), true )
			|| ! is_string( $code ) || ! preg_match( '/^' . $prefix . '[0-9]{6}$/D', $code )
			|| ! is_array( $account ) || ! self::valid_account( $account )
			|| ! in_array( $order->get_meta( '_ppwc_amount_vnd', true, 'edit' ), array( $amount, (string) $amount ), true )
			|| ! ( is_int( $expires ) || is_string( $expires ) ) || ! preg_match( '/^[1-9][0-9]{0,10}$/D', (string) $expires ) ) {
			return null;
		}
		if ( $order->is_paid() ) {
			return $order;
		}
		if ( $order->get_date_paid( 'edit' ) || (int) $expires <= time() || ! $order->has_status( array( 'pending', 'failed', 'on-hold' ) ) ) {
			return null;
		}
		$note = PPWC_Receivers::wallet( $account )
			? 'Pay Personal: chờ tiền vào ví. Đối chiếu lịch sử giao dịch trước khi xác nhận hoặc hủy đơn. Không tự động hủy.'
			: 'Pay Personal: chờ nhận chuyển khoản.';
		if ( ! $order->has_status( 'on-hold' ) && ! $order->update_status( 'on-hold', $note ) ) {
			return null;
		}
		try {
			$scheduled = PPWC_Expiry::schedule( $id, (int) $expires );
		} catch ( Throwable $error ) {
			$scheduled = false;
		}
		// An order may already have sent email and reserved stock. Never cause a
		// second checkout on scheduler failure; retry the same deadline on replay.
		if ( ! $scheduled && ! $order->meta_exists( '_ppwc_expiry_warned' ) ) {
			try {
				$order->add_order_note( 'Pay Personal: chưa lên lịch hết hạn. Kiểm tra lịch WooCommerce và đối soát đơn này thủ công trước khi hủy.' );
				$order->update_meta_data( '_ppwc_expiry_warned', 1 );
				$order->save_meta_data();
			} catch ( Throwable $error ) {
				wc_get_logger()->error( 'Could not schedule expiry or annotate order.', array( 'source' => 'pay-personal', 'order_id' => $id ) );
			}
		}
		return $order;
	}
}
