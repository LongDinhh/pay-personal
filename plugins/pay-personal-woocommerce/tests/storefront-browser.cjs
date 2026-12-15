/**
 * Optional isolated UI smoke: node tests/storefront-browser.cjs
 * Requires Playwright + local Chromium and PHP; set CHROME_BIN and PHP_BIN as needed.
 * No actual checkout, WordPress, keys, email transport or network access.
 */
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const asset = name => fs.readFileSync(path.join(__dirname, '..', 'assets', name), 'utf8');
const markup = execFileSync(process.env.PHP_BIN || 'php', [path.join(__dirname, 'storefront-test.php'), '--html'], { encoding: 'utf8' });
const walletMarkup = execFileSync(process.env.PHP_BIN || 'php', [path.join(__dirname, 'storefront-test.php'), '--wallet-html'], { encoding: 'utf8' });
const origin = 'https://shop.example';
const key = 'wc_order_synthetic_key';
const source = origin + '/order-received/42/?key=' + key;
const expires = Number(markup.match(/data-expires="(\d+)"/)[1]);
const due = markup.match(/data-now="(\d+)"/)[1];
const expected = '00020101021238540010A00000072701240006970436011000012367890208QRIBFTTA530370454061500005802VN62220818PP000000004212345663047AAF';

const win = {};
vm.runInNewContext(asset('vietqr.js'), { window: win });
assert.equal(win.PPWCVietQR.payload('970436','0001236789',150000,'PP0000000042123456'), expected);
assert.throws(() => win.PPWCVietQR.payload('970436','0001236789',1.5,'PP0000000042123456'));
let integration;
vm.runInNewContext(asset('blocks.js'), { window: {
  wp: { element: { createElement: (...args) => args }, htmlEntities: { decodeEntities: String } },
  wc: {
    wcSettings: { getSetting: name => name === 'pay_personal_data' ? { title: 'Pay Personal', description: 'VietQR' } : null },
    wcBlocksRegistry: { registerPaymentMethod: def => { integration = def; } },
  },
}});
assert.equal(integration.name, 'pay_personal');
assert.equal(integration.canMakePayment({cartTotals:{currency_code:'VND'}}), true);
assert.equal(integration.canMakePayment({cartTotals:{currency_code:'USD'}}), false);

const methods = [];
vm.runInNewContext(asset('blocks.js'), { window: {
  ppwcMethodIds: ['pay_personal_counter2', 'pay_personal_wallet1', 'pay_personal_counter2', 'other'],
  wp: { element: { createElement: (...args) => args }, htmlEntities: { decodeEntities: String } },
  wc: {
    wcSettings: { getSetting: name => ({ title: name, description: 'test' }) },
    wcBlocksRegistry: { registerPaymentMethod: def => { methods.push(def); } },
  },
}});
assert.deepEqual(methods.map(m => m.paymentMethodId), ['pay_personal_counter2', 'pay_personal_wallet1']);

