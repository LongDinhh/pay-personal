// Server-side only. The shop transports below deliberately have no write method.
import { createHash } from 'node:crypto';

export class ConnectorError extends Error {}

function requireThat(ok, message) {
  if (!ok) throw new ConnectorError(message);
}

function id(value) {
  return typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
}

function parseVnd(value) {
  if (typeof value === 'string' && /^[1-9]\d{0,10}(?:\.0{1,4})?$/.test(value)) value = Number(value);
  requireThat(Number.isSafeInteger(value) && value > 0 && value <= 10_000_000_000, 'Số tiền VND không hợp lệ.');
  return value;
}

function setting(env, key) {
  const value = env[key]?.trim();
  requireThat(value && !/[\r\n]/.test(value), 'Thiếu hoặc sai cấu hình: ' + key);
  return value;
}

export function payConfig(env) {
  const origin = setting(env, 'PP_ORIGIN').replace(/\/$/, '');
  requireThat(URL.canParse(origin) && origin.startsWith('https://') && new URL(origin).origin === origin,
    'PP_ORIGIN phải là địa chỉ HTTPS gốc, không kèm đường dẫn.');
  const bank = setting(env, 'PP_BANK_CODE').toUpperCase();
  const account = setting(env, 'PP_ACCOUNT_NUMBER');
  const apiKey = setting(env, 'PP_API_KEY');
  requireThat(/^[A-Z0-9]{2,16}$/.test(bank) && /^\d{1,30}$/.test(account) && apiKey.startsWith('ppk_'),
    'Kiểm tra cấu hình ngân hàng hoặc API key Pay Personal.');
  return { origin, bank, account, apiKey };
}

export function configFromEnv(env) {
  const platform = setting(env, 'SHOP_PLATFORM');
  if (platform === 'callio') {
    const client = setting(env, 'CALLIO_CLIENT_ID');
    const stage = setting(env, 'CALLIO_ENV');
    requireThat(/^[0-9a-f]{24}$/.test(client) && ['sandbox', 'production'].includes(stage),
      'Cần CALLIO_CLIENT_ID và CALLIO_ENV (sandbox hoặc production).');
    return { ...payConfig(env), platform, client, shop: stage + ':' + client, token: setting(env, 'CALLIO_TOKEN'),
      transferField: setting(env, 'CALLIO_TRANSFER_FIELD'),
      shopOrigin: stage === 'sandbox' ? 'https://clientapidev.phonenet.io' : 'https://clientapi.phonenet.io' };
  }
  requireThat(['haravan', 'sapo', 'shopify'].includes(platform), 'SHOP_PLATFORM: haravan, sapo, shopify hoặc callio.');
  const gateway = setting(env, 'SHOP_TRANSFER_METHOD');
  requireThat(/chuyển khoản|chuyen khoan|vietqr|bank transfer/i.test(gateway)
    && !/\bcod\b|cash on delivery|khi nhận|khi giao/i.test(gateway), 'Chỉ dùng phương thức chuyển khoản ngân hàng.');
  const cfg = { ...payConfig(env), platform, gateway };
  if (platform === 'haravan') {
    const shop = setting(env, 'HARAVAN_SHOP_ID');
    requireThat(id(shop), 'HARAVAN_SHOP_ID phải là ID số của cửa hàng.');
    return { ...cfg, shop, shopOrigin: 'https://apis.haravan.com/com',
      authorization: 'Bearer ' + setting(env, 'HARAVAN_TOKEN') };
  }
  if (platform === 'shopify') {
    const shop = setting(env, 'SHOPIFY_SHOP').toLowerCase();
    requireThat(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(shop), 'SHOPIFY_SHOP chỉ nhận phần tên trước .myshopify.com.');
    return { ...cfg, shop, shopOrigin: 'https://' + shop + '.myshopify.com', token: setting(env, 'SHOPIFY_ACCESS_TOKEN') };
  }
  const shop = setting(env, 'SAPO_SHOP').toLowerCase();
  requireThat(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(shop), 'SAPO_SHOP chỉ nhận phần tên trước .mysapo.net.');
  const pair = setting(env, 'SAPO_API_KEY') + ':' + setting(env, 'SAPO_API_SECRET');
  return { ...cfg, shop, shopOrigin: 'https://' + shop + '.mysapo.net/admin',
    authorization: 'Basic ' + Buffer.from(pair).toString('base64') };
}

