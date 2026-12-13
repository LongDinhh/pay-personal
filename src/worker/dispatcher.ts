import { parseTelegramChatIds } from './telegram-transport';
import type {
  AppSettings,
  TransactionRecord,
  WebhookDeliveryRecord,
  WebhookRule,
} from '../shared/types';
import { formatVND } from '../shared/vietqr';
import { hmacSha256Hex } from './crypto';
import { ensureSchema, getWebhookById, invalidateDashboardCache, listWebhooks, mapDeliveryRow } from './db';

const RETRY_DELAYS_SECONDS = [0, 5, 15, 45, 120, 300, 480, 780] as const;
const MAX_ATTEMPTS = 8;
const MAX_RESPONSE_LOG_BYTES = 32 * 1024;
const responseTextDecoder = new TextDecoder();

/** Reads up to `maxBytes` of an upstream HTTP response body without throwing on larger streams. */
async function readResponseTextPrefix(resp: Response, maxBytes = MAX_RESPONSE_LOG_BYTES): Promise<string> {
  try {
    if (!resp.body) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      return responseTextDecoder.decode(buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf);
    }
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    if (chunks.length === 0) return '';
    if (chunks.length === 1) return responseTextDecoder.decode(chunks[0]);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return responseTextDecoder.decode(out);
  } catch {
    return '';
  }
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

export async function executeDeliveryById(
  db: D1Database,
  deliveryId: number,
  allowLocal = false,
): Promise<WebhookDeliveryRecord | null> {
  const rawRow = await db
    .prepare('SELECT * FROM webhook_deliveries WHERE id = ?')
    .bind(deliveryId)
    .first<Record<string, unknown>>();
  if (!rawRow) return null;

  const delivery = mapDeliveryRow(rawRow);
  const rule = await getWebhookById(db, delivery.webhook_id);
  const attempt = delivery.attempt_number + 1;
  const started = Date.now();

  let responseCode: number | null = null;
  let responseBody = '';
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let succeeded = false;
  let headersSent: Record<string, string> = {};

  try {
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
    responseBody = (await readResponseTextPrefix(resp)).slice(0, 1000);

    if (resp.status >= 300 && resp.status < 400) {
      errorCode = 'REDIRECT_BLOCKED';
      errorMessage = `HTTP ${resp.status} redirect không được phép`;
    } else if (rule?.payload_format === 'sepay' && rule.require_sepay_ack) {
      let ackOk = false;
      try {
        const parsed = JSON.parse(responseBody) as { success?: boolean };
        ackOk = parsed?.success === true;
      } catch {
        ackOk = false;
      }
      succeeded = (resp.status === 200 || resp.status === 201) && ackOk;
      if (!succeeded) {
        errorCode = resp.status >= 200 && resp.status < 300 ? 'INVALID_SEPAY_ACK' : `HTTP_${resp.status}`;
        errorMessage =
          errorCode === 'INVALID_SEPAY_ACK'
            ? 'Phản hồi thiếu {"success": true}'
            : `HTTP ${resp.status}`;
      }
    } else {
      succeeded = resp.status >= 200 && resp.status < 300;
      if (!succeeded) {
        errorCode = `HTTP_${resp.status}`;
        errorMessage = `HTTP ${resp.status}`;
      }
    }
  } catch (err) {
    errorMessage = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    errorCode = /timeout|abort/i.test(errorMessage) ? 'TIMEOUT' : 'NETWORK_ERROR';
  }

  const durationMs = Date.now() - started;
  const nowIso = new Date().toISOString();
  const isTerminal = attempt >= MAX_ATTEMPTS;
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

  if (delivery.transaction_id) {
    await recomputeTransactionWebhookStatus(db, delivery.transaction_id);
  }

  const updated = await db
    .prepare('SELECT * FROM webhook_deliveries WHERE id = ?')
    .bind(deliveryId)
    .first<Record<string, unknown>>();
  return updated ? mapDeliveryRow(updated) : null;
}

export async function dispatchWebhooksForTransaction(
  db: D1Database,
  tx: TransactionRecord,
  settings: AppSettings,
  allowLocal = false,
  bankInput?: Record<string, unknown>,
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
      const payloadJson = buildWebhookPayload(rule, tx, matchedCode, bankInput);
      insertStmts.push(
        db
          .prepare(
            `INSERT INTO webhook_deliveries (
              transaction_id, webhook_id, webhook_name, url, payload_json,
              status, attempt_number, next_attempt_at, created_at
            ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
          )
          .bind(tx.id, rule.id, rule.name, rule.url, payloadJson, leaseIso, nowIso),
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

    await Promise.allSettled(createdIds.map((id) => executeDeliveryById(db, id, allowLocal)));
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
    (d) => !(d.status === 'pending' && d.attempt_number === 0 && d.next_attempt_at > nowIso),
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
  await Promise.allSettled(eligible.map((d) => executeDeliveryById(db, d.id, allowLocal)));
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
    const bodyText = (await readResponseTextPrefix(resp)).slice(0, 1500);
    const ok = resp.status >= 200 && resp.status < 300;
    return {
      ok,
      status: resp.status,
      response_time_ms: Date.now() - started,
      response_body: bodyText,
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
    const raw = await readResponseTextPrefix(resp);
    if (raw) data = JSON.parse(raw) as { ok?: boolean; description?: string };
  } catch {
    data = {};
  }
  return { ok: Boolean(resp.ok && data.ok !== false), description: data.description };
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