(async () => {
  const browser = await chromium.launch({ headless:true, executablePath: process.env.CHROME_BIN || undefined });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    let loads = 0;
    const requests = [], unexpected = [], errors = [];
    const scripts = ['vendor/qr.js', 'vietqr.js', 'storefront.js'];
    await ctx.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) { unexpected.push(url.origin); return route.abort(); }
      if (url.pathname === '/order-received/42/') {
        loads++;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
          '<!DOCTYPE html><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<style>' + asset('storefront.css') + '</style><header style="height:700px">Test shop</header>' +
          markup + '<footer style="height:900px">Order details</footer>' +
          scripts.map(name => '<script src="/' + name + '"></script>').join('') });
      }
      if (scripts.includes(url.pathname.slice(1))) return route.fulfill({ contentType:'application/javascript', body: asset(url.pathname.slice(1)) });
      if (url.pathname === '/wp-json/pay-personal/v1/status') {
        requests.push({ url: req.url(), method: req.method(), body: req.postDataJSON(), headers: await req.allHeaders() });
        const partial = requests.length === 1;
        return route.fulfill({ json: {
          state: partial ? 'partial' : 'paid', remaining_vnd: partial ? 50000 : 0,
          expires_at: partial ? expires : 0, server_now: Number(due) + 3,
        } });
      }
      unexpected.push(url.pathname);
      return route.abort();
    });
    const page = await ctx.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(source + '#ppwc-payment');
    await page.locator('[data-ppwc-qr] canvas').waitFor({state:'visible'});
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    const firstView = await page.locator('#ppwc-payment').evaluate(panel => {
      const box = css => panel.querySelector(css).getBoundingClientRect();
      return box('h2').top >= 0 && box('canvas').bottom <= innerHeight &&
        box('[data-ppwc-copy="amount"]').bottom <= innerHeight && box('[data-ppwc-copy="amount"]').height >= 44;
    });
    assert.ok(firstView, 'checkout fragment reaches amount, copy and QR despite a large theme header');
    const qr = () => page.locator('canvas').evaluate(canvas => canvas.toDataURL());
    const first = await qr();
    assert.ok(first.startsWith('data:image/png;base64,'));
    assert.ok((await page.locator('[data-ppwc-timer]').textContent()).includes('Còn'));
    if (process.env.JSQR_PATH) {
      const decode = require(process.env.JSQR_PATH);
      const pixels = await page.locator('canvas').evaluate(c => {
        const image = c.getContext('2d').getImageData(0,0,c.width,c.height);
        return { size: c.width, b64: btoa(Array.from(image.data, n => String.fromCharCode(n)).join('')) };
      });
      const text = decode(new Uint8ClampedArray(Buffer.from(pixels.b64, 'base64')), pixels.size, pixels.size);
      assert.equal(text.data, expected);
      console.log('VietQR: the rendered canvas independently decodes to the Pay Personal test vector.');
    }
    await page.locator('[data-state="partial"]').waitFor({ timeout: 12000 });
    assert.notEqual(await qr(), first);
    assert.equal(await page.locator('[data-ppwc-copy="amount"]').getAttribute('data-value'), '50000');
    await page.locator('[data-state="paid"]').waitFor({ timeout: 12000 });
    assert.equal(await page.locator('[data-ppwc-title]').textContent(), 'Đã thanh toán');
    assert.equal(await page.locator('[data-ppwc-timer],canvas,[data-ppwc-copy]').count(), 0);
    await page.waitForTimeout(3000); // beyond next normal poll; paid must stop timers
    assert.equal(await page.locator('[data-ppwc-refresh]').count(), 0);
    assert.equal(loads, 1);
    assert.equal(requests.length, 2);
    for (const req of requests) {
      assert.deepEqual(req.body, { order_id: 42 });
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-ppwc-order-key'], key);
      assert.equal(req.headers.referer, undefined);
      assert.equal(req.url, origin + '/wp-json/pay-personal/v1/status');
    }
    // Simulate the same order returning from a bank app. No synthetic 'paid' submission.
    const mobile = await ctx.newPage();
    mobile.on('pageerror', err => errors.push(err.message));
    await mobile.setViewportSize({width:320,height:640});
    const checks = [];
    await mobile.route(origin + '/wp-json/pay-personal/v1/status', async route => {
      const request = route.request();
      checks.push({body:request.postDataJSON(), key:request.headers()['x-ppwc-order-key']});
      if (checks.length === 1) {
        return route.fulfill({json:{state:'partial',remaining_vnd:70000,expires_at:expires,server_now:Number(due)+6}});
      }
      return route.fulfill({status:503,body:''});
    });
    await mobile.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
    });
    await mobile.goto(source + '#ppwc-payment');
    await mobile.locator('canvas').waitFor();
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= 320 &&
      document.querySelector('canvas').getBoundingClientRect().bottom <= innerHeight));
    await mobile.locator('[data-ppwc-copy="amount"]').click();
    const digits = mobile.locator('.ppwc-amount input[readonly]');
    assert.deepEqual(await digits.evaluate(input => [input.value, input.selectionStart, input.selectionEnd]), ['150000', 0, 6]);
    await mobile.locator('[data-ppwc-copy="code"]').click();
    assert.equal(await digits.count(), 0);
    assert.equal(await mobile.evaluate(() => window.getSelection().toString()), 'PP0000000042123456');
    await mobile.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
    assert.equal(await mobile.locator('[data-ppwc-details]').isVisible(), false);
    await mobile.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await mobile.locator('[data-state="partial"]').waitFor();
    assert.equal(await mobile.locator('[data-ppwc-copy="amount"]').getAttribute('data-value'), '70000');
    await mobile.locator('[data-ppwc-refresh]').click();
    await mobile.locator('[data-state="checking"]').waitFor();
    assert.equal(await mobile.locator('[data-ppwc-details]').isVisible(), false);
    assert.equal(await mobile.locator('[data-ppwc-refresh]').isDisabled(), true);
    assert.deepEqual(checks, [{body:{order_id:42},key}, {body:{order_id:42},key}]);
    await mobile.close();
    const walletPage = await ctx.newPage();
    walletPage.on('pageerror', err => errors.push(err.message));
    await walletPage.route(source, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>' + asset('storefront.css') + '</style>' + walletMarkup + '<script src="/storefront.js"></script>' }));
    await walletPage.goto(source);
    assert.equal(await walletPage.locator('canvas,[data-ppwc-qr],[data-ppwc-download]').count(), 0);
    assert.equal(await walletPage.locator('[data-ppwc-copy="number"]').isVisible(), true);
    assert.ok((await walletPage.locator('[data-ppwc-message]').textContent()).includes('thủ công'));
    assert.ok(!(await walletPage.locator('body').textContent()).includes('VietQR'));
    assert.ok((await walletPage.locator('[data-ppwc-timer]').textContent()).includes('Còn'));
    await walletPage.close();
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('Storefront UI: multi Blocks, 320/390px, fragment, fallback copy, app switch, read-only refresh + 503, manual wallet without QR, local bank QR, partial amount, paid without reload, no polling after paid, no external requests: passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
