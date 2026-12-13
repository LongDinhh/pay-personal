import { parseTelegramChatIds } from './telegram-transport';
import type {
  AppSettings,
  TransactionRecord,
  WebhookDeliveryRecord,
  WebhookRule,
} from '../shared/types';
import { formatVND } from '../shared/vietqr';
import { hmacSha256Hex, sha256Hex } from './crypto';
import { checkDirectRule, deliveryTarget, isDirect, ladiEndpoint, larkMessage, larkResult, signLark } from './direct-webhooks';
import { ensureSchema, getWebhookById, invalidateDashboardCache, listWebhooks, mapDeliveryRow } from './db';

const RETRY_DELAYS_SECONDS = [0, 5, 15, 45, 120, 300, 480, 780] as const;
const MAX_ATTEMPTS = 8;
const MAX_RESPONSE_BYTES = 32 * 1024;
interface BoundedResponse {
  text: string;
  complete: boolean;
}

// Keep a bounded diagnostic prefix, but never parse a partial provider response as an ACK.
async function readBoundedResponse(resp: Response): Promise<BoundedResponse> {
  if (!resp.body) return { text: '', complete: true };
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let remaining = MAX_RESPONSE_BYTES;
  let text = '';
  try {
    for (;;) {
      // At exactly the limit, distinguish EOF from another chunk.
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), complete: true };
      if (!value?.byteLength) continue;
      if (value.byteLength > remaining) {
        text += decoder.decode(value.subarray(0, remaining));
        await reader.cancel().catch(() => {});
        return { text, complete: false };
      }
      text += decoder.decode(value, { stream: true });
      remaining -= value.byteLength;
    }
  } catch {
    return { text: '', complete: false };
  } finally {
    reader.releaseLock();
  }
}

function webhookResponseError(rule: WebhookRule | null, status: number, reply: BoundedResponse) {
  if (status >= 300 && status < 400) {
    return { code: 'REDIRECT_BLOCKED', message: `HTTP ${status} redirect không được phép` };
  }
  if (status < 200 || status >= 300) return { code: `HTTP_${status}`, message: `HTTP ${status}` };
  if (rule?.payload_format !== 'sepay' || !rule.require_sepay_ack) return null;
  if ((status === 200 || status === 201) && reply.complete) {
    try {
      if (JSON.parse(reply.text)?.success === true) return null;
    } catch { /* missing or invalid acknowledgement */ }
  }
  return { code: 'INVALID_SEPAY_ACK', message: 'Cần HTTP 200 hoặc 201 và phản hồi {"success": true}' };
}

export interface SepayWebhookPayload {
  id: number;
  gateway: string;
  transactionDate: string;
  accountNumber: string;
  subAccount: string;
  code: string | null;
  content: string;
  transferType: 'in' | 'out';
  description: string;
  transferAmount: number;
  accumulated: number;
  referenceCode: string;
}

