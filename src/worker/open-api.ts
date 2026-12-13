import { findBank } from '../shared/banks';
import {
  computeEffectivePaymentLinkStatus,
  formatStoredOpenApiEventRow,
  hasOpenApiScope,
  isLinkVisibleToKey,
  isTxVisibleToKey,
  matchesIfNoneMatch,
  OPEN_API_SCOPES,
  toOpenApiBankAccount,
  toOpenApiPaymentLink,
  toOpenApiTransaction,
  type OpenApiBankAccount,
  type OpenApiErrorResponse,
  type OpenApiEventEnvelope,
  type OpenApiKeyFilterConfig,
  type OpenApiKeyRecord,
  type OpenApiKeysMeta,
  type OpenApiPaymentLink,
  type OpenApiScope,
  type OpenApiTransaction,
} from '../shared/open-api';
import { APP_VERSION } from '../shared/version';
import type { TransactionRecord } from '../shared/types';
import { normalizeAccountNumber } from '../shared/vietqr';
import { generateRandomSecret, sha256Hex } from './crypto';
import {
  cancelPaymentLink,
  createPaymentLink,
  ensureSchema,
  getTransactionDetail,
  listBankAccounts,
  mapPaymentLinkRow,
  mapTransactionRow,
  TX_SUMMARY_COLUMNS,
} from './db';
import type { Env } from './env';
import {
  broadcastRealtimePaymentLink,
  disconnectApiKeySockets,
  getOpenApiHubEvents,
  getOpenApiHubStats,
  pushOpenApiTestEventToHub,
  scheduleRealtimeWakeup,
} from './realtime';

const AUTH_CACHE_TTL_MS = 60_000;
const LAST_USED_THROTTLE_MS = 15 * 60 * 1000;
const REST_RATE_LIMIT_MAX = 120;
const WS_RATE_LIMIT_MAX = 20;
const RATE_WINDOW_MS = 60_000;
const MAX_OPEN_API_JSON_BYTES = 16 * 1024;
const MAX_PAYMENT_LINK_AMOUNT = 10_000_000_000;
const MAX_PAYMENT_LINK_EXPIRES_MINUTES = 43_200;
const MAX_RATE_ENTRIES_BEFORE_PRUNE = 500;
const SUBPROTOCOL_KEY_RE = /^ppk_[A-Za-z0-9_-]{12,96}$/;
const FORBIDDEN_QUERY_PARAM_RE = /^(?:api_?key|access_?token|token|key)$/i;

const openApiSpecCache = new Map<string, { bodyStr: string; etag: string }>();

