import type { TransactionRecord, WebhookRule } from '../shared/types';
import { formatVND } from '../shared/vietqr';
import { hmacSha256Hex, sha256Hex } from './crypto';

export function isDirect(format: unknown): format is 'lark' | 'ladipage' {
  return format === 'lark' || format === 'ladipage';
}

// Both URLs contain a credential. Never return it to the dashboard or MCP.
export function publicEndpoint(rule: WebhookRule) {
  return isDirect(rule.payload_format)
    ? { url: rule.payload_format === 'ladipage' ? 'LadiPage Ecom Store' : 'open.larksuite.com/…', secret_key: rule.secret_key ? '••••••••' : null }
    : {};
}

export function checkDirectRule(rule: Partial<WebhookRule>) {
  if (!isDirect(rule.payload_format)) return;
  if ((rule.http_method || 'POST') !== 'POST'
    || rule.api_key || rule.extra_headers || rule.require_sepay_ack) {
    throw new Error('Chỉ dùng URL HTTPS của dịch vụ, POST và không thêm header.');
  }
  if (rule.filter_banks?.length !== 1 || !/^[A-Z0-9]{2,20}$/.test(rule.filter_banks[0])
    || !/^\d{6,19}$/.test(rule.filter_account?.trim() || '')) {
    throw new Error('Chọn đúng một ngân hàng và nhập đầy đủ số tài khoản (6–19 chữ số).');
  }
  if (rule.payload_format === 'lark') {
    if (!/^https:\/\/open\.larksuite\.com\/open-apis\/bot\/v2\/hook\/[\w-]{8,128}$/.test(String(rule.url).trim())) {
      throw new Error('Cần URL Webhook của Custom Bot tại open.larksuite.com.');
    }
    if ((rule.auth_type === 'hmac' ? !rule.secret_key?.trim() : rule.auth_type !== 'none' || rule.secret_key)
      || (rule.custom_template && rule.custom_template !== 'summary_balance')) {
      throw new Error('Chọn không ký hoặc nhập khóa xác minh chữ ký của Lark.');
    }
  } else if (!/^ladipage:(disabled|[a-f0-9]{64})$/.test(rule.url || '')
    || rule.auth_type !== 'none' || rule.secret_key || rule.custom_template
    || rule.filter_type !== 'credit' || rule.code_prefixes?.length !== 1
    || !/^[A-Z][A-Z0-9]{1,15}$/.test(rule.code_prefixes[0])) {
    throw new Error('LadiPage chỉ nhận tiền vào và cần một tiền tố mã đơn (VD: LDP).');
  }
}

// Only a deployment owner may supply this shop-specific URL. Pin it when
// enabling the rule; changing the Worker secret requires explicit reactivation.
export function ladiEndpoint(raw: string | undefined): string {
  try {
    const url = new URL(raw?.trim() || '');
    if (url.protocol === 'https:' && url.pathname !== '/' && !url.username && !url.password
      && !url.hash && !url.port && url.href === raw?.trim()) return url.href;
  } catch { /* don't disclose a credential in a URL parsing error */ }
  throw new Error('Cần đặt LADIPAGE_WEBHOOK_URL bằng URL HTTPS do Ecom Store cấp.');
}

// A queue item is tied to the original destination and filter choices, not a
// copy of the bearer URL. Never replay an old payment into a newly selected group.
export async function deliveryTarget(rule: WebhookRule) {
  if (!isDirect(rule.payload_format)) return rule.url;
  const fingerprint = await sha256Hex(JSON.stringify([rule.url, rule.filter_banks, rule.filter_account,
    rule.filter_type, rule.min_amount, rule.only_with_code, rule.code_prefixes, rule.custom_template, rule.auth_type]));
  return rule.payload_format + ':' + fingerprint;
}

export function larkMessage(rule: WebhookRule, tx: TransactionRecord, date: string) {
  const lines = [
    (tx.source === 'simulation' ? '[THỬ] ' : '') + 'Pay Personal · ' + rule.filter_banks[0],
    (tx.transaction_type === 'debit' ? 'Tiền ra: ' : 'Tiền vào: ') + formatVND(tx.amount),
    date + ' (VN)',
  ];
  if (rule.custom_template === 'summary_balance' && tx.balance_after != null) {
    lines.push('Số dư: ' + formatVND(tx.balance_after));
  }
  return JSON.stringify({ msg_type: 'text', content: { text: lines.join('\n') } });
}

// Lark signs an empty message with the timestamp and secret as the HMAC key.
// Only the unsigned message is kept in the retry queue or returned by tests.
export async function signLark(body: string, secret: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const hex = await hmacSha256Hex(timestamp + '\n' + secret.trim(), '');
  const sign = btoa(hex.replace(/../g, pair => String.fromCharCode(parseInt(pair, 16))));
  return JSON.stringify({ ...JSON.parse(body), timestamp, sign });
}

export function larkResult(text: string) {
  let code: unknown;
  try {
    const result = JSON.parse(text);
    code = result.code === undefined ? result.StatusCode : result.code;
  } catch { /* missing or invalid response */ }
  return { ok: code === 0, summary: Number.isInteger(code) ? 'Lark: ' + code : 'Lark: thiếu mã xác nhận' };
}