export function formatVietnamSqlDateTime(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const vn = new Date(safeDate.getTime() + 7 * 3600 * 1000);
  const yyyy = vn.getUTCFullYear();
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mi = String(vn.getUTCMinutes()).padStart(2, '0');
  const ss = String(vn.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // RFC 6890 / TEST-NET-1
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT / Tailscale
  if (a === 198 && (b === 18 || b === 19)) return true; // RFC 2544 benchmark
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function extractMappedIpv4FromIpv6(host: string): string | null {
  const dotted = host.match(/^(?:::ffff:(?:0:)?|::|64:ff9b::)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (dotted) return dotted[1];
  const hex =
    host.match(/^(?:0*:){5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i) ||
    host.match(/^(?:::ffff:(?:0:)?|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i) ||
    host.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/i);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function normalizeWebhookMethod(raw?: string): 'POST' | 'PUT' | 'PATCH' {
  const m = String(raw || 'POST').trim().toUpperCase();
  if (m === 'POST' || m === 'PUT' || m === 'PATCH') return m;
  throw new Error('Phương thức HTTP chỉ hỗ trợ POST, PUT hoặc PATCH');
}

export function assertAllowedWebhookUrl(rawUrl: string, allowLocal = false): URL {
  let url: URL;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Webhook URL không hợp lệ');
  }
  if (url.username || url.password) {
    throw new Error('Webhook URL không được chứa thông tin xác thực');
  }
  if (!allowLocal && url.protocol !== 'https:') {
    throw new Error('Webhook URL bắt buộc sử dụng HTTPS');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Giao thức URL không được hỗ trợ');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) {
    throw new Error('Webhook URL thiếu tên miền');
  }

  if (!allowLocal) {
    const mappedV4 = extractMappedIpv4FromIpv6(host);
    const isPrivateOrLocal =
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal' ||
      host === '::' ||
      host === '::1' ||
      /^(?:0+:){7}0*1?$/.test(host) ||
      isPrivateOrReservedIpv4(host) ||
      (mappedV4 !== null && isPrivateOrReservedIpv4(mappedV4)) ||
      /^(?:fc|fd)[0-9a-f]{0,2}:/i.test(host) ||
      /^fe[89ab][0-9a-f]:/i.test(host) ||
      /^ff[0-9a-f]{2}:/i.test(host) ||
      /^64:ff9b:/i.test(host) ||
      /^2001:db8:/i.test(host) ||
      /^2001:0?:/i.test(host) ||
      /^100::/i.test(host);
    if (isPrivateOrLocal) {
      throw new Error('Webhook target nội bộ bị chặn (bật ALLOW_LOCAL_WEBHOOKS khi test local)');
    }
  }
  return url;
}

export function buildSepayPayload(tx: TransactionRecord, matchedCode?: string | null): SepayWebhookPayload {
  const desc = tx.description || '';
  const code = matchedCode?.trim() || tx.order_id?.trim() || null;
  const ref = tx.reference_code?.trim() || tx.order_id?.trim() || `FT${tx.id}`;
  return {
    id: tx.id,
    gateway: tx.bank_name || tx.bank_code || 'Unknown',
    transactionDate: formatVietnamSqlDateTime(tx.transaction_date),
    accountNumber: tx.account_number || '',
    subAccount: '',
    code,
    content: desc,
    transferType: tx.transaction_type === 'debit' ? 'out' : 'in',
    description: desc,
    transferAmount: Math.round(Number(tx.amount)),
    accumulated: tx.balance_after ? Math.round(Number(tx.balance_after)) : 0,
    referenceCode: ref,
  };
}

// The regular parser accepts several loose dialects. For money-moving consumers
// take evidence only from the original, explicit fields on a fresh bank ingress.
// Never infer direction, time, an account from a mask, or a reference from an ID.
function bankFields(tx: TransactionRecord, input?: Record<string, unknown>) {
  const allowed = ['event_id', 'source', 'bank_code', 'account_number', 'reference_code',
    'transaction_type', 'transaction_date', 'amount', 'order_id', 'description', 'currency'];
  const ok = input && Object.keys(input).every(k => allowed.includes(k))
    && (input.source === undefined || input.source === 'webhook') && tx.source === 'webhook'
    && input.transaction_type === 'credit' && tx.transaction_type === 'credit'
    && (input.currency === undefined || input.currency === 'VND')
    && Number.isSafeInteger(input.amount) && input.amount === tx.amount && tx.amount > 0
    && input.bank_code === tx.bank_code && input.account_number === tx.account_number
    && /^\d{6,19}$/.test(tx.account_number || '')
    && typeof input.description === 'string' && input.description === tx.description
    && (input.order_id === undefined || typeof input.order_id === 'string' && input.order_id === tx.order_id)
    && typeof input.transaction_date === 'string'
    && Date.parse(input.transaction_date) === Date.parse(tx.transaction_date);
  return {
    source: ok ? 'webhook' : tx.source === 'simulation' ? 'simulation' : 'unverified',
    bank_reference: ok && typeof input.reference_code === 'string' && input.reference_code === tx.reference_code
      ? input.reference_code : '',
    bank_timestamp: ok ? String(input.transaction_date) : '',
    bank_order_id: ok && typeof input.order_id === 'string' ? input.order_id : '',
  };
}

export function buildWebhookPayload(
  rule: WebhookRule,
  tx: TransactionRecord,
  matchedCode?: string | null,
  bankInput?: Record<string, unknown>,
): string {
  if (rule.payload_format === 'lark') return larkMessage(rule, tx, formatVietnamSqlDateTime(tx.transaction_date));
  if (rule.payload_format === 'ladipage') {
    return JSON.stringify({ content: tx.description, transferAmount: tx.amount, transferType: 'in' });
  }
  if (rule.payload_format === 'sepay') {
    return JSON.stringify(buildSepayPayload(tx, matchedCode));
  }

  const code = matchedCode?.trim() || tx.order_id || null;
  if (rule.payload_format === 'custom' && rule.custom_template?.trim()) {
    const vars: Record<string, string | number> = {
      ...bankFields(tx, bankInput),
      id: tx.id,
      order_id: code || '',
      amount: Math.round(Number(tx.amount)),
      bank_code: tx.bank_code,
      bank_name: tx.bank_name,
      account_number: tx.account_number || '',
      sender_name: tx.sender_name || '',
      transaction_type: tx.transaction_type,
      transfer_type: tx.transaction_type === 'debit' ? 'out' : 'in',
      transaction_date: tx.transaction_date,
      description: tx.description || '',
      reference_code: tx.reference_code || `FT${tx.id}`,
    };

    const escapeJsonInner = (val: string) => JSON.stringify(val).slice(1, -1);
    return rule.custom_template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
      const v = vars[key];
      if (v === undefined) return '';
      return typeof v === 'number' ? String(v) : escapeJsonInner(String(v));
    });
  }

  return JSON.stringify({
    id: tx.id,
    order_id: code,
    reference_code: tx.reference_code,
    amount: Math.round(Number(tx.amount)),
    bank_code: tx.bank_code,
    bank_name: tx.bank_name,
    account_number: tx.account_number,
    sender_name: tx.sender_name,
    transaction_type: tx.transaction_type,
    transaction_date: tx.transaction_date,
    description: tx.description,
    balance_after: tx.balance_after,
  });
}

export function matchWebhookRule(
  rule: WebhookRule,
  tx: TransactionRecord,
): { matches: boolean; matchedCode: string | null } {
  if (!rule.is_active) return { matches: false, matchedCode: null };
  if (isDirect(rule.payload_format) && (rule.filter_banks.length !== 1 || rule.filter_banks[0] !== tx.bank_code
    || !rule.filter_account || rule.filter_account !== tx.account_number)) return { matches: false, matchedCode: null };

  if (rule.filter_type === 'credit' && tx.transaction_type !== 'credit') {
    return { matches: false, matchedCode: null };
  }
  if (rule.filter_type === 'debit' && tx.transaction_type !== 'debit') {
    return { matches: false, matchedCode: null };
  }

  if (rule.min_amount > 0 && tx.amount < rule.min_amount) {
    return { matches: false, matchedCode: null };
  }

  if (rule.filter_account?.trim()) {
    const targetAcc = rule.filter_account.trim();
    const txAcc = (tx.account_number || '').trim();
    const maskedParts = txAcc.match(/^(\d*)[xX*]+(\d{2,})$/);
    const matchedAcc =
      Boolean(txAcc) &&
      (txAcc.includes(targetAcc) ||
        (maskedParts ? (!maskedParts[1] || targetAcc.startsWith(maskedParts[1])) && targetAcc.endsWith(maskedParts[2]) : false));
    if (!matchedAcc) {
      return { matches: false, matchedCode: null };
    }
  }

  if (rule.filter_banks.length > 0) {
    const allowed = rule.filter_banks.map((b) => b.trim().toUpperCase());
    const txCode = tx.bank_code.toUpperCase();
    const txName = tx.bank_name.toUpperCase();
    const hit = allowed.some((b) => b === txCode || txName.includes(b));
    if (!hit) return { matches: false, matchedCode: null };
  }

  let matchedCode: string | null = tx.order_id;
  if (rule.code_prefixes.length > 0) {
    matchedCode = null;
    const orderUpper = (tx.order_id || '').toUpperCase();
    const prefixHit = rule.code_prefixes.find((p) => orderUpper.startsWith(p.toUpperCase()));
    if (prefixHit && tx.order_id) {
      matchedCode = tx.order_id;
    } else if (tx.description) {
      for (const p of rule.code_prefixes) {
        const escaped = p.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!escaped) continue;
        const re = new RegExp(`\\b(${escaped}[-_\\s]?[A-Za-z0-9_-]{2,36})\\b`, 'i');
        const m = tx.description.match(re);
        if (m) {
          matchedCode = m[1].replace(/\s+/g, '').toUpperCase();
          break;
        }
      }
    }
    if (!matchedCode) return { matches: false, matchedCode: null };
  }

  if (rule.only_with_code && !matchedCode) {
    return { matches: false, matchedCode: null };
  }

  return { matches: true, matchedCode };
}

const HEADER_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,80}$/;
const FORBIDDEN_EXTRA_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
]);
const SENSITIVE_LOG_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'cookie',
  'set-cookie',
  'x-webhook-secret',
]);

