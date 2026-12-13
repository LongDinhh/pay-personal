import vm from 'node:vm';
import { describe, expect, it, beforeEach } from 'vitest';
import { RECEIPT_TEMPLATE_IDS } from '../src/shared/catalog';
import { MCP_APP_MIME, MCP_WIDGET_URIS } from '../src/shared/mcp-widgets';
import { sha256Hex } from '../src/worker/crypto';
import type { Env } from '../src/worker/env';
import worker from '../src/worker/index';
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

async function callMcp(env: Env, bearer: string, payload: unknown) {
  return worker.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(payload),
    }),
    env,
  );
}

describe('Pay Personal MCP Apps UI Widgets & OAuth Token Enforcement', () => {
  let env: Env;
  let sessionCookie: string;
  let mcpKey: string;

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
    const settingsRes = await worker.fetch(
      new Request('http://localhost/api/settings', {
        headers: { Cookie: sessionCookie },
      }),
      env,
    );
    const settingsData = ((await settingsRes.json()) as { data: { mcp_api_key: string } }).data;
    mcpKey = settingsData.mcp_api_key;
  });

  it('returns RFC 9728 WWW-Authenticate on 401 and self-contained <=512-char instructions on initialize', async () => {
    const unauth = await worker.fetch(
      new Request('https://pay.example.com/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      env,
    );
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get('www-authenticate') || '';
    expect(wwwAuth).toContain('Bearer ');
    expect(wwwAuth).toContain('resource_metadata="https://pay.example.com/.well-known/oauth-protected-resource"');
    expect(wwwAuth).toContain('scope="mcp:read mcp:write"');
    expect(unauth.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate');

    const initRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'codex-test', version: '1.0.0' },
      },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { instructions: string; protocolVersion: string };
    };
    const lead = initJson.result.instructions.slice(0, 512);
    expect(initJson.result.instructions.length).toBeLessThanOrEqual(480);
    expect(lead).toContain('VND');
    expect(lead).toContain('bank_accounts');
    expect(lead).toContain('Read:');
    expect(lead).toContain('Write');
  });

  it('maps _meta.ui.resourceUri, openai/outputTemplate, and Antigravity entrypoints in tools/list', async () => {
    const listRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    });
    expect(listRes.status).toBe(200);
    const tools = ((await listRes.json()) as {
      result: { tools: Array<{ name: string; _meta?: Record<string, unknown> }> };
    }).result.tools;
    const byName = new Map(tools.map((t) => [t.name, t]));

    for (const toolName of ['generate_vietqr', 'create_payment_link', 'check_order_payment']) {
      const meta = byName.get(toolName)?._meta as Record<string, unknown>;
      expect(meta?.ui).toEqual({ resourceUri: MCP_WIDGET_URIS.qrCheckout, visibility: ['model', 'app'] });
      expect(meta?.['openai/outputTemplate']).toBe(MCP_WIDGET_URIS.qrCheckout);
    }

    const dashMeta = byName.get('get_dashboard_summary')?._meta as Record<string, unknown>;
    expect(dashMeta?.ui).toEqual({ resourceUri: MCP_WIDGET_URIS.dashboard, visibility: ['model', 'app'] });
    expect(dashMeta?.['openai/outputTemplate']).toBe(MCP_WIDGET_URIS.dashboard);
    expect(dashMeta?.['com.google.antigravity/ui']).toEqual({
      entrypoints: [
        { type: 'aux_pane', title: 'Pay Personal — Dòng tiền' },
        { type: 'global', title: 'Pay Personal — Dòng tiền' },
      ],
    });

    expect((byName.get('list_transactions')?._meta as Record<string, unknown>)?.['openai/outputTemplate']).toBe(
      MCP_WIDGET_URIS.dashboard,
    );

    const studioMeta = byName.get('get_shop_settings')?._meta as Record<string, unknown>;
    expect(studioMeta?.ui).toEqual({ resourceUri: MCP_WIDGET_URIS.shopStudio, visibility: ['model', 'app'] });
    expect(studioMeta?.['openai/outputTemplate']).toBe(MCP_WIDGET_URIS.shopStudio);
    expect(studioMeta?.['com.google.antigravity/ui']).toEqual({
      entrypoints: [{ type: 'aux_pane', title: 'Pay Personal — Mẫu hoá đơn' }],
    });

    for (const toolName of ['configure_receipt_style', 'update_shop_settings']) {
      const meta = byName.get(toolName)?._meta as Record<string, unknown>;
      expect(meta?.ui).toEqual({ resourceUri: MCP_WIDGET_URIS.shopStudio, visibility: ['model', 'app'] });
      expect(meta?.['openai/outputTemplate']).toBe(MCP_WIDGET_URIS.shopStudio);
    }
  });

  it('serves all 3 self-contained ui:// widgets in resources/list & resources/read with strict CSP compatibility', async () => {
    const resList = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/list',
    });
    expect(resList.status).toBe(200);
    const resources = ((await resList.json()) as {
      result: { resources: Array<{ uri: string; mimeType: string; _meta?: Record<string, unknown> }> };
    }).result.resources;

    for (const uri of Object.values(MCP_WIDGET_URIS)) {
      const entry = resources.find((r) => r.uri === uri);
      expect(entry).toBeDefined();
      expect(entry?.mimeType).toBe(MCP_APP_MIME);
      expect(entry?._meta).toEqual({ ui: { prefersBorder: false } });

      const readRes = await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri },
      });
      expect(readRes.status).toBe(200);
      const readJson = (await readRes.json()) as {
        result: { contents: Array<{ uri: string; mimeType: string; text: string; _meta?: unknown }> };
      };
      const item = readJson.result.contents[0];
      expect(item.uri).toBe(uri);
      expect(item.mimeType).toBe(MCP_APP_MIME);
      expect(item._meta).toEqual({ ui: { prefersBorder: false } });

      const html = item.text;
      expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(html).toContain('ui/initialize');
      expect(html).toContain('ui/notifications/initialized');
      expect(html).toContain('ui/notifications/tool-result');
      expect(html).toContain('ui/notifications/host-context-changed');
      expect(html).toContain('ui/notifications/size-changed');
      expect(html).toContain('window.openai');
      // Must be self-contained under default-src 'none' (no external script/font/stylesheet links)
      expect(html).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:/i);
      expect(html).not.toContain('backdrop-filter');
    }
  });

  it('includes data:image/png;base64 qr_png_data_url in generate_vietqr and create_payment_link', async () => {
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'upsert_bank_account',
        arguments: {
          bank_code: 'TPB',
          account_number: '69238686888',
          account_holder: 'PHAM THANH NAM',
          is_default: true,
        },
      },
    });

    const qrRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'generate_vietqr',
        arguments: { amount: 150000, content: 'WIDGET01', template: 'standee' },
      },
    });
    const qrData = ((await qrRes.json()) as {
      result: { structuredContent: { qr_png_data_url: string; template: string } };
    }).result.structuredContent;
    expect(qrData.template).toBe('standee');
    expect(qrData.qr_png_data_url.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true);

    const linkRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'create_payment_link',
        arguments: { title: 'Đơn test widget', expected_amount: 95000, order_code: 'WIDGET02' },
      },
    });
    const linkData = ((await linkRes.json()) as {
      result: { structuredContent: { qr_png_data_url: string; checkout_url: string } };
    }).result.structuredContent;
    expect(linkData.checkout_url).toContain('/pay/');
    expect(linkData.qr_png_data_url.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true);
  });

  it('verifies mcp_oa_... Bearer tokens and enforces mcp:read vs mcp:write scopes', async () => {
    await env.DB.exec(`
      CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        access_token_hash TEXT NOT NULL UNIQUE,
        refresh_token_hash TEXT UNIQUE,
        client_id TEXT NOT NULL,
        client_name TEXT NOT NULL,
        scope TEXT NOT NULL,
        resource TEXT,
        expires_at TEXT NOT NULL,
        refresh_expires_at TEXT,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );
    `);

    const now = Date.now();
    const futureIso = new Date(now + 3600_000).toISOString();
    const pastIso = new Date(now - 60_000).toISOString();

    const readToken = 'mcp_oa_read_only_test_token_001';
    const writeToken = 'mcp_oa_read_write_test_token_002';
    const revokedToken = 'mcp_oa_revoked_test_token_003';
    const expiredToken = 'mcp_oa_expired_test_token_004';

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO mcp_oauth_tokens (access_token_hash, client_id, client_name, scope, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(await sha256Hex(readToken), 'dcr_1', 'ChatGPT ReadOnly', 'mcp:read', futureIso, new Date().toISOString()),
      env.DB.prepare(
        `INSERT INTO mcp_oauth_tokens (access_token_hash, client_id, client_name, scope, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        await sha256Hex(writeToken),
        'dcr_2',
        'ChatGPT Full',
        'mcp:read mcp:write',
        futureIso,
        new Date().toISOString(),
      ),
      env.DB.prepare(
        `INSERT INTO mcp_oauth_tokens (access_token_hash, client_id, client_name, scope, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        await sha256Hex(revokedToken),
        'dcr_3',
        'Revoked',
        'mcp:read mcp:write',
        futureIso,
        new Date().toISOString(),
        new Date().toISOString(),
      ),
      env.DB.prepare(
        `INSERT INTO mcp_oauth_tokens (access_token_hash, client_id, client_name, scope, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(await sha256Hex(expiredToken), 'dcr_4', 'Expired', 'mcp:read', pastIso, new Date().toISOString()),
    ]);

    // 1. Read-only OAuth token -> get_shop_settings succeeds with can_write: false
    const roSettingsRes = await callMcp(env, readToken, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'get_shop_settings', arguments: {} },
    });
    expect(roSettingsRes.status).toBe(200);
    const roSettings = ((await roSettingsRes.json()) as {
      result: { structuredContent: { can_write: boolean; mcp_allow_write: boolean } };
    }).result.structuredContent;
    expect(roSettings.mcp_allow_write).toBe(true);
    expect(roSettings.can_write).toBe(false);

    // 2. Read-only OAuth token -> write tool rejected with mcp:read scope message
    const roWriteRes = await callMcp(env, readToken, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'configure_receipt_style', arguments: { template: 'dark_vip' } },
    });
    const roWriteJson = (await roWriteRes.json()) as {
      result: { isError: boolean; structuredContent: { error: string } };
    };
    expect(roWriteJson.result.isError).toBe(true);
    expect(roWriteJson.result.structuredContent.error).toContain('mcp:read');

    // 3. Read+Write OAuth token -> get_shop_settings reports can_write: true and write succeeds
    const rwSettingsRes = await callMcp(env, writeToken, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'get_shop_settings', arguments: {} },
    });
    expect(
      ((await rwSettingsRes.json()) as { result: { structuredContent: { can_write: boolean } } }).result
        .structuredContent.can_write,
    ).toBe(true);

    const rwWriteRes = await callMcp(env, writeToken, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'configure_receipt_style', arguments: { template: 'ticket_stub' } },
    });
    expect(
      ((await rwWriteRes.json()) as { result: { isError?: boolean; structuredContent: { receipt_style: { template: string } } } })
        .result.structuredContent.receipt_style.template,
    ).toBe('ticket_stub');

    // 4. Revoked and expired tokens -> 401 with WWW-Authenticate
    for (const badToken of [revokedToken, expiredToken]) {
      const badRes = await callMcp(env, badToken, { jsonrpc: '2.0', id: 14, method: 'ping' });
      expect(badRes.status).toBe(401);
      expect(badRes.headers.get('www-authenticate')).toContain('resource_metadata=');
    }
  });

  it('serves static MCP widget preview shells via /api/mcp/widget-preview with isolated iframe CSP', async () => {
    const okRes = await worker.fetch(
      new Request(
        `http://localhost/api/mcp/widget-preview?uri=${encodeURIComponent(MCP_WIDGET_URIS.qrCheckout)}`,
      ),
      env,
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-type')).toContain('text/html');
    expect(okRes.headers.get('x-frame-options')).toBeNull();
    const csp = okRes.headers.get('content-security-policy') || '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'self'");
    const html = await okRes.text();
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('ui/initialize');

    const badRes = await worker.fetch(
      new Request('http://localhost/api/mcp/widget-preview?uri=ui://pay-personal/unknown.html'),
      env,
    );
    expect(badRes.status).toBe(404);

    // Parent Worker response CSP keeps script-src 'self' while allowing frame-src 'self' for /api/mcp/widget-preview
    const healthRes = await worker.fetch(new Request('http://localhost/api/health'), env);
    expect(healthRes.status).toBe(200);
    const parentCsp = healthRes.headers.get('content-security-policy') || '';
    expect(parentCsp).toContain("script-src 'self'");
    expect(parentCsp).toContain("frame-src 'self' https://challenges.cloudflare.com");
  });

  it('enriches check_order_payment with QR PNG, remaining qr_amount, and safe no-bank fallback, plus badge on generate_vietqr', async () => {
    // 1. No bank_accounts configured yet -> safe unpaid fallback without throwing
    const noBankRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'DH_NO_BANK', expected_amount: 50000 } },
    });
    expect(noBankRes.status).toBe(200);
    const noBankData = ((await noBankRes.json()) as {
      result: { structuredContent: { status: string; order_code: string; expected_amount: number; qr_png_data_url?: string } };
    }).result.structuredContent;
    expect(noBankData.status).toBe('unpaid');
    expect(noBankData.order_code).toBe('DH_NO_BANK');
    expect(noBankData.expected_amount).toBe(50000);
    expect(noBankData.qr_png_data_url).toBeUndefined();

    // 2. Configure default bank account + verify badge echoed by generate_vietqr
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'upsert_bank_account',
        arguments: { bank_code: 'TPB', account_number: '69238686888', account_holder: 'PHAM THANH NAM', is_default: true },
      },
    });
    const badgeQrRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'generate_vietqr', arguments: { amount: 150000, content: 'DH1024', badge: 'PAY' } },
    });
    const badgeQrData = ((await badgeQrRes.json()) as { result: { structuredContent: { badge?: string } } }).result
      .structuredContent;
    expect(badgeQrData.badge).toBe('PAY');

    // 3. Create payment link & check unpaid -> includes QR PNG for full amount + checkout_url
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: {
        name: 'create_payment_link',
        arguments: {
          title: 'Đơn cafe sáng',
          order_code: 'ORD_LINK_1',
          expected_amount: 200000,
          discount: 10000,
          items: [
            { name: 'Cà phê sữa', qty: 2, price: 35000 },
            { name: 'Bánh ngọt', qty: 2, price: 70000 },
          ],
        },
      },
    });
    const unpaidLinkRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 24,
      method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'ORD_LINK_1' } },
    });
    const unpaidLink = ((await unpaidLinkRes.json()) as {
      result: {
        structuredContent: {
          status: string;
          qr_amount: number;
          bank_code: string;
          account_number: string;
          checkout_url: string;
          qr_png_data_url: string;
        };
      };
    }).result.structuredContent;
    expect(unpaidLink.status).toBe('unpaid');
    expect(unpaidLink.qr_amount).toBe(200000);
    expect(unpaidLink.bank_code).toBe('TPB');
    expect(unpaidLink.account_number).toBe('69238686888');
    expect(unpaidLink.checkout_url).toContain('/pay/');
    expect(unpaidLink.qr_png_data_url.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true);

    // 4. Partial transfer -> underpaid with qr_amount == remaining_amount (120000)
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: {
        name: 'record_manual_transaction',
        arguments: { amount: 80000, order_code: 'ORD_LINK_1', description: 'ORD_LINK_1 coc 80k' },
      },
    });
    // A manual row must not reduce the QR balance; only the confirmed transfer counts.
    const manualOnly = await callMcp(env, mcpKey, {
      jsonrpc: '2.0', id: 251, method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'ORD_LINK_1' } },
    });
    expect(await manualOnly.json()).toMatchObject({
      result: { structuredContent: { status: 'unpaid', qr_amount: 200000, matched_transactions: [] } },
    });
    const receipt = await worker.fetch(new Request('http://localhost/api/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': env.INGEST_SECRET! },
      body: JSON.stringify({ bank_code: 'TPB', account_number: '69238686888', order_id: 'ORD_LINK_1', amount: 80000 }),
    }), env);
    expect(await receipt.json()).toMatchObject({ status: 'processed' });
    const underpaidRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 26,
      method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'ORD_LINK_1' } },
    });
    const underpaid = ((await underpaidRes.json()) as {
      result: {
        structuredContent: {
          status: string;
          remaining_amount: number;
          qr_amount: number;
          matched_transactions: unknown[];
          qr_png_data_url: string;
        };
      };
    }).result.structuredContent;
    expect(underpaid.status).toBe('underpaid');
    expect(underpaid.remaining_amount).toBe(120000);
    expect(underpaid.qr_amount).toBe(120000);
    expect(underpaid.matched_transactions).toHaveLength(1);
    expect(underpaid.qr_png_data_url.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true);

    // 5. Counter order without Payment Link still returns default bank QR PNG
    const counterRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 27,
      method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'DH_COUNTER_99', expected_amount: 95000 } },
    });
    const counter = ((await counterRes.json()) as {
      result: { structuredContent: { qr_amount: number; qr_png_data_url: string; checkout_url?: string } };
    }).result.structuredContent;
    expect(counter.qr_amount).toBe(95000);
    expect(counter.qr_png_data_url.startsWith('data:image/png;base64,iVBORw0KGgo')).toBe(true);
    expect(counter.checkout_url).toBeUndefined();
  });

  it('executes qr-checkout.html, shop-studio.html (10 templates), and dashboard.html widgets in VM runtime', async () => {
    interface FakeText {
      nodeType: 3;
      textContent: string;
    }
    class FakeEl {
      tagName: string;
      id = '';
      className = '';
      style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {};
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      children: Array<FakeEl | FakeText> = [];
      listeners: Record<string, Array<(e: unknown) => void>> = {};
      value = '';
      disabled = false;
      checked = false;
      readOnly = false;
      type = '';
      title = '';
      alt = '';
      src = '';
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
        this.style.setProperty = (k: string, v: string) => {
          this.style[k] = v;
        };
      }
      get textContent(): string {
        return this.children.map((c) => c.textContent).join('');
      }
      set textContent(val: string) {
        this.children = val ? [{ nodeType: 3, textContent: String(val) }] : [];
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
        if (k === 'id') this.id = String(v);
      }
      getAttribute(k: string) {
        return this.attrs[k];
      }
      appendChild(child: FakeEl | FakeText) {
        this.children.push(child);
        return child;
      }
      addEventListener(type: string, fn: (e: unknown) => void) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      }
      click() {
        if (this.disabled) return;
        for (const fn of this.listeners.click || []) fn({ target: this, currentTarget: this });
      }
      findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
        const out: FakeEl[] = [];
        const walk = (node: FakeEl) => {
          if (pred(node)) out.push(node);
          for (const ch of node.children) {
            if ('tagName' in ch) walk(ch);
          }
        };
        walk(this);
        return out;
      }
    }

    async function flush() {
      for (let i = 0; i < 24; i++) await Promise.resolve();
    }

    async function mountWidget(
      uri: string,
      onToolCall?: (name: string, args: Record<string, unknown>) => unknown,
    ) {
      const readRes = await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 50,
        method: 'resources/read',
        params: { uri },
      });
      const html = ((await readRes.json()) as { result: { contents: Array<{ text: string }> } }).result.contents[0].text;
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      if (!scriptMatch) throw new Error(`Missing <script> in ${uri}`);

      const appRoot = new FakeEl('div');
      appRoot.id = 'app';
      const docEl = new FakeEl('html');
      const bodyEl = new FakeEl('body');
      const msgHandlers: Array<(ev: { data: unknown; source: unknown }) => void> = [];
      const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];

      const findById = (node: FakeEl, id: string): FakeEl | null => {
        if (node.id === id) return node;
        for (const c of node.children) {
          if ('tagName' in c) {
            const hit = findById(c, id);
            if (hit) return hit;
          }
        }
        return null;
      };

      const parentObj = {
        postMessage(msg: Record<string, unknown>) {
          if (msg?.method === 'ui/initialize') {
            queueMicrotask(() => {
              for (const fn of msgHandlers) {
                fn({
                  source: parentObj,
                  data: {
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                      protocolVersion: '2025-03-26',
                      hostInfo: { name: 'vm-host', version: '1.0.0' },
                      hostCapabilities: { openLinks: {}, serverTools: {} },
                      hostContext: { theme: 'light' },
                    },
                  },
                });
              }
            });
          } else if (msg?.method === 'tools/call') {
            const p = (msg.params || {}) as { name: string; arguments?: Record<string, unknown> };
            toolCalls.push({ name: p.name, arguments: p.arguments || {} });
            queueMicrotask(async () => {
              const res = onToolCall ? await onToolCall(p.name, p.arguments || {}) : { structuredContent: {} };
              for (const fn of msgHandlers) {
                fn({ source: parentObj, data: { jsonrpc: '2.0', id: msg.id, result: res } });
              }
            });
          }
        },
      };

      const winObj: Record<string, unknown> = {
        parent: parentObj,
        addEventListener(type: string, fn: (ev: { data: unknown; source: unknown }) => void) {
          if (type === 'message') msgHandlers.push(fn);
        },
        open: () => {},
      };
      winObj.window = winObj;

      const sandbox = {
        window: winObj,
        document: {
          documentElement: docEl,
          body: bodyEl,
          createElement: (tag: string) => new FakeEl(tag),
          createTextNode: (txt: string): FakeText => ({ nodeType: 3, textContent: String(txt) }),
          getElementById: (id: string) => (id === 'app' ? appRoot : findById(appRoot, id)),
        },
        navigator: {},
        Intl,
        Map,
        Date,
        Math,
        JSON,
        Number,
        String,
        Array,
        Object,
        RegExp,
        Error,
        Promise,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb: () => void) => cb(),
      };
      vm.runInNewContext(scriptMatch[1], sandbox);
      await flush();

      return {
        html,
        appRoot,
        toolCalls,
        sendToolInput(args: Record<string, unknown>) {
          for (const fn of msgHandlers) {
            fn({ source: parentObj, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: args } } });
          }
        },
        sendToolResult(result: Record<string, unknown>) {
          for (const fn of msgHandlers) {
            fn({ source: parentObj, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result } });
          }
        },
      };
    }

    // A) qr-checkout.html: error surfacing, no-bank order check, items/discount, and badge preservation
    const qrVm = await mountWidget(MCP_WIDGET_URIS.qrCheckout, (name, args) => ({
      structuredContent: {
        bank_code: 'TPB',
        bank_name: 'TPBank',
        account_number: '69238686888',
        amount: args.amount || 150000,
        content: args.content || 'DH1024',
        template: args.template || 'sepay',
        badge: args.badge,
        qr_png_data_url: 'data:image/png;base64,iVBORw0KGgo=',
      },
    }));

    qrVm.sendToolResult({
      isError: true,
      content: [{ type: 'text', text: '{"ok":false,"error":"Chưa có tài khoản ngân hàng"}' }],
      structuredContent: { ok: false, error: 'Chưa có tài khoản ngân hàng' },
    });
    expect(qrVm.appRoot.textContent).toContain('Chưa có tài khoản ngân hàng');
    expect(qrVm.appRoot.textContent).not.toContain('Chưa có dữ liệu mã VietQR');

    qrVm.sendToolResult({
      structuredContent: {
        order_code: 'DH_NO_BANK',
        paid: false,
        status: 'unpaid',
        expected_amount: 50000,
        total_received: 0,
        remaining_amount: 50000,
        matched_transactions: [],
      },
    });
    expect(qrVm.appRoot.textContent).toContain('DH_NO_BANK');
    expect(qrVm.appRoot.textContent).toContain('Chờ thanh toán');
    expect(qrVm.appRoot.textContent).not.toContain('Đang tạo ảnh QR...');

    qrVm.sendToolInput({ badge: 'PAY', template: 'standee' });
    qrVm.sendToolResult({
      structuredContent: {
        payment_link: {
          bank_code: 'TPB',
          bank_name: 'TPBank',
          account_number: '69238686888',
          account_holder: 'PHAM THANH NAM',
          expected_amount: 125000,
          discount: 5000,
          customer_name: 'Chị Lan',
          order_code: 'ORD_ITEMS_1',
          title: 'Đơn trà sữa',
          status: 'pending',
          items: [
            { name: 'Trà đào', qty: 2, price: 45000 },
            { name: 'Bánh flan', qty: 1, price: 40000 },
          ],
        },
        qr_png_data_url: 'data:image/png;base64,iVBORw0KGgo=',
      },
    });
    expect(qrVm.appRoot.textContent).toContain('Chị Lan');
    expect(qrVm.appRoot.textContent).toContain('Trà đào');
    expect(qrVm.appRoot.textContent).toContain('Giảm giá');

    const sepayBtn = qrVm.appRoot.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'SePay')[0];
    expect(sepayBtn).toBeDefined();
    sepayBtn.click();
    await flush();
    expect(qrVm.toolCalls[0]).toMatchObject({
      name: 'generate_vietqr',
      arguments: { template: 'sepay', badge: 'PAY' },
    });

    // B) shop-studio.html: all 10 template CSS classes, distinct preview styling, and sequential save
    const studioVm = await mountWidget(MCP_WIDGET_URIS.shopStudio, (name, args) => ({
      structuredContent: {
        shop_name: args.shop_name || 'Quán Test',
        shop_phone: args.shop_phone || '0909123456',
        receipt_footer: args.receipt_footer || 'Cảm ơn!',
        bill_prefix: args.bill_prefix || 'HD',
        can_write: true,
        receipt_style: {
          template: args.template || 'modern_card',
          accent_color: args.accent_color || '#1d4ed8',
          font_style: args.font_style || 'sans',
          header_align: args.header_align || 'auto',
          divider_style: args.divider_style || 'auto',
        },
      },
    }));

    for (const tplId of RECEIPT_TEMPLATE_IDS) {
      expect(studioVm.html).toContain(`.tpl-${tplId}`);
    }
    expect(studioVm.html).not.toMatch(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:/i);
    expect(studioVm.html).not.toContain('backdrop-filter');

    studioVm.sendToolResult({
      structuredContent: {
        shop_name: 'Tiệm Cà Phê',
        shop_phone: '0901234567',
        receipt_footer: 'Hẹn gặp lại',
        bill_prefix: 'HD',
        can_write: true,
        receipt_style: {
          template: 'modern_card',
          accent_color: '#1d4ed8',
          font_style: 'sans',
          header_align: 'auto',
          divider_style: 'auto',
        },
      },
    });

    const expectedFontByTpl: Record<string, string> = {
      classic_thermal: 'font-mono',
      modern_card: 'font-sans',
      ticket_stub: 'font-sans',
      vintage_stamp: 'font-serif',
      luxury_frame: 'font-serif',
      minimal_nordic: 'font-sans',
      bold_street: 'font-mono',
      corporate_invoice: 'font-sans',
      pastel_ribbon: 'font-sans',
      dark_vip: 'font-sans',
    };

    const tplButtons = studioVm.appRoot.findAll((n) => n.tagName === 'BUTTON' && n.className.includes('tpl-card'));
    expect(tplButtons).toHaveLength(10);

    for (let i = 0; i < RECEIPT_TEMPLATE_IDS.length; i++) {
      tplButtons[i].click();
      const tplId = RECEIPT_TEMPLATE_IDS[i];
      const previewEl = studioVm.appRoot.findAll((n) => n.className.includes('receipt-preview'))[0];
      expect(previewEl).toBeDefined();
      expect(previewEl.className).toContain(`tpl-${tplId}`);
      expect(previewEl.className).toContain(expectedFontByTpl[tplId]);
      if (tplId === 'ticket_stub') {
        expect(previewEl.findAll((n) => n.className.includes('rcp-ticket-perf')).length).toBeGreaterThan(0);
      }
      if (tplId === 'vintage_stamp') {
        expect(previewEl.textContent).toContain('❖');
      }
      if (tplId === 'luxury_frame') {
        expect(previewEl.findAll((n) => n.className.includes('div-double')).length).toBeGreaterThan(0);
      }
      if (tplId === 'minimal_nordic' || tplId === 'bold_street' || tplId === 'corporate_invoice') {
        expect(previewEl.className).toContain('header-left');
      }
    }

    const saveBtn = studioVm.appRoot.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Lưu cấu hình')[0];
    expect(saveBtn).toBeDefined();
    saveBtn.click();
    await flush();
    expect(studioVm.toolCalls.map((c) => c.name)).toEqual(['configure_receipt_style', 'update_shop_settings']);
    expect(studioVm.appRoot.textContent).toContain('Đã lưu cấu hình cửa hàng');

    // C) dashboard.html: renders KPI, filters credit transactions, and shows errors
    const dashVm = await mountWidget(MCP_WIDGET_URIS.dashboard, () => ({
      structuredContent: { data: [] },
    }));
    dashVm.sendToolResult({
      structuredContent: {
        today_credit: 250000,
        today_debit: 0,
        today_count: 1,
        webhook_success_rate: 100,
        daily_series: [{ date: '2026-12-05', credit: 250000, debit: 0 }],
        account_summaries: [],
        recent_transactions: [
          { id: 1, transaction_type: 'credit', bank_code: 'TPB', amount: 250000, order_id: 'DH88', description: 'DH88' },
        ],
      },
    });
    expect(dashVm.appRoot.textContent).toContain('250.000');
    const inBtn = dashVm.appRoot.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Tiền vào')[0];
    inBtn.click();
    await flush();
    expect(dashVm.toolCalls[0]).toMatchObject({ name: 'list_transactions', arguments: { type: 'credit', limit: 20 } });

    dashVm.sendToolResult({ isError: true, structuredContent: { ok: false, error: 'Lỗi tải bảng doanh thu' } });
    expect(dashVm.appRoot.textContent).toContain('Lỗi tải bảng doanh thu');
  });
});
