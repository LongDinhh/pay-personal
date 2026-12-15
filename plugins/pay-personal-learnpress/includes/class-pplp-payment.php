<?php
defined( 'ABSPATH' ) || exit;

/**
 * No public receipt endpoint. Only a fresh, authenticated GET can complete an order.
 * Account and API key stay on this server; order metadata contains no credentials.
 */
final class PPLP_Payment {
    public const METHOD = 'pay-personal-lp';
    public const HOOK   = 'pplp_check_payment';
    private const META  = '_pplp_receipt_v1';
    private const ERROR = 'Chưa xác nhận được thanh toán Pay Personal. Hãy kiểm tra đơn trước khi chuyển tiền.';

    public static function configured(): bool {
        return defined( 'PPLP_ORIGIN' ) && is_string( PPLP_ORIGIN )
            && preg_match( '~^https://[a-z0-9.-]+$~D', PPLP_ORIGIN ) && wp_http_validate_url( PPLP_ORIGIN )
            && defined( 'PPLP_API_KEY' ) && is_string( PPLP_API_KEY )
            && preg_match( '/^ppk_[a-zA-Z0-9_-]{12,96}$/D', PPLP_API_KEY )
            && defined( 'PPLP_BANK' ) && is_string( PPLP_BANK ) && preg_match( '/^[A-Z0-9]{2,20}$/D', PPLP_BANK )
            && defined( 'PPLP_ACCOUNT' ) && is_string( PPLP_ACCOUNT ) && preg_match( '/^[0-9]{4,30}$/D', PPLP_ACCOUNT );
    }

    // Both checkout and cron use the same connection-scoped, per-order lock.
    private static function locked( int $id, callable $callback ) {
        global $wpdb;
        $key = 'pplp:' . substr( hash( 'sha256', $wpdb->prefix . ':' . $id ), 0, 48 );
        if ( '1' !== (string) $wpdb->get_var( $wpdb->prepare( 'SELECT GET_LOCK(%s, 0)', $key ) ) ) {
            throw new RuntimeException( self::ERROR );
        }
        try {
            return $callback();
        } finally {
            $wpdb->get_var( $wpdb->prepare( 'SELECT RELEASE_LOCK(%s)', $key ) );
        }
    }

    private static function pending( int $id ) {
        if ( $id < 1 || ! function_exists( 'learn_press_get_order' ) ) {
            return false;
        }
        clean_post_cache( $id );
        $order = learn_press_get_order( $id );
        if ( ! $order || $id !== (int) $order->get_id() || ! $order->has_status( 'pending' )
            || self::METHOD !== get_post_meta( $id, '_payment_method', true )
            || 'VND' !== get_post_meta( $id, '_order_currency', true )
            || 'VND' !== $order->get_currency() || get_post_meta( $id, '_transaction_id', true )
            || get_post_meta( $id, '_lp_subscription_plan_id', true ) ) {
            return false;
        }
        $total = (string) $order->get_total();
        if ( ! preg_match( '/^[0-9]+(?:\.0+)?$/D', $total ) || (int) $total < 1 || (int) $total > 10000000000 ) {
            return false;
        }
        return $order;
    }

    private static function binding( $order ): string {
        return hash( 'sha256', wp_json_encode( [
            home_url(), get_current_blog_id(), $order->get_id(), $order->get_order_key(),
            (int) $order->get_total(), 'VND', PPLP_ORIGIN, PPLP_BANK, PPLP_ACCOUNT,
        ] ) );
    }

    // The plugin lock does not prevent an administrator editing the order during HTTP.
    private static function current_order( int $id, array $state ) {
        $order = self::pending( $id );
        return $order && $state['binding'] === self::binding( $order )
            && $state === get_post_meta( $id, self::META, true ) ? $order : false;
    }

