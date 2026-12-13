import { finishTelegramQrSessions } from './telegram-transport';
import { DurableObject } from 'cloudflare:workers';
import type {
  PaymentLinkRecord,
  PublicPaymentLinkRealtimeSnapshot,
  RealtimeEventPayload,
  TransactionRecord,
} from '../shared/types';
import {
  formatStoredOpenApiEventRow,
  hasOpenApiScope,
  isLinkVisibleToKey,
  isTxVisibleToKey,
  OPEN_API_SCOPES,
  toOpenApiPaymentLinkSnapshot,
  toOpenApiTransaction,
  type OpenApiConnectedMessage,
  type OpenApiEventEnvelope,
  type OpenApiEventType,
  type OpenApiKeyFilterConfig,
  type OpenApiScope,
} from '../shared/open-api';
import { expireDuePaymentLinks, getNextScheduledWorkEpochMs, mapTransactionRow, TX_SUMMARY_COLUMNS } from './db';
import { retryDueDeliveries } from './dispatcher';
import type { Env } from './env';

const MAX_RECENT_EVENTS = 25;
const MAX_OPEN_API_EVENTS = 100;
const MAX_CHECKOUT_SOCKETS_PER_SLUG = 25;
const MAX_TOTAL_CHECKOUT_SOCKETS = 200;
const MAX_OPEN_API_SOCKETS_PER_KEY = 5;
const MAX_TOTAL_OPEN_API_SOCKETS = 100;
const MAX_WS_MESSAGE_BYTES = 256;

function sanitizeForStaff(tx: TransactionRecord): TransactionRecord {
  return {
    ...tx,
    balance_after: null,
    tags: undefined,
    exclude_from_report: false,
    raw_data: null,
  };
}

function isAllowedForStaff(tx: TransactionRecord, allowedBanks?: string[]): boolean {
  if (tx.transaction_type !== 'credit') return false;
  if (!allowedBanks || allowedBanks.length === 0) return true;
  const upper = tx.bank_code.toUpperCase();
  return allowedBanks.some((b) => b.trim().toUpperCase() === upper);
}