export interface CachedApiKey extends OpenApiKeyFilterConfig {
  key_prefix: string;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

const apiKeysCache = new WeakMap<D1Database, { expiresAt: number; byHash: Map<string, CachedApiKey> }>();
const lastUsedThrottle = new WeakMap<D1Database, Map<number, number>>();
const restRateLimits = new WeakMap<D1Database, Map<number, { count: number; resetAt: number }>>();
const wsRateLimits = new WeakMap<D1Database, Map<number, { count: number; resetAt: number }>>();

export function invalidateApiKeysCache(db: D1Database): void {
  apiKeysCache.delete(db);
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mapApiKeyRow(row: Record<string, unknown>, onlineSockets = 0): OpenApiKeyRecord {
  const scopes = parseJsonStringArray(row.scopes_json).filter((s): s is OpenApiScope =>
    (OPEN_API_SCOPES as readonly string[]).includes(s),
  );
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    key_prefix: String(row.key_prefix || ''),
    scopes,
    allowed_banks: parseJsonStringArray(row.allowed_banks_json).map((b) => b.toUpperCase()),
    order_prefixes: parseJsonStringArray(row.order_prefixes_json).map((p) => p.toUpperCase()),
    allowed_origins: parseJsonStringArray(row.allowed_origins_json),
    allow_sensitive: Boolean(row.allow_sensitive),
    is_active: Boolean(row.is_active),
    online_sockets: onlineSockets,
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function toCachedApiKey(row: Record<string, unknown>): CachedApiKey {
  const rec = mapApiKeyRow(row, 0);
  return {
    id: rec.id,
    name: rec.name,
    key_prefix: rec.key_prefix,
    scopes: rec.scopes,
    allowed_banks: rec.allowed_banks,
    order_prefixes: rec.order_prefixes,
    allowed_origins: rec.allowed_origins,
    allow_sensitive: rec.allow_sensitive,
    is_active: rec.is_active,
    last_used_at: rec.last_used_at,
    created_at: rec.created_at,
    updated_at: rec.updated_at,
  };
}

async function loadActiveApiKeysByHash(db: D1Database): Promise<Map<string, CachedApiKey>> {
  const now = Date.now();
  const cached = apiKeysCache.get(db);
  if (cached && cached.expiresAt > now) {
    return cached.byHash;
  }
  await ensureSchema(db);
  const { results } = await db
    .prepare(
      `SELECT id, name, key_hash, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
              allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
       FROM api_keys
       WHERE is_active = 1`,
    )
    .all<Record<string, unknown>>();
  const byHash = new Map<string, CachedApiKey>();
  for (const row of results) {
    const hash = String(row.key_hash || '').trim().toLowerCase();
    if (hash) {
      byHash.set(hash, toCachedApiKey(row));
    }
  }
  apiKeysCache.set(db, { expiresAt: now + AUTH_CACHE_TTL_MS, byHash });
  return byHash;
}

function checkInMemoryRateLimit(
  store: WeakMap<D1Database, Map<number, { count: number; resetAt: number }>>,
  db: D1Database,
  keyId: number,
  maxRequests: number,
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  let map = store.get(db);
  if (!map) {
    map = new Map();
    store.set(db, map);
  } else if (map.size > MAX_RATE_ENTRIES_BEFORE_PRUNE) {
    for (const [k, entry] of map) {
      if (entry.resetAt <= now) map.delete(k);
    }
  }
  const existing = map.get(keyId);
  if (!existing || existing.resetAt <= now) {
    map.set(keyId, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSec: 0 };
  }
  if (existing.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }
  existing.count += 1;
  return { allowed: true, remaining: Math.max(0, maxRequests - existing.count), retryAfterSec: 0 };
}

function touchApiKeyLastUsedThrottled(
  db: D1Database,
  keyId: number,
  waitUntil?: (p: Promise<unknown>) => void,
): void {
  const now = Date.now();
  let map = lastUsedThrottle.get(db);
  if (!map) {
    map = new Map();
    lastUsedThrottle.set(db, map);
  } else if (map.size > MAX_RATE_ENTRIES_BEFORE_PRUNE) {
    for (const [k, ts] of map) {
      if (now - ts >= LAST_USED_THROTTLE_MS) map.delete(k);
    }
  }
  const last = map.get(keyId) || 0;
  if (now - last < LAST_USED_THROTTLE_MS) return;
  map.set(keyId, now);
  const p = db
    .prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
    .bind(new Date(now).toISOString(), keyId)
    .run()
    .catch(() => {});
  if (waitUntil) waitUntil(p);
}

export async function getActiveApiKeyOrderPrefixes(db: D1Database): Promise<string[]> {
  try {
    const byHash = await loadActiveApiKeysByHash(db);
    if (byHash.size === 0) return [];
    const seen = new Set<string>();
    for (const key of byHash.values()) {
      for (const prefix of key.order_prefixes) {
        const clean = prefix.trim().toUpperCase();
        if (clean) seen.add(clean);
      }
    }
    return Array.from(seen);
  } catch {
    return [];
  }
}

export function extractOpenApiToken(
  request: Request,
  isStreamWs = false,
): { token: string; queryForbidden: boolean; usedSubprotocol: boolean } {
  const url = new URL(request.url);
  for (const [paramKey, paramVal] of url.searchParams.entries()) {
    if (FORBIDDEN_QUERY_PARAM_RE.test(paramKey) || paramVal.trim().startsWith('ppk_')) {
      return { token: '', queryForbidden: true, usedSubprotocol: false };
    }
  }
  const xApiKey = request.headers.get('x-api-key')?.trim() || '';
  if (xApiKey) {
    return { token: xApiKey, queryForbidden: false, usedSubprotocol: false };
  }
  const authHeader = request.headers.get('authorization')?.trim() || '';
  if (/^(?:Bearer|Apikey)\s+/i.test(authHeader)) {
    const tok = authHeader.replace(/^(?:Bearer|Apikey)\s+/i, '').trim();
    if (tok) {
      return { token: tok, queryForbidden: false, usedSubprotocol: false };
    }
  }
  if (isStreamWs) {
    const protoHeader = request.headers.get('sec-websocket-protocol') || '';
    const parts = protoHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const keyPart = parts.find((p) => SUBPROTOCOL_KEY_RE.test(p));
    if (keyPart && parts.includes('pay-v1')) {
      return { token: keyPart, queryForbidden: false, usedSubprotocol: true };
    }
  }
  return { token: '', queryForbidden: false, usedSubprotocol: false };
}

function resolveCorsOriginForKey(
  requestOrigin: string | null,
  expectedOrigin: string,
  allowedOrigins: readonly string[],
): { allowed: boolean; corsOrigin: string | null } {
  if (!requestOrigin) return { allowed: true, corsOrigin: null };
  const cleanOrigin = requestOrigin.trim();
  if (!cleanOrigin) return { allowed: true, corsOrigin: null };
  if (cleanOrigin === expectedOrigin) {
    return { allowed: true, corsOrigin: cleanOrigin };
  }
  if (allowedOrigins.includes('*')) {
    return { allowed: true, corsOrigin: cleanOrigin };
  }
  const lower = cleanOrigin.toLowerCase();
  if (allowedOrigins.some((o) => o.trim().toLowerCase() === lower)) {
    return { allowed: true, corsOrigin: cleanOrigin };
  }
  return { allowed: false, corsOrigin: null };
}

export type OpenApiAuthOutcome =
  | {
      ok: true;
      key: CachedApiKey;
      corsOrigin: string | null;
      rateRemaining: number;
      usedSubprotocol: boolean;
    }
  | {
      ok: false;
      status: number;
      body: OpenApiErrorResponse;
      headers: Record<string, string>;
      corsOrigin: string | null;
    };

export async function authenticateOpenApiKey(
  request: Request,
  env: Env,
  opts: {
    isStreamWs?: boolean;
    requiredScopes?: OpenApiScope[];
    waitUntil?: (p: Promise<unknown>) => void;
    enforceTokenRateLimit: (db: D1Database, req: Request) => Promise<void>;
    recordTokenFailure: (db: D1Database, req: Request) => Promise<void>;
  },
): Promise<OpenApiAuthOutcome> {
  const url = new URL(request.url);
  const requestOrigin = request.headers.get('origin')?.trim() || null;
  const sameOriginCors = requestOrigin === url.origin ? requestOrigin : null;

  const extracted = extractOpenApiToken(request, Boolean(opts.isStreamWs));
  if (extracted.queryForbidden) {
    return {
      ok: false,
      status: 401,
      body: {
        error: 'Không truyền API Key qua query string (?api_key=). Hãy dùng header Authorization, X-Api-Key hoặc Sec-WebSocket-Protocol.',
        code: 'QUERY_KEY_FORBIDDEN',
        status: 401,
      },
      headers: {},
      corsOrigin: sameOriginCors,
    };
  }

  if (!extracted.token || !extracted.token.startsWith('ppk_')) {
    await opts.enforceTokenRateLimit(env.DB, request);
    await opts.recordTokenFailure(env.DB, request);
    return {
      ok: false,
      status: 401,
      body: {
        error: 'Thiếu hoặc sai API Key (ppk_...)',
        code: 'UNAUTHORIZED',
        status: 401,
      },
      headers: {},
      corsOrigin: sameOriginCors,
    };
  }

  const hash = await sha256Hex(extracted.token);
  const byHash = await loadActiveApiKeysByHash(env.DB);
  const key = byHash.get(hash);
  if (!key) {
    await opts.enforceTokenRateLimit(env.DB, request);
    await opts.recordTokenFailure(env.DB, request);
    return {
      ok: false,
      status: 401,
      body: {
        error: 'API Key không hợp lệ hoặc đã bị vô hiệu hóa',
        code: 'UNAUTHORIZED',
        status: 401,
      },
      headers: {},
      corsOrigin: sameOriginCors,
    };
  }

  const originCheck = resolveCorsOriginForKey(requestOrigin, url.origin, key.allowed_origins);
  if (!originCheck.allowed) {
    return {
      ok: false,
      status: 403,
      body: {
        error: 'Origin không nằm trong danh sách Allowed Origins của API Key này',
        code: 'ORIGIN_FORBIDDEN',
        status: 403,
      },
      headers: {},
      corsOrigin: null,
    };
  }

  if (opts.requiredScopes && opts.requiredScopes.length > 0 && !hasOpenApiScope(key.scopes, opts.requiredScopes)) {
    return {
      ok: false,
      status: 403,
      body: {
        error: `API Key thiếu quyền yêu cầu (${opts.requiredScopes.join(' hoặc ')})`,
        code: 'INSUFFICIENT_SCOPE',
        status: 403,
      },
      headers: {},
      corsOrigin: originCheck.corsOrigin,
    };
  }

  const rate = checkInMemoryRateLimit(
    opts.isStreamWs ? wsRateLimits : restRateLimits,
    env.DB,
    key.id,
    opts.isStreamWs ? WS_RATE_LIMIT_MAX : REST_RATE_LIMIT_MAX,
  );
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      body: {
        error: `Vượt quá giới hạn tần suất API Key. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
        code: 'RATE_LIMITED',
        status: 429,
        retry_after: rate.retryAfterSec,
      },
      headers: {
        'Retry-After': String(rate.retryAfterSec),
        'X-RateLimit-Remaining': '0',
      },
      corsOrigin: originCheck.corsOrigin,
    };
  }

  touchApiKeyLastUsedThrottled(env.DB, key.id, opts.waitUntil);

  return {
    ok: true,
    key,
    corsOrigin: originCheck.corsOrigin,
    rateRemaining: rate.remaining,
    usedSubprotocol: extracted.usedSubprotocol,
  };
}

function buildMaskPrefix(rawKey: string): string {
  if (rawKey.length <= 12) return `${rawKey.slice(0, 6)}••••`;
  return `${rawKey.slice(0, 10)}••••${rawKey.slice(-4)}`;
}

function sanitizeScopesInput(input: unknown): OpenApiScope[] {
  if (!Array.isArray(input)) {
    throw new Error('scopes phải là một mảng hợp lệ');
  }
  const seen = new Set<OpenApiScope>();
  for (const raw of input) {
    const val = String(raw || '').trim() as OpenApiScope;
    if (!(OPEN_API_SCOPES as readonly string[]).includes(val)) {
      throw new Error(`Scope không hợp lệ: ${val}`);
    }
    seen.add(val);
  }
  if (seen.size === 0) {
    throw new Error('Phải chọn ít nhất một quyền (scope) cho API Key');
  }
  return Array.from(seen);
}

function sanitizeBanksInput(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('allowed_banks phải là mảng');
  const seen = new Set<string>();
  for (const raw of input) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const bank = findBank(trimmed);
    const code = (bank?.code || trimmed).toUpperCase();
    if (!/^[A-Z0-9_-]{2,20}$/.test(code)) {
      throw new Error(`Mã ngân hàng không hợp lệ: ${trimmed}`);
    }
    seen.add(code);
  }
  return Array.from(seen);
}

function sanitizePrefixesInput(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('order_prefixes phải là mảng');
  const seen = new Set<string>();
  for (const raw of input) {
    const cleaned = String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '');
    if (!cleaned) continue;
    if (cleaned.length > 24) {
      throw new Error(`Tiền tố mã đơn quá dài: ${cleaned}`);
    }
    seen.add(cleaned);
  }
  return Array.from(seen);
}

function sanitizeOriginsInput(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('allowed_origins phải là mảng');
  const seen = new Set<string>();
  for (const raw of input) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    if (trimmed === '*') {
      seen.add('*');
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Origin không hợp lệ: ${trimmed}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Origin phải dùng http:// hoặc https://: ${trimmed}`);
    }
    seen.add(parsed.origin.toLowerCase());
  }
  return Array.from(seen);
}

export async function listOpenApiKeysAdmin(
  env: Env,
  origin: string,
): Promise<{ data: OpenApiKeyRecord[]; meta: OpenApiKeysMeta }> {
  await ensureSchema(env.DB);
  const [{ results }, hubStats] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
              allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
       FROM api_keys
       ORDER BY id DESC`,
    ).all<Record<string, unknown>>(),
    getOpenApiHubStats(env),
  ]);
  const cleanOrigin = origin.replace(/\/+$/, '');
  const wsOrigin = cleanOrigin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return {
    data: results.map((r) => mapApiKeyRow(r, hubStats.sockets_by_key[String(r.id)] || 0)),
    meta: {
      total_online_sockets: hubStats.total_online_sockets,
      latest_event_id: hubStats.latest_event_id,
      stream_url: `${wsOrigin}/api/v1/stream`,
      openapi_url: `${cleanOrigin}/api/v1/openapi.json`,
      docs_url: `${cleanOrigin}/docs`,
    },
  };
}

export async function createOpenApiKeyAdmin(
  env: Env,
  body: Record<string, unknown>,
): Promise<{ data: OpenApiKeyRecord; raw_key: string }> {
  await ensureSchema(env.DB);
  const name = String(body.name || '').trim();
  if (!name || name.length > 100) {
    throw new Error('Tên API Key phải dài từ 1 đến 100 ký tự');
  }
  const scopes = sanitizeScopesInput(body.scopes);
  const allowedBanks = sanitizeBanksInput(body.allowed_banks);
  const orderPrefixes = sanitizePrefixesInput(body.order_prefixes);
  const allowedOrigins = sanitizeOriginsInput(body.allowed_origins);
  const allowSensitive = Boolean(body.allow_sensitive);

  const rawKey = generateRandomSecret('ppk_', 18);
  const keyHash = await sha256Hex(rawKey);
  const keyPrefix = buildMaskPrefix(rawKey);
  const nowIso = new Date().toISOString();

  const res = await env.DB.prepare(
    `INSERT INTO api_keys (
      name, key_hash, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
      allowed_origins_json, allow_sensitive, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(
      name,
      keyHash,
      keyPrefix,
      JSON.stringify(scopes),
      JSON.stringify(allowedBanks),
      JSON.stringify(orderPrefixes),
      JSON.stringify(allowedOrigins),
      allowSensitive ? 1 : 0,
      nowIso,
      nowIso,
    )
    .run();

  invalidateApiKeysCache(env.DB);
  const row = await env.DB.prepare(
    `SELECT id, name, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
            allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
     FROM api_keys WHERE id = ?`,
  )
    .bind(Number(res.meta.last_row_id))
    .first<Record<string, unknown>>();
  if (!row) throw new Error('Không thể đọc API Key vừa tạo');
  return { data: mapApiKeyRow(row, 0), raw_key: rawKey };
}

export async function updateOpenApiKeyAdmin(
  env: Env,
  id: number,
  body: Record<string, unknown>,
): Promise<OpenApiKeyRecord | null> {
  await ensureSchema(env.DB);
  const existing = await env.DB.prepare(
    `SELECT id, name, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
            allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
     FROM api_keys WHERE id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!existing) return null;

  const current = mapApiKeyRow(existing, 0);
  const name = body.name !== undefined ? String(body.name || '').trim() : current.name;
  if (!name || name.length > 100) {
    throw new Error('Tên API Key phải dài từ 1 đến 100 ký tự');
  }
  const scopes = body.scopes !== undefined ? sanitizeScopesInput(body.scopes) : current.scopes;
  const allowedBanks =
    body.allowed_banks !== undefined ? sanitizeBanksInput(body.allowed_banks) : current.allowed_banks;
  const orderPrefixes =
    body.order_prefixes !== undefined ? sanitizePrefixesInput(body.order_prefixes) : current.order_prefixes;
  const allowedOrigins =
    body.allowed_origins !== undefined ? sanitizeOriginsInput(body.allowed_origins) : current.allowed_origins;
  const allowSensitive =
    body.allow_sensitive !== undefined ? Boolean(body.allow_sensitive) : current.allow_sensitive;
  const isActive = body.is_active !== undefined ? Boolean(body.is_active) : current.is_active;
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `UPDATE api_keys
     SET name = ?, scopes_json = ?, allowed_banks_json = ?, order_prefixes_json = ?,
         allowed_origins_json = ?, allow_sensitive = ?, is_active = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(
      name,
      JSON.stringify(scopes),
      JSON.stringify(allowedBanks),
      JSON.stringify(orderPrefixes),
      JSON.stringify(allowedOrigins),
      allowSensitive ? 1 : 0,
      isActive ? 1 : 0,
      nowIso,
      id,
    )
    .run();

  invalidateApiKeysCache(env.DB);

  const shouldDisconnect =
    !isActive ||
    body.scopes !== undefined ||
    body.allowed_banks !== undefined ||
    body.order_prefixes !== undefined ||
    body.allow_sensitive !== undefined ||
    body.allowed_origins !== undefined;
  if (shouldDisconnect) {
    await disconnectApiKeySockets(
      env,
      id,
      isActive ? 'API key permissions updated; reconnect required' : 'API key disabled',
    );
  }

  const updatedRow = await env.DB.prepare(
    `SELECT id, name, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
            allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
     FROM api_keys WHERE id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!updatedRow) return null;
  const stats = await getOpenApiHubStats(env);
  return mapApiKeyRow(updatedRow, stats.sockets_by_key[String(id)] || 0);
}

export async function deleteOpenApiKeyAdmin(env: Env, id: number): Promise<boolean> {
  await ensureSchema(env.DB);
  const res = await env.DB.prepare('DELETE FROM api_keys WHERE id = ?').bind(id).run();
  invalidateApiKeysCache(env.DB);
  await disconnectApiKeySockets(env, id, 'API key deleted');
  return Number(res.meta.changes || 0) > 0;
}

export async function sendOpenApiTestEventAdmin(
  env: Env,
  id: number,
  body: Record<string, unknown>,
): Promise<{
  ok: true;
  delivered_sockets: number;
  event: OpenApiEventEnvelope<OpenApiTransaction>;
} | null> {
  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT id, name, key_prefix, scopes_json, allowed_banks_json, order_prefixes_json,
            allowed_origins_json, allow_sensitive, is_active, last_used_at, created_at, updated_at
     FROM api_keys WHERE id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const key = mapApiKeyRow(row, 0);

  const rawAmount = Number(body.amount);
  const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.round(rawAmount) : 150000;
  const bankCode = key.allowed_banks[0] || 'TPB';
  const bankInfo = findBank(bankCode);
  const rawOrderCode = typeof body.order_code === 'string' ? body.order_code.trim().toUpperCase() : '';
  const defaultOrderCode = key.order_prefixes[0] ? `${key.order_prefixes[0]}TEST01` : 'DHTEST01';
  const orderCode = rawOrderCode || defaultOrderCode;
  const nowIso = new Date().toISOString();

  const syntheticTx: TransactionRecord = {
    id: 0,
    order_id: orderCode,
    reference_code: `TEST${Date.now().toString().slice(-6)}`,
    amount,
    bank_code: bankInfo?.code || bankCode,
    bank_name: bankInfo?.shortName || bankCode,
    account_number: '0000000000',
    sender_name: 'NGUYEN VAN TEST',
    transaction_type: 'credit',
    transaction_date: nowIso,
    description: `${orderCode} Giao dich mo phong Open API`,
    balance_after: key.allow_sensitive ? 5000000 + amount : null,
    source: 'test',
    webhook_status: 'success',
    raw_data: null,
    created_at: nowIso,
  };

  const event: OpenApiEventEnvelope<OpenApiTransaction> = {
    event_id: 0,
    type: 'transaction.created',
    test: true,
    timestamp: nowIso,
    data: toOpenApiTransaction(syntheticTx, key.allow_sensitive),
  };

  const delivered = await pushOpenApiTestEventToHub(env, id, event);
  return { ok: true, delivered_sockets: delivered, event };
}

export function buildOpenApiV1Spec(origin: string, appTitle: string): Record<string, unknown> {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const wsOrigin = cleanOrigin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const errorSchemaRef = { $ref: '#/components/schemas/OpenApiErrorResponse' };

  return {
    openapi: '3.1.0',
    info: {
      title: `${appTitle} — Open API & Realtime Stream v1`,
      version: APP_VERSION,
      description:
        'Scoped REST & WebSocket Hibernation API for Pay Personal. Hibernation can reduce idle duration charges; plan limits still apply.',
    },
    servers: [
      { url: cleanOrigin, description: 'HTTPS REST API' },
      { url: wsOrigin, description: 'WebSocket Hibernation Stream' },
    ],
    security: [{ BearerAuth: [] }, { ApiKeyHeader: [] }],
    paths: {
      '/api/v1/openapi.json': {
        get: {
          summary: 'OpenAPI 3.1 Specification',
          security: [],
          responses: {
            '200': { description: 'OpenAPI JSON document' },
            '304': { description: 'Not Modified (ETag match)' },
          },
        },
      },
      '/api/v1/stream': {
        get: {
          summary: 'WebSocket Hibernation Realtime Stream (events:stream, transactions:read or links:read)',
          description:
            'Upgrade to WebSocket. Authenticate via Authorization: Bearer ppk_..., X-Api-Key: ppk_..., or Sec-WebSocket-Protocol: pay-v1, ppk_.... Pass ?since_id=N to replay up to 100 missed events from DO SQLite.',
          parameters: [
            {
              name: 'since_id',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description: 'Replay buffered events with event_id > since_id',
            },
          ],
          responses: {
            '101': { description: 'Switching Protocols (WebSocket)' },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: errorSchemaRef } } },
            '403': { description: 'Origin or Scope Forbidden', content: { 'application/json': { schema: errorSchemaRef } } },
            '429': { description: 'Rate Limited or Too Many Sockets', content: { 'application/json': { schema: errorSchemaRef } } },
          },
        },
      },
      '/api/v1/events': {
        get: {
          summary: 'Poll recent realtime events from DO SQLite ring buffer (ETag / 304)',
          parameters: [
            { name: 'since_id', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          ],
          responses: {
            '200': { description: 'Recent filtered events' },
            '304': { description: 'Not Modified' },
          },
        },
      },
      '/api/v1/transactions': {
        get: {
          summary: 'List filtered transactions (transactions:read)',
          parameters: [
            { name: 'since_id', in: 'query', schema: { type: 'integer', minimum: 0 } },
            { name: 'bank_code', in: 'query', schema: { type: 'string' } },
            { name: 'order_code', in: 'query', schema: { type: 'string' } },
            { name: 'type', in: 'query', schema: { type: 'string', enum: ['credit', 'debit'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          ],
          responses: {
            '200': { description: 'Filtered transactions list with ETag' },
            '304': { description: 'Not Modified' },
          },
        },
      },
      '/api/v1/transactions/{id}': {
        get: {
          summary: 'Get transaction by ID (transactions:read)',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            '200': { description: 'Transaction detail' },
            '404': { description: 'Not Found or Hidden by Key Filter', content: { 'application/json': { schema: errorSchemaRef } } },
          },
        },
      },
      '/api/v1/bank-accounts': {
        get: {
          summary: 'List allowed shop bank accounts (transactions:read or links:read)',
          responses: { '200': { description: 'Allowed bank accounts' } },
        },
      },
      '/api/v1/payment-links': {
        get: {
          summary: 'List payment links (links:read, zero-write expiry)',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
          ],
          responses: { '200': { description: 'Filtered payment links' } },
        },
        post: {
          summary: 'Create a VietQR payment link (links:write)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['amount'],
                  properties: {
                    amount: { type: 'integer', minimum: 1 },
                    title: { type: 'string' },
                    order_code: { type: 'string' },
                    customer_name: { type: 'string' },
                    discount: { type: 'integer', minimum: 0 },
                    bank_code: { type: 'string' },
                    account_number: { type: 'string' },
                    expires_in_minutes: { type: 'integer', minimum: 1 },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Created payment link' },
            '400': { description: 'Validation Error' },
            '403': { description: 'Scope, Bank, or Prefix Forbidden' },
            '409': { description: 'Duplicate order_code' },
          },
        },
      },
      '/api/v1/payment-links/{slug_or_order}': {
        get: {
          summary: 'Get payment link by slug or order_code (links:read, ETag / 304, zero-write)',
          parameters: [{ name: 'slug_or_order', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Payment link detail' },
            '304': { description: 'Not Modified' },
            '404': { description: 'Not Found' },
          },
        },
      },
      '/api/v1/payment-links/{slug_or_order}/cancel': {
        post: {
          summary: 'Cancel payment link (links:write)',
          parameters: [{ name: 'slug_or_order', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Cancelled payment link' },
            '404': { description: 'Not Found' },
            '409': { description: 'Already Paid' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        BearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'ppk_...' },
        ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
      },
      schemas: {
        OpenApiErrorResponse: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            code: { type: 'string' },
            status: { type: 'integer' },
            retry_after: { type: 'integer' },
          },
        },
      },
    },
  };
}

function escapeSqlLike(val: string): string {
  return val.replace(/[\\%_]/g, '\\$&');
}

function v1JsonString(
  bodyStr: string,
  status: number,
  securityHeaders: Record<string, string>,
  opts: {
    corsOrigin?: string | null;
    extraHeaders?: Record<string, string>;
    cacheControl?: string;
  } = {},
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': opts.cacheControl || 'no-store',
    Vary: 'Origin',
    ...securityHeaders,
    ...opts.extraHeaders,
  };
  if (opts.corsOrigin) {
    headers['Access-Control-Allow-Origin'] = opts.corsOrigin;
    headers['Access-Control-Expose-Headers'] = 'ETag, Retry-After, X-RateLimit-Remaining';
  }
  return new Response(bodyStr, { status, headers });
}

function v1Json(
  data: unknown,
  status: number,
  securityHeaders: Record<string, string>,
  opts: {
    corsOrigin?: string | null;
    extraHeaders?: Record<string, string>;
    cacheControl?: string;
  } = {},
): Response {
  return v1JsonString(JSON.stringify(data), status, securityHeaders, opts);
}

async function readBoundedOpenApiJson(
  request: Request,
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; code: string; error: string }
> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_OPEN_API_JSON_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      error: `Kích thước JSON vượt quá giới hạn ${MAX_OPEN_API_JSON_BYTES / 1024} KB`,
    };
  }
  let raw = '';
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_OPEN_API_JSON_BYTES) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            status: 413,
            code: 'PAYLOAD_TOO_LARGE',
            error: `Kích thước JSON vượt quá giới hạn ${MAX_OPEN_API_JSON_BYTES / 1024} KB`,
          };
        }
        raw += decoder.decode(value, { stream: true });
      }
    }
    raw += decoder.decode();
  } else {
    raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_OPEN_API_JSON_BYTES) {
      return {
        ok: false,
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        error: `Kích thước JSON vượt quá giới hạn ${MAX_OPEN_API_JSON_BYTES / 1024} KB`,
      };
    }
  }
  try {
    const parsed = raw.trim() ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, code: 'BAD_REQUEST', error: 'Payload JSON không hợp lệ' };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, code: 'BAD_REQUEST', error: 'Payload JSON không hợp lệ' };
  }
}

export async function handleOpenApiV1Request(
  request: Request,
  env: Env,
  deps: {
    securityHeaders: Record<string, string>;
    appTitle: string;
    waitUntil?: (p: Promise<unknown>) => void;
    enforceTokenRateLimit: (db: D1Database, req: Request) => Promise<void>;
    recordTokenFailure: (db: D1Database, req: Request) => Promise<void>;
  },
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const requestOrigin = request.headers.get('origin')?.trim() || null;

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...deps.securityHeaders,
        'Access-Control-Allow-Origin': requestOrigin || '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, X-Api-Key, Content-Type, If-None-Match',
        'Access-Control-Expose-Headers': 'ETag, Retry-After, X-RateLimit-Remaining',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    });
  }

  // 1. GET /api/v1/openapi.json (public, memoized per origin + appTitle + APP_VERSION)
  if (method === 'GET' && path === '/api/v1/openapi.json') {
    const memoKey = `${url.origin}\0${deps.appTitle}\0${APP_VERSION}`;
    let cachedSpec = openApiSpecCache.get(memoKey);
    if (!cachedSpec) {
      const spec = buildOpenApiV1Spec(url.origin, deps.appTitle);
      const bodyStr = JSON.stringify(spec);
      const etag = `"openapi-v1-${(await sha256Hex(bodyStr)).slice(0, 24)}"`;
      if (openApiSpecCache.size >= 16) {
        const oldestKey = openApiSpecCache.keys().next().value;
        if (oldestKey !== undefined) openApiSpecCache.delete(oldestKey);
      }
      cachedSpec = { bodyStr, etag };
      openApiSpecCache.set(memoKey, cachedSpec);
    }
    const publicHeaders: Record<string, string> = {
      ...deps.securityHeaders,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'ETag',
      'Cache-Control': 'public, max-age=3600',
      ETag: cachedSpec.etag,
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), cachedSpec.etag)) {
      return new Response(null, { status: 304, headers: publicHeaders });
    }
    return new Response(cachedSpec.bodyStr, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...publicHeaders },
    });
  }

  // 2. GET /api/v1/stream (WebSocket Hibernation)
  if (method === 'GET' && path === '/api/v1/stream') {
    const auth = await authenticateOpenApiKey(request, env, {
      isStreamWs: true,
      requiredScopes: ['events:stream', 'transactions:read', 'links:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return v1Json(
        { error: 'Expected Upgrade: websocket', code: 'UPGRADE_REQUIRED', status: 426 },
        426,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin },
      );
    }
    if (!env.REALTIME_HUB) {
      return v1Json(
        { error: 'Chưa gắn Durable Object REALTIME_HUB trong cấu hình Worker', code: 'SERVICE_UNAVAILABLE', status: 503 },
        503,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin },
      );
    }

    const stub = env.REALTIME_HUB.getByName('default');
    const hubUrl = new URL(request.url);
    const sinceParam = url.searchParams.get('since_id');
    hubUrl.search = '';
    hubUrl.searchParams.set('role', 'apikey');
    if (sinceParam !== null && sinceParam !== '') {
      hubUrl.searchParams.set('since_id', sinceParam);
    }
    const internalHeaders = new Headers(request.headers);
    internalHeaders.set(
      'X-Internal-Hub-Auth',
      JSON.stringify({
        key_id: auth.key.id,
        key_name: auth.key.name,
        scopes: auth.key.scopes,
        allowed_banks: auth.key.allowed_banks,
        order_prefixes: auth.key.order_prefixes,
        allow_sensitive: auth.key.allow_sensitive,
        subprotocol: auth.usedSubprotocol ? 'pay-v1' : undefined,
      }),
    );
    return stub.fetch(new Request(hubUrl.toString(), { method: request.method, headers: internalHeaders }));
  }

  // 3. GET /api/v1/events
  if (method === 'GET' && path === '/api/v1/events') {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['events:stream', 'transactions:read', 'links:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    const sinceId = Math.max(0, Math.floor(Number(url.searchParams.get('since_id') || 0) || 0));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit') || 50) || 50)));
    const hubRes = await getOpenApiHubEvents(env, sinceId, 100);
    const filtered: OpenApiEventEnvelope[] = [];
    for (const row of hubRes.rows) {
      const formatted = formatStoredOpenApiEventRow(row, auth.key);
      if (formatted) {
        filtered.push(formatted);
        if (filtered.length >= limit) break;
      }
    }
    const payload = {
      data: filtered,
      meta: {
        latest_event_id: hubRes.latest_event_id,
        count: filtered.length,
      },
    };
    const bodyStr = JSON.stringify(payload);
    const etag = `"events-${(await sha256Hex(bodyStr)).slice(0, 24)}"`;
    const baseHeaders: Record<string, string> = {
      ETag: etag,
      'X-RateLimit-Remaining': String(auth.rateRemaining),
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
      const headers: Record<string, string> = {
        ...deps.securityHeaders,
        'Cache-Control': 'private, no-cache',
        Vary: 'Origin',
        ...baseHeaders,
      };
      if (auth.corsOrigin) {
        headers['Access-Control-Allow-Origin'] = auth.corsOrigin;
        headers['Access-Control-Expose-Headers'] = 'ETag, Retry-After, X-RateLimit-Remaining';
      }
      return new Response(null, { status: 304, headers });
    }
    return v1JsonString(bodyStr, 200, deps.securityHeaders, {
      corsOrigin: auth.corsOrigin,
      cacheControl: 'private, no-cache',
      extraHeaders: baseHeaders,
    });
  }

  // 4. GET /api/v1/transactions
  if (method === 'GET' && path === '/api/v1/transactions') {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['transactions:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }

    const sinceRaw = url.searchParams.get('since_id');
    const sinceId = sinceRaw !== null && sinceRaw !== '' ? Math.max(0, Math.floor(Number(sinceRaw) || 0)) : 0;
    const bankCodeParam = (url.searchParams.get('bank_code') || '').trim().toUpperCase();
    const orderCodeParam = (url.searchParams.get('order_code') || '').trim().toUpperCase();
    const typeParam = (url.searchParams.get('type') || '').trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit') || 50) || 50)));

    let data: OpenApiTransaction[] = [];
    if (!(!auth.key.allow_sensitive && typeParam === 'debit')) {
      await ensureSchema(env.DB);
      const clauses: string[] = [];
      const bindings: unknown[] = [];

      if (sinceId > 0) {
        clauses.push('id > ?');
        bindings.push(sinceId);
      }
      if (!auth.key.allow_sensitive) {
        clauses.push("transaction_type = 'credit'");
      } else if (typeParam === 'credit' || typeParam === 'debit') {
        clauses.push('transaction_type = ?');
        bindings.push(typeParam);
      }
      if (auth.key.allowed_banks.length > 0) {
        clauses.push(`bank_code IN (${auth.key.allowed_banks.map(() => '?').join(', ')})`);
        bindings.push(...auth.key.allowed_banks);
      }
      if (bankCodeParam) {
        clauses.push('bank_code = ?');
        bindings.push(bankCodeParam);
      }
      if (orderCodeParam) {
        clauses.push('order_id = ?');
        bindings.push(orderCodeParam);
      }
      if (auth.key.order_prefixes.length > 0) {
        const prefixConds = auth.key.order_prefixes.map(() => "order_id LIKE ? ESCAPE '\\'");
        clauses.push(`(order_id IS NOT NULL AND (${prefixConds.join(' OR ')}))`);
        for (const p of auth.key.order_prefixes) {
          bindings.push(`${escapeSqlLike(p)}%`);
        }
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const orderSql = sinceId > 0 ? 'ORDER BY id ASC' : 'ORDER BY id DESC';
      const { results } = await env.DB.prepare(
        `SELECT ${TX_SUMMARY_COLUMNS} FROM transactions ${whereSql} ${orderSql} LIMIT ?`,
      )
        .bind(...bindings, limit)
        .all<Record<string, unknown>>();

      data = results
        .map(mapTransactionRow)
        .filter((tx) => isTxVisibleToKey(tx, auth.key))
        .map((tx) => toOpenApiTransaction(tx, auth.key.allow_sensitive));
    }

    const latestId = data.length > 0 ? Math.max(...data.map((t) => t.id)) : sinceId;
    const payload = { data, meta: { count: data.length, latest_id: latestId } };
    const bodyStr = JSON.stringify(payload);
    const etag = `"tx-${(await sha256Hex(bodyStr)).slice(0, 24)}"`;
    const baseHeaders = {
      ETag: etag,
      'X-RateLimit-Remaining': String(auth.rateRemaining),
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
      const headers: Record<string, string> = {
        ...deps.securityHeaders,
        'Cache-Control': 'private, no-cache',
        Vary: 'Origin',
        ...baseHeaders,
      };
      if (auth.corsOrigin) {
        headers['Access-Control-Allow-Origin'] = auth.corsOrigin;
        headers['Access-Control-Expose-Headers'] = 'ETag, Retry-After, X-RateLimit-Remaining';
      }
      return new Response(null, { status: 304, headers });
    }
    return v1JsonString(bodyStr, 200, deps.securityHeaders, {
      corsOrigin: auth.corsOrigin,
      cacheControl: 'private, no-cache',
      extraHeaders: baseHeaders,
    });
  }

  // 5. GET /api/v1/transactions/:id
  const txMatch = path.match(/^\/api\/v1\/transactions\/(\d+)$/);
  if (method === 'GET' && txMatch) {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['transactions:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    const tx = await getTransactionDetail(env.DB, Number(txMatch[1]));
    if (!tx || !isTxVisibleToKey(tx, auth.key)) {
      return v1Json(
        { error: 'Không tìm thấy giao dịch', code: 'NOT_FOUND', status: 404 },
        404,
        deps.securityHeaders,
        {
          corsOrigin: auth.corsOrigin,
          extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
        },
      );
    }
    return v1Json(
      { data: toOpenApiTransaction(tx, auth.key.allow_sensitive) },
      200,
      deps.securityHeaders,
      {
        corsOrigin: auth.corsOrigin,
        extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
      },
    );
  }

  // 6. GET /api/v1/bank-accounts
  if (method === 'GET' && path === '/api/v1/bank-accounts') {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['transactions:read', 'links:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    const allAccounts = await listBankAccounts(env.DB);
    const filtered: OpenApiBankAccount[] = allAccounts
      .filter(
        (a) =>
          auth.key.allowed_banks.length === 0 ||
          auth.key.allowed_banks.includes(a.bank_code.trim().toUpperCase()),
      )
      .map((a) => toOpenApiBankAccount(a, url.origin));
    return v1Json({ data: filtered }, 200, deps.securityHeaders, {
      corsOrigin: auth.corsOrigin,
      extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
    });
  }

  // 7 & 8. /api/v1/payment-links (GET zero-write expiry, POST create)
  if (path === '/api/v1/payment-links') {
    if (method === 'GET') {
      const auth = await authenticateOpenApiKey(request, env, {
        requiredScopes: ['links:read'],
        waitUntil: deps.waitUntil,
        enforceTokenRateLimit: deps.enforceTokenRateLimit,
        recordTokenFailure: deps.recordTokenFailure,
      });
      if (!auth.ok) {
        return v1Json(auth.body, auth.status, deps.securityHeaders, {
          corsOrigin: auth.corsOrigin,
          extraHeaders: auth.headers,
        });
      }
      await ensureSchema(env.DB);
      const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();
      const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit') || 50) || 50)));
      const fetchCap = statusFilter || auth.key.order_prefixes.length > 0 ? 250 : limit;
      const whereSql =
        auth.key.allowed_banks.length > 0
          ? `WHERE bank_code IN (${auth.key.allowed_banks.map(() => '?').join(', ')})`
          : '';
      const bindings: unknown[] =
        auth.key.allowed_banks.length > 0 ? [...auth.key.allowed_banks, fetchCap] : [fetchCap];
      const { results } = await env.DB.prepare(`SELECT * FROM payment_links ${whereSql} ORDER BY id DESC LIMIT ?`)
        .bind(...bindings)
        .all<Record<string, unknown>>();
      const nowIso = new Date().toISOString();
      const data: OpenApiPaymentLink[] = [];
      for (const row of results) {
        const link = mapPaymentLinkRow(row);
        if (!isLinkVisibleToKey(link, auth.key)) continue;
        const effectiveStatus = computeEffectivePaymentLinkStatus(link, nowIso);
        if (statusFilter && effectiveStatus !== statusFilter) continue;
        data.push(toOpenApiPaymentLink(link, url.origin, nowIso));
        if (data.length >= limit) break;
      }
      return v1Json({ data }, 200, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
      });
    }

    if (method === 'POST') {
      const auth = await authenticateOpenApiKey(request, env, {
        requiredScopes: ['links:write'],
        waitUntil: deps.waitUntil,
        enforceTokenRateLimit: deps.enforceTokenRateLimit,
        recordTokenFailure: deps.recordTokenFailure,
      });
      if (!auth.ok) {
        return v1Json(auth.body, auth.status, deps.securityHeaders, {
          corsOrigin: auth.corsOrigin,
          extraHeaders: auth.headers,
        });
      }

      const parsedBody = await readBoundedOpenApiJson(request);
      if (!parsedBody.ok) {
        return v1Json(
          { error: parsedBody.error, code: parsedBody.code, status: parsedBody.status },
          parsedBody.status,
          deps.securityHeaders,
          { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
        );
      }
      const body = parsedBody.body;

      const rawAmount = Number(body.amount ?? body.expected_amount);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > MAX_PAYMENT_LINK_AMOUNT) {
        return v1Json(
          {
            error: `amount phải là số nguyên dương từ 1 đến ${MAX_PAYMENT_LINK_AMOUNT.toLocaleString('en-US')}`,
            code: 'VALIDATION_ERROR',
            status: 400,
          },
          400,
          deps.securityHeaders,
          { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
        );
      }
      const expectedAmount = Math.round(rawAmount);

      const discountNum =
        body.discount !== undefined && body.discount !== null && body.discount !== '' ? Number(body.discount) : 0;
      if (!Number.isFinite(discountNum) || discountNum < 0 || Math.round(discountNum) > expectedAmount) {
        return v1Json(
          {
            error: 'discount phải từ 0 đến không vượt quá amount',
            code: 'VALIDATION_ERROR',
            status: 400,
          },
          400,
          deps.securityHeaders,
          { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
        );
      }
      const discount = Math.round(discountNum);

      let expiresMinutes: number | null = null;
      if (body.expires_in_minutes !== undefined && body.expires_in_minutes !== null && body.expires_in_minutes !== '') {
        const expNum = Number(body.expires_in_minutes);
        if (!Number.isFinite(expNum) || !Number.isInteger(expNum) || expNum < 1 || expNum > MAX_PAYMENT_LINK_EXPIRES_MINUTES) {
          return v1Json(
            {
              error: `expires_in_minutes phải là số nguyên từ 1 đến ${MAX_PAYMENT_LINK_EXPIRES_MINUTES}`,
              code: 'VALIDATION_ERROR',
              status: 400,
            },
            400,
            deps.securityHeaders,
            { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
          );
        }
        expiresMinutes = expNum;
      }

      const safeTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : '';
      const safeCustomerName =
        typeof body.customer_name === 'string' && body.customer_name.trim()
          ? body.customer_name.trim().slice(0, 120)
          : null;

      const allAccounts = await listBankAccounts(env.DB);
      const allowedAccounts =
        auth.key.allowed_banks.length > 0
          ? allAccounts.filter((a) => auth.key.allowed_banks.includes(a.bank_code.trim().toUpperCase()))
          : allAccounts;
      if (allowedAccounts.length === 0) {
        return v1Json(
          { error: 'Không có tài khoản ngân hàng nào khớp phạm vi của API Key', code: 'BANK_FORBIDDEN', status: 403 },
          403,
          deps.securityHeaders,
          { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
        );
      }

      const reqBankCode = typeof body.bank_code === 'string' ? body.bank_code.trim().toUpperCase() : '';
      const reqAccNum = normalizeAccountNumber(body.account_number as string | undefined);
      if (reqBankCode && auth.key.allowed_banks.length > 0) {
        const canonicalBank = (findBank(reqBankCode)?.code || reqBankCode).toUpperCase();
        if (!auth.key.allowed_banks.includes(canonicalBank)) {
          return v1Json(
            { error: `Ngân hàng ${canonicalBank} không nằm trong danh sách cho phép của API Key`, code: 'BANK_FORBIDDEN', status: 403 },
            403,
            deps.securityHeaders,
            { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
          );
        }
      }

      let chosenAccount = allowedAccounts.find((a) => a.is_default) || allowedAccounts[0];
      if (reqBankCode || reqAccNum) {
        const canonicalReqBank = reqBankCode ? (findBank(reqBankCode)?.code || reqBankCode).toUpperCase() : '';
        const matched = allowedAccounts.find((a) => {
          const bankMatch = !canonicalReqBank || a.bank_code.trim().toUpperCase() === canonicalReqBank;
          const accMatch = !reqAccNum || normalizeAccountNumber(a.account_number) === reqAccNum;
          return bankMatch && accMatch;
        });
        if (!matched) {
          return v1Json(
            { error: 'Tài khoản ngân hàng không tồn tại trong danh sách nhận tiền của shop', code: 'INVALID_BANK_ACCOUNT', status: 400 },
            400,
            deps.securityHeaders,
            { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
          );
        }
        chosenAccount = matched;
      }

      let orderCode: string;
      if (typeof body.order_code === 'string' && body.order_code.trim()) {
        orderCode = body.order_code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        if (!orderCode || orderCode.length > 40) {
          return v1Json(
            { error: 'order_code không hợp lệ (1-40 ký tự A-Z, 0-9, _, -)', code: 'VALIDATION_ERROR', status: 400 },
            400,
            deps.securityHeaders,
            { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
          );
        }
        if (
          auth.key.order_prefixes.length > 0 &&
          !auth.key.order_prefixes.some((p) => orderCode.startsWith(p.toUpperCase()))
        ) {
          return v1Json(
            {
              error: `order_code phải bắt đầu bằng một trong các tiền tố được phép: ${auth.key.order_prefixes.join(', ')}`,
              code: 'ORDER_PREFIX_FORBIDDEN',
              status: 403,
            },
            403,
            deps.securityHeaders,
            { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
          );
        }
      } else if (auth.key.order_prefixes.length > 0) {
        orderCode = `${auth.key.order_prefixes[0].toUpperCase()}${Math.floor(100000 + Math.random() * 900000)}`;
      } else {
        orderCode = `PAY${Math.floor(100000 + Math.random() * 900000)}`;
      }

      try {
        const created = await createPaymentLink(env.DB, {
          title: safeTitle,
          order_code: orderCode,
          customer_name: safeCustomerName,
          expected_amount: expectedAmount,
          discount,
          bank_code: chosenAccount.bank_code,
          account_number: chosenAccount.account_number,
          account_holder: chosenAccount.account_holder,
          expires_in_minutes: expiresMinutes,
        });
        if (created.expires_at) {
          await scheduleRealtimeWakeup(env, Date.parse(created.expires_at));
        }
        await broadcastRealtimePaymentLink(env, created);
        return v1Json(
          { data: toOpenApiPaymentLink(created, url.origin) },
          201,
          deps.securityHeaders,
          {
            corsOrigin: auth.corsOrigin,
            extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không thể tạo link thanh toán';
        const isConflict = /tồn tại|unique/i.test(msg);
        return v1Json(
          { error: msg, code: isConflict ? 'CONFLICT' : 'BAD_REQUEST', status: isConflict ? 409 : 400 },
          isConflict ? 409 : 400,
          deps.securityHeaders,
          {
            corsOrigin: auth.corsOrigin,
            extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
          },
        );
      }
    }
  }

  // 9 & 10. /api/v1/payment-links/:slug_or_order and /cancel
  const linkCancelMatch = path.match(/^\/api\/v1\/payment-links\/([^/]+)\/cancel$/);
  if (method === 'POST' && linkCancelMatch) {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['links:write'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    let keyParam: string;
    try {
      keyParam = decodeURIComponent(linkCancelMatch[1]).trim();
    } catch {
      return v1Json(
        { error: 'Tham số slug hoặc order_code không hợp lệ', code: 'BAD_REQUEST', status: 400 },
        400,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
      );
    }
    await ensureSchema(env.DB);
    const slugParam = keyParam.toLowerCase();
    const orderParam = keyParam.toUpperCase();
    const row = await env.DB.prepare(
      'SELECT * FROM payment_links WHERE slug = ? OR order_code = ? LIMIT 1',
    )
      .bind(slugParam, orderParam)
      .first<Record<string, unknown>>();
    const existing = row ? mapPaymentLinkRow(row) : null;
    if (!existing || !isLinkVisibleToKey(existing, auth.key)) {
      return v1Json(
        { error: 'Không tìm thấy link thanh toán', code: 'NOT_FOUND', status: 404 },
        404,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
      );
    }
    if (existing.status === 'paid' || existing.status === 'overpaid') {
      return v1Json(
        { error: 'Không thể hủy link thanh toán đã hoàn tất', code: 'ALREADY_PAID', status: 409 },
        409,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
      );
    }
    const updated = (await cancelPaymentLink(env.DB, existing.id)) || existing;
    await broadcastRealtimePaymentLink(env, updated);
    return v1Json(
      { data: toOpenApiPaymentLink(updated, url.origin) },
      200,
      deps.securityHeaders,
      {
        corsOrigin: auth.corsOrigin,
        extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) },
      },
    );
  }

  const linkDetailMatch = path.match(/^\/api\/v1\/payment-links\/([^/]+)$/);
  if (method === 'GET' && linkDetailMatch) {
    const auth = await authenticateOpenApiKey(request, env, {
      requiredScopes: ['links:read'],
      waitUntil: deps.waitUntil,
      enforceTokenRateLimit: deps.enforceTokenRateLimit,
      recordTokenFailure: deps.recordTokenFailure,
    });
    if (!auth.ok) {
      return v1Json(auth.body, auth.status, deps.securityHeaders, {
        corsOrigin: auth.corsOrigin,
        extraHeaders: auth.headers,
      });
    }
    let keyParam: string;
    try {
      keyParam = decodeURIComponent(linkDetailMatch[1]).trim();
    } catch {
      return v1Json(
        { error: 'Tham số slug hoặc order_code không hợp lệ', code: 'BAD_REQUEST', status: 400 },
        400,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
      );
    }
    await ensureSchema(env.DB);
    const slugParam = keyParam.toLowerCase();
    const orderParam = keyParam.toUpperCase();
    const row = await env.DB.prepare(
      'SELECT * FROM payment_links WHERE slug = ? OR order_code = ? LIMIT 1',
    )
      .bind(slugParam, orderParam)
      .first<Record<string, unknown>>();
    const existing = row ? mapPaymentLinkRow(row) : null;
    if (!existing || !isLinkVisibleToKey(existing, auth.key)) {
      return v1Json(
        { error: 'Không tìm thấy link thanh toán', code: 'NOT_FOUND', status: 404 },
        404,
        deps.securityHeaders,
        { corsOrigin: auth.corsOrigin, extraHeaders: { 'X-RateLimit-Remaining': String(auth.rateRemaining) } },
      );
    }
    const nowIso = new Date().toISOString();
    const mapped = toOpenApiPaymentLink(existing, url.origin, nowIso);
    const payload = { data: mapped };
    const bodyStr = JSON.stringify(payload);
    const etag = `"link-${(await sha256Hex(bodyStr)).slice(0, 24)}"`;
    const baseHeaders = {
      ETag: etag,
      'X-RateLimit-Remaining': String(auth.rateRemaining),
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
      const headers: Record<string, string> = {
        ...deps.securityHeaders,
        'Cache-Control': 'private, no-cache',
        Vary: 'Origin',
        ...baseHeaders,
      };
      if (auth.corsOrigin) {
        headers['Access-Control-Allow-Origin'] = auth.corsOrigin;
        headers['Access-Control-Expose-Headers'] = 'ETag, Retry-After, X-RateLimit-Remaining';
      }
      return new Response(null, { status: 304, headers });
    }
    return v1JsonString(bodyStr, 200, deps.securityHeaders, {
      corsOrigin: auth.corsOrigin,
      cacheControl: 'private, no-cache',
      extraHeaders: baseHeaders,
    });
  }

  return v1Json(
    { error: 'Open API v1 endpoint không tồn tại', code: 'NOT_FOUND', status: 404 },
    404,
    deps.securityHeaders,
  );
}
