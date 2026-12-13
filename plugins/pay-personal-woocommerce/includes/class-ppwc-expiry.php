<?php
/** Pay Personal owns its submitted orders' deadline, not Woo's global stock timer. */

defined( 'ABSPATH' ) || exit;

final class PPWC_Expiry {
	public const HOOK = 'ppwc_expire_order';
	private const GROUP = 'pay-personal';
	private const RETRY_SECONDS = 60;

	public static function register(): void {
		add_action( self::HOOK, array( self::class, 'expire' ), 10, 1 );
		add_filter( 'woocommerce_cancel_unpaid_order', array( self::class, 'allow_woo_timeout' ), PHP_INT_MAX, 2 );
	}

	public static function allow_woo_timeout( $allowed, $order ) {
		if ( $order instanceof WC_Order && PPWC_Receivers::registered( (string) $order->get_payment_method( 'edit' ) ) ) {
			return false;
		}
		return $allowed;
	}

	private static function deadline( $order ): int {
		if ( ! ( $order instanceof WC_Order )
			|| ! PPWC_Receivers::owns( $order )
			|| ! in_array( $order->get_status( 'edit' ), array( 'on-hold', 'pending' ), true )
			|| $order->is_paid() || $order->get_date_paid( 'edit' )
			|| ! in_array( $order->get_meta( '_ppwc_version', true, 'edit' ), array( 1, '1' ), true ) ) {
			return 0;
		}
		$value = $order->get_meta( '_ppwc_expires_at', true, 'edit' );
		if ( ! is_int( $value ) && ! is_string( $value ) ) {
			return 0;
		}
		return (int) $value > 0 && (string) (int) $value === (string) $value ? (int) $value : 0;
	}

	/** Called under the checkout lock, only after the order and deadline have been saved. */
	public static function schedule( int $order_id, int $expires_at ): bool {
		if ( $order_id <= 0 || $expires_at <= 0 || self::deadline( wc_get_order( $order_id ) ) !== $expires_at ) {
			return false;
		}
		return self::enqueue( $order_id, $expires_at );
	}

	private static function scheduler_ready(): bool {
		return function_exists( 'as_schedule_single_action' ) && did_action( 'action_scheduler_init' ) > 0;
	}

	private static function enqueue( int $order_id, int $at ): bool {
		$args = array( $order_id );
		if ( wp_next_scheduled( self::HOOK, $args ) ) {
			return true;
		}
		if ( self::scheduler_ready() ) {
			try {
				// A retry is queued from *inside* the running action. Unique actions
				// and as_has_scheduled_action() also match the running action and
				// would silently lose that retry. Check only pending jobs instead.
				$pending = as_get_scheduled_actions(
					array(
						'hook'     => self::HOOK,
						'group'    => self::GROUP,
						'args'     => $args,
						'status'   => 'pending',
						'per_page' => 1,
					),
					'ids'
				);
				if ( $pending || as_schedule_single_action( $at, self::HOOK, $args, self::GROUP ) > 0 ) {
					return true;
				}
			} catch ( Throwable $error ) {
				// An unavailable Action Scheduler store must not strand the order.
			}
		}
		return true === wp_schedule_single_event( $at, self::HOOK, $args );
	}

	/** Cleanup is optional: a delayed or duplicate job rechecks the order under lock. */
	public static function cancel( int $order_id ): void {
		if ( $order_id <= 0 ) {
			return;
		}
		$args = array( $order_id );
		if ( self::scheduler_ready() ) {
			try {
				as_unschedule_all_actions( self::HOOK, $args, self::GROUP );
			} catch ( Throwable $error ) {
				// A queue outage must not abort an already completed payment.
			}
		}
		wp_clear_scheduled_hook( self::HOOK, $args );
	}

	public static function expire( int $order_id ): void {
		if ( $order_id <= 0 ) {
			return;
		}

		try {
			$next = PPWC_Order_Lock::run(
				$order_id,
				static function () use ( $order_id ): int {
					// Never use an order object captured before competing with a receipt.
					$order = wc_get_order( $order_id );
					if ( ! ( $order instanceof WC_Order ) ) {
						return 0;
					}
					$order->read_meta_data( true );
					$deadline = self::deadline( $order );
					if ( ! $deadline ) {
						return 0;
					}
					if ( time() < $deadline ) {
						return $deadline;
					}

					// A durable receipt may precede the order-meta write after a crash.
					if ( $order->get_meta( '_ppwc_review', true, 'edit' )
						|| ! in_array( $order->get_meta( '_ppwc_received_vnd', true, 'edit' ), array( '', '0', 0 ), true )
						|| ! in_array( $order->get_meta( '_ppwc_overpaid_vnd', true, 'edit' ), array( '', '0', 0 ), true ) ) {
						return 0;
					}
					if ( PPWC_Webhook::blocks_expiry( $order_id ) ) {
						// A newly arrived event may still prove unrelated to this order.
						// Retry only while its verdict is pending, not for a durable hold.
						return PPWC_Webhook::awaiting_projection( $order_id ) ? time() + self::RETRY_SECONDS : 0;
					}

					// A manual wallet has no authoritative feed. Silence cannot prove it
					// is unpaid. Hide expired instructions and leave the stock held.
					if ( PPWC_Receivers::wallet( $order->get_meta( '_ppwc_account', true, 'edit' ) ) ) {
						$order->update_meta_data( '_ppwc_review', 'wallet_expired' );
						$order->save_meta_data();
						$order->add_order_note( 'Pay Personal: hết hạn chuyển ví. Đối chiếu trên ứng dụng ví trước khi xác nhận hoặc hủy đơn.' );
						return 0;
					}

					// Woo's cancelled transition owns both reduced and reserved stock.
					$ok = $order->update_status(
						'cancelled',
						__( 'Đã hết hạn chuyển khoản Pay Personal và chưa ghi nhận khoản thu.', 'pay-personal-woocommerce' )
					);
					return $ok ? 0 : time() + self::RETRY_SECONDS;
				}
			);
		} catch ( Throwable $error ) {
			// A storage error is not evidence of an unpaid order.
			$next = null;
		}

		if ( 0 !== $next && ! self::enqueue( $order_id, $next ?? time() + self::RETRY_SECONDS ) ) {
			wc_get_logger()->error(
				'Could not reschedule order expiry.',
				array( 'source' => self::GROUP, 'order_id' => $order_id )
			);
		}
	}
}