export class RealtimeHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      if (this.ctx.storage?.sql) {
        this.ctx.storage.sql.exec(`
          CREATE TABLE IF NOT EXISTS recent_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            payload TEXT NOT NULL,
            created_at TEXT NOT NULL
          )
        `);
        this.ctx.storage.sql.exec(`
          CREATE TABLE IF NOT EXISTS open_api_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            payload TEXT NOT NULL,
            created_at TEXT NOT NULL
          )
        `);
      }
      if (
        typeof WebSocketRequestResponsePair !== 'undefined' &&
        typeof this.ctx.setWebSocketAutoResponse === 'function'
      ) {
        this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      }
    });
  }

  private readRecentTransactions(): TransactionRecord[] {
    if (!this.ctx.storage?.sql) return [];
    const rows = this.ctx.storage.sql
      .exec<{ payload: string }>('SELECT payload FROM recent_events ORDER BY id DESC LIMIT 10')
      .toArray();
    const out: TransactionRecord[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.payload) as TransactionRecord);
      } catch {
        // ignore corrupted row
      }
    }
    return out;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    const url = new URL(request.url);
    const roleParam = url.searchParams.get('role');
    const role =
      roleParam === 'admin'
        ? 'admin'
        : roleParam === 'checkout'
          ? 'checkout'
          : roleParam === 'apikey'
            ? 'apikey'
            : 'staff';
    const slug = (url.searchParams.get('slug') || '').trim().toLowerCase();
    const sid = url.searchParams.get('sid')?.trim() || undefined;
    const banksParam = (url.searchParams.get('banks') || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    if (role === 'checkout' && !slug) {
      return new Response('Missing checkout slug', { status: 400 });
    }

    if (role === 'apikey') {
      return this.handleOpenApiStreamUpgrade(request, url);
    }

    const hasTagSupport = typeof this.ctx.getTags === 'function';
    const tag = role === 'checkout' ? `checkout:${slug}` : role;
    if (role === 'checkout') {
      const allSockets = this.ctx.getWebSockets();
      let totalCheckout = 0;
      const sameSlugSockets: WebSocket[] = [];
      for (const ws of allSockets) {
        const att = this.readAttachment(ws);
        if (att?.role === 'checkout') {
          totalCheckout += 1;
          if (att.slug === slug) {
            sameSlugSockets.push(ws);
          }
        }
      }
      const taggedSlugSockets = hasTagSupport ? this.ctx.getWebSockets(tag) : sameSlugSockets;
      if (totalCheckout >= MAX_TOTAL_CHECKOUT_SOCKETS && taggedSlugSockets.length < MAX_CHECKOUT_SOCKETS_PER_SLUG) {
        return new Response('Too many active checkout connections', { status: 429 });
      }
      if (taggedSlugSockets.length >= MAX_CHECKOUT_SOCKETS_PER_SLUG) {
        const excess = taggedSlugSockets.length - MAX_CHECKOUT_SOCKETS_PER_SLUG + 1;
        for (let i = 0; i < excess; i += 1) {
          try {
            taggedSlugSockets[i].close(1000, 'Superseded by newer checkout connection');
          } catch {
            // already closed
          }
        }
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, [tag]);
    const attachable = server as WebSocket & { serializeAttachment?: (val: unknown) => void };
    if (role === 'checkout') {
      attachable.serializeAttachment?.({ role: 'checkout', slug });
      const checkoutWelcome: RealtimeEventPayload = {
        type: 'connected',
        timestamp: new Date().toISOString(),
      };
      try {
        server.send(JSON.stringify(checkoutWelcome));
      } catch {
        // client disconnected immediately
      }
    } else {
      attachable.serializeAttachment?.({ role, banks: banksParam, sid });
      const recentRaw = this.readRecentTransactions();
      const recent =
        role === 'staff'
          ? recentRaw.filter((t) => isAllowedForStaff(t, banksParam)).map(sanitizeForStaff)
          : recentRaw;

      const welcome: RealtimeEventPayload = {
        type: 'connected',
        online: this.ctx.getWebSockets().length,
        recent,
        timestamp: new Date().toISOString(),
      };
      try {
        server.send(JSON.stringify(welcome));
      } catch {
        // client disconnected immediately
      }
    }

    try {
      return new Response(null, { status: 101, webSocket: client } as ResponseInit);
    } catch {
      // Node.js undici Response rejects status 101 in unit tests while Cloudflare workerd accepts it natively
      return { status: 101, webSocket: client, headers: new Headers() } as unknown as Response;
    }
  }

  private sendToSockets(sockets: WebSocket[], eventPayload: string): number {
    let delivered = 0;
    for (const ws of sockets) {
      try {
        ws.send(eventPayload);
        delivered += 1;
      } catch {
        try {
          ws.close(1011, 'Send failed');
        } catch {
          // already closed
        }
      }
    }
    return delivered;
  }

  private readAttachment(ws: WebSocket): {
    role?: string;
    banks: string[];
    sid?: string;
    slug?: string;
    key_id?: number;
    key_name?: string;
    scopes: OpenApiScope[];
    allowed_banks: string[];
    order_prefixes: string[];
    allow_sensitive: boolean;
  } | null {
    const attachable = ws as WebSocket & {
      deserializeAttachment?: () => {
        role?: unknown;
        banks?: unknown;
        sid?: unknown;
        slug?: unknown;
        key_id?: unknown;
        key_name?: unknown;
        scopes?: unknown;
        allowed_banks?: unknown;
        order_prefixes?: unknown;
        allow_sensitive?: unknown;
      } | null;
    };
    const att = attachable.deserializeAttachment?.();
    if (!att || typeof att !== 'object') return null;
    const banks = Array.isArray(att.banks)
      ? att.banks.map((b: unknown) => String(b).trim().toUpperCase()).filter(Boolean)
      : [];
    const allowedBanks = Array.isArray(att.allowed_banks)
      ? att.allowed_banks.map((b: unknown) => String(b).trim().toUpperCase()).filter(Boolean)
      : [];
    const orderPrefixes = Array.isArray(att.order_prefixes)
      ? att.order_prefixes.map((p: unknown) => String(p).trim().toUpperCase()).filter(Boolean)
      : [];
    const scopes = Array.isArray(att.scopes)
      ? att.scopes
          .map((s: unknown) => String(s).trim())
          .filter((s: string): s is OpenApiScope => (OPEN_API_SCOPES as readonly string[]).includes(s))
      : [];
    const sid = typeof att.sid === 'string' && att.sid.trim() ? att.sid.trim() : undefined;
    const slug = typeof att.slug === 'string' && att.slug.trim() ? att.slug.trim().toLowerCase() : undefined;
    const keyId = Number(att.key_id);
    return {
      role: typeof att.role === 'string' ? att.role : undefined,
      banks,
      sid,
      slug,
      key_id: Number.isFinite(keyId) && keyId > 0 ? keyId : undefined,
      key_name: typeof att.key_name === 'string' ? att.key_name : undefined,
      scopes,
      allowed_banks: allowedBanks,
      order_prefixes: orderPrefixes,
      allow_sensitive: Boolean(att.allow_sensitive),
    };
  }

  private getOpenApiSockets(keyId?: number): Array<{ ws: WebSocket; key: OpenApiKeyFilterConfig }> {
    const hasTagSupport = typeof this.ctx.getTags === 'function';
    const rawSockets = hasTagSupport
      ? this.ctx.getWebSockets(keyId !== undefined ? `apikey:${keyId}` : 'apikey')
      : this.ctx.getWebSockets();
    const out: Array<{ ws: WebSocket; key: OpenApiKeyFilterConfig }> = [];
    for (const ws of rawSockets) {
      const att = this.readAttachment(ws);
      if (att?.role !== 'apikey' || !att.key_id) continue;
      if (keyId !== undefined && att.key_id !== keyId) continue;
      out.push({
        ws,
        key: {
          id: att.key_id,
          name: att.key_name || `key_${att.key_id}`,
          scopes: att.scopes,
          allowed_banks: att.allowed_banks,
          order_prefixes: att.order_prefixes,
          allowed_origins: [],
          allow_sensitive: att.allow_sensitive,
        },
      });
    }
    return out;
  }

  private appendOpenApiEvent(eventType: OpenApiEventType, payloadObj: unknown, createdAt: string): number {
    if (!this.ctx.storage?.sql) return 0;
    const rows = this.ctx.storage.sql
      .exec<{ id: number }>(
        'INSERT INTO open_api_events (event_type, payload, created_at) VALUES (?, ?, ?) RETURNING id',
        eventType,
        JSON.stringify(payloadObj),
        createdAt,
      )
      .toArray();
    const insertedId = Number(rows?.[0]?.id || 0);
    this.ctx.storage.sql.exec(
      'DELETE FROM open_api_events WHERE id <= (SELECT COALESCE(MAX(id), 0) - ? FROM open_api_events)',
      MAX_OPEN_API_EVENTS,
    );
    return insertedId;
  }

  private readOpenApiEventBounds(): { minId: number; latestId: number } {
    if (!this.ctx.storage?.sql) return { minId: 0, latestId: 0 };
    const rows = this.ctx.storage.sql
      .exec<{ min_id: number | null; max_id: number | null }>(
        'SELECT MIN(id) AS min_id, MAX(id) AS max_id FROM open_api_events',
      )
      .toArray();
    return {
      minId: Number(rows?.[0]?.min_id || 0),
      latestId: Number(rows?.[0]?.max_id || 0),
    };
  }

  private handleOpenApiStreamUpgrade(request: Request, url: URL): Response {
    const parseJsonArr = (raw: string | null): string[] => {
      if (!raw) return [];
      try {
        const arr = JSON.parse(raw) as unknown;
        return Array.isArray(arr) ? arr.map((x) => String(x)) : [];
      } catch {
        return [];
      }
    };

    interface InternalHubAuth {
      key_id?: unknown;
      key_name?: unknown;
      scopes?: unknown;
      allowed_banks?: unknown;
      order_prefixes?: unknown;
      allow_sensitive?: unknown;
      subprotocol?: unknown;
    }
    const rawHubHeader = request.headers.get('x-internal-hub-auth');
    const hubAuth: InternalHubAuth | null = (() => {
      if (!rawHubHeader) return null;
      try {
        const parsed = JSON.parse(rawHubHeader) as unknown;
        return parsed && typeof parsed === 'object' ? (parsed as InternalHubAuth) : null;
      } catch {
        return null;
      }
    })();

    const keyId = Number(hubAuth?.key_id ?? url.searchParams.get('key_id') ?? 0);
    if (!Number.isInteger(keyId) || keyId <= 0) {
      return new Response(JSON.stringify({ error: 'Invalid key_id', code: 'BAD_REQUEST', status: 400 }), {
        status: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const keyName =
      (typeof hubAuth?.key_name === 'string' && hubAuth.key_name) ||
      url.searchParams.get('key_name') ||
      `key_${keyId}`;
    const rawScopes = Array.isArray(hubAuth?.scopes)
      ? hubAuth.scopes.map((x) => String(x))
      : parseJsonArr(url.searchParams.get('scopes'));
    const scopes = rawScopes.filter((s): s is OpenApiScope =>
      (OPEN_API_SCOPES as readonly string[]).includes(s),
    );
    const allowedBanks = (
      Array.isArray(hubAuth?.allowed_banks)
        ? hubAuth.allowed_banks.map((x) => String(x))
        : parseJsonArr(url.searchParams.get('allowed_banks'))
    ).map((s) => s.toUpperCase());
    const orderPrefixes = (
      Array.isArray(hubAuth?.order_prefixes)
        ? hubAuth.order_prefixes.map((x) => String(x))
        : parseJsonArr(url.searchParams.get('order_prefixes'))
    ).map((s) => s.toUpperCase());
    const allowSensitive =
      hubAuth && typeof hubAuth.allow_sensitive === 'boolean'
        ? hubAuth.allow_sensitive
        : url.searchParams.get('allow_sensitive') === '1';
    const forcedSubprotocol =
      (typeof hubAuth?.subprotocol === 'string' && hubAuth.subprotocol) ||
      url.searchParams.get('subprotocol') ||
      '';

    const allApikeySockets = this.getOpenApiSockets();
    const sameKeySockets = allApikeySockets.filter((entry) => entry.key.id === keyId);
    if (
      allApikeySockets.length >= MAX_TOTAL_OPEN_API_SOCKETS &&
      sameKeySockets.length < MAX_OPEN_API_SOCKETS_PER_KEY
    ) {
      return new Response(
        JSON.stringify({
          error: 'Quá nhiều kết nối realtime API đang hoạt động',
          code: 'TOO_MANY_CONNECTIONS',
          status: 429,
        }),
        { status: 429, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
      );
    }
    if (sameKeySockets.length >= MAX_OPEN_API_SOCKETS_PER_KEY) {
      const excess = sameKeySockets.length - MAX_OPEN_API_SOCKETS_PER_KEY + 1;
      for (let i = 0; i < excess; i += 1) {
        try {
          sameKeySockets[i].ws.close(1000, 'Superseded by newer API stream connection');
        } catch {
          // already closed
        }
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server, ['apikey', `apikey:${keyId}`]);
    const attachable = server as WebSocket & { serializeAttachment?: (val: unknown) => void };
    const keyConfig: OpenApiKeyFilterConfig = {
      id: keyId,
      name: keyName,
      scopes,
      allowed_banks: allowedBanks,
      order_prefixes: orderPrefixes,
      allowed_origins: [],
      allow_sensitive: allowSensitive,
    };
    attachable.serializeAttachment?.({
      role: 'apikey',
      key_id: keyId,
      key_name: keyName,
      scopes,
      allowed_banks: allowedBanks,
      order_prefixes: orderPrefixes,
      allow_sensitive: allowSensitive,
    });

    const sinceRaw = url.searchParams.get('since_id');
    const hasSince = sinceRaw !== null && sinceRaw !== '';
    const parsedSince = hasSince ? Math.max(0, Math.floor(Number(sinceRaw) || 0)) : null;
    const { minId, latestId } = this.readOpenApiEventBounds();

    const replayedEnvelopes: OpenApiEventEnvelope[] = [];
    let missedEvents = false;
    if (parsedSince !== null && this.ctx.storage?.sql) {
      missedEvents = minId > 0 && minId > parsedSince + 1;
      const rows = this.ctx.storage.sql
        .exec<{ id: number; event_type: string; payload: string; created_at: string }>(
          'SELECT id, event_type, payload, created_at FROM open_api_events WHERE id > ? ORDER BY id ASC LIMIT ?',
          parsedSince,
          MAX_OPEN_API_EVENTS,
        )
        .toArray();
      for (const row of rows) {
        const formatted = formatStoredOpenApiEventRow(row, keyConfig);
        if (formatted) replayedEnvelopes.push(formatted);
      }
    }

    const connectedMsg: OpenApiConnectedMessage = {
      type: 'connected',
      key_id: keyId,
      key_name: keyName,
      scopes,
      latest_event_id: latestId,
      replayed_count: replayedEnvelopes.length,
      missed_events: missedEvents,
      timestamp: new Date().toISOString(),
    };

    try {
      server.send(JSON.stringify(connectedMsg));
      for (const envMsg of replayedEnvelopes) {
        server.send(JSON.stringify(envMsg));
      }
    } catch {
      // client disconnected immediately
    }

    const reqProtoHeader = request.headers.get('sec-websocket-protocol') || '';
    const requestedSubprotos = reqProtoHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const echoProto =
      forcedSubprotocol === 'pay-v1' || requestedSubprotos.includes('pay-v1')
        ? 'pay-v1'
        : null;
    const respHeaders = new Headers();
    if (echoProto) {
      respHeaders.set('Sec-WebSocket-Protocol', echoProto);
    }

    try {
      return new Response(null, { status: 101, headers: respHeaders, webSocket: client } as ResponseInit);
    } catch {
      return { status: 101, webSocket: client, headers: respHeaders } as unknown as Response;
    }
  }

  private partitionSockets(): {
    adminSockets: WebSocket[];
    staffSockets: Array<{ ws: WebSocket; banks: string[] }>;
  } {
    const hasTagSupport = typeof this.ctx.getTags === 'function';
    const adminSockets: WebSocket[] = [];
    const staffSockets: Array<{ ws: WebSocket; banks: string[] }> = [];
    const seenStaff = new Set<WebSocket>();

    if (hasTagSupport) {
      for (const ws of this.ctx.getWebSockets('staff')) {
        if (seenStaff.has(ws)) continue;
        const att = this.readAttachment(ws);
        if (att?.role === 'checkout' || att?.role === 'apikey') continue;
        seenStaff.add(ws);
        staffSockets.push({ ws, banks: att?.banks || [] });
      }
      for (const ws of this.ctx.getWebSockets('admin')) {
        if (seenStaff.has(ws)) continue;
        const att = this.readAttachment(ws);
        if (att?.role === 'checkout' || att?.role === 'apikey') continue;
        if (att?.role === 'staff') {
          seenStaff.add(ws);
          staffSockets.push({ ws, banks: att.banks });
        } else {
          adminSockets.push(ws);
        }
      }
      return { adminSockets, staffSockets };
    }

    // Fallback when DO runtime/shim lacks getTags: fail closed on untagged/unknown sockets
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.readAttachment(ws);
      if (att?.role === 'checkout' || att?.role === 'apikey') continue;
      if (att?.role === 'admin') {
        adminSockets.push(ws);
      } else {
        staffSockets.push({ ws, banks: att?.banks || [] });
      }
    }
    return { adminSockets, staffSockets };
  }

  async disconnectStaffSockets(): Promise<number> {
    const { staffSockets } = this.partitionSockets();
    let closed = 0;
    for (const entry of staffSockets) {
      try {
        entry.ws.close(1008, 'Staff viewer disabled or token rotated');
        closed += 1;
      } catch {
        // already closed
      }
    }
    return closed;
  }

  async disconnectAdminSockets(
    onlySessionIds?: string[],
    exceptSessionId?: string | null,
  ): Promise<number> {
    const { adminSockets } = this.partitionSockets();
    const hasOnly = Array.isArray(onlySessionIds);
    const onlySet = hasOnly
      ? new Set(onlySessionIds.map((s) => s.trim()).filter(Boolean))
      : null;
    const keepSid = typeof exceptSessionId === 'string' && exceptSessionId.trim() ? exceptSessionId.trim() : null;

    if (hasOnly && onlySet!.size === 0 && !keepSid) {
      return 0;
    }

    let closed = 0;
    for (const ws of adminSockets) {
      const sid = this.readAttachment(ws)?.sid;
      const shouldClose = onlySet
        ? Boolean(sid && onlySet.has(sid))
        : keepSid
          ? sid !== keepSid
          : true;
      if (!shouldClose) continue;
      try {
        ws.close(1008, 'Admin session revoked');
        closed += 1;
      } catch {
        // already closed
      }
    }
    return closed;
  }

  async broadcastTransaction(
    tx: TransactionRecord,
    staffAllowedBanks?: string[],
    staffViewerEnabled = true,
  ): Promise<number> {
    const nowIso = new Date().toISOString();
    if (this.ctx.storage?.sql) {
      this.ctx.storage.sql.exec(
        'INSERT INTO recent_events (payload, created_at) VALUES (?, ?)',
        JSON.stringify(tx),
        nowIso,
      );
      this.ctx.storage.sql.exec(
        'DELETE FROM recent_events WHERE id <= (SELECT COALESCE(MAX(id), 0) - ? FROM recent_events)',
        MAX_RECENT_EVENTS,
      );
    }
    const openApiEventId = this.appendOpenApiEvent(
      'transaction.created',
      { ...tx, raw_data: null },
      nowIso,
    );

    const { adminSockets, staffSockets } = this.partitionSockets();

    const adminPayload = JSON.stringify({
      type: 'transaction.created',
      transaction: tx,
      timestamp: nowIso,
    } satisfies RealtimeEventPayload);

    let delivered = this.sendToSockets(adminSockets, adminPayload);

    if (staffSockets.length > 0) {
      if (!staffViewerEnabled) {
        await this.disconnectStaffSockets();
      } else if (tx.transaction_type === 'credit') {
        const staffPayload = JSON.stringify({
          type: 'transaction.created',
          transaction: sanitizeForStaff(tx),
          timestamp: nowIso,
        } satisfies RealtimeEventPayload);
        for (const entry of staffSockets) {
          const effectiveAllowed =
            staffAllowedBanks && staffAllowedBanks.length > 0 ? staffAllowedBanks : entry.banks;
          if (isAllowedForStaff(tx, effectiveAllowed)) {
            delivered += this.sendToSockets([entry.ws], staffPayload);
          }
        }
      }
    }

    // Only the balance tier affects the wire format. Never share bytes across events or tiers.
    const apiPayloads: { withBalance?: string; withoutBalance?: string } = {};
    for (const entry of this.getOpenApiSockets()) {
      if (!hasOpenApiScope(entry.key.scopes, ['events:stream', 'transactions:read'])) continue;
      if (!isTxVisibleToKey(tx, entry.key)) continue;
      const tier = entry.key.allow_sensitive ? 'withBalance' : 'withoutBalance';
      apiPayloads[tier] ??= JSON.stringify({
        event_id: openApiEventId,
        type: 'transaction.created',
        test: false,
        timestamp: nowIso,
        data: toOpenApiTransaction(tx, entry.key.allow_sensitive),
      } satisfies OpenApiEventEnvelope);
      delivered += this.sendToSockets([entry.ws], apiPayloads[tier]);
    }

    return delivered;
  }

  async broadcastTransactionUpdate(tx: TransactionRecord): Promise<number> {
    const nowIso = new Date().toISOString();
    if (this.ctx.storage?.sql) {
      const rows = this.ctx.storage.sql
        .exec<{ id: number; payload: string }>('SELECT id, payload FROM recent_events ORDER BY id DESC')
        .toArray();
      const serialized = JSON.stringify(tx);
      for (const r of rows) {
        try {
          const parsed = JSON.parse(r.payload) as { id?: unknown };
          if (Number(parsed?.id) === tx.id) {
            this.ctx.storage.sql.exec('UPDATE recent_events SET payload = ? WHERE id = ?', serialized, r.id);
          }
        } catch {
          // ignore corrupted row
        }
      }
    }

    const { adminSockets } = this.partitionSockets();
    const adminPayload = JSON.stringify({
      type: 'transaction.updated',
      transaction: tx,
      timestamp: nowIso,
    } satisfies RealtimeEventPayload);

    return this.sendToSockets(adminSockets, adminPayload);
  }

  async broadcastPaymentLinkUpdate(link: PaymentLinkRecord): Promise<number> {
    const slug = link.slug.trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const openApiEventId = this.appendOpenApiEvent('payment_link.updated', link, nowIso);
    const snapshot: PublicPaymentLinkRealtimeSnapshot = {
      slug,
      order_code: link.order_code,
      status: link.status,
      expected_amount: link.expected_amount,
      paid_amount: link.paid_amount,
      remaining_amount: link.expected_amount > 0 ? Math.max(0, link.expected_amount - link.paid_amount) : 0,
      paid_at: link.paid_at,
      updated_at: link.updated_at,
    };
    const payloadStr = JSON.stringify({
      type: 'payment_link.updated',
      payment_link: snapshot,
      timestamp: nowIso,
    } satisfies RealtimeEventPayload);

    const hasTagSupport = typeof this.ctx.getTags === 'function';
    const checkoutSockets = hasTagSupport
      ? this.ctx.getWebSockets(`checkout:${slug}`)
      : this.ctx.getWebSockets().filter((ws) => {
          const att = this.readAttachment(ws);
          return att?.role === 'checkout' && att.slug === slug;
        });
    const { adminSockets } = this.partitionSockets();

    let delivered = this.sendToSockets(checkoutSockets, payloadStr);
    delivered += this.sendToSockets(adminSockets, payloadStr);

    let apiPayload: string | undefined;
    for (const entry of this.getOpenApiSockets()) {
      if (!hasOpenApiScope(entry.key.scopes, ['events:stream', 'links:read'])) continue;
      if (!isLinkVisibleToKey(link, entry.key)) continue;
      apiPayload ??= JSON.stringify({
        event_id: openApiEventId,
        type: 'payment_link.updated',
        test: false,
        timestamp: nowIso,
        data: toOpenApiPaymentLinkSnapshot(link, nowIso),
      } satisfies OpenApiEventEnvelope);
      delivered += this.sendToSockets([entry.ws], apiPayload);
    }

    return delivered;
  }

  async disconnectApiKeySockets(keyId: number, reason = 'API key revoked or updated'): Promise<number> {
    const targets = this.getOpenApiSockets(keyId);
    let closed = 0;
    for (const entry of targets) {
      try {
        entry.ws.close(1008, reason);
        closed += 1;
      } catch {
        // already closed
      }
    }
    return closed;
  }

  async pushOpenApiTestEvent(keyId: number, envelope: OpenApiEventEnvelope): Promise<number> {
    const targets = this.getOpenApiSockets(keyId);
    return this.sendToSockets(
      targets.map((t) => t.ws),
      JSON.stringify(envelope),
    );
  }

  async getOpenApiEvents(
    sinceId = 0,
    limit = 50,
  ): Promise<{
    rows: Array<{ id: number; event_type: string; payload: string; created_at: string }>;
    latest_event_id: number;
    min_event_id: number;
  }> {
    const { minId, latestId } = this.readOpenApiEventBounds();
    if (!this.ctx.storage?.sql) {
      return { rows: [], latest_event_id: latestId, min_event_id: minId };
    }
    const safeSince = Math.max(0, Math.floor(Number(sinceId) || 0));
    const safeLimit = Math.min(MAX_OPEN_API_EVENTS, Math.max(1, Math.floor(Number(limit) || 50)));
    const rows = this.ctx.storage.sql
      .exec<{ id: number; event_type: string; payload: string; created_at: string }>(
        'SELECT id, event_type, payload, created_at FROM open_api_events WHERE id > ? ORDER BY id ASC LIMIT ?',
        safeSince,
        safeLimit,
      )
      .toArray();
    return { rows, latest_event_id: latestId, min_event_id: minId };
  }

  async getOpenApiStats(): Promise<{
    total_online_sockets: number;
    sockets_by_key: Record<string, number>;
    latest_event_id: number;
  }> {
    const sockets = this.getOpenApiSockets();
    const socketsByKey: Record<string, number> = {};
    for (const entry of sockets) {
      const k = String(entry.key.id);
      socketsByKey[k] = (socketsByKey[k] || 0) + 1;
    }
    const { latestId } = this.readOpenApiEventBounds();
    return {
      total_online_sockets: sockets.length,
      sockets_by_key: socketsByKey,
      latest_event_id: latestId,
    };
  }

  async scheduleNextAlarm(targetEpochMs: number): Promise<number | null> {
    if (!Number.isFinite(targetEpochMs) || typeof this.ctx.storage?.setAlarm !== 'function') {
      return null;
    }
    const safeTarget = Math.max(Date.now() + 500, Math.floor(targetEpochMs));
    const existing = typeof this.ctx.storage.getAlarm === 'function' ? await this.ctx.storage.getAlarm() : null;
    if (existing === null || existing === undefined || safeTarget < existing - 250) {
      await this.ctx.storage.setAlarm(safeTarget);
      return safeTarget;
    }
    return existing;
  }

  async alarm(): Promise<void> {
    const allowLocal = this.env.ALLOW_LOCAL_WEBHOOKS === 'true';
    const [, expiredLinks] = await Promise.all([
      retryDueDeliveries(this.env.DB, allowLocal, async (txId) => {
        const row = await this.env.DB
          .prepare(`SELECT ${TX_SUMMARY_COLUMNS} FROM transactions WHERE id = ?`)
          .bind(txId)
          .first<Record<string, unknown>>();
        if (row) {
          await this.broadcastTransactionUpdate({ ...mapTransactionRow(row), deliveries: [] });
        }
      }),
      expireDuePaymentLinks(this.env.DB),
    ]);
    if (expiredLinks.length > 0) {
      await Promise.all(expiredLinks.map((link) => this.broadcastPaymentLinkUpdate(link)));
    }
    const nextMs = await getNextScheduledWorkEpochMs(this.env.DB);
    if (nextMs !== null && typeof this.ctx.storage?.setAlarm === 'function') {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 500, nextMs));
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      if (message instanceof ArrayBuffer && message.byteLength > MAX_WS_MESSAGE_BYTES) {
        try {
          ws.close(1009, 'Message too large');
        } catch {
          // ignore
        }
      }
      return;
    }
    if (message.length > MAX_WS_MESSAGE_BYTES) {
      try {
        ws.close(1009, 'Message too large');
      } catch {
        // ignore
      }
      return;
    }
    const trimmed = message.trim();
    if (trimmed === 'ping') {
      ws.send('pong');
      return;
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as { type?: unknown };
        if (parsed && typeof parsed === 'object' && parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
        }
      } catch {
        // ignore invalid JSON frames
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // ignore
    }
  }
}

export async function revokeStaffRealtimeSockets(env: Env): Promise<void> {
  if (!env.REALTIME_HUB) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      disconnectStaffSockets?: () => Promise<number>;
    };
    if (typeof stub.disconnectStaffSockets === 'function') {
      await stub.disconnectStaffSockets();
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to revoke staff sockets:', err instanceof Error ? err.message : err);
  }
}

export async function revokeAdminRealtimeSockets(
  env: Env,
  opts?: { onlySessionIds?: string[]; exceptSessionId?: string | null },
): Promise<void> {
  if (!env.REALTIME_HUB) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      disconnectAdminSockets?: (onlySessionIds?: string[], exceptSessionId?: string | null) => Promise<number>;
    };
    if (typeof stub.disconnectAdminSockets === 'function') {
      await stub.disconnectAdminSockets(opts?.onlySessionIds, opts?.exceptSessionId);
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to revoke admin sockets:', err instanceof Error ? err.message : err);
  }
}

