import { describe, expect, it, vi } from 'vitest';
import worker from '../src/worker/index';
import { createOpenApiKeyAdmin } from '../src/worker/open-api';
import { ingestWebhookJson } from '../src/worker/pipeline';
import { extractOrderId } from '../src/worker/parser';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { issueOnLedgerClock } from './helpers/payment-link-clock';
import { run } from '../plugins/pay-personal-commerce/cli.mjs';
import { orderCode } from '../plugins/pay-personal-commerce/connector.mjs';

const orderId = '7001';
const method = 'Chuyển khoản ngân hàng';
const bank = 'VCB';
const account = '0012345678';

async function shop(platform = 'haravan') {
  const haravan = platform === 'haravan';
  const shopify = platform === 'shopify';
  const callio = platform === 'callio';
  const invoice = callio ? 'abcdef0123456789abcdef01' : orderId;
  const DB = createMemoryD1();
  const env = { DB, SESSION_SECRET: 'commerce-test-only', ADMIN_PASSWORD: 'commerce-test-only' };
  const { raw_key } = await createOpenApiKeyAdmin(env, {
    name: 'Commerce test', scopes: ['links:read', 'links:write'],
    allowed_banks: [bank], order_prefixes: [{ haravan: 'PAYH1', shopify: 'PAYT1', callio: 'PAYC1', sapo: 'PAYS1' }[platform]],
  });
  await DB.exec("INSERT INTO bank_accounts (bank_code,bank_bin,bank_name,account_number,account_holder) VALUES ('VCB','970436','Vietcombank','0012345678','DEMO')");
  const config = {
    PP_API_KEY: raw_key, PP_ORIGIN: 'https://pay.example.com', PP_BANK_CODE: bank, PP_ACCOUNT_NUMBER: account,
    SHOP_TRANSFER_METHOD: method, SHOP_PLATFORM: platform, HARAVAN_TOKEN: 'hr-fixture', HARAVAN_SHOP_ID: '123',
    CALLIO_ENV: 'sandbox', CALLIO_CLIENT_ID: '111111111111111111111111', CALLIO_TOKEN: 'test-only', CALLIO_TRANSFER_FIELD: 'method',
    SHOPIFY_SHOP: 'demo', SHOPIFY_ACCESS_TOKEN: 'shopify-fixture',
    SAPO_SHOP: 'demo', SAPO_API_KEY: 'key-fixture', SAPO_API_SECRET: 'secret-fixture',
  };
  const order: Record<string, unknown> = {
    id: 7001, gateway: method, currency: 'VND', total_price: haravan ? 100000 : '100000.00',
    financial_status: 'pending',
    ...(haravan
      ? { created_at: '2021-11-03T00:00:00Z', cancelled_at: null, closed_at: null, gateway_code: 'BANK' }
      : { created_on: '2021-11-03T00:00:00Z', cancelled_on: null, closed_on: null, test: false, payment_gateway_names: [method] }),
  };
  const callioOrder = {
    _id: invoice, client: config.CALLIO_CLIENT_ID, status: 'new', isPayment: false, totalAmount: 100000,
    cancelTime: 0, finishTime: 0, depositAmount: 0, transferAmount: 0, createTime: 1724050101519,
    customFields: [{ key: 'method', val: ['PAY_PERSONAL_VND_TRANSFER'] }],
  };
  const transactions: Record<string, unknown>[] = haravan ? [
    { id: 170, order_id: 7001, amount: 100000, currency: 'VND', gateway: method, kind: 'Pending', status: 'success',
      test: false, authorization: null, payment_details: null, is_cod_gateway: false },
  ] : [];
  const money = (amount: string) => ({ shopMoney: { amount, currencyCode: 'VND' } });
  const graph = {
    id: 'gid://shopify/Order/' + orderId, createdAt: '2021-11-03T00:00:00Z', cancelledAt: null,
    closed: false, test: false, displayFinancialStatus: 'PENDING', currencyCode: 'VND', presentmentCurrencyCode: 'VND',
    paymentGatewayNames: [method], currentTotalPriceSet: money('100000.0'), totalOutstandingSet: money('100000'),
    totalReceivedSet: money('0.0'), transactionsCount: { count: 1, precision: 'EXACT' },
    transactions: [{ manualPaymentGateway: true, formattedGateway: method, gateway: method,
      kind: 'SALE', status: 'PENDING', test: false, amountSet: money('100000.00') }],
  };
  const sent: string[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    const u = new URL(url);
    expect(req.redirect).toBe('error');
    if (u.origin === config.PP_ORIGIN) {
      expect(req.headers.get('Authorization')).toBe('Bearer ' + raw_key);
      sent.push(req.method + ' ' + u.pathname);
      return worker.fetch(req, env);
    }
    if (callio) {
      expect(url).toBe('https://clientapidev.phonenet.io/product-order/' + invoice);
      expect(req.method).toBe('GET');
      expect(req.headers.get('token')).toBe('test-only');
      expect(req.headers.has('Authorization')).toBe(false);
      return Response.json(callioOrder);
    }
    if (shopify) {
      expect(url).toBe('https://demo.myshopify.com/admin/api/2026-10/graphql.json');
      expect(req.method).toBe('POST');
      expect(req.headers.get('X-Shopify-Access-Token')).toBe('shopify-fixture');
      expect(req.headers.has('Authorization')).toBe(false);
      const { query, variables } = await req.json();
      expect(query).toMatch(/^query PaymentReview/);
      expect(query).not.toContain('mutation');
      expect(variables).toEqual({ id: 'gid://shopify/Order/7001' });
      return Response.json({ data: { shop: { myshopifyDomain: 'demo.myshopify.com' }, order: graph } });
    }
    expect(req.method).toBe('GET');
    expect(u.origin).toBe(haravan ? 'https://apis.haravan.com' : 'https://demo.mysapo.net');
    expect(req.headers.get('Authorization')).toBe(haravan ? 'Bearer hr-fixture'
      : 'Basic ' + Buffer.from('key-fixture:secret-fixture').toString('base64'));
    if (haravan && u.pathname === '/com/shop.json') return Response.json({ shop: { id: 123, currency: 'VND' } });
    const base = (haravan ? '/com' : '/admin') + '/orders/' + orderId;
    if (u.pathname === base + '.json') return Response.json({ order });
    expect(u.pathname).toBe(base + '/transactions.json');
    return Response.json({ transactions });
  });
  const invoke = (action: string, wait?: () => Promise<void>) => run([action, invoice], config, { fetchFn, wait });
  const credit = async (code: string, amount: number, ref: string) => {
    const body = { bank_code: bank, account_number: account, amount, order_id: code, reference_code: ref };
    return ingestWebhookJson({ db: DB, env, body, rawBody: JSON.stringify(body) });
  };
  return { DB, config, order, graph, callioOrder, transactions, sent, fetchFn, invoke, credit };
}