export function orderCode(platform, shop, orderId) {
  // Include the shop and platform, but NOT price or bank: an edit must not issue a second code.
  const digest = createHash('sha256').update([platform, shop, orderId].join(':')).digest('hex');
  const prefix = { haravan: 'PAYH1', sapo: 'PAYS1', shopify: 'PAYT1', hostbill: 'PAYB1', callio: 'PAYC1' }[platform];
  return prefix + digest.slice(0, 18).toUpperCase();
}

async function request(fetchFn, url, authorization, service, body, allowed = [200]) {
  const headers = { Accept: 'application/json', Authorization: authorization };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetchFn(url, {
    method: body ? 'POST' : 'GET', headers, redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(12_000), body: body ? JSON.stringify(body) : undefined,
  });
  requireThat(allowed.includes(response.status), service + ': HTTP ' + response.status);
  if (response.status === 404 || response.status === 409) return null;
  const json = await response.json();
  requireThat(json && typeof json === 'object', service + ': dữ liệu không hợp lệ.');
  return json;
}

// Shopify GraphQL uses POST even for a read. There is no mutation document or generic operation input.
const shopifyQuery = [
  'query PaymentReview($id: ID!) {',
  '  shop { myshopifyDomain }',
  '  order(id: $id) {',
  '    id createdAt cancelledAt closed test displayFinancialStatus paymentGatewayNames',
  '    currencyCode presentmentCurrencyCode',
  '    currentTotalPriceSet { shopMoney { amount currencyCode } }',
  '    totalOutstandingSet { shopMoney { amount currencyCode } }',
  '    totalReceivedSet { shopMoney { amount currencyCode } }',
  '    transactionsCount { count precision }',
  '    transactions(first: 2) {',
  '      manualPaymentGateway formattedGateway gateway kind status test',
  '      amountSet { shopMoney { amount currencyCode } }',
  '    }',
  '  }',
  '}',
].join('\n');

async function readShopifyOrder(cfg, orderId, fetchFn) {
  const gid = 'gid://shopify/Order/' + orderId;
  const response = await fetchFn(cfg.shopOrigin + '/admin/api/2026-10/graphql.json', {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
    headers: { 'X-Shopify-Access-Token': cfg.token, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: shopifyQuery, variables: { id: gid } }),
  });
  requireThat(response.status === 200, 'Shopify: HTTP ' + response.status);
  const { errors, data } = await response.json();
  requireThat((errors == null || (Array.isArray(errors) && !errors.length))
    && data?.shop?.myshopifyDomain === cfg.shop + '.myshopify.com', 'Shopify không trả đủ dữ liệu hoặc sai shop.');
  const order = data.order;
  const created = dateMs(order?.createdAt);
  requireThat(order?.id === gid && order.test === false && order.cancelledAt === null && order.closed === false
    && order.displayFinancialStatus === 'PENDING' && Number.isFinite(created)
    && order.currencyCode === 'VND' && order.presentmentCurrencyCode === 'VND',
    'Cần đơn Shopify đang mở, chờ thanh toán toàn bộ bằng VND.');
  const methods = order.paymentGatewayNames;
  const tx = order.transactions?.[0];
  requireThat(Array.isArray(methods) && methods.length === 1 && methods[0] === cfg.gateway
    && order.transactionsCount?.precision === 'EXACT' && order.transactionsCount.count === 1
    && Array.isArray(order.transactions) && order.transactions.length === 1 && tx?.manualPaymentGateway === true
    && tx.test === false && tx.kind === 'SALE' && tx.status === 'PENDING'
    && [tx.gateway, tx.formattedGateway].includes(cfg.gateway), 'Cần đúng một giao dịch chuyển khoản thủ công đang chờ.');
  const amount = parseVnd(order.currentTotalPriceSet?.shopMoney?.amount);
  const received = order.totalReceivedSet?.shopMoney;
  requireThat(received?.currencyCode === 'VND' && typeof received.amount === 'string' && /^0(?:\.0+)?$/.test(received.amount)
    && [order.currentTotalPriceSet, order.totalOutstandingSet, tx.amountSet].every(v =>
      v?.shopMoney?.currencyCode === 'VND' && parseVnd(v.shopMoney.amount) === amount),
    'Tổng tiền, khoản đang chờ và số còn thiếu của đơn Shopify phải bằng nhau.');
  return { amount, created };
}

