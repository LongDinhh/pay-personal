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
    // no-referrer on the document yields Origin: null on native POST (CMS 403).
    // Send just the origin to Wallet. The external link opts out separately.
    header('Referrer-Policy: strict-origin');
    header('Cache-Control: private, no-store');
    // No external assets. Only this response's styles and clipboard helper can run.
    $nonce = base64_encode(random_bytes(20));
    header("Content-Security-Policy: default-src 'none'; base-uri 'none'; style-src 'nonce-$nonce'; script-src 'nonce-$nonce'; form-action 'self'; frame-ancestors 'none'");
} catch (Throwable $e) {
    $url = '';
    $error = 'Không mở được trang chuyển khoản. Kiểm tra tài khoản đăng nhập và đơn Shops bằng VND. Nếu đã chuyển, liên hệ cửa hàng, không chuyển lại.';
    return;
}
?>
<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Thanh toán đơn hàng · Pay Personal</title>
<style nonce="<?= $nonce ?>">
* {box-sizing:border-box}
[hidden] {display:none!important}
body {margin:0;background:#edf4f6;color:#16354a;font:1rem/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
main {max-width:33rem;margin:clamp(1rem,5vh,4rem) auto;background:#fff;box-shadow:0 6px 30px #173c5212;border:1px solid #d5e2e9;border-radius:1.25rem}
header {padding:1.35rem 1.5rem .8rem}
.brand,h2,button,a {display:flex;align-items:center;gap:.5rem}
.brand {color:#076451;font-size:.925rem;font-weight:750}
svg {width:1.2rem;height:1.2rem;flex:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round;stroke-linecap:round;fill:none}
h1 {font-size:1.45rem;margin:.45rem 0 0}
dl {background:#eff8f6;margin:0 1.5rem;padding:.85rem 1rem;border-radius:.9rem}
dt,small {color:#405c6b;font-size:.875rem}
dd {display:flex;align-items:center;justify-content:space-between;gap:.25rem;margin:0;color:#104d48}
dd+dt {border-top:1px solid #cbdfda;margin-top:.5rem;padding-top:.7rem}
strong {font-size:1.75rem;letter-spacing:-.025em}
code {font:600 .96rem/1.45 ui-monospace,monospace;user-select:all}
section {padding:1.15rem 1.5rem .6rem}
section:last-child {padding-bottom:1rem}
.pending #verify {border-top:1px solid #d7e3e7}
h2 {margin:0;font-size:1.075rem}
h2 span {background:#e0f1ed;color:#09574d;border-radius:50%;font-size:.875rem;line-height:1.6rem;text-align:center;width:1.6rem;flex:none}
.review h2 span {display:none}
p {color:#405669;font-size:.94rem;margin:.4rem 0 0}
.warning {color:#81480b;font-weight:600}
button,a,summary {cursor:pointer;touch-action:manipulation}
button,a {font:inherit;font-weight:650;justify-content:center;border-radius:.7rem;min-height:3rem;line-height:1.3}
button[data-value] {padding:.5rem;min-height:44px;min-width:44px;flex:none;font-size:.875rem;gap:.25rem;background:transparent;color:#085a50;border:0}
button[data-value]:hover {background:#d9eee9}
a,button[type="submit"] {width:100%;padding:.65rem 1rem;border:1.5px solid #096655;margin-top:.8rem;background:#096655;color:white;text-decoration:none}
.pending button[type="submit"] {background:white;color:#055949}
a:hover,button[type="submit"]:hover {background:#08493e;color:#fff}
button:disabled {opacity:.75;cursor:wait}
:focus-visible {outline:3px solid #144eae;outline-offset:2px}
small {display:block;text-align:center;margin-top:.35rem}
summary {font-size:.9rem;color:#095b75;font-weight:600;padding:.7rem 0;min-height:44px}
details p {margin:0 0 .6rem}
#feedback:not(:empty) {color:#09574d;text-align:center;margin:.6rem 1.5rem 0;font-size:.94rem}
#feedback input {display:block;width:100%;min-height:44px;font:inherit;color:inherit}
@media(max-width:35rem) {
    main {border:0;border-radius:0;margin:0 auto;min-height:100vh}
    header,section {padding-inline:1rem}
    header {padding-top:1rem}
    dl {margin-inline:1rem;padding:.65rem .75rem}
    button[data-value] span {display:none}
    section {padding-top:1rem;padding-bottom:.35rem}
}
@media(max-width:23rem) {code {font-size:.875rem}}
</style>
</head>
<body>
<?= $html ?>
<script nonce="<?= $nonce ?>">
// Enhancement only: no fetch, automatic submit or client-side payment decision.
const page = document.querySelector('main');
const feedback = document.querySelector('#feedback');
const buttons = page.querySelectorAll('[data-value]');
for (const button of buttons) {
    button.hidden = false;
    button.addEventListener('click', async () => {
        const label = button.getAttribute('aria-label').slice('Sao chép '.length);
        try {
            await navigator.clipboard.writeText(button.dataset.value);
            feedback.textContent = 'Đã sao chép ' + label + '.';
        } catch {
            feedback.textContent = 'Nhấn giữ hoặc dùng Ctrl+C để sao chép ' + label + ':';
            const field = document.createElement('input');
            field.readOnly = true;
            field.value = button.dataset.value;
            field.setAttribute('aria-label', label);
            feedback.append(field);
            field.focus();
            field.select();
        }
    });
}
const pay = document.querySelector('#pay');
if (pay) {
    // The server's remaining lifetime, not the phone's local time zone.
    const deadline = Date.now() + Number(pay.dataset.remaining);
    const expire = () => {
        if (Date.now() < deadline) return;
        pay.hidden = true;
        page.className = 'review';
        buttons.forEach(button => button.hidden = true);
        feedback.textContent = '';
        document.querySelector('#notice').textContent = 'Mã QR đã hết hạn. Nếu đã chuyển, hãy kiểm tra bên dưới. Nếu chưa chuyển, liên hệ cửa hàng.';
    };
    setTimeout(expire, Number(pay.dataset.remaining));
    document.addEventListener('visibilitychange', expire);
    window.addEventListener('pageshow', expire);
    pay.querySelector('a').addEventListener('click', event => {
        expire();
        if (pay.hidden) event.preventDefault();
    });
}
const form = page.querySelector('form');
const submit = form.querySelector('button');
form.addEventListener('submit', event => {
    if (submit.disabled) return event.preventDefault();
    submit.disabled = true;
    submit.textContent = 'Đang kiểm tra…';
});
window.addEventListener('pageshow', () => {
    submit.disabled = false;
    submit.textContent = 'Kiểm tra thanh toán';
});
</script>
</body>
</html>
<?php exit;