describe('Pay Personal → Haravan / Sapo / Shopify / Callio (shop is read-only)', () => {
  it.each(['haravan', 'sapo', 'shopify', 'callio'])('uses the scoped Worker and actual ledger allocation for %s', async platform => {
    const s = await shop(platform);
    expect(await s.invoke('check')).toMatchObject({ state: 'no_link' });
    expect(s.sent.some(m => m.startsWith('POST'))).toBe(false);
    const first = await issueOnLedgerClock(s.DB, () => s.invoke('link'));
    expect(first).toMatchObject({ amount: 100000, state: 'awaiting_payment', currency: 'VND' });
    expect(first.checkout_url).toMatch(/^https:\/\/pay\.example\.com\/pay\/[a-z0-9]+$/);
    expect(extractOrderId('ND: ' + first.order_code)).toBe(first.order_code);
    expect(await s.invoke('link')).toEqual(first);
    expect(s.sent.filter(m => m.startsWith('POST'))).toHaveLength(1);
    const result = await s.invoke('watch', async () => {
      expect((await s.credit(first.order_code, 100000, 'BANK001')).status).toBe('processed');
    });
    expect(result).toMatchObject({ state: 'ready_for_manual_confirmation', matched_tx_id: 1 });
    expect(result).not.toHaveProperty('checkout_url');
    expect(await s.invoke('check')).toEqual(result);
    expect(await s.invoke('link')).toEqual(result);
    expect(await s.DB.prepare('SELECT COUNT(*) FROM payment_links').first('COUNT(*)')).toBe(1);
    expect(JSON.stringify(result)).not.toContain(s.config.PP_API_KEY);
  });

  it.each([{ depositAmount: 1 }, { transferAmount: 1 }, { status: 'cancel' }, { status: 'success' },
    { client: '222222222222222222222222' }, { isPayment: true }, { customFields: [] },
    { customFields: [{ key: 'method', val: ['PAY_PERSONAL_VND_TRANSFER', 'COD'] }] }, { currency: 'USD' }])(
    'refuses ambiguous or ineligible Callio order %j', async change => {
      const s = await shop('callio');
      Object.assign(s.callioOrder, change);
      await expect(s.invoke('link')).rejects.toThrow(/Callio/);
      expect(s.sent).toEqual([]);
    });

  it('withholds the URL when the shop changes during issuance', async () => {
    const s = await shop('sapo');
    const fetchFn = async (url: string, init: RequestInit) => {
      const response = await s.fetchFn(url, init);
      if (init.method === 'POST') s.order.total_price = '90000';
      return response;
    };
    await expect(run(['link', orderId], s.config, { fetchFn })).rejects.toThrow(/hủy link/);
    expect(s.sent.filter(m => m.startsWith('POST'))).toHaveLength(1);
    expect(s.sent.some(m => m.includes('cancel'))).toBe(false);
  });

  it.each(['haravan', 'sapo', 'shopify', 'callio'])('skips Pay Personal for a future-dated %s order', async platform => {
    const s = await shop(platform);
    const future = Date.now() + 3_600_000;
    s.order.created_at = s.order.created_on = s.graph.createdAt = new Date(future).toISOString();
    s.callioOrder.createTime = future;
    await expect(s.invoke('link')).rejects.toThrow();
    expect(s.sent).toEqual([]);
  });

  it.each(['2025-02-29T15:30:00Z', '2024-10-12T15:30:00', 2024])(
    'requires an unambiguous calendar date from the shop: %s', async created => {
      const s = await shop('sapo');
      s.order.created_on = created;
      await expect(s.invoke('link')).rejects.toThrow();
      expect(s.sent).toEqual([]);
    });

  it('accepts leap-day orders with explicit offsets across a UTC date boundary', async () => {
    const s = await shop('haravan');
    s.order.created_at = '2024-02-29T01:00:00.123+07:00';
    expect(await s.invoke('link')).toMatchObject({ state: 'awaiting_payment' });
  });

  it('never treats an automatic, split or foreign-currency Shopify order as a transfer', async () => {
    const s = await shop('shopify');
    s.graph.transactions[0].manualPaymentGateway = false;
    await expect(s.invoke('link')).rejects.toThrow(/thủ công/);
    s.graph.transactions[0].manualPaymentGateway = true;
    s.graph.totalOutstandingSet.shopMoney.amount = '50000';
    await expect(s.invoke('link')).rejects.toThrow(/Tổng tiền/);
    s.graph.totalOutstandingSet.shopMoney.amount = '100000';
    s.graph.presentmentCurrencyCode = 'USD';
    await expect(s.invoke('link')).rejects.toThrow(/VND/);
    expect(s.sent).toEqual([]);
  });

  it('discards partial GraphQL data on errors or mismatched merchant', async () => {
    const s = await shop('shopify');
    const make = (domain: string) => ({ shop: { myshopifyDomain: domain }, order: s.graph });
    s.fetchFn.mockResolvedValueOnce(Response.json({ data: make('demo.myshopify.com'), errors: [{ message: 'partial' }] }));
    await expect(s.invoke('link')).rejects.toThrow(/Shopify/);
    s.fetchFn.mockResolvedValueOnce(Response.json({ data: make('other.myshopify.com') }));
    await expect(s.invoke('link')).rejects.toThrow(/Shopify/);
    expect(s.sent).toEqual([]);
  });

  it('recovers concurrent issuance by reading the one unique link', async () => {
    const s = await shop();
    const [a, b] = await Promise.all([s.invoke('link'), s.invoke('link')]);
    expect(a.checkout_url).toBeTruthy();
    expect(b).toEqual(a);
    expect(await s.DB.prepare('SELECT COUNT(*) FROM payment_links').first('COUNT(*)')).toBe(1);
  });

  it.each([50000, 120000])('does not expose a repeat checkout or confirm a %s VND mismatch', async amount => {
    const s = await shop('sapo');
    const link = await s.invoke('link');
    await s.credit(link.order_code, amount, 'BANK002');
    const result = await s.invoke('check');
    expect(result).toMatchObject({ state: 'review_required', paid_amount: amount });
    expect(result).not.toHaveProperty('checkout_url');
  });

  it('rejects a cancelled, changed or already-paid order before any further checkout', async () => {
    const s = await shop();
    await s.invoke('link');
    s.order.total_price = 105000;
    s.transactions[0].amount = 105000;
    await expect(s.invoke('link')).rejects.toThrow(/Link/);
    s.order.cancelled_at = '2026-04-03';
    await expect(s.invoke('check')).rejects.toThrow(/hủy/);
    s.order.cancelled_at = null;
    s.order.financial_status = 'paid';
    await expect(s.invoke('link')).rejects.toThrow(/thanh toán/);
    expect(s.sent.filter(m => m.startsWith('POST'))).toHaveLength(1);
  });

  it.each([{ currency: 'USD' }, { id: 7002 }, { test: true }, { gateway: 'COD' },
    { total_price: '100000.01' }, { financial_status: 'partially_paid' }, { closed_on: '2026-11-01' }])(
    'rejects an ineligible Sapo order %j', async change => {
      const s = await shop('sapo');
      Object.assign(s.order, change);
      await expect(s.invoke('link')).rejects.toThrow();
      expect(s.sent).toEqual([]);
    });

  it('keeps shop identity, payment method and recipient separate', async () => {
    const s = await shop();
    const before = await s.invoke('link');
    expect(orderCode('haravan', '124', orderId)).not.toEqual(before.order_code);
    expect(orderCode('sapo', '123', orderId)).not.toEqual(before.order_code);
    s.config.HARAVAN_SHOP_ID = '124';
    await expect(s.invoke('check')).rejects.toThrow(/Haravan/);
    s.config.HARAVAN_SHOP_ID = '123';
    s.config.PP_ACCOUNT_NUMBER = '12345678';
    await expect(s.invoke('check')).rejects.toThrow(/Link/);
    s.transactions[0].kind = 'Capture';
    await expect(s.invoke('check')).rejects.toThrow(/Lịch sử/);
  });

  it('withholds paid evidence if receipt identity is removed', async () => {
    const s = await shop();
    const link = await s.invoke('link');
    await s.credit(link.order_code, 100000, 'BANK003');
    await s.DB.exec('UPDATE payment_links SET matched_tx_id=NULL');
    expect(await s.invoke('check')).toMatchObject({ state: 'review_required' });
  });

  it('only sends shop credentials to the configured official origin', async () => {
    const s = await shop('sapo');
    s.config.SAPO_SHOP = 'demo.mysapo.net';
    await expect(s.invoke('link')).rejects.toThrow(/SAPO_SHOP/);
    expect(s.fetchFn).not.toHaveBeenCalled();
  });
});