export async function broadcastRealtimeTransaction(
  env: Env,
  tx: TransactionRecord,
  staffAllowedBanks?: string[],
  staffViewerEnabled = true,
): Promise<void> {
  if (!env.REALTIME_HUB) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default');
    await stub.broadcastTransaction(tx, staffAllowedBanks, staffViewerEnabled);
  } catch (err) {
    console.warn('[pay-personal] Realtime broadcast error:', err instanceof Error ? err.message : err);
  }
}

export async function broadcastRealtimeTransactionUpdate(
  env: Env,
  tx: TransactionRecord,
): Promise<void> {
  if (!env.REALTIME_HUB) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      broadcastTransactionUpdate?: (t: TransactionRecord) => Promise<number | void>;
    };
    if (typeof stub.broadcastTransactionUpdate === 'function') {
      await stub.broadcastTransactionUpdate(tx);
    }
  } catch (err) {
    console.warn('[pay-personal] Realtime update broadcast error:', err instanceof Error ? err.message : err);
  }
}

export async function broadcastRealtimePaymentLink(
  env: Env,
  link: PaymentLinkRecord,
): Promise<void> {
  if (link.order_code.startsWith('PAYTG') && ['paid', 'overpaid'].includes(link.status)) {
    await finishTelegramQrSessions(env.DB).catch(() => console.warn('[telegram] QR cleanup failed'));
  }
  if (!env.REALTIME_HUB) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      broadcastPaymentLinkUpdate?: (l: PaymentLinkRecord) => Promise<number>;
    };
    if (typeof stub.broadcastPaymentLinkUpdate === 'function') {
      await stub.broadcastPaymentLinkUpdate(link);
    }
  } catch (err) {
    console.warn('[pay-personal] Payment link broadcast error:', err instanceof Error ? err.message : err);
  }
}