    private static function save( int $id, array $state ): void {
        update_post_meta( $id, self::META, $state );
        if ( $state !== get_post_meta( $id, self::META, true ) ) {
            throw new RuntimeException( self::ERROR );
        }
    }

    private static function schedule( int $id, int $delay ): void {
        if ( ! wp_next_scheduled( self::HOOK, [ $id ] )
            && ! wp_schedule_single_event( time() + $delay, self::HOOK, [ $id ] ) ) {
            throw new RuntimeException( self::ERROR );
        }
    }

    private static function api( string $code, array $create = [] ): array {
        $url = PPLP_ORIGIN . '/api/v1/payment-links';
        $args = [
            'method'      => $create ? 'POST' : 'GET',
            'headers'     => [
                'Authorization' => 'Bearer ' . PPLP_API_KEY,
                'Accept'        => 'application/json',
                'Cache-Control' => 'no-cache',
            ],
            'redirection' => 0,
            'timeout'     => 10,
            'limit_response_size' => 32768,
        ];
        if ( $create ) {
            $args['headers']['Content-Type'] = 'application/json';
            $args['body'] = wp_json_encode( $create );
        } else {
            $url .= '/' . rawurlencode( $code );
        }
        $response = wp_safe_remote_request( $url, $args );
        if ( is_wp_error( $response ) ) {
            throw new RuntimeException( self::ERROR );
        }
        $status = wp_remote_retrieve_response_code( $response );
        if ( $create && 409 === $status ) {
            return self::api( $code ); // Lost create response: read, never infer successful payment.
        }
        if ( ( $create ? 201 : 200 ) !== $status ) {
            throw new RuntimeException( self::ERROR );
        }
        $json = json_decode( wp_remote_retrieve_body( $response ), true );
        if ( ! is_array( $json['data'] ?? null ) ) {
            throw new RuntimeException( self::ERROR );
        }
        return $json['data'];
    }

    // Worker v1 emits UTC timestamps with milliseconds. Keep the precision at expiry.
    private static function millis( $iso ): ?int {
        if ( ! is_string( $iso ) || 24 !== strlen( $iso ) || str_contains( $iso, "\0" ) ) {
            return null;
        }
        $format = 'Y-m-d\TH:i:s.v\Z';
        $date = DateTimeImmutable::createFromFormat( $format, $iso, new DateTimeZone( 'UTC' ) );
        return $date && $date->format( $format ) === $iso ? (int) $date->format( 'Uv' ) : null;
    }

    private static function verified_window( array $data, array $state ): ?array {
        $created = self::millis( $data['created_at'] ?? null );
        $expires = self::millis( $data['expires_at'] ?? null );
        if ( null === $created || null === $expires || $created < ( $state['started'] - 60 ) * 1000
            || $created > ( microtime( true ) + 60 ) * 1000 || $expires <= $created || $expires - $created > 1800000 ) {
            return null;
        }
        // The current Pay Personal API denominates links in VND and omits currency.
        $matches = ( $data['order_code'] ?? null ) === $state['code']
            && ( $data['expected_amount'] ?? null ) === $state['amount']
            && ( $data['discount'] ?? null ) === 0
            && ( ! array_key_exists( 'currency', $data ) || 'VND' === $data['currency'] )
            && ( $data['bank_code'] ?? null ) === PPLP_BANK
            && ( $data['account_number'] ?? null ) === PPLP_ACCOUNT
            && is_string( $data['slug'] ?? null ) && preg_match( '/^[a-z0-9]{1,64}$/D', $data['slug'] )
            && ( $data['checkout_url'] ?? null ) === PPLP_ORIGIN . '/pay/' . $data['slug']
            && ( ! isset( $state['slug'] ) || $data['slug'] === $state['slug'] )
            && ( ! isset( $state['created'] ) || $state['created'] === $data['created_at'] )
            && ( ! isset( $state['expires'] ) || $state['expires'] === $data['expires_at'] );
        return $matches ? [ 'created' => $created, 'expires' => $expires ] : null;
    }

