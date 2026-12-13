import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { RealtimeHub } from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { createMemoryD1 } from './helpers/d1-sqlite';

async function loginAndGetCookie(env: Env): Promise<string> {
  const res = await worker.fetch(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    }),
    env,
  );
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/pp_session=([^;]+)/);
  if (!match) throw new Error('Missing pp_session cookie');
  return `pp_session=${match[1]}`;
}

describe('SePay Feature Parity (Payment Links, Staff Portal, Pull API, Dynamic QR, Google Sheets)', () => {
  let env: Env;
  let sessionCookie: string;

  beforeEach(async () => {
    env = {
      DB: createMemoryD1(),
      ADMIN_PASSWORD: 'test-admin-password-2026',
      SESSION_SECRET: 'test-session-secret-2026',
      INGEST_SECRET: 'pp_live_test_ingest_key',
      ALLOW_LOCAL_WEBHOOKS: 'false',
      APP_TITLE: 'Pay Personal Shop',
    };
    sessionCookie = await loginAndGetCookie(env);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reconciles Payment Links across partial (underpaid), completed (paid), and overpaid transfers', async () => {
    // Link A: 200,000 VND
    const createA = await worker.fetch(
      new Request('http://localhost/api/payment-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          title: 'Đơn hàng áo thun',
          order_code: 'PAY1001',
          customer_name: 'Anh Minh',
          expected_amount: 200000,
          bank_code: 'ACB',
          account_number: '10203040',
          account_holder: 'NGUYEN VAN A',
          expires_in_minutes: 60,
        }),
      }),
      env,
    );
    expect(createA.status).toBe(201);
    const linkA = ((await createA.json()) as { data: { id: number; slug: string; status: string } }).data;
    expect(linkA.status).toBe('pending');

    // Public checkout shows pending & full remaining amount
    const pub1 = await worker.fetch(new Request(`http://localhost/api/public/pay/${linkA.slug}`), env);
    expect(pub1.status).toBe(200);
    const pub1Json = (await pub1.json()) as {
      data: { status: string; remaining_amount: number; paid_amount: number };
    };
    expect(pub1Json.data.status).toBe('pending');
    expect(pub1Json.data.remaining_amount).toBe(200000);

    // Partial payment: 120,000 VND -> underpaid (remaining 80,000)
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'partial-1',
          sender: 'ACB',
          message: 'ACB: TK 10203040 +120.000 VND ND: PAY1001 coc dot 1',
        }),
      }),
      env,
    );

    const pub2 = await worker.fetch(new Request(`http://localhost/api/public/pay/${linkA.slug}`), env);
    const pub2Json = (await pub2.json()) as {
      data: { status: string; remaining_amount: number; paid_amount: number };
    };
    expect(pub2Json.data.status).toBe('underpaid');
    expect(pub2Json.data.paid_amount).toBe(120000);
    expect(pub2Json.data.remaining_amount).toBe(80000);

    // Second transfer: 80,000 VND -> paid!
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'partial-2',
          sender: 'ACB',
          message: 'ACB: TK 10203040 +80.000 VND ND: PAY1001 thanh toan not',
        }),
      }),
      env,
    );

    const pub3 = await worker.fetch(new Request(`http://localhost/api/public/pay/${linkA.slug}`), env);
    const pub3Json = (await pub3.json()) as {
      data: { status: string; remaining_amount: number; paid_amount: number };
    };
    expect(pub3Json.data.status).toBe('paid');
    expect(pub3Json.data.paid_amount).toBe(200000);
    expect(pub3Json.data.remaining_amount).toBe(0);

    // The masked TPBank account needs a unique saved recipient.
    const account = await worker.fetch(new Request('http://localhost/api/bank-accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ bank_code: 'TPB', account_number: '99887766', account_holder: 'NGUYEN VAN A' }),
    }), env);
    expect(account.status).toBe(201);
    // Link B: 100,000 VND -> customer transfers 150,000 VND -> overpaid!
    const createB = await worker.fetch(
      new Request('http://localhost/api/payment-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          title: 'Đơn hàng cà phê',
          order_code: 'PAY1002',
          expected_amount: 100000,
          bank_code: 'TPB',
          account_number: '99887766',
          account_holder: 'NGUYEN VAN A',
        }),
      }),
      env,
    );
    const linkB = ((await createB.json()) as { data: { slug: string } }).data;

    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'overpay-1',
          sender: 'TPBank',
          message: '(TPBank): 04/12/26;15:00TK: xxxx887766PS:+150.000VNDSD: 2.500.000VNDND: PAY1002',
        }),
      }),
      env,
    );

    const pubB = await worker.fetch(new Request(`http://localhost/api/public/pay/${linkB.slug}`), env);
    const pubBJson = (await pubB.json()) as { data: { status: string; paid_amount: number } };
    expect(pubBJson.data.status).toBe('overpaid');
    expect(pubBJson.data.paid_amount).toBe(150000);

    // Dashboard account_summaries tracks TPB latest_balance = 2,500,000
    const dashRes = await worker.fetch(
      new Request('http://localhost/api/dashboard', { headers: { Cookie: sessionCookie } }),
      env,
    );
    const dashJson = (await dashRes.json()) as {
      data: { account_summaries: Array<{ bank_code: string; latest_balance: number | null }> };
    };
    const tpbSummary = dashJson.data.account_summaries.find((a) => a.bank_code === 'TPB');
    expect(tpbSummary?.latest_balance).toBe(2500000);
  });

  it('isolates Staff Portal feed and WebSocket broadcasts (hides balance_after, raw_data, and debit transactions)', async () => {
    const settingsRes = await worker.fetch(
      new Request('http://localhost/api/settings', { headers: { Cookie: sessionCookie } }),
      env,
    );
    const settingsData = ((await settingsRes.json()) as { data: { staff_viewer_token: string } }).data;
    const staffToken = settingsData.staff_viewer_token;
    expect(staffToken).toMatch(/^stf_/);

    // Disabled by default -> 401
    const disabledRes = await worker.fetch(
      new Request(`http://localhost/api/staff/feed?staff_token=${staffToken}`),
      env,
    );
    expect(disabledRes.status).toBe(401);

    // Enable staff viewer restricted to ACB
    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          staff_viewer_enabled: true,
          staff_allowed_banks: ['ACB'],
        }),
      }),
      env,
    );

    // Ingest ACB credit, ACB debit, and MBBank credit
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'staff-acb-in',
          sender: 'ACB',
          message: 'ACB: TK 10203040 +500.000 VND. So du moi: 9.900.000 VND. ND: DH501',
        }),
      }),
      env,
    );
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'staff-acb-out',
          sender: 'ACB',
          message: 'ACB: TK 10203040 -100.000 VND. So du moi: 9.800.000 VND. ND: Chi tieu ca nhan',
        }),
      }),
      env,
    );
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          event_id: 'staff-mb-in',
          sender: 'MBBank',
          message: 'TK 0123456789|GD: +200,000VND|SD: 5,000,000VND|ND: DH502',
        }),
      }),
      env,
    );

    const feedRes = await worker.fetch(
      new Request(`http://localhost/api/staff/feed?staff_token=${staffToken}`),
      env,
    );
    expect(feedRes.status).toBe(200);
    const feedJson = (await feedRes.json()) as {
      data: {
        transactions: Array<{
          bank_code: string;
          amount: number;
          balance_after: number | null;
          raw_data: string | null;
        }>;
      };
    };
    expect(feedJson.data.transactions).toHaveLength(1);
    expect(feedJson.data.transactions[0].bank_code).toBe('ACB');
    expect(feedJson.data.transactions[0].amount).toBe(500000);
    expect(feedJson.data.transactions[0].balance_after).toBeNull();
    expect(feedJson.data.transactions[0].raw_data).toBeNull();

    // Test tagged RealtimeHub WebSocket role isolation
    const adminMessages: string[] = [];
    const staffMessages: string[] = [];
    const adminWs = { send: (m: string) => adminMessages.push(m), close: () => {} } as unknown as WebSocket;
    const staffWs = { send: (m: string) => staffMessages.push(m), close: () => {} } as unknown as WebSocket;
    const mockState = {
      blockConcurrencyWhile: (fn: () => Promise<void>) => {
        void fn();
      },
      storage: { sql: { exec: () => ({ toArray: () => [] }) } },
      getTags: () => ['admin'],
      getWebSockets: (tag?: string) => (tag === 'staff' ? [staffWs] : tag === 'admin' ? [adminWs] : [adminWs, staffWs]),
    } as unknown as DurableObjectState;
    const hub = new RealtimeHub(mockState, env);

    await hub.broadcastTransaction(
      {
        id: 77,
        order_id: 'DH77',
        reference_code: 'FT77',
        amount: 300000,
        bank_code: 'ACB',
        bank_name: 'ACB',
        account_number: '10203040',
        sender_name: 'KHACH A',
        transaction_type: 'credit',
        transaction_date: new Date().toISOString(),
        description: 'DH77',
        balance_after: 50000000,
        source: 'webhook',
        webhook_status: 'success',
        raw_data: '{"secret":"raw"}',
        created_at: new Date().toISOString(),
      },
      ['ACB'],
    );
    expect(adminMessages).toHaveLength(1);
    expect(staffMessages).toHaveLength(1);
    const adminParsed = JSON.parse(adminMessages[0]) as { transaction: { balance_after: number | null } };
    const staffParsed = JSON.parse(staffMessages[0]) as {
      transaction: { balance_after: number | null; raw_data: string | null };
    };
    expect(adminParsed.transaction.balance_after).toBe(50000000);
    expect(staffParsed.transaction.balance_after).toBeNull();
    expect(staffParsed.transaction.raw_data).toBeNull();
  });

  it('serves dynamic SVG VietQR images on /api/qr/img and SePay-compatible Pull APIs', async () => {
    await worker.fetch(
      new Request('http://localhost/api/bank-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          bank_code: 'TPB',
          account_number: '1234567890',
          account_holder: 'NGUYEN VAN TEST',
          is_default: true,
        }),
      }),
      env,
    );

    const qrRes = await worker.fetch(
      new Request('http://localhost/api/qr/img?bank=TPB&acc=1234567890&amount=150000&des=DH1024'),
      env,
    );
    expect(qrRes.status).toBe(200);
    expect(qrRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await qrRes.text();
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('</svg>');

    const badQrRes = await worker.fetch(
      new Request('http://localhost/api/qr/img?bank=UNKNOWN&acc=bad!'),
      env,
    );
    expect(badQrRes.status).toBe(400);

    // Seed two transactions & query SePay Pull API
    await worker.fetch(
      new Request('http://localhost/api/ingest/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'pp_live_test_ingest_key' },
        body: JSON.stringify({
          id: 5001,
          gateway: 'ACB',
          accountNumber: '10203040',
          transferType: 'in',
          transferAmount: 250000,
          content: 'DH9001 thanh toan',
          referenceCode: 'REF9001',
        }),
      }),
      env,
    );

    const pullRes = await worker.fetch(
      new Request('http://localhost/userapi/transactions/list?account_number=10203040&amount_in=250000', {
        headers: { Authorization: 'Bearer pp_live_test_ingest_key' },
      }),
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullJson = (await pullRes.json()) as {
      status: number;
      messages: { success: boolean };
      transactions: Array<{ id: string; amount_in: string; reference_number: string; code: string }>;
    };
    expect(pullJson.status).toBe(200);
    expect(pullJson.messages.success).toBe(true);
    expect(pullJson.transactions).toHaveLength(1);
    expect(pullJson.transactions[0].amount_in).toBe('250000');
    expect(pullJson.transactions[0].reference_number).toBe('REF9001');
    expect(pullJson.transactions[0].code).toBe('DH9001');

    const detailRes = await worker.fetch(
      new Request(`http://localhost/api/sepay/transactions/details/${pullJson.transactions[0].id}`, {
        headers: { 'X-Api-Key': 'pp_live_test_ingest_key' },
      }),
      env,
    );
    expect(detailRes.status).toBe(200);
  });

  it('follows safe Google Apps Script 302 redirects while blocking SSRF redirects', async () => {
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://script.google.com/macros/s/demo-sheet/exec') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://script.googleusercontent.com/macros/echo?user_content_key=xyz' },
        });
      }
      if (url === 'https://script.googleusercontent.com/macros/echo?user_content_key=xyz') {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url === 'https://script.google.com/macros/s/evil-ssrf/exec') {
        return new Response('', {
          status: 302,
          headers: { Location: 'https://169.254.169.254/latest/meta-data' },
        });
      }
      return origFetch(input);
    });

    // Create Google Sheets rule -> 302 to script.googleusercontent.com succeeds
    const wh1 = await worker.fetch(
      new Request('http://localhost/api/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'Google Sheets Sync',
          url: 'https://script.google.com/macros/s/demo-sheet/exec',
          payload_format: 'sepay',
          auth_type: 'none',
          require_sepay_ack: true,
        }),
      }),
      env,
    );
    const rule1Id = ((await wh1.json()) as { data: { id: number } }).data.id;

    const test1 = await worker.fetch(
      new Request(`http://localhost/api/webhooks/${rule1Id}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({}),
      }),
      env,
    );
    const test1Json = (await test1.json()) as { data: { ok: boolean; status: number } };
    expect(test1Json.data.ok).toBe(true);
    expect(test1Json.data.status).toBe(200);

    // SSRF redirect to link-local metadata IP is blocked
    const wh2 = await worker.fetch(
      new Request('http://localhost/api/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'SSRF Script Redirect',
          url: 'https://script.google.com/macros/s/evil-ssrf/exec',
          payload_format: 'sepay',
          auth_type: 'none',
        }),
      }),
      env,
    );
    const rule2Id = ((await wh2.json()) as { data: { id: number } }).data.id;

    const test2 = await worker.fetch(
      new Request(`http://localhost/api/webhooks/${rule2Id}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({}),
      }),
      env,
    );
    const test2Json = (await test2.json()) as { data: { ok: boolean; error?: string } };
    expect(test2Json.data.ok).toBe(false);
    expect(test2Json.data.error).toContain('Webhook target nội bộ bị chặn');
  });

  it('centralizes default bank account switch & shop/QR/receipt settings across endpoints', async () => {
    // 1. Add two bank accounts
    const acc1Res = await worker.fetch(
      new Request('http://localhost/api/bank-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          bank_code: 'TPB',
          account_number: '11112222',
          account_holder: 'SHOP NAM A',
          default_prefix: 'DH',
          is_default: true,
        }),
      }),
      env,
    );
    expect(acc1Res.status).toBe(201);

    const acc2Res = await worker.fetch(
      new Request('http://localhost/api/bank-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          bank_code: 'VCB',
          account_number: '99998888',
          account_holder: 'SHOP NAM B',
          default_prefix: 'ORD',
          is_default: false,
        }),
      }),
      env,
    );
    expect(acc2Res.status).toBe(201);
    const acc2List = ((await acc2Res.json()) as { data: Array<{ id: number; bank_code: string; is_default: boolean }> }).data;
    const secondAcc = acc2List.find((a) => a.bank_code === 'VCB');
    expect(secondAcc).toBeDefined();

    // 2. Switch default account to VCB
    const defRes = await worker.fetch(
      new Request(`http://localhost/api/bank-accounts/${secondAcc!.id}/default`, {
        method: 'POST',
        headers: { Cookie: sessionCookie },
      }),
      env,
    );
    expect(defRes.status).toBe(200);
    const updatedAccs = ((await defRes.json()) as { data: Array<{ id: number; bank_code: string; is_default: boolean }> }).data;
    expect(updatedAccs[0].bank_code).toBe('VCB');
    expect(updatedAccs[0].is_default).toBe(true);

    // 3. Persist centralized shop, receipt & QR settings
    const putSettingsRes = await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          shop_name: 'Cafe Mộc Sài Gòn',
          shop_phone: '0909888777',
          shop_address: '12 Nguyễn Huệ, Q.1',
          receipt_footer: 'Hẹn gặp lại quý khách!',
          qr_subtitle: 'Quét mã để thanh toán bàn tại quầy',
          qr_preset_tags: ['ban 01', 'ban 02', 'ship cod'],
        }),
      }),
      env,
    );
    expect(putSettingsRes.status).toBe(200);
    const savedSettings = ((await putSettingsRes.json()) as {
      data: {
        shop_name: string;
        shop_phone: string;
        shop_address: string;
        receipt_footer: string;
        qr_subtitle: string;
        qr_preset_tags: string[];
      };
    }).data;
    expect(savedSettings.shop_name).toBe('Cafe Mộc Sài Gòn');
    expect(savedSettings.shop_phone).toBe('0909888777');
    expect(savedSettings.shop_address).toBe('12 Nguyễn Huệ, Q.1');
    expect(savedSettings.receipt_footer).toBe('Hẹn gặp lại quý khách!');
    expect(savedSettings.qr_subtitle).toBe('Quét mã để thanh toán bàn tại quầy');
    expect(savedSettings.qr_preset_tags).toEqual(['BAN 01', 'BAN 02', 'SHIP COD']);

    // 4. Verify public checkout link picks up centralized shop_name as app_title
    const linkRes = await worker.fetch(
      new Request('http://localhost/api/payment-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          title: 'Ly Cà Phê Sữa',
          order_code: 'CAFE01',
          expected_amount: 45000,
          bank_code: 'VCB',
          account_number: '99998888',
          account_holder: 'SHOP NAM B',
        }),
      }),
      env,
    );
    expect(linkRes.status).toBe(201);
    const slug = ((await linkRes.json()) as { data: { slug: string } }).data.slug;

    const publicRes = await worker.fetch(new Request(`http://localhost/api/public/pay/${slug}`), env);
    expect(publicRes.status).toBe(200);
    const publicJson = (await publicRes.json()) as { data: { app_title: string } };
    expect(publicJson.data.app_title).toBe('Cafe Mộc Sài Gòn');
  });
});