export async function scheduleRealtimeWakeup(
  env: Env,
  targetEpochMs: number,
): Promise<void> {
  if (!env.REALTIME_HUB || !Number.isFinite(targetEpochMs)) return;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      scheduleNextAlarm?: (ms: number) => Promise<number | null>;
    };
    if (typeof stub.scheduleNextAlarm === 'function') {
      await stub.scheduleNextAlarm(targetEpochMs);
    }
  } catch (err) {
    console.warn('[pay-personal] Schedule alarm error:', err instanceof Error ? err.message : err);
  }
}

export async function syncRealtimeAlarmFromDb(env: Env): Promise<void> {
  if (!env.REALTIME_HUB) return;
  try {
    const nextMs = await getNextScheduledWorkEpochMs(env.DB);
    if (nextMs !== null) {
      await scheduleRealtimeWakeup(env, nextMs);
    }
  } catch (err) {
    console.warn('[pay-personal] Sync alarm error:', err instanceof Error ? err.message : err);
  }
}

export async function disconnectApiKeySockets(env: Env, keyId: number, reason?: string): Promise<number> {
  if (!env.REALTIME_HUB) return 0;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      disconnectApiKeySockets?: (id: number, r?: string) => Promise<number>;
    };
    if (typeof stub.disconnectApiKeySockets === 'function') {
      return await stub.disconnectApiKeySockets(keyId, reason);
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to disconnect API key sockets:', err instanceof Error ? err.message : err);
  }
  return 0;
}