    public static function checkout( int $id ): string {
        return self::locked( $id, static function () use ( $id ) {
            $order = self::pending( $id );
            if ( ! self::configured() || ! $order || ! $order->get_order_key() ) {
                throw new RuntimeException( self::ERROR );
            }
            $state = get_post_meta( $id, self::META, true );
            if ( '' === $state ) {
                // Persist the intent before the first API call; retries reuse this exact code.
                $state = [
                    'code'    => 'PAYLP1' . strtoupper( bin2hex( random_bytes( 9 ) ) ),
                    'amount'  => (int) $order->get_total(),
                    'binding' => self::binding( $order ),
                    'started' => time(),
                ];
                self::save( $id, $state );
            }
            if ( ! is_array( $state ) || time() > ( $state['started'] ?? 0 ) + DAY_IN_SECONDS || ( $state['binding'] ?? null ) !== self::binding( $order )
                || ( $state['amount'] ?? null ) !== (int) $order->get_total() ) {
                throw new RuntimeException( self::ERROR );
            }
            $data = self::api( $state['code'], isset( $state['slug'] ) ? [] : [
                'order_code'         => $state['code'],
                'title'              => 'LearnPress #' . $id,
                'amount'             => $state['amount'],
                'bank_code'          => PPLP_BANK,
                'account_number'     => PPLP_ACCOUNT,
                'expires_in_minutes' => 30,
            ] );
            $window = self::verified_window( $data, $state );
            if ( ! $window || ! self::current_order( $id, $state ) ) {
                throw new RuntimeException( self::ERROR );
            }
            if ( ! isset( $state['slug'], $state['created'], $state['expires'] ) ) {
                $state['slug']    = $data['slug'];
                $state['created'] = $data['created_at'];
                $state['expires'] = $data['expires_at'];
                self::save( $id, $state );
            }
            self::schedule( $id, 60 );
            if ( ! self::unpaid( $data, $state, $window ) ) {
                // Never show a second full-price QR for a partial or settled payment.
                throw new RuntimeException( self::ERROR );
            }
            return $data['checkout_url'];
        } );
    }

    private static function unpaid( array $data, array $state, array $window ): bool {
        return 'pending' === ( $data['status'] ?? null ) && 0 === ( $data['paid_amount'] ?? null )
            && ( $data['remaining_amount'] ?? null ) === $state['amount']
            && array_key_exists( 'paid_at', $data ) && null === $data['paid_at']
            && array_key_exists( 'matched_tx_id', $data ) && null === $data['matched_tx_id']
            && $window['expires'] > microtime( true ) * 1000;
    }

    private static function paid( array $data, array $state, array $window ): bool {
        $paid_at = self::millis( $data['paid_at'] ?? null );
        return 'paid' === ( $data['status'] ?? null ) && ( $data['paid_amount'] ?? null ) === $state['amount']
            && ( $data['remaining_amount'] ?? null ) === 0 && is_int( $data['matched_tx_id'] ?? null )
            && $data['matched_tx_id'] > 0 && null !== $paid_at && $paid_at <= ( microtime( true ) + 60 ) * 1000
            && $paid_at <= $window['expires'] && $paid_at >= $window['created'];
    }

    // Do not expose the QR to guests, staff, or groups of additional learners.
    public static function owns( $order ): bool {
        $user = get_current_user_id();
        if ( $user < 1 || ! $order || ! is_callable( [ $order, 'get_user_id' ] ) ) {
            return false;
        }
        $owner = $order->get_user_id();
        return ( is_int( $owner ) || is_string( $owner ) ) && (string) $owner === (string) $user
            && self::METHOD === get_post_meta( $order->get_id(), '_payment_method', true );
    }