export function redactHeadersForLog(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_LOG_HEADERS.has(k.toLowerCase())) {
      const m = v.match(/^(Bearer|Apikey)\s+(.+)$/i);
      const rawSecret = m ? m[2] : v;
      const tail = rawSecret.length >= 8 ? rawSecret.slice(-4) : '';
      out[k] = m ? `${m[1]} ****${tail}` : `****${tail}`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parseExtraHeaders(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const name = k.trim();
      if (!name || !HEADER_TOKEN_RE.test(name)) continue;
      if (FORBIDDEN_EXTRA_HEADERS.has(name.toLowerCase())) continue;
      if (typeof v === 'string' || typeof v === 'number') {
        const strVal = String(v).replace(/[\r\n\0]+/g, ' ').trim();
        out[name] = strVal;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function buildSignedHeaders(
  rule: WebhookRule,
  serializedBody: string,
  deliveryMeta?: { id: number; attempt: number },
): Promise<Record<string, string>> {
  const map = new Map<string, [string, string]>();
  const setHeader = (name: string, val: string) => {
    map.set(name.toLowerCase(), [name, val]);
  };

  setHeader('Content-Type', 'application/json');
  setHeader('User-Agent', 'PayPersonal-Worker/1.0 (SePay-Compatible)');
  for (const [k, v] of Object.entries(parseExtraHeaders(rule.extra_headers))) {
    setHeader(k, v);
  }

  if (deliveryMeta) {
    setHeader('X-Delivery-Id', String(deliveryMeta.id));
    setHeader('X-Delivery-Attempt', String(deliveryMeta.attempt));
  }

  if (rule.auth_type === 'hmac' && rule.secret_key?.trim()) {
    const secret = rule.secret_key.trim();
    const ts = String(Math.floor(Date.now() / 1000));
    const [sepaySig, rawSig] = await Promise.all([
      hmacSha256Hex(secret, `${ts}.${serializedBody}`),
      hmacSha256Hex(secret, serializedBody),
    ]);
    setHeader('X-SePay-Signature', `sha256=${sepaySig}`);
    setHeader('X-SePay-Timestamp', ts);
    setHeader('X-Signature', `sha256=${rawSig}`);
  } else if (rule.auth_type === 'api_key' && rule.api_key?.trim()) {
    setHeader('Authorization', `Apikey ${rule.api_key.trim()}`);
  } else if (rule.auth_type === 'bearer' && rule.api_key?.trim()) {
    setHeader('Authorization', `Bearer ${rule.api_key.trim()}`);
  }

  const headers: Record<string, string> = {};
  for (const [origName, val] of map.values()) {
    headers[origName] = val;
  }
  return headers;
}

export async function recomputeTransactionWebhookStatus(
  db: D1Database,
  transactionId: number,
): Promise<string> {
  const { results } = await db
    .prepare(
      "SELECT status FROM webhook_deliveries WHERE transaction_id = ? AND (error_code IS NULL OR error_code != 'SUPERSEDED')",
    )
    .bind(transactionId)
    .all<{ status: string }>();

  let nextStatus = 'no_endpoint';
  if (results.length > 0) {
    const okCount = results.filter((r) => r.status === 'success').length;
    const allTerminal = results.every((r) => r.status === 'success' || r.status === 'dead' || r.status === 'failed');
    if (okCount === results.length) nextStatus = 'success';
    else if (allTerminal) nextStatus = okCount > 0 ? 'partial' : 'failed';
    else nextStatus = 'pending';
  }

  await db
    .prepare('UPDATE transactions SET webhook_status = ? WHERE id = ?')
    .bind(nextStatus, transactionId)
    .run();
  invalidateDashboardCache(db);
  return nextStatus;
}

async function fetchWebhookWithSafeAppsScriptRedirect(
  targetUrl: URL,
  init: RequestInit,
  allowLocal: boolean,
): Promise<Response> {
  const resp = await fetch(targetUrl.toString(), {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });

  if (resp.status >= 300 && resp.status < 400 && targetUrl.hostname.toLowerCase() === 'script.google.com') {
    const location = resp.headers.get('location');
    if (location) {
      const nextUrl = assertAllowedWebhookUrl(location, allowLocal);
      const nextHost = nextUrl.hostname.toLowerCase();
      if (nextHost === 'script.googleusercontent.com' || nextHost.endsWith('.googleusercontent.com')) {
        await resp.body?.cancel().catch(() => {});
        return fetch(nextUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(8000),
        });
      }
    }
  }

  return resp;
}

async function postDirect(rule: WebhookRule, unsigned: string, endpoint?: string) {
  checkDirectRule(rule);
  const target = assertAllowedWebhookUrl(rule.payload_format === 'ladipage' ? ladiEndpoint(endpoint) : rule.url);
  const headers = { 'Content-Type': 'application/json' };
  const body = rule.payload_format === 'lark' && rule.auth_type === 'hmac'
    ? await signLark(unsigned, rule.secret_key!) : unsigned;
  const response = await fetch(target.toString(), { method: 'POST', redirect: 'manual', headers, body,
    signal: AbortSignal.timeout(8000) });
  const reply = rule.payload_format === 'lark' ? await readBoundedResponse(response) : null;
  const result = reply
    ? larkResult(reply.complete ? reply.text : '')
    : { ok: true, summary: 'HTTP ' + response.status };
  if (rule.payload_format === 'ladipage') await response.body?.cancel().catch(() => {});
  const ok = response.ok && result.ok;
  const error = response.status >= 300 && response.status < 400 ? 'REDIRECT_BLOCKED'
    : !response.ok ? 'HTTP_' + response.status : !result.ok ? 'INVALID_LARK_ACK' : null;
  return { ok, status: response.status, headers, summary: result.summary, error };
}

type DeliveryOrigin = { tx: TransactionRecord; endpoint?: string };

// At most one attempt. Ecom Store has no documented idempotency contract.
// A crash after claiming the row requires manual reconciliation, never a replay.
async function claimEcom(
  db: D1Database, delivery: WebhookDeliveryRecord, rule: WebhookRule | null,
  original?: DeliveryOrigin,
) {
  const tx = original?.tx;
  const now = new Date().toISOString();
  if (!tx || !rule?.is_active || rule.payload_format !== 'ladipage' || !original?.endpoint
    || delivery.url !== await deliveryTarget(rule)
    || rule.url !== 'ladipage:' + await sha256Hex(original.endpoint.trim())) {
    await db.prepare(`UPDATE webhook_deliveries SET status='dead', error_code='REVIEW_REQUIRED',
      error_message='Cần đối chiếu đơn tại Ecom Store.' WHERE id=? AND status='pending' AND attempt_number=0`)
      .bind(delivery.id).run();
    return false;
  }
  const claimed = await db.prepare(`UPDATE webhook_deliveries SET status='dead', error_code='REVIEW_REQUIRED',
    error_message='Cần đối chiếu đơn tại Ecom Store.', last_attempt_at=?, attempt_number=1
    WHERE id=? AND status='pending' AND attempt_number=0 AND last_attempt_at IS NULL AND error_code IS NULL
    AND transaction_id=? AND webhook_id=? AND url=?
    AND EXISTS (SELECT 1 FROM webhooks WHERE id=? AND url=? AND updated_at=? AND is_active=1)
    AND EXISTS (SELECT 1 FROM transactions WHERE id=? AND source='webhook' AND transaction_type='credit'
      AND amount=? AND description=? AND account_number=? AND bank_code=? AND reference_code=?
      AND transaction_date=? AND order_id IS ?)
    AND NOT EXISTS (SELECT 1 FROM webhook_deliveries
      WHERE transaction_id=? AND url LIKE 'ladipage:%' AND id<?)`)
    .bind(now, delivery.id, tx.id, rule.id, delivery.url, rule.id, rule.url, rule.updated_at,
      tx.id, tx.amount, tx.description, tx.account_number, tx.bank_code, tx.reference_code, tx.transaction_date,
      tx.order_id, tx.id, delivery.id).run();
  return Number(claimed.meta.changes) === 1;
}

export async function executeDeliveryById(
  db: D1Database,
  deliveryId: number,
  allowLocal = false,
  original?: DeliveryOrigin,
): Promise<WebhookDeliveryRecord | null> {
  const outcome = await runDeliveryAttempt(db, deliveryId, allowLocal, original);
  if (outcome?.transactionId) await recomputeTransactionWebhookStatus(db, outcome.transactionId);
  if (!outcome?.recorded) return null;

  const updated = await db
    .prepare('SELECT * FROM webhook_deliveries WHERE id = ?')
    .bind(deliveryId)
    .first<Record<string, unknown>>();
  return updated ? mapDeliveryRow(updated) : null;
}

// Transaction batches persist each receipt, then recompute the aggregate once after all settle.
async function runDeliveryAttempt(
  db: D1Database,
  deliveryId: number,
  allowLocal: boolean,
  original?: DeliveryOrigin,
) {
  const rawRow = await db
    .prepare('SELECT * FROM webhook_deliveries WHERE id = ?')
    .bind(deliveryId)
    .first<Record<string, unknown>>();
  if (!rawRow) return null;

  const delivery = mapDeliveryRow(rawRow);
  const rule = await getWebhookById(db, delivery.webhook_id);
  if (delivery.url.startsWith('ladipage:') && !await claimEcom(db, delivery, rule, original)) {
    return { transactionId: delivery.transaction_id, recorded: false };
  }
  const attempt = delivery.attempt_number + 1;
  const started = Date.now();

  let responseCode: number | null = null;
  let responseBody = '';
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let succeeded = false;
  let headersSent: Record<string, string> = {};

  const direct = isDirect(rule?.payload_format) || /^(lark|ladipage):/.test(delivery.url);
  if (direct) {
    if (!rule?.is_active || !isDirect(rule.payload_format) || delivery.url !== await deliveryTarget(rule)) {
      errorCode = 'SUPERSEDED';
      errorMessage = 'Kết nối đã tắt hoặc thay đổi.';
    } else {
      try {
        const result = await postDirect(rule, delivery.payload_json, original?.endpoint);
        succeeded = result.ok;
        responseCode = result.status;
        responseBody = result.summary;
        headersSent = result.headers;
        errorCode = result.error;
        if (errorCode) errorMessage = result.summary;
      } catch {
        errorCode = 'NETWORK_ERROR';
        errorMessage = 'Không thể gửi tới dịch vụ.';
      }
    }
  } else try {
    const targetUrl = assertAllowedWebhookUrl(delivery.url, allowLocal);
    if (rule) {
      headersSent = await buildSignedHeaders(rule, delivery.payload_json, {
        id: delivery.id,
        attempt,
      });
    } else {
      headersSent = { 'Content-Type': 'application/json' };
    }

    const resp = await fetchWebhookWithSafeAppsScriptRedirect(
      targetUrl,
      {
        method: rule?.http_method || 'POST',
        headers: headersSent,
        body: delivery.payload_json,
      },
      allowLocal,
    );

    responseCode = resp.status;
    const reply = await readBoundedResponse(resp);
    const error = webhookResponseError(rule, resp.status, reply);
    responseBody = reply.text.slice(0, 1000);
    succeeded = !error;
    errorCode = error?.code ?? null;
    errorMessage = error?.message ?? null;
  } catch (err) {
    errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    errorCode = /timeout|abort/i.test(errorMessage) ? 'TIMEOUT' : 'NETWORK_ERROR';
  }

  const durationMs = Date.now() - started;
  const nowIso = new Date().toISOString();
  // Ecom Store is one-shot. Check the order at the destination if uncertain.
  const isTerminal = attempt >= MAX_ATTEMPTS || errorCode === 'SUPERSEDED' || rule?.payload_format === 'ladipage';
  const status: WebhookDeliveryRecord['status'] = succeeded
    ? 'success'
    : isTerminal
      ? 'dead'
      : 'pending';
  const delaySec = RETRY_DELAYS_SECONDS[Math.min(attempt, RETRY_DELAYS_SECONDS.length - 1)];
  const nextAttemptIso =
    succeeded || isTerminal
      ? nowIso
      : new Date(Date.now() + delaySec * 1000).toISOString();

  await db
    .prepare(
      `UPDATE webhook_deliveries SET
        status = ?, response_code = ?, response_body = ?, response_time_ms = ?,
        error_code = ?, error_message = ?, request_headers_json = ?,
        attempt_number = ?, last_attempt_at = ?, next_attempt_at = ?
       WHERE id = ?`,
    )
    .bind(
      status,
      responseCode,
      responseBody || null,
      durationMs,
      errorCode,
      errorMessage,
      JSON.stringify(redactHeadersForLog(headersSent)),
      attempt,
      nowIso,
      nextAttemptIso,
      deliveryId,
    )
    .run();

  return { transactionId: delivery.transaction_id, recorded: true };
}

export async function dispatchWebhooksForTransaction(
  db: D1Database,
  tx: TransactionRecord,
  settings: AppSettings,
  allowLocal = false,
  bankInput?: Record<string, unknown>,
  ladiUrl?: string,
): Promise<number[]> {
  const telegramPromise =
    settings.telegram_enabled && settings.telegram_bot_token && settings.telegram_chat_id
      ? sendTelegramTransactionAlert(settings, tx).catch((err) => {
          console.error('[pay-personal] Telegram alert error:', err);
        })
      : Promise.resolve();

  const webhookWork = (async (): Promise<number[]> => {
    const rules = await listWebhooks(db, true);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const leaseIso = new Date(nowMs + 30_000).toISOString();
    const insertStmts: D1PreparedStatement[] = [];
    let ecomMatched = false;
    for (const rule of rules) {
      const { matches, matchedCode } = matchWebhookRule(rule, tx);
      if (!matches) continue;
      // General filters accept partial accounts and bank aliases. Never allow
      // those to route an unrelated account's details to the WooCommerce site.
      if (rule.payload_format === 'custom' && rule.custom_template?.includes('"ppwc_version"')) {
        if (!bankInput || tx.source !== 'webhook' || tx.transaction_type !== 'credit'
          || rule.auth_type !== 'hmac' || (rule.secret_key?.trim().length || 0) < 32
          || rule.http_method !== 'POST' || !rule.url.startsWith('https://')
          || rule.filter_banks.length !== 1 || rule.filter_banks[0] !== tx.bank_code
          || !rule.filter_account || rule.filter_account !== tx.account_number
          || bankInput.account_number !== tx.account_number || bankInput.bank_code !== tx.bank_code) continue;
      }
      if (rule.payload_format === 'ladipage') {
        // Bank evidence only, never a manual entry, test, guessed order or edited receipt.
        const original = bankFields(tx, bankInput);
        const prefix = rule.code_prefixes[0];
        if (ecomMatched || !ladiUrl || rule.url !== 'ladipage:' + await sha256Hex(ladiUrl.trim())
          || original.source !== 'webhook' || !original.bank_reference.trim()
          || !/^[A-Z][A-Z0-9]{1,15}$/.test(prefix || '')) continue;
        const ids = tx.description?.match(new RegExp('\\b' + prefix + '[0-9]+\\b', 'gi'));
        if (ids?.length !== 1 || !ids[0].startsWith(prefix)
          || (original.bank_order_id && original.bank_order_id !== ids[0])) continue;
        ecomMatched = true;
      }
      const payloadJson = buildWebhookPayload(rule, tx, matchedCode, bankInput);
      insertStmts.push(
        db
          .prepare(
            `INSERT INTO webhook_deliveries (
              transaction_id, webhook_id, webhook_name, url, payload_json,
              status, attempt_number, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
          )
          .bind(tx.id, rule.id, rule.name, await deliveryTarget(rule), payloadJson, leaseIso, nowIso),
      );
    }

    if (insertStmts.length === 0) {
      await db
        .prepare("UPDATE transactions SET webhook_status = 'no_endpoint' WHERE id = ?")
        .bind(tx.id)
        .run();
      return [];
    }

    const runResults = await Promise.all(insertStmts.map((s) => s.run()));
    const createdIds = runResults.map((r) => Number(r.meta.last_row_id)).filter((id) => id > 0);
    if (createdIds.length === 0) {
      await db
        .prepare("UPDATE transactions SET webhook_status = 'no_endpoint' WHERE id = ?")
        .bind(tx.id)
        .run();
      return [];
    }

    const original = ecomMatched ? { tx, endpoint: ladiUrl } : undefined;
    await Promise.allSettled(createdIds.map((id) => runDeliveryAttempt(db, id, allowLocal, original)));
    await recomputeTransactionWebhookStatus(db, tx.id);
    return createdIds;
  })();

  const [, webhookRes] = await Promise.allSettled([telegramPromise, webhookWork]);
  invalidateDashboardCache(db);
  if (webhookRes.status === 'rejected') throw webhookRes.reason;
  return webhookRes.value;
}

export async function retryTransactionDeliveries(
  db: D1Database,
  tx: TransactionRecord,
  settings: AppSettings,
  allowLocal = false,
): Promise<void> {
  const existingFailed = (tx.deliveries || []).filter(
    (d) => d.status !== 'success' && d.error_code !== 'SUPERSEDED',
  );
  if (existingFailed.length === 0) {
    await dispatchWebhooksForTransaction(db, tx, settings, allowLocal);
    return;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const eligible = existingFailed.filter(
    (d) => !d.url.startsWith('ladipage:') && !(d.status === 'pending' && d.attempt_number === 0 && d.next_attempt_at > nowIso),
  );
  if (eligible.length === 0) {
    return;
  }

  const leaseIso = new Date(nowMs + 30_000).toISOString();
  await Promise.all(
    eligible.map((d) =>
      db
        .prepare("UPDATE webhook_deliveries SET status = 'pending', attempt_number = 0, next_attempt_at = ? WHERE id = ?")
        .bind(leaseIso, d.id)
        .run(),
    ),
  );
  await Promise.allSettled(eligible.map((d) => runDeliveryAttempt(db, d.id, allowLocal)));
  await recomputeTransactionWebhookStatus(db, tx.id);
}

export async function retryDueDeliveries(
  db: D1Database,
  allowLocal = false,
  onTransactionUpdated?: (txId: number) => Promise<void>,
): Promise<number> {
  await ensureSchema(db);
  const nowIso = new Date().toISOString();
  const { results } = await db
    .prepare(
      "SELECT id, transaction_id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at ASC LIMIT 15",
    )
    .bind(nowIso)
    .all<{ id: number; transaction_id: number | null }>();

  const updatedTxIds = new Set<number>();
  for (const row of results) {
    const res = await executeDeliveryById(db, Number(row.id), allowLocal);
    const txId = Number(res?.transaction_id ?? row.transaction_id ?? 0);
    if (txId > 0) updatedTxIds.add(txId);
  }
  if (onTransactionUpdated) {
    for (const txId of updatedTxIds) {
      await onTransactionUpdated(txId).catch((err) => {
        console.warn('[pay-personal] onTransactionUpdated callback error:', err instanceof Error ? err.message : err);
      });
    }
  }
  return results.length;
}

export async function sendTestWebhook(
  rule: WebhookRule,
  overrides: Partial<TransactionRecord> = {},
  allowLocal = false,
): Promise<{
  ok: boolean;
  status: number | null;
  response_time_ms: number;
  response_body: string;
  request_headers: Record<string, string>;
  payload: unknown;
  error?: string;
}> {
  const sampleTx: TransactionRecord = {
    id: Math.floor(100000 + Math.random() * 900000),
    order_id: overrides.order_id ?? (rule.code_prefixes[0] ? `${rule.code_prefixes[0]}1024` : 'DH1024'),
    reference_code: overrides.reference_code ?? 'FT2633099887766',
    amount: overrides.amount ?? Math.max(50000, rule.min_amount || 0),
    bank_code: overrides.bank_code ?? (rule.filter_banks[0] || 'ACB'),
    bank_name: overrides.bank_name ?? (rule.filter_banks[0] || 'ACB'),
    account_number: overrides.account_number ?? (rule.filter_account || '1234567890'),
    sender_name: 'NGUYEN VAN TEST',
    transaction_type: overrides.transaction_type ?? (rule.filter_type === 'debit' ? 'debit' : 'credit'),
    transaction_date: new Date().toISOString(),
    description: overrides.description ?? `${rule.code_prefixes[0] || 'DH'}1024 thanh toan don hang test`,
    balance_after: 12500000,
    source: 'simulation',
    webhook_status: 'pending',
    raw_data: null,
    created_at: new Date().toISOString(),
  };

  const payloadStr = buildWebhookPayload(rule, sampleTx, sampleTx.order_id);
  let parsedPayload: unknown = payloadStr;
  try {
    parsedPayload = JSON.parse(payloadStr);
  } catch {
    // raw custom string
  }

  const started = Date.now();
  if (isDirect(rule.payload_format)) {
    const preview = { status: null, ok: false, request_headers: {}, response_time_ms: 0,
      response_body: '', payload: parsedPayload };
    // An Ecom Store "test" receipt could actually mark an order paid.
    if (rule.payload_format === 'ladipage') return { ...preview, error: 'Chỉ xem mẫu. Không gửi giao dịch thử tới LadiPage.' };
    if (!rule.is_active) return { ...preview, error: 'Bật bot trước khi gửi thử.' };
    try {
      const result = await postDirect(rule, payloadStr);
      return { ...preview, status: result.status, ok: result.ok, request_headers: result.headers,
        response_time_ms: Date.now() - started, response_body: result.summary };
    } catch { return { ...preview, error: 'Không thể gửi tin thử tới Lark.' }; }
  }
  try {
    const targetUrl = assertAllowedWebhookUrl(rule.url, allowLocal);
    const headers = await buildSignedHeaders(rule, payloadStr, { id: 0, attempt: 1 });
    const resp = await fetchWebhookWithSafeAppsScriptRedirect(
      targetUrl,
      {
        method: rule.http_method || 'POST',
        headers,
        body: payloadStr,
      },
      allowLocal,
    );
    const reply = await readBoundedResponse(resp);
    const error = webhookResponseError(rule, resp.status, reply);
    return {
      ok: !error,
      ...(error ? { error: error.message } : {}),
      status: resp.status,
      response_time_ms: Date.now() - started,
      response_body: reply.text.slice(0, 1500),
      request_headers: redactHeadersForLog(headers),
      payload: parsedPayload,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      response_time_ms: Date.now() - started,
      response_body: '',
      request_headers: {},
      payload: parsedPayload,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string,
): Promise<{ ok: boolean; description?: string }> {
  const token = botToken.trim();
  const chats = parseTelegramChatIds(chatId);
  if (chats.length > 10) return { ok: false, description: 'Tối đa 10 Chat ID' };
  const chat = chats[0];
  if (!token || !chat) return { ok: false, description: 'Thiếu Bot Token hoặc Chat ID' };
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)) {
    return { ok: false, description: 'Telegram Bot Token không đúng định dạng' };
  }
  const results = await Promise.all(chats.map(chat => sendTelegramToChat(token, chat, htmlText)
    .catch(() => ({ ok: false, description: 'Không thể kết nối tới Telegram API' }))));
  return results.find(result => !result.ok) || { ok: true };
}

async function sendTelegramToChat(token: string, chat: string, htmlText: string) {
  const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    redirect: 'manual',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chat,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(6000),
  });
  let data: { ok?: boolean; description?: string } = {};
  try {
    const reply = await readBoundedResponse(resp);
    if (reply.complete && reply.text) data = JSON.parse(reply.text);
  } catch {
    data = {};
  }
  return {
    ok: resp.ok && data?.ok === true,
    description: typeof data?.description === 'string' ? data.description : undefined,
  };
}

export async function sendTelegramTransactionAlert(
  settings: AppSettings,
  tx: TransactionRecord,
): Promise<{ ok: boolean; description?: string }> {
  const token = settings.telegram_bot_token.trim();
  const chatId = settings.telegram_chat_id.trim();
  if (!token || !chatId) return { ok: false, description: 'Thiếu Bot Token hoặc Chat ID' };
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)) {
    return { ok: false, description: 'Telegram Bot Token không đúng định dạng' };
  }

  const sign = tx.transaction_type === 'debit' ? '🔻 -' : '💰 +';
  const lines = [
    `<b>${sign}${formatVND(tx.amount)}</b> — <b>${escapeHtml(tx.bank_name)}</b>`,
    tx.order_id ? `🧾 Mã đơn: <code>${escapeHtml(tx.order_id)}</code>` : null,
    tx.account_number ? `🏦 STK: <code>${escapeHtml(tx.account_number)}</code>` : null,
    tx.sender_name ? `👤 Người gửi: ${escapeHtml(tx.sender_name)}` : null,
    tx.description ? `📝 Nội dung: ${escapeHtml(tx.description.slice(0, 220))}` : null,
    `🕒 Thời gian: <code>${formatVietnamSqlDateTime(tx.transaction_date)}</code>`,
  ].filter(Boolean);

  return sendTelegramMessage(token, chatId, lines.join('\n'));
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