export async function pushOpenApiTestEventToHub(
  env: Env,
  keyId: number,
  envelope: OpenApiEventEnvelope,
): Promise<number> {
  if (!env.REALTIME_HUB) return 0;
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      pushOpenApiTestEvent?: (id: number, ev: OpenApiEventEnvelope) => Promise<number>;
    };
    if (typeof stub.pushOpenApiTestEvent === 'function') {
      return await stub.pushOpenApiTestEvent(keyId, envelope);
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to push Open API test event:', err instanceof Error ? err.message : err);
  }
  return 0;
}

export async function getOpenApiHubEvents(
  env: Env,
  sinceId = 0,
  limit = 50,
): Promise<{
  rows: Array<{ id: number; event_type: string; payload: string; created_at: string }>;
  latest_event_id: number;
  min_event_id: number;
}> {
  if (!env.REALTIME_HUB) {
    return { rows: [], latest_event_id: 0, min_event_id: 0 };
  }
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      getOpenApiEvents?: (
        since: number,
        lim: number,
      ) => Promise<{
        rows: Array<{ id: number; event_type: string; payload: string; created_at: string }>;
        latest_event_id: number;
        min_event_id: number;
      }>;
    };
    if (typeof stub.getOpenApiEvents === 'function') {
      return await stub.getOpenApiEvents(sinceId, limit);
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to read Open API hub events:', err instanceof Error ? err.message : err);
  }
  return { rows: [], latest_event_id: 0, min_event_id: 0 };
}

export async function getOpenApiHubStats(env: Env): Promise<{
  total_online_sockets: number;
  sockets_by_key: Record<string, number>;
  latest_event_id: number;
}> {
  if (!env.REALTIME_HUB) {
    return { total_online_sockets: 0, sockets_by_key: {}, latest_event_id: 0 };
  }
  try {
    const stub = env.REALTIME_HUB.getByName('default') as unknown as {
      getOpenApiStats?: () => Promise<{
        total_online_sockets: number;
        sockets_by_key: Record<string, number>;
        latest_event_id: number;
      }>;
    };
    if (typeof stub.getOpenApiStats === 'function') {
      return await stub.getOpenApiStats();
    }
  } catch (err) {
    console.warn('[pay-personal] Failed to read Open API hub stats:', err instanceof Error ? err.message : err);
  }
  return { total_online_sockets: 0, sockets_by_key: {}, latest_event_id: 0 };
}