    /**
     * Read-only student review. Never create a link, acknowledge payment, or change enrollment.
     * Caller must validate the order-specific nonce and native gateway availability.
     */
    public static function review( int $id ): array {
        return self::locked( $id, static function () use ( $id ) {
            $state = get_post_meta( $id, self::META, true );
            if ( ! self::configured() || ! is_array( $state )
                || ! isset( $state['code'], $state['amount'], $state['slug'], $state['started'], $state['created'], $state['expires'], $state['binding'] )
                || ! is_string( $state['code'] ) || ! preg_match( '/^PAYLP1[A-F0-9]{18}$/D', $state['code'] )
                || ! is_int( $state['started'] ) || time() > $state['started'] + DAY_IN_SECONDS
                || ! ( $order = self::current_order( $id, $state ) ) || ! self::owns( $order )
                || ! $order->get_order_key() || $state['amount'] !== (int) $order->get_total() ) {
                return [ 'state' => 'review' ];
            }
            // Throttle clicks, not the authenticated cron checks. Never cache a payment URL.
            $key = 'pplp_review_' . $id;
            if ( get_transient( $key ) ) {
                return [ 'state' => 'slow' ];
            }
            set_transient( $key, 1, 15 );
            $data = self::api( $state['code'] );
            $window = self::verified_window( $data, $state );
            if ( ! $window || ! ( $order = self::current_order( $id, $state ) ) || ! self::owns( $order ) ) {
                return [ 'state' => 'review' ];
            }
            if ( self::paid( $data, $state, $window ) ) {
                return [ 'state' => 'received' ];
            }
            if ( self::unpaid( $data, $state, $window ) && wp_next_scheduled( self::HOOK, [ $id ] ) ) {
                return [ 'state' => 'ready', 'url' => $data['checkout_url'], 'expires' => (int) ( $window['expires'] / 1000 ) ];
            }
            return [ 'state' => match ( $data['status'] ?? '' ) {
                'underpaid' => 'partial',
                'overpaid'  => 'extra',
                'expired'   => 'expired',
                default     => 'review',
            } ];
        } );
    }

    public static function reconcile( $order_id ): void {
        $id = (int) $order_id;
        $state = get_post_meta( $id, self::META, true );
        if ( ! is_array( $state ) || empty( $state['slug'] ) || time() > $state['started'] + DAY_IN_SECONDS ) {
            return;
        }
        try {
            // Pre-arm the next check. A transient HTTP or database error must not lose this order.
            self::schedule( $id, time() > $state['started'] + 1800 ? 600 : 120 );
            self::locked( $id, static function () use ( $id, $state ) {
                if ( ! self::configured() || ! function_exists( 'learn_press_get_order' ) ) {
                    return;
                }
                $order = self::pending( $id );
                if ( ! $order || $state['binding'] !== self::binding( $order ) || $state['amount'] !== (int) $order->get_total() ) {
                    wp_clear_scheduled_hook( self::HOOK, [ $id ] );
                    return;
                }
                $data = self::api( $state['code'] );
                $window = self::verified_window( $data, $state );
                if ( ! $window ) {
                    return;
                }
                $status = $data['status'] ?? '';
                if ( in_array( $status, [ 'expired', 'cancelled', 'overpaid' ], true ) ) {
                    wp_clear_scheduled_hook( self::HOOK, [ $id ] );
                    return;
                }
                if ( ! self::paid( $data, $state, $window ) ) {
                    return;
                }
                $order = self::current_order( $id, $state );
                if ( $order ) {
                    $order->payment_complete( 'pplp:' . $state['code'] . ':' . $data['matched_tx_id'] );
                    if ( $order->has_status( 'completed' ) ) {
                        wp_clear_scheduled_hook( self::HOOK, [ $id ] );
                    }
                }
            } );
        } catch ( Throwable $e ) {
            // Cron retries are bounded above. Never log credentials or bank-related response bodies.
            update_post_meta( $id, '_pplp_last_check_failed_at', time() );
        }
    }
}