// Callio ProductOrder has no contract for currency or gateway. Require a merchant's
// explicit, order-level VND transfer designation, never infer it from a zero balance.
async function readCallioOrder(cfg, orderId, fetchFn) {
  const response = await fetchFn(cfg.shopOrigin + '/product-order/' + orderId, {
    method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
    headers: { token: cfg.token, Accept: 'application/json' },
  });
  requireThat(response.status === 200, 'Callio: HTTP ' + response.status);
  const order = await response.json();
  requireThat(order?._id === orderId && order.client === cfg.client
    && ['new', 'confirmed'].includes(order.status) && order.cancelTime === 0 && order.finishTime === 0
    && order.isPayment === false && order.depositAmount === 0 && order.transferAmount === 0
    && Number.isSafeInteger(order.createTime) && order.createTime >= 1_000_000_000_000
    && order.createTime <= Date.now() + 30_000, 'Sai đơn Callio, đơn không còn mở hoặc đã thu tiền.');
  const fields = Array.isArray(order.customFields) ? order.customFields.filter(f => f?.key === cfg.transferField) : [];
  requireThat(fields.length === 1 && Array.isArray(fields[0].val) && fields[0].val.length === 1
    && fields[0].val[0] === 'PAY_PERSONAL_VND_TRANSFER'
    && (order.currency === undefined || order.currency === 'VND')
    && order.paymentMethod == null && order.test !== true, 'Đơn Callio thiếu xác nhận chuyển khoản VND duy nhất.');
  return { amount: parseVnd(order.totalAmount), created: order.createTime };
}

async function readOrder(cfg, orderId, fetchFn) {
  if (cfg.platform === 'callio') return readCallioOrder(cfg, orderId, fetchFn);
  if (cfg.platform === 'shopify') return readShopifyOrder(cfg, orderId, fetchFn);
  const get = (path) => request(fetchFn, cfg.shopOrigin + path, cfg.authorization, cfg.platform);
  const haravan = cfg.platform === 'haravan';
  if (haravan) {
    const { shop } = await get('/shop.json');
    requireThat(id(shop?.id) && String(shop.id) === cfg.shop && shop.currency === 'VND', 'Sai cửa hàng Haravan hoặc tiền tệ.');
  }
  const path = '/orders/' + orderId;
  const fields = haravan ? 'created_at,cancelled_at,closed_at,gateway_code' : 'created_on,cancelled_on,closed_on,test,payment_gateway_names';
  const { order } = await get(path + '.json?fields=id,currency,total_price,financial_status,gateway,' + fields);
  requireThat(id(order?.id) && String(order.id) === orderId && order.currency === 'VND', 'Sai đơn hàng hoặc tiền tệ.');
  const created = dateMs(haravan ? order.created_at : order.created_on);
  const closed = haravan ? order.closed_at : order.closed_on;
  const cancelled = haravan ? order.cancelled_at : order.cancelled_on;
  requireThat(Number.isFinite(created) && closed === null && cancelled === null && order.test !== true
    && (haravan || order.test === false), 'Đơn thử, đã đóng, đã hủy hoặc thiếu trạng thái.');
  requireThat(order.financial_status === 'pending', 'Đơn không còn chờ thanh toán toàn bộ. Kiểm tra trên shop.');
  const methods = order.payment_gateway_names;
  const gateway = order.gateway || (Array.isArray(methods) && methods.length === 1 ? methods[0] : null);
  requireThat(gateway === cfg.gateway && !/^cod$/i.test(order.gateway_code ?? '')
    && (methods == null || (Array.isArray(methods) && methods.every(g => g === cfg.gateway))),
    'Phương thức thanh toán không khớp chuyển khoản đã cấu hình.');
  const amount = parseVnd(order.total_price);
  const { transactions } = await get(path + '/transactions.json');
  // Refuse card authorizations, captures, partial payments, refunds, unknown and mixed histories.
  requireThat(Array.isArray(transactions) && transactions.every(tx =>
    id(tx?.order_id) && String(tx.order_id) === orderId && tx.currency === 'VND'
    && tx.gateway === cfg.gateway && tx.test === false && tx.is_cod_gateway !== true
    && !tx.authorization && !tx.payment_details && parseVnd(tx.amount) === amount
    && String(tx.kind).toLowerCase() === 'pending' && ['success', 'pending'].includes(tx.status)),
    'Lịch sử giao dịch của shop cần đối chiếu thủ công.');
  return { amount, created };
}

function dateMs(value) {
  // Never interpret a shop timestamp in the operator's local timezone. Date.parse
  // also rolls e.g. 29 February in a non-leap year into March, so check the
  // calendar day before applying the offset (which can change the UTC date).
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const day = value.slice(0, 10);
  return Number.isFinite(ms) && new Date(day).toISOString().slice(0, 10) === day ? ms : NaN;
}

export function reconcile(cfg, orderId, options) {
  return reconcileOrder(cfg, orderId, readOrder, options);
}

