// Read one invoice only. Never submit a payment or request a card charge.
import { pathToFileURL } from 'node:url';
import { ConnectorError, payConfig, reconcileOrder } from '../pay-personal-commerce/connector.mjs';

const usage = 'node plugins/pay-personal-hostbill/cli.mjs <check|link> <invoice-id> <expected-vnd>';

function ensure(ok, message) {
  if (!ok) throw new ConnectorError(message);
}

function setting(env, key) {
  const value = env[key];
  ensure(typeof value === 'string' && value.trim() === value && value && !/[\r\n]/.test(value),
    'Kiểm tra biến ' + key + '.');
  return value;
}

function configure(env) {
  const cfg = payConfig(env);
  const origin = setting(env, 'HOSTBILL_ORIGIN');
  // One installation per canonical HTTPS domain. No path, port, query, URL credentials or aliases.
  ensure(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,63}$/.test(origin) && URL.canParse(origin)
    && new URL(origin).origin === origin && origin !== cfg.origin, 'Cần tên miền HTTPS HostBill riêng.');
  const gateway = setting(env, 'HOSTBILL_BANK_GATEWAY');
  const moduleId = setting(env, 'HOSTBILL_BANK_MODULE_ID');
  ensure(/^[1-9]\d{0,9}$/.test(moduleId) && /^(?:bank transfer|bank wire|wire transfer|vietqr|chuyển khoản(?: ngân hàng)?)$/iu.test(gateway),
    'Chỉ dùng module chuyển khoản ngân hàng thủ công.');
  ensure(setting(env, 'HOSTBILL_DEFAULT_CURRENCY') === 'VND', 'Chỉ hỗ trợ HostBill có tiền tệ mặc định VND.');
  return { ...cfg, platform: 'hostbill', shop: new URL(origin).hostname, hostbill: origin,
    apiId: setting(env, 'HOSTBILL_API_ID'), apiSecret: setting(env, 'HOSTBILL_API_KEY'), gateway, moduleId };
}

async function readInvoice(cfg, invoiceId, fetchFn) {
  let data;
  try {
    // See HostBill HTTP API: reads also use POST form fields; no secrets in the URL.
    const response = await fetchFn(cfg.hostbill + '/admin/api.php', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ api_id: cfg.apiId, api_key: cfg.apiSecret, call: 'getInvoiceDetails', id: invoiceId }),
    });
    if (response.status !== 200) throw new Error();
    data = await response.json();
  } catch {
    throw new ConnectorError('Không đọc được hóa đơn HostBill. Kiểm tra kết nối và quyền đọc.');
  }

  // Never forward or print the response: HostBill may include an entire client profile.
  const inv = data?.invoice;
  ensure(data?.success === true && data.call === 'getInvoiceDetails' && inv && inv.id === invoiceId
    && inv.status === 'Unpaid' && inv.paid_id === '' && inv.datepaid === '0000-00-00 00:00:00'
    && Array.isArray(data.transactions) && data.transactions.length === 0
    && typeof inv.credit === 'string' && /^0(?:\.0{1,4})?$/.test(inv.credit),
    'Hóa đơn không khớp, đã có giao dịch/tín dụng hoặc thiếu dữ liệu đối chiếu.');
  ensure(inv.payment_module === cfg.moduleId && inv.gateway === cfg.gateway,
    'Không khớp đúng module và tên phương thức chuyển khoản.');
  ensure(inv.currency_id === '0' && typeof inv.rate === 'string' && /^1(?:\.0{1,6})?$/.test(inv.rate)
    && (inv.currency === undefined || inv.currency === 'VND')
    && typeof inv.total === 'string' && /^[1-9]\d{0,10}(?:\.0{1,4})?$/.test(inv.total)
    && Number(inv.total) === cfg.expected, 'Sai tiền tệ, tỷ giá hoặc số tiền dự kiến.');
  const utc = typeof inv.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(inv.date)
    ? Date.parse(inv.date + 'T00:00:00Z') : NaN;
  // The supported installation uses Vietnam calendar dates (no time in the API).
  const created = utc - 7 * 3600_000;
  ensure(Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === inv.date
    && created > 0 && created <= Date.now(), 'Ngày hóa đơn không hợp lệ.');
  return { amount: cfg.expected, created };
}

export async function run(args, env, { fetchFn = fetch } = {}) {
  const [action, id, amount] = args;
  ensure(args.length === 3 && ['check', 'link'].includes(action) && /^[1-9]\d{0,18}$/.test(id)
    && /^[1-9]\d{0,10}$/.test(amount) && Number(amount) <= 10_000_000_000, usage);
  const cfg = { ...configure(env), expected: Number(amount) };
  return reconcileOrder(cfg, id, readInvoice, { issue: action === 'link', fetchFn });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv[2] === '--help') console.log(usage);
    else {
      const result = await run(process.argv.slice(2), process.env);
      console.log(JSON.stringify(result, null, 2));
      if (['review_required', 'no_link'].includes(result.state)) process.exitCode = 2;
    }
  } catch (error) {
    console.error(error instanceof ConnectorError ? error.message : 'Không thể đối chiếu. Kiểm tra trước khi thử lại.');
    process.exitCode = 1;
  }
}
