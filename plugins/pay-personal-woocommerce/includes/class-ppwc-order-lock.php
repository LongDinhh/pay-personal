<?php
/**
 * One cooperative mutex for checkout, reconciliation and expiry of a Woo order.
 * Requires a single, session-affine MySQL/MariaDB writer. Never fall back to a
 * transient or run an unlocked callback when named locks are unavailable.
 */

defined( 'ABSPATH' ) || exit;

final class PPWC_Order_Lock {
	/** MySQL permits re-entry on one connection; nested Woo hooks must not. */
	private static array $held = array();

	/** Returns the callback result, or null if the lock was not acquired. */
	public static function run( int $order_id, callable $fn ): mixed {
		global $wpdb;

		if ( $order_id <= 0 || ! is_object( $wpdb ) ) {
			return null;
		}

		// MySQL names are server-wide and limited to 64 characters.
		$scope = implode( ':', array( defined( 'DB_NAME' ) ? DB_NAME : '', $wpdb->prefix, get_current_blog_id(), $order_id ) );
		$name  = 'ppwc:' . substr( hash( 'sha256', $scope ), 0, 59 );
		if ( isset( self::$held[ $name ] ) ) {
			return null;
		}

		try {
			$sql = $wpdb->prepare( 'SELECT GET_LOCK(%s, 0)', $name );
			if ( ! $sql || ! in_array( $wpdb->get_var( $sql ), array( '1', 1 ), true ) ) {
				return null;
			}
		} catch ( Throwable $error ) {
			return null;
		}

		self::$held[ $name ] = true;
		try {
			return $fn();
		} finally {
			try {
				$wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $name ) );
			} finally {
				unset( self::$held[ $name ] );
			}
		}
	}
}