// Each adapter supplies a trusted, read-only shop loader and a stable shop identity.
export async function reconcileOrder(cfg, orderId, readOrder, { issue = false, fetchFn = fetch } = {}) {
  requireThat(['haravan', 'sapo', 'shopify', 'hostbill', 'callio'].includes(cfg.platform)
    && typeof cfg.shop === 'string' && cfg.shop.trim() !== '', 'Cần định danh cửa hàng.');
  requireThat(typeof orderId === 'string' && (cfg.platform === 'callio' ? /^[0-9a-f]{24}$/.test(orderId) : id(orderId)),
    'Dùng ID nội bộ của đơn hàng, không dùng mã hiển thị.');
  const { amount, created } = await readOrder(cfg, orderId, fetchFn);
  // Do not reserve a permanent order code for a link that would predate the order.
  requireThat(parseVnd(amount) === amount && Number.isSafeInteger(created) && created > 0 && created <= Date.now(),
    'Số tiền hoặc thời điểm tạo đơn không hợp lệ.');
  const code = orderCode(cfg.platform, cfg.shop, orderId);
  const title = { haravan: 'Haravan', sapo: 'Sapo', shopify: 'Shopify', hostbill: 'HostBill', callio: 'Callio' }[cfg.platform] + ' #' + orderId;
  const url = cfg.origin + '/api/v1/payment-links';
  const pay = (path, body, allowed) => request(fetchFn, url + path, 'Bearer ' + cfg.apiKey, 'Pay Personal', body, allowed);
  const find = () => pay('/' + code, undefined, [200, 404]);
  let result = await find();
  if (!result && issue) {
    result = await pay('', {
      order_code: code, title, amount, account_number: cfg.account, bank_code: cfg.bank, expires_in_minutes: 60,
    }, [201, 409]);
    // Pay Personal atomically enforces unique order_code. Resolve races via authenticated re-read.
    if (!result) {
      result = await find();
      requireThat(result, 'Mã đã tồn tại nhưng không thể đọc. Kiểm tra phạm vi API key.');
    }
  }
  const base = { platform: cfg.platform, shop: cfg.shop, order_id: orderId, order_code: code, amount, currency: 'VND' };
  if (!result) return { ...base, state: 'no_link' };
  const link = result.data;
  const issued = dateMs(link?.created_at);
  const expires = dateMs(link?.expires_at);
  requireThat(link?.order_code === code && link.title === title && link.expected_amount === amount
    && link.bank_code === cfg.bank && link.account_number === cfg.account && link.discount === 0
    && (link.currency === undefined || link.currency === 'VND') && typeof link.slug === 'string'
    && issued >= created && issued <= Date.now() + 30_000 && expires > issued && expires - issued <= 3_600_000
    && /^[a-z0-9]{1,12}$/.test(link.slug) && link.checkout_url === cfg.origin + '/pay/' + link.slug,
    'Link không khớp đơn, số tiền, tài khoản hoặc thời hạn. Không cấp lại tự động.');
  const recheck = async () => {
    try {
      const current = await readOrder(cfg, orderId, fetchFn);
      if (current.amount === amount && current.created === created) return;
    } catch {
      // No receipt or checkout can be shown unless the shop is still eligible.
    }
    throw new ConnectorError('Không xác minh lại được đơn. Kiểm tra và hủy link nếu cần trong Pay Personal.');
  };
  if (link.status === 'pending' && link.paid_amount === 0 && link.remaining_amount === amount
      && link.matched_tx_id === null && link.paid_at === null && Date.now() < expires) {
    await recheck();
    requireThat(Date.now() < expires, 'Link đã hết hạn. Kiểm tra trong Pay Personal.');
    return { ...base, state: 'awaiting_payment', checkout_url: link.checkout_url, expires_at: link.expires_at };
  }
  const paid = dateMs(link.paid_at);
  if (link.status === 'paid' && link.paid_amount === amount && link.remaining_amount === 0
      && id(link.matched_tx_id) && paid >= issued && paid <= Date.now() + 30_000 && paid < expires) {
    // This is evidence for a human, not an instruction to capture or charge anything.
    await recheck();
    return { ...base, state: 'ready_for_manual_confirmation', paid_at: link.paid_at,
      matched_tx_id: link.matched_tx_id };
  }
  const known = ['paid', 'pending', 'underpaid', 'overpaid', 'cancelled', 'expired'];
  return { ...base, state: 'review_required', link_status: known.includes(link.status) ? link.status : 'unknown',
    paid_amount: Number.isSafeInteger(link.paid_amount) && link.paid_amount >= 0 ? link.paid_amount : null };
}
