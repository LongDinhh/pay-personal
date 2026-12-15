<?php

// Run only via WP-CLI eval-file against a disposable, locally configured site.
if (!defined('WP_CLI') || !WP_CLI || wp_get_environment_type() !== 'local'
    || getenv('PPWC_SYNTHETIC_TEST') !== '1' || !preg_match('/^ppwc_(hpos|posts)$/D', DB_NAME)) {
    throw new RuntimeException('Refusing to run Woo smoke fixtures outside a disposable ppwc_hpos/ppwc_posts database.');
}
function check_ppwc($ok, string $message): void {
    if (!$ok) throw new RuntimeException($message);
    echo "PASS  {$message}\n";
}
function fresh_ppwc(int $id): WC_Order {
    $order=wc_get_order($id);
    if (!$order instanceof WC_Order) throw new RuntimeException('Fixture order could not load.');
    return $order;
}
function ppwc_rest(string $sub, array $body, array $headers=[]): WP_REST_Response {
    $r=new WP_REST_Request('POST','/pay-personal/v1/'.$sub);
    $r->set_header('Content-Type','application/json');
    $r->set_body(wp_json_encode($body,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES));
    foreach ($headers as $k=>$v) $r->set_header($k,$v);
    return rest_do_request($r);
}
function webhook_ppwc(array $body, string $secret, int $delta=0): WP_REST_Response {
    $raw=wp_json_encode($body,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
    $ts=(string)(time()+$delta);
    return ppwc_rest('webhook',$body,[
        'X-SePay-Timestamp'=>$ts,
        'X-SePay-Signature'=>'sha256='.hash_hmac('sha256',$ts.'.'.$raw,$secret),
    ]);
}
function event_ppwc(WC_Order $o,int $value,string $ref,array $override=[]): array {
    $c=(string)$o->get_meta('_ppwc_payment_code');
    return array_replace([
        'ppwc_version'=>1,'id'=>random_int(100000000,999999999),'source'=>'webhook',
        'transaction_type'=>'credit','bank_code'=>'VCB','account_number'=>'000100200300',
        'reference_code'=>$ref,'transaction_date'=>gmdate('Y-m-d\TH:i:s\Z'),
        'amount'=>$value,'order_id'=>$c,'description'=>'Thanh toan '.$c,
    ],$override);
}
$secret=bin2hex(random_bytes(28));
update_option('woocommerce_pay_personal_settings',[
    'enabled'=>'yes','title'=>'Pay Personal','description'=>'Fixture',
    'bank_code'=>'VCB','bank_bin'=>'970436','account_number'=>'000100200300',
    'account_holder'=>'CUA HANG DEMO','expiry_minutes'=>'30','webhook_secret'=>$secret,
]);
update_option('woocommerce_enable_guest_checkout','yes');
$emails=[];
add_filter('pre_wp_mail',static function($pre,$atts)use(&$emails){ $emails[]=$atts; return true; },10,2);
$events=[];
add_action('woocommerce_payment_complete',static function($id)use(&$events){$events[(int)$id]=($events[(int)$id]??0)+1;});
$gateways=WC()->payment_gateways()->payment_gateways();
check_ppwc(isset($gateways['pay_personal']),'Classic Woo gateway registered');
$registry=new \Automattic\WooCommerce\Blocks\Payments\PaymentMethodRegistry();
$registry->initialize();
$block=$registry->get_registered('pay_personal');
check_ppwc(is_object($block) && $block->is_active() && in_array('ppwc-blocks',$block->get_payment_method_script_handles(),true),'Woo Checkout Blocks registry exposes the configured method');
check_ppwc(!str_contains(wp_json_encode($block->get_payment_method_data()),$secret),'Checkout Blocks settings omit the webhook secret');
$hpos=\Automattic\WooCommerce\Utilities\OrderUtil::custom_orders_table_usage_is_enabled();
check_ppwc($hpos===(DB_NAME==='ppwc_hpos'),'Expected Woo order storage mode: '.($hpos?'HPOS':'classic posts'));
echo 'Runtime WP '.get_bloginfo('version').' Woo '.WC_VERSION.' HPOS '.($hpos?'on':'off')."\n";
function fixture_product(bool $virtual=false): WC_Product_Simple {
    $p=new WC_Product_Simple();
    $p->set_name($virtual?'Synthetic guide':'Synthetic mug');
    $p->set_regular_price('150000');$p->set_price('150000');
    $p->set_status('publish');$p->set_virtual($virtual);$p->set_downloadable($virtual);
    if (!$virtual){$p->set_manage_stock(true);$p->set_stock_quantity(9);}
    $p->save(); return $p;
}
function fixture_order(WC_Product_Simple $p, WC_Payment_Gateway $gateway): WC_Order {
    $o=wc_create_order(['status'=>'pending','customer_id'=>0]);
    if (is_wp_error($o)) throw new RuntimeException('Could not create synthetic Woo order.');
    $o->set_currency('VND');
    $o->set_payment_method($gateway);
    $o->set_billing_email('buyer@example.invalid');
    $o->add_product($p,1);
    $o->calculate_totals();
    $o->save();
    $r=$gateway->process_payment($o->get_id());
    if (($r['result']??'')!=='success') throw new RuntimeException('Gateway checkout did not succeed.');
    return fresh_ppwc($o->get_id());
}
$gateway=new PPWC_Gateway();
check_ppwc(PPWC_Gateway::configured(get_option('woocommerce_pay_personal_settings')), 'Fixture gateway settings validated');
check_ppwc($gateway->is_available(), 'Fixture gateway available');$p=fixture_product(false);$o=fixture_order($p,$gateway);$id=$o->get_id();
$first=(string)$o->get_meta('_ppwc_payment_code');
check_ppwc($o->has_status('on-hold') && preg_match('/^PP[0-9]{16}$/D',$first)===1,'Submitted order has immutable payment code and is on hold');
check_ppwc((int)wc_get_product($p->get_id())->get_stock_quantity()===8,'Woo owns the on-hold stock reduction');
check_ppwc(($gateway->process_payment($id)['result']??'')==='success' && fresh_ppwc($id)->get_meta('_ppwc_payment_code')===$first,'Checkout replay keeps original payment code and does not reduce stock again');
check_ppwc((int)wc_get_product($p->get_id())->get_stock_quantity()===8,'Stock unchanged after checkout retry');
check_ppwc(count(array_filter($emails,static fn($e)=>str_contains((string)($e['message']??''),$first)
    && str_contains((string)($e['message']??''),'#ppwc-payment')))>=1,'Woo on-hold email contains payment reference and shortcut (mail intercepted, not sent)');

$key=$o->get_order_key();
$customer=['X-PPWC-Order-Key'=>$key];
$before=ppwc_rest('status',['order_id'=>$id],$customer);
check_ppwc($before->get_status()===200 && (int)($before->get_data()['remaining_vnd']??0)===150000,'Authorized customer status returns the current due amount');
check_ppwc(ppwc_rest('status',['order_id'=>$id],['X-PPWC-Order-Key'=>'wrong'])->get_status()===404,'Wrong order key cannot read status');

$base='BANK'.strtoupper(bin2hex(random_bytes(6)));
$half=event_ppwc($o,75000,$base.'A');
check_ppwc(ppwc_rest('webhook',$half)->get_status()===401 && webhook_ppwc($half,$secret,-600)->get_status()===401,'Unsigned and stale signed events rejected');
$r=webhook_ppwc($half,$secret); $o=fresh_ppwc($id);
check_ppwc($r->get_status()===200 && $o->has_status('on-hold') && (int)$o->get_meta('_ppwc_received_vnd')===75000,'First transfer is recorded as partial; order is not paid '.wp_json_encode($r->get_data()));
// Model a lost acknowledgement after the shop committed: retry the exact same receipt.
global $wpdb;
$r=webhook_ppwc($half,$secret);
$applied=(int)$wpdb->get_var($wpdb->prepare("SELECT COUNT(*) FROM {$wpdb->prefix}ppwc_receipts WHERE order_id=%d AND status='applied'", $id));
check_ppwc($r->get_status()===200 && $applied===1 && !fresh_ppwc($id)->is_paid()
    && (int)fresh_ppwc($id)->get_meta('_ppwc_received_vnd')===75000,'Lost ACK: identical signed retry leaves one applied receipt and no second credit');
$replay=event_ppwc($o,75000,$base.'A',['transaction_date'=>$half['transaction_date']]);
check_ppwc(webhook_ppwc($replay,$secret)->get_status()===200 && (int)fresh_ppwc($id)->get_meta('_ppwc_received_vnd')===75000,'Same bank reference with a new source id does not credit twice');
$r=webhook_ppwc(event_ppwc($o,75000,$base.'B'),$secret);$o=fresh_ppwc($id);
check_ppwc($r->get_status()===200 && $o->has_status('processing') && (int)$o->get_meta('_ppwc_received_vnd')===150000 && ($events[$id]??0)===1,'Distinct equal transfer finishes a physical order exactly once '.wp_json_encode($r->get_data()));
$paid=ppwc_rest('status',['order_id'=>$id],$customer);
check_ppwc($paid->get_status()===200 && ($paid->get_data()['state']??'')==='paid','Customer polling API reports paid');
check_ppwc((int)wc_get_product($p->get_id())->get_stock_quantity()===8,'Completion does not reduce stock a second time');
PPWC_Expiry::expire($id);
check_ppwc(fresh_ppwc($id)->has_status('processing'),'Expiry cannot cancel a paid order');

$d=fixture_order(fixture_product(true),$gateway);$did=$d->get_id();
$r=webhook_ppwc(event_ppwc($d,160000,$base.'OVER'),$secret);$d=fresh_ppwc($did);
check_ppwc($r->get_status()===200 && $d->has_status('completed') && (int)$d->get_meta('_ppwc_overpaid_vnd')===10000 && ($events[$did]??0)===1,'Woo finishes virtual order and records excess without refund');
check_ppwc(count($d->get_refunds())===0,'No automatic refund');

$st=fixture_order($p,$gateway);$sid=$st->get_id();
$atStock=(int)wc_get_product($p->get_id())->get_stock_quantity();
$st->update_meta_data('_ppwc_expires_at',time()-180);$st->save();
$expired=ppwc_rest('status',['order_id'=>$sid],['X-PPWC-Order-Key'=>$st->get_order_key()]);
check_ppwc($expired->get_status()===200 && ($expired->get_data()['state']??'')==='expired' && fresh_ppwc($sid)->has_status('on-hold'),'Customer instructions expire before delayed cancellation runs');
PPWC_Expiry::expire($sid);
PPWC_Expiry::expire($sid);
$cancel=fresh_ppwc($sid);
check_ppwc($cancel->has_status('cancelled') && (int)wc_get_product($p->get_id())->get_stock_quantity()===$atStock+1,'Delayed expiry cancels and Woo restores stock only once');
$r=webhook_ppwc(event_ppwc($cancel,150000,$base.'LATE'),$secret);
check_ppwc($r->get_status()===200 && ($r->get_data()['status']??'')==='review' && fresh_ppwc($sid)->has_status('cancelled'),'Late receipt goes to review without reopening or shipping');

$x=fixture_order($p,$gateway);$xid=$x->get_id();
$r=webhook_ppwc(event_ppwc($x,150000,$base.'WRONG',['account_number'=>'000100200399']),$secret);
check_ppwc($r->get_status()===200 && ($r->get_data()['status']??'')==='review' && !fresh_ppwc($xid)->is_paid(),'Wrong account goes to review without paying the order');
$r=webhook_ppwc(event_ppwc($x,150000,$base.'MEMOLESS',['description'=>'']),$secret);
check_ppwc($r->get_status()===200 && ($r->get_data()['status']??'')==='review' && !fresh_ppwc($xid)->is_paid(),'Missing code in signed memo goes to review');
$r=webhook_ppwc(event_ppwc($x,150000,$base.'MULTI',['description'=>$x->get_meta('_ppwc_payment_code').' '.$o->get_meta('_ppwc_payment_code')]),$secret);
check_ppwc($r->get_status()===200 && ($r->get_data()['status']??'')==='review' && !fresh_ppwc($xid)->is_paid(),'Multiple codes stay in review');
echo "WORDPRESS INTEGRATION SMOKE PASSED\n";
