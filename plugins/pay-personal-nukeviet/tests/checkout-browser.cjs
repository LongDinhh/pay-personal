// Optional local regression. PHP renders the real headers/markup, Playwright intercepts
// both fake HTTPS origins. No bank, real credentials or third-party requests.
const { strict: assert } = require('node:assert');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium } = require('playwright');

async function test() {
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const local = '127.0.0.1:' + socket.address().port;
    socket.close();
    await once(socket, 'close');
    const php = spawn(process.env.PHP_BIN || 'php',
        [...process.argv.slice(2), '-S', local, 'checkout-page.php'], {
            cwd: __dirname, env: { ...process.env, PPNV_LOCAL_BROWSER_TEST: '1' },
            stdio: ['ignore', 'ignore', 'inherit']
        });
    const shop = 'https://shop.example.test';
    const payments = [];
    const confirmations = [];
    const errors = [];
    let browser;
    try {
        for (let attempt = 0; attempt < 40; attempt++) {
            if (php.exitCode !== null) throw new Error('PHP exited');
            if (await fetch('http://' + local).then(r => r.ok, () => false)) break;
            await wait(100);
        }
        browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        context.setDefaultTimeout(5000);
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: shop });
        const routeFixture = async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.origin === shop && url.pathname === '/checkout' && req.method() === 'GET') {
                const res = await fetch('http://' + local + '/' + url.search);
                const headers = {};
                for (const h of ['content-type', 'cache-control', 'content-security-policy', 'referrer-policy']) {
                    headers[h] = res.headers.get(h) || '';
                }
                return route.fulfill({ status: res.status, body: await res.text(), headers });
            }
            if (url.origin === shop && url.pathname === '/wallet' && req.method() === 'POST') {
                confirmations.push(req);
            } else if (url.origin === 'https://pay.example.test' && url.pathname === '/pay/abcdef123456') {
                payments.push(req);
            } else {
                errors.push(req.method() + ' ' + url.pathname);
                return route.abort();
            }
            return route.fulfill({ status: 200, body: 'Offline test' });
        };
        await context.route('**/*', routeFixture);

        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        const open = mode => page.goto(shop + '/checkout?mode=' + mode);
        const qr = page.getByRole('link', { name: 'Mở mã VietQR' });
        const verify = page.getByRole('button', { name: 'Kiểm tra thanh toán' });
        const copy = page.getByRole('button', { name: 'Sao chép số tiền' });

        const res = await open('pending');
        assert.match(res.headers()['content-security-policy'], /script-src 'nonce-[^']+'/);
        assert.match(res.headers()['cache-control'], /no-store/);
        assert.equal(await qr.isVisible(), true);
        for (const width of [320, 390, 1280]) {
            await page.setViewportSize({ width, height: 844 });
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            assert(await page.locator('button,a,summary').evaluateAll(nodes =>
                nodes.every(el => el.getBoundingClientRect().height >= 44)));
        }
        await copy.click();
        await page.getByText('Đã sao chép số tiền.').waitFor();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '145000');
        await page.getByRole('button', { name: 'Sao chép nội dung' }).click();
        await page.getByText('Đã sao chép nội dung.').waitFor();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.locator('code').textContent());

        await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(); });
        await copy.click();
        assert.equal(await page.locator('#feedback input').inputValue(), '145000');
        const [tab] = await Promise.all([context.waitForEvent('page'), qr.click()]);
        await tab.waitForLoadState();
        assert.equal(await tab.evaluate(() => window.opener === null), true);
        assert.equal(payments.length, 1);
        assert.equal(payments[0].headers().referer, undefined);
        await tab.close();

        await page.clock.install();
        await open('pending');
        await page.clock.fastForward(31 * 60 * 1000);
        assert.equal(await qr.isVisible(), false);
        assert.equal(await copy.isVisible(), false);
        assert.equal(await verify.isVisible(), true);
        for (const mode of ['expired', 'partial', 'paid']) {
            await open(mode);
            assert.equal(await page.locator('a, [data-value]').count(), 0);
            assert.equal(await verify.isVisible(), true);
        }
        assert.equal(confirmations.length, 0);
        await verify.click();
        await page.waitForURL(shop + '/wallet?*');
        assert.equal(confirmations.length, 1);
        // Page-wide no-referrer would send Origin:null and a native NukeViet 403.
        assert.equal(confirmations[0].headers().origin, shop);
        assert.equal(confirmations[0].headers().referer, shop + '/');
        assert.match(confirmations[0].postData(), /^ppnv=88\.[a-z0-9]+\.[a-f0-9]{64}$/);
        const plain = await browser.newContext({ javaScriptEnabled: false });
        plain.setDefaultTimeout(5000);
        await plain.route('**/*', routeFixture);
        const fallback = await plain.newPage();
        await fallback.goto(shop + '/checkout?mode=pending');
        assert.equal(await fallback.locator('a').isVisible(), true);
        assert.equal(await fallback.locator('[data-value]:visible').count(), 0);
        await fallback.getByRole('button', { name: 'Kiểm tra thanh toán' }).click();
        await fallback.waitForURL(shop + '/wallet?*');
        assert.equal(confirmations.length, 2);
        assert.equal(confirmations[1].headers().origin, shop);
        assert.deepEqual(errors, []);
        console.log('PASS: mobile layout, copy fallback, QR tab, expiry, review, manual Wallet POST with/without JS.');
    } finally {
        php.kill();
        await browser?.close();
    }
}

test().catch(err => { console.error(err); process.exitCode = 1; });
