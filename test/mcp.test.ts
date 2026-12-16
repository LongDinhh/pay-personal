import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker/index';
import { DEFAULT_AI_MODEL } from '../src/shared/ai-model';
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

async function getSettingsJson(env: Env, sessionCookie: string) {
  const res = await worker.fetch(
    new Request('http://localhost/api/settings', {
      headers: { Cookie: sessionCookie },
    }),
    env,
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, unknown> }).data;
}

async function callMcp(
  env: Env,
  mcpKey: string,
  payload: unknown,
  path = '/mcp',
  extraHeaders?: Record<string, string>,
) {
  return worker.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${mcpKey}`,
        ...(extraHeaders || {}),
      },
      body: JSON.stringify(payload),
    }),
    env,
  );
}

describe('Pay Personal Streamable HTTP MCP Server (/mcp)', () => {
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
    const settings = await getSettingsJson(env, sessionCookie);
    mcpKey = String(settings.mcp_api_key || '');
    expect(mcpKey.startsWith('mcp_live_')).toBe(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces MCP authentication, mcp_enabled switch, CORS preflight, and GET discovery', async () => {
    // 1. Missing/invalid key -> 401
    const unauth = await worker.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
    );
    expect(unauth.status).toBe(401);

    // Cross-origin cookie CSRF must NOT bypass API key auth
    const crossOriginCookie = await worker.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
    );
    expect(crossOriginCookie.status).toBe(401);

    // 2. OPTIONS CORS preflight
    const preflight = await worker.fetch(
      new Request('http://localhost/mcp', { method: 'OPTIONS' }),
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');

    // 3. GET metadata & GET SSE 405
    const getInfo = await worker.fetch(new Request('http://localhost/mcp'), env);
    expect(getInfo.status).toBe(200);
    const infoJson = (await getInfo.json()) as { tools_count: number; resources_count: number; prompts_count: number };
    expect(infoJson.tools_count).toBe(38);
    expect(infoJson.resources_count).toBe(12);
    expect(infoJson.prompts_count).toBe(6);

    const getSse = await worker.fetch(
      new Request('http://localhost/mcp', { headers: { Accept: 'text/event-stream' } }),
      env,
    );
    expect(getSse.status).toBe(405);

    // 4. Disable MCP -> Bearer key receives 403
    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ mcp_enabled: false }),
      }),
      env,
    );
    const disabledRes = await callMcp(env, mcpKey, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(disabledRes.status).toBe(403);

    // 5. Rotate key -> old key fails with 401, new key works once re-enabled
    const rotateRes = await worker.fetch(
      new Request('http://localhost/api/settings/rotate-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ target: 'mcp_key' }),
      }),
      env,
    );
    const newKey = ((await rotateRes.json()) as { data: { mcp_api_key: string } }).data.mcp_api_key;
    expect(newKey).not.toBe(mcpKey);

    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ mcp_enabled: true }),
      }),
      env,
    );

    const oldKeyRes = await callMcp(env, mcpKey, { jsonrpc: '2.0', id: 3, method: 'ping' });
    expect(oldKeyRes.status).toBe(401);

    const newKeyRes = await callMcp(env, newKey, { jsonrpc: '2.0', id: 4, method: 'ping' });
    expect(newKeyRes.status).toBe(200);
  });

  it('completes initialize handshake, lists tools/resources/prompts, and handles batch JSON-RPC', async () => {
    const initRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'vitest-client', version: '1.0.0' },
      },
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get('mcp-session-id');
    expect(sessionId).toBeTruthy();
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe('2025-03-26');
    expect(initJson.result.serverInfo.name).toBe('pay-personal-mcp');

    // Notification returns 202 empty
    const notifRes = await callMcp(
      env,
      mcpKey,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      '/mcp',
      { 'Mcp-Session-Id': sessionId! },
    );
    expect(notifRes.status).toBe(202);

    // Batch request: tools/list + resources/list + prompts/list
    const batchRes = await callMcp(env, mcpKey, [
      { jsonrpc: '2.0', id: 't', method: 'tools/list' },
      { jsonrpc: '2.0', id: 'r', method: 'resources/list' },
      { jsonrpc: '2.0', id: 'p', method: 'prompts/list' },
    ]);
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as Array<{ id: string; result: Record<string, unknown[]> }>;
    expect(batchJson).toHaveLength(3);
    expect(batchJson[0].result.tools).toHaveLength(38);
    expect(batchJson[1].result.resources).toHaveLength(12);
    expect(batchJson[2].result.prompts).toHaveLength(6);

    const promptRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 'pg',
      method: 'prompts/get',
      params: { name: 'kiem-tra-don-hang', arguments: { order_code: 'DH999' } },
    });
    expect(promptRes.status).toBe(200);
    const promptJson = (await promptRes.json()) as {
      result: { messages: Array<{ content: { text: string } }> };
    };
    expect(promptJson.result.messages[0].content.text).toContain('DH999');
  });

  it('executes full AI payment workflow and redacts all secrets cleanly', async () => {
    // 1. Configure default bank account via MCP
    const upsertRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'upsert_bank_account',
        arguments: {
          bank_code: 'TPB',
          account_number: '69238686888',
          account_holder: 'PHAM THANH NAM',
          default_prefix: 'DH',
          is_default: true,
        },
      },
    });
    expect(upsertRes.status).toBe(200);

    // 2. Update shop settings via MCP
    const shopRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'update_shop_settings',
        arguments: { shop_name: 'Nam Tech AI Shop' },
      },
    });
    const shopJson = (await shopRes.json()) as {
      result: { structuredContent: Record<string, unknown> };
    };
    expect(shopJson.result.structuredContent.shop_name).toBe('Nam Tech AI Shop');
    // Ensure sensitive keys are NOT exposed
    expect(shopJson.result.structuredContent.ingest_api_key).toBeUndefined();
    expect(shopJson.result.structuredContent.mcp_api_key).toBeUndefined();

    // Read resource pay://settings/public -> also redacted
    const readRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 12,
      method: 'resources/read',
      params: { uri: 'pay://settings/public' },
    });
    const readJson = (await readRes.json()) as { result: { contents: Array<{ text: string }> } };
    expect(readJson.result.contents[0].text).not.toContain('pp_live_');
    expect(readJson.result.contents[0].text).not.toContain('mcp_live_');

    // 3. Generate VietQR without specifying bank (auto-uses default TPB account)
    const qrRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'generate_vietqr',
        arguments: { amount: 200000, content: 'AIMCP01' },
      },
    });
    const qrPayload = ((await qrRes.json()) as {
      result: { structuredContent: { bank_code: string; account_number: string; emv_payload: string } };
    }).result.structuredContent;
    expect(qrPayload.bank_code).toBe('TPB');
    expect(qrPayload.account_number).toBe('69238686888');
    expect(qrPayload.emv_payload.startsWith('000201')).toBe(true);

    // 4. Create Payment Link (auto-uses default TPB account)
    const linkRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: {
        name: 'create_payment_link',
        arguments: {
          title: 'Gói dịch vụ AI MCP',
          order_code: 'AIMCP01',
          expected_amount: 200000,
          customer_name: 'Anh Bảo',
        },
      },
    });
    const linkJson = ((await linkRes.json()) as {
      result: { structuredContent: { payment_link: { bank_code: string; order_code: string }; checkout_url: string } };
    }).result.structuredContent;
    expect(linkJson.payment_link.bank_code).toBe('TPB');
    expect(linkJson.checkout_url).toContain('/pay/');

    // 5. Check order payment before transfer -> unpaid
    const checkBefore = ((await (
      await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 15,
        method: 'tools/call',
        params: { name: 'check_order_payment', arguments: { order_code: 'AIMCP01' } },
      })
    ).json()) as { result: { structuredContent: { paid: boolean; status: string; remaining_amount: number } } }).result
      .structuredContent;
    expect(checkBefore.paid).toBe(false);
    expect(checkBefore.status).toBe('unpaid');
    expect(checkBefore.remaining_amount).toBe(200000);

    // 6. A manual ledger entry can never confirm a bank payment.
    const recRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 16,
      method: 'tools/call',
      params: {
        name: 'record_manual_transaction',
        arguments: {
          amount: 200000,
          order_code: 'AIMCP01',
          sender_name: 'ANH BAO',
          description: 'AIMCP01 chuyen khoan qua ngan hang',
        },
      },
    });
    const recJson = (await recRes.json()) as { result: { structuredContent: { status: string } } };
    expect(recJson.result.structuredContent.status).toBe('processed');

    const manualOnly = await callMcp(env, mcpKey, {
      jsonrpc: '2.0', id: 161, method: 'tools/call',
      params: { name: 'check_order_payment', arguments: { order_code: 'AIMCP01' } },
    });
    expect(await manualOnly.json()).toMatchObject({
      result: { structuredContent: { paid: false, total_received: 0, matched_transactions: [] } },
    });
    // A subsequent bank notification must not be deduped against the manual entry.
    const real = await worker.fetch(new Request('http://localhost/api/ingest/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': env.INGEST_SECRET! },
      body: JSON.stringify({ bank_code: 'TPB', account_number: '69238686888', order_id: 'AIMCP01', amount: 200000 }),
    }), env);
    expect(await real.json()).toMatchObject({ status: 'processed' });

    // 7. Check order payment after transfer -> paid!
    const checkAfter = ((await (
      await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 17,
        method: 'tools/call',
        params: { name: 'check_order_payment', arguments: { order_code: 'AIMCP01' } },
      })
    ).json()) as { result: { structuredContent: { paid: boolean; status: string; total_received: number; remaining_amount: number } } }).result
      .structuredContent;
    expect(checkAfter.paid).toBe(true);
    expect(checkAfter.status).toBe('paid');
    expect(checkAfter.total_received).toBe(200000);
    expect(checkAfter.remaining_amount).toBe(0);
  });

  it('enforces read-only mode (mcp_allow_write=false) and webhook SSRF/secret redaction', async () => {
    // Create a webhook with secret first while write is enabled
    await worker.fetch(
      new Request('http://localhost/api/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          name: 'Secret Webhook',
          url: 'https://example.com/hook',
          auth_type: 'hmac',
          secret_key: 'super-secret-value-123',
        }),
      }),
      env,
    );

    // Switch MCP to Read-Only mode
    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ mcp_allow_write: false }),
      }),
      env,
    );

    // Write tool blocked
    const blocked = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'create_payment_link',
        arguments: { title: 'Blocked', expected_amount: 50000 },
      },
    });
    const blockedJson = (await blocked.json()) as { result: { isError: boolean } };
    expect(blockedJson.result.isError).toBe(true);

    // Read tool still works & redacts webhook secrets
    const listWh = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'list_webhooks_and_deliveries', arguments: {} },
    });
    const whJson = (await listWh.json()) as {
      result: { structuredContent: { webhooks: Array<{ secret_key: string | null }> } };
    };
    expect(whJson.result.structuredContent.webhooks[0].secret_key).toBe('***');

    // Catalog write tools also blocked when mcp_allow_write = false
    const blockedCat = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: {
        name: 'configure_catalog_api',
        arguments: { sample_json: [{ ten: 'Cà phê', gia: 25000 }] },
      },
    });
    expect(((await blockedCat.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    // All new write tools must also be blocked when mcp_allow_write = false
    for (const [idx, call] of [
      { name: 'configure_receipt_style', arguments: { template: 'dark_vip' } },
      { name: 'configure_alerts_and_security', arguments: { telegram_enabled: true } },
      { name: 'manage_halftone_presets', arguments: { action: 'list' } },
      { name: 'delete_payment_link', arguments: { order_code: 'NOPE' } },
      { name: 'ingest_notification', arguments: { text: 'TPBank +10.000VND' } },
      { name: 'manage_regex_rules', arguments: { action: 'toggle', rule_id: 'x' } },
      { name: 'manage_workers_ai', arguments: { action: 'configure', ai_fallback_enabled: true } },
    ].entries()) {
      const blockedNew = await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 24 + idx,
        method: 'tools/call',
        params: call,
      });
      expect(((await blockedNew.json()) as { result: { isError: boolean } }).result.isError).toBe(true);
    }

    // Read-only tools still succeed when mcp_allow_write = false
    const readEvents = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 29,
      method: 'tools/call',
      params: { name: 'list_inbound_events', arguments: { limit: 5 } },
    });
    expect(((await readEvents.json()) as { result: { isError?: boolean } }).result.isError).toBeUndefined();

    const readRegexAi = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: { name: 'get_regex_and_ai_config', arguments: {} },
    });
    expect(((await readRegexAi.json()) as { result: { isError?: boolean } }).result.isError).toBeUndefined();
  });

  it('supports configure_receipt_style, configure_alerts_and_security, halftone presets + /img QR, itemized links, inbound events, and templates resource', async () => {
    // Seed a tiny valid 1x1 PNG logo & bank account first
    const tinyPngLogo =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({ receipt_logo: tinyPngLogo }),
      }),
      env,
    );

    const beforeSettings = ((await (
      await callMcp(env, mcpKey, {
        jsonrpc: '2.0',
        id: 40,
        method: 'tools/call',
        params: { name: 'get_shop_settings', arguments: {} },
      })
    ).json()) as { result: { structuredContent: Record<string, unknown> } }).result.structuredContent;
    expect(beforeSettings.has_receipt_logo).toBe(true);
    expect(JSON.stringify(beforeSettings)).not.toContain('data:image/png;base64');

    // 1. configure_receipt_style updates all receipt fields and clears logo
    const styleRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: {
        name: 'configure_receipt_style',
        arguments: {
          template: 'luxury_frame',
          accent_color: '#7c2d12',
          font_style: 'serif',
          header_align: 'left',
          divider_style: 'double',
          show_logo: false,
          logo_shape: 'circle',
          logo_size: 72,
          custom_tagline: 'Boutique Spa',
          stamp_label: 'ĐÃ THU',
          receipt_footer: 'Hẹn gặp lại Quý khách!',
          bill_prefix: 'SPA',
          bill_seq_mode: 'counter',
          bill_next_seq: 42,
          clear_logo: true,
        },
      },
    });
    const styleData = ((await styleRes.json()) as {
      result: {
        structuredContent: {
          has_receipt_logo: boolean;
          bill_prefix: string;
          bill_seq_mode: string;
          bill_next_seq: number;
          receipt_footer: string;
          receipt_style: Record<string, unknown>;
        };
      };
    }).result.structuredContent;
    expect(styleData.has_receipt_logo).toBe(false);
    expect(styleData.bill_prefix).toBe('SPA');
    expect(styleData.bill_seq_mode).toBe('counter');
    expect(styleData.bill_next_seq).toBe(42);
    expect(styleData.receipt_footer).toBe('Hẹn gặp lại Quý khách!');
    expect(styleData.receipt_style).toMatchObject({
      template: 'luxury_frame',
      accent_color: '#7c2d12',
      font_style: 'serif',
      header_align: 'left',
      divider_style: 'double',
      show_logo: false,
      logo_shape: 'circle',
      logo_size: 72,
      custom_tagline: 'Boutique Spa',
      stamp_label: 'ĐÃ THU',
    });

    // 2. configure_alerts_and_security (secrets redacted, senders add/remove/replace)
    const botToken = '123456789:AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQR';
    const alertsAddRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'configure_alerts_and_security',
        arguments: {
          telegram_enabled: true,
          telegram_bot_token: botToken,
          telegram_chat_id: '-100888999',
          ai_fallback_enabled: false,
          ai_model: '@cf/google/gemma-4-26b-a4b-it',
          strict_email_whitelist: true,
          senders_action: 'add',
          senders: ['alerts@bank.example'],
          inbound_email_address: 'pay@shop.example',
          email_backup_forward_to: 'backup@shop.example',
          staff_viewer_enabled: true,
          staff_allowed_banks: ['tpb', 'vcb'],
        },
      },
    });
    const alertsAddText = JSON.stringify(await alertsAddRes.json());
    expect(alertsAddText).not.toContain(botToken);
    expect(alertsAddText).not.toContain('stf_');
    const alertsAddData = JSON.parse(alertsAddText).result.structuredContent;
    expect(alertsAddData.telegram_enabled).toBe(true);
    expect(alertsAddData.has_telegram_bot_token).toBe(true);
    expect(alertsAddData.telegram_chat_id).toBe('-100888999');
    expect(alertsAddData.staff_viewer_enabled).toBe(true);
    expect(alertsAddData.staff_allowed_banks).toEqual(['TPB', 'VCB']);
    expect(alertsAddData.allowed_email_senders).toContain('alerts@bank.example');

    const alertsRemoveRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 43,
      method: 'tools/call',
      params: {
        name: 'configure_alerts_and_security',
        arguments: {
          senders_action: 'remove',
          senders: ['alerts@bank.example'],
        },
      },
    });
    const alertsRemoveData = ((await alertsRemoveRes.json()) as {
      result: { structuredContent: { allowed_email_senders: string[] } };
    }).result.structuredContent;
    expect(alertsRemoveData.allowed_email_senders).not.toContain('alerts@bank.example');

    // 3. manage_halftone_presets + upgraded generate_vietqr (/img PNG + SVG + EMV)
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 44,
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

    const htCreateRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 45,
      method: 'tools/call',
      params: {
        name: 'manage_halftone_presets',
        arguments: {
          action: 'create_procedural',
          preset_id: 'blue_wave',
          name: 'Sóng xanh',
          dither: 'atkinson',
          contrast: 1.4,
          brightness: 0.1,
          color_mode: 'custom',
          fg: '#1d4ed8',
          bg: '#ffffff',
        },
      },
    });
    const htCreateText = JSON.stringify(await htCreateRes.json());
    expect(htCreateText).not.toContain('bits_pack');
    expect(htCreateText).not.toContain('b64:');
    expect(htCreateText).toContain('blue_wave');

    const qrHalftoneRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 46,
      method: 'tools/call',
      params: {
        name: 'generate_vietqr',
        arguments: {
          amount: 120000,
          content: 'CAFE01',
          template: 'halftone',
          badge: 'CAFE',
          dither: 'atkinson',
          contrast: 1.4,
          brightness: 0.1,
          color_mode: 'custom',
          fg: '#1d4ed8',
          bg: '#ffffff',
          preset: 'blue_wave',
        },
      },
    });
    const qrHalftone = ((await qrHalftoneRes.json()) as {
      result: {
        structuredContent: {
          template: string;
          qr_png_url: string;
          qr_svg_url: string;
          emv_payload: string;
        };
      };
    }).result.structuredContent;
    expect(qrHalftone.template).toBe('halftone');
    expect(qrHalftone.qr_png_url).toContain('/img?');
    expect(qrHalftone.qr_png_url).toContain('template=halftone');
    expect(qrHalftone.qr_png_url).toContain('preset=blue_wave');
    expect(qrHalftone.qr_png_url).toContain('badge=CAFE');
    expect(qrHalftone.qr_svg_url).toContain('/api/qr/img?');
    expect(qrHalftone.emv_payload.startsWith('000201')).toBe(true);

    // Fetch generated self-hosted PNG URL
    const imgRes = await worker.fetch(new Request(qrHalftone.qr_png_url), env);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');

    // Delete halftone preset
    const htDelRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 47,
      method: 'tools/call',
      params: {
        name: 'manage_halftone_presets',
        arguments: { action: 'delete', preset_id: 'blue_wave' },
      },
    });
    const htDelData = ((await htDelRes.json()) as {
      result: { structuredContent: { deleted_preset_id: string; presets: unknown[] } };
    }).result.structuredContent;
    expect(htDelData.deleted_preset_id).toBe('blue_wave');
    expect(htDelData.presets).toHaveLength(0);

    // 4. Itemized create_payment_link + delete_payment_link
    const itemLinkRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 48,
      method: 'tools/call',
      params: {
        name: 'create_payment_link',
        arguments: {
          title: 'Đơn nhiều món',
          order_code: 'ITEM01',
          items: [
            { name: 'Cà phê sữa', qty: 2, price: 30000 },
            { name: 'Bánh mì', qty: 1, price: 25000 },
          ],
          discount: 5000,
        },
      },
    });
    const itemLinkData = ((await itemLinkRes.json()) as {
      result: {
        structuredContent: {
          payment_link: { expected_amount: number; discount: number; items: unknown[] };
          qr_png_url: string;
        };
      };
    }).result.structuredContent;
    expect(itemLinkData.payment_link.expected_amount).toBe(80000);
    expect(itemLinkData.payment_link.discount).toBe(5000);
    expect(itemLinkData.payment_link.items).toHaveLength(2);
    expect(itemLinkData.qr_png_url).toContain('/img?');

    const delLinkRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 49,
      method: 'tools/call',
      params: { name: 'delete_payment_link', arguments: { order_code: 'ITEM01' } },
    });
    const delLinkData = ((await delLinkRes.json()) as {
      result: { structuredContent: { deleted: boolean; order_code: string } };
    }).result.structuredContent;
    expect(delLinkData.deleted).toBe(true);
    expect(delLinkData.order_code).toBe('ITEM01');

    // 5. list_inbound_events extracts confirmation info & redacts raw payload_json
    await env.DB.prepare(
      `INSERT INTO inbound_events (
        channel, external_event_id, status, sender, recipient, subject, preview, payload_json, received_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        'email',
        'evt-fwd-1',
        'forward_confirmation',
        'forwarding-noreply@google.com',
        'pay@shop.example',
        'Gmail Forwarding Confirmation',
        'Confirmation code: 987654321',
        JSON.stringify({
          kind: 'email',
          from: 'forwarding-noreply@google.com',
          to: 'pay@shop.example',
          subject: 'Gmail Forwarding Confirmation',
          text: 'RAW_MIME_BODY_SECRET_SHOULD_BE_SUMMARIZED',
          confirmation_code: '987654321',
          confirmation_link: 'https://mail.google.com/mail/vf-confirm-123',
          requested_by: 'owner@gmail.com',
        }),
        new Date().toISOString(),
      )
      .run();

    const eventsRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: { name: 'list_inbound_events', arguments: { status: 'forward_confirmation', channel: 'email', limit: 10 } },
    });
    const eventsData = ((await eventsRes.json()) as {
      result: {
        structuredContent: {
          count: number;
          events: Array<{
            payload_json?: unknown;
            confirmation: { confirmation_code: string; confirmation_link: string; requested_by: string } | null;
          }>;
        };
      };
    }).result.structuredContent;
    expect(eventsData.count).toBe(1);
    expect(eventsData.events[0].payload_json).toBeUndefined();
    expect(eventsData.events[0].confirmation).toEqual({
      confirmation_code: '987654321',
      confirmation_link: 'https://mail.google.com/mail/vf-confirm-123',
      requested_by: 'owner@gmail.com',
    });

    // 6. pay://receipt/templates resource & cau-hinh-cua-hang-tron-goi prompt
    const tplRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 51,
      method: 'resources/read',
      params: { uri: 'pay://receipt/templates' },
    });
    const tplJson = JSON.parse(
      ((await tplRes.json()) as { result: { contents: Array<{ text: string }> } }).result.contents[0].text,
    ) as {
      receipt_templates: unknown[];
      qr_studio_templates: unknown[];
      enums: { font_styles: string[] };
    };
    expect(tplJson.receipt_templates).toHaveLength(10);
    expect(tplJson.qr_studio_templates).toHaveLength(5);
    expect(tplJson.enums.font_styles).toEqual(['sans', 'mono', 'serif']);

    const onboardPromptRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 52,
      method: 'prompts/get',
      params: {
        name: 'cau-hinh-cua-hang-tron-goi',
        arguments: { shop_name: 'Tiệm Trà Sữa Mây', business_type: 'Quán trà sữa' },
      },
    });
    const onboardText = JSON.stringify(await onboardPromptRes.json());
    expect(onboardText).toContain('Tiệm Trà Sữa Mây');
    expect(onboardText).toContain('configure_receipt_style');
    expect(onboardText).toContain('configure_alerts_and_security');
    expect(onboardText).toContain('pay://receipt/templates');
  });

  it('supports MCP catalog inspection, JSON mapping configuration, preset management, resource, and prompt', async () => {
    // Store catalog_api_key so we verify get_product_catalog NEVER leaks it
    await worker.fetch(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
        body: JSON.stringify({
          catalog_api_key: 'super-secret-catalog-key',
        }),
      }),
      env,
    );

    // 1. configure_catalog_api: inspect raw Shopify-like sample JSON & save custom mapping
    const configRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: {
        name: 'configure_catalog_api',
        arguments: {
          sample_json: {
            danh_sach: [
              { id: 'A1', ten_sp: 'Trà sữa Ô Long', variants: [{ price: 38, sku: 'OL01' }] },
            ],
          },
          mapping: {
            preset: 'custom',
            items_path: 'danh_sach',
            name_path: 'ten_sp',
            price_path: 'variants.0.price',
            sku_path: 'variants.0.sku',
            price_multiplier: 1000,
          },
          save: true,
        },
      },
    });
    const configData = ((await configRes.json()) as {
      result: {
        structuredContent: {
          saved: boolean;
          has_catalog_api_key: boolean;
          count: number;
          detected_array_paths: string[];
          sample_keys: string[];
          mapped_preview: Array<{ name: string; price: number; sku?: string }>;
          catalog_mapping: { items_path: string; price_multiplier: number };
        };
      };
    }).result.structuredContent;
    expect(configData.saved).toBe(true);
    expect(configData.has_catalog_api_key).toBe(true);
    expect(JSON.stringify(configData)).not.toContain('super-secret-catalog-key');
    expect(configData.detected_array_paths).toContain('danh_sach');
    expect(configData.sample_keys).toContain('variants.0.price');
    expect(configData.count).toBe(1);
    expect(configData.mapped_preview[0]).toMatchObject({ name: 'Trà sữa Ô Long', price: 38_000, sku: 'OL01' });

    // 2. manage_product_catalog: import lines + delete one
    const manageRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'manage_product_catalog',
        arguments: {
          action: 'import_lines',
          lines_text: 'Cà phê sữa đá - 29k\nBánh mì pate | 25000',
        },
      },
    });
    const manageData = ((await manageRes.json()) as {
      result: { structuredContent: { preset_count: number; preset_items: Array<{ name: string; price: number }> } };
    }).result.structuredContent;
    expect(manageData.preset_count).toBe(2);

    // 3. get_product_catalog (read-only) returns saved mapping + preset items without exposing key
    const getCatRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: { name: 'get_product_catalog', arguments: {} },
    });
    const getCatText = JSON.stringify(await getCatRes.json());
    expect(getCatText).not.toContain('super-secret-catalog-key');
    expect(getCatText).toContain('Cà phê sữa đá');
    expect(getCatText).toContain('variants.0.price');

    // 4. Resource pay://catalog/items & Prompt chuan-hoa-api-san-pham
    const resRead = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 33,
      method: 'resources/read',
      params: { uri: 'pay://catalog/items' },
    });
    expect(resRead.status).toBe(200);
    expect(JSON.stringify(await resRead.json())).toContain('Cà phê sữa đá');

    const promptRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 34,
      method: 'prompts/get',
      params: { name: 'chuan-hoa-api-san-pham', arguments: { url: 'https://shop.vn/api/menu' } },
    });
    expect(promptRes.status).toBe(200);
    expect(JSON.stringify(await promptRes.json())).toContain('configure_catalog_api');
  });

  it('exposes openai/profile tool metadata and returns a stable opaque profile id across shop renames', async () => {
    const listRes = await callMcp(env, mcpKey, { jsonrpc: '2.0', id: 40, method: 'tools/list' });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema: Record<string, unknown>;
          outputSchema?: { required?: string[]; additionalProperties?: boolean; properties?: Record<string, unknown> };
          _meta?: Record<string, unknown>;
        }>;
      };
    };
    const profileTool = listJson.result.tools.find((t) => t.name === 'get_profile');
    expect(profileTool).toBeDefined();
    expect(profileTool?._meta?.['openai/profile']).toBe(true);
    expect(profileTool?.outputSchema?.required).toEqual(['id']);
    expect(profileTool?.outputSchema?.additionalProperties).toBe(false);

    const firstCall = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: { name: 'get_profile', arguments: {} },
    });
    expect(firstCall.status).toBe(200);
    const firstProfile = ((await firstCall.json()) as {
      result: { structuredContent: Record<string, unknown> };
    }).result.structuredContent;
    expect(typeof firstProfile.id).toBe('string');
    expect((firstProfile.id as string).trim().length).toBeGreaterThan(0);
    expect(Object.keys(firstProfile).every((k) => ['id', 'name', 'email', 'nickname'].includes(k))).toBe(true);

    // Rename shop -> profile id remains invariant while display name updates
    await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'update_shop_settings', arguments: { shop_name: 'Renamed Profile Shop' } },
    });

    const secondCall = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 43,
      method: 'tools/call',
      params: { name: 'get_profile', arguments: {} },
    });
    expect(secondCall.status).toBe(200);
    const secondProfile = ((await secondCall.json()) as {
      result: { structuredContent: Record<string, unknown> };
    }).result.structuredContent;
    expect(secondProfile.id).toBe(firstProfile.id);
    expect(secondProfile.name).toBe('Renamed Profile Shop');
  });

  it('normalizes bank account numbers, deduplicates formatted upserts, and merges masked transactions in dashboard', async () => {
    const firstUpsert = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: {
        name: 'upsert_bank_account',
        arguments: {
          bank_code: 'TPB',
          account_number: '6923 8686 888',
          account_holder: 'PHAM THANH NAM',
          default_prefix: 'NAM',
          is_default: true,
        },
      },
    });
    expect(firstUpsert.status).toBe(200);
    const firstAccs = ((await firstUpsert.json()) as {
      result: { structuredContent: { accounts: Array<{ bank_code: string; account_number: string }> } };
    }).result.structuredContent.accounts;
    const tpbAccs1 = firstAccs.filter((a) => a.bank_code === 'TPB' && a.account_number === '69238686888');
    expect(tpbAccs1).toHaveLength(1);

    // Second upsert with hyphens/dots updates in place instead of creating a duplicate
    const secondUpsert = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: {
        name: 'upsert_bank_account',
        arguments: {
          bank_code: 'TPB',
          account_number: '6923-8686.888',
          account_holder: 'PHAM THANH NAM',
          default_prefix: 'NAM',
        },
      },
    });
    expect(secondUpsert.status).toBe(200);
    const secondAccs = ((await secondUpsert.json()) as {
      result: { structuredContent: { accounts: Array<{ bank_code: string; account_number: string }> } };
    }).result.structuredContent.accounts;
    expect(secondAccs.filter((a) => a.bank_code === 'TPB' && a.account_number === '69238686888')).toHaveLength(1);

    // Record a masked TPBank transaction (xxxx8686888) and verify dashboard merges into the TPB 69238686888 card
    const recMasked = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 52,
      method: 'tools/call',
      params: {
        name: 'record_manual_transaction',
        arguments: {
          bank_code: 'TPB',
          account_number: 'xxxx8686888',
          amount: 10000,
          description: 'NAM01 masked merge test',
        },
      },
    });
    expect(recMasked.status).toBe(200);

    const dashRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 53,
      method: 'tools/call',
      params: { name: 'get_dashboard_summary', arguments: {} },
    });
    const dashData = ((await dashRes.json()) as {
      result: {
        structuredContent: {
          account_summaries: Array<{ bank_code: string; account_number: string; today_credit: number }>;
        };
      };
    }).result.structuredContent;
    const tpbSummaries = dashData.account_summaries.filter((s) => s.bank_code === 'TPB');
    expect(tpbSummaries.some((s) => s.account_number === '69238686888' && s.today_credit >= 10000)).toBe(true);
    expect(tpbSummaries.some((s) => s.account_number === 'xxxx8686888')).toBe(false);
  });

  it('supports Regex Engine CRUD, Workers AI classification/rule generation, 5-stage iPhone parsing, deduplicated ingest, pay://parser/rules, and iPhone prompt', async () => {
    const aiMock = vi.fn().mockImplementation(async (_model: string, input: { messages?: Array<{ content?: string }> }) => {
      const userPrompt = String(input?.messages?.[1]?.content || '');
      if (userPrompt.includes('Ràng buộc kỹ thuật BẮT BUỘC')) {
        return {
          response: [
            '```json',
            JSON.stringify({
              rules: [
                {
                  name: 'iPhone ShopPay Rule',
                  mode: 'regex',
                  regex_pattern: String.raw`ShopPay\s+c[oộ]ng\s+(?<amount>[\d.,]+)\s*[đd].*?(?<orderId>DH\d+).*?Ref:\s*(?<transactionId>[A-Z0-9]+)`,
                  sources: ['ios_shortcut'],
                  direction_mode: 'in',
                  currency: 'VND',
                  priority: 250,
                  required_fields: ['amount'],
                },
              ],
            }),
            '```',
          ].join('\n'),
        };
      }
      return {
        response: JSON.stringify({
          is_transaction: true,
          transaction_type: 'credit',
          amount: 245000,
          bank_code: 'OTHER',
          bank_name: 'ShopPay',
          account_number: null,
          order_id: 'DH7766',
          reference_code: 'SP776699',
          sender_name: 'TRAN VAN C',
          description: 'ShopPay cong 245.000d don DH7766 Ref: SP776699',
          reason: 'Vi ShopPay nhan tien thanh cong',
        }),
      };
    });
    env.AI = { run: aiMock } as unknown as Env['AI'];

    // 1. manage_workers_ai: list_models & configure (redacting any secrets)
    const modelsRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 60,
      method: 'tools/call',
      params: { name: 'manage_workers_ai', arguments: { action: 'list_models' } },
    });
    const modelsData = ((await modelsRes.json()) as {
      result: { structuredContent: { workers_ai_models: string[]; ai_status: { ai_bound: boolean } } };
    }).result.structuredContent;
    expect(modelsData.ai_status.ai_bound).toBe(true);
    expect(modelsData.workers_ai_models).toContain(DEFAULT_AI_MODEL);
    expect(modelsData.workers_ai_models).toContain('@cf/google/gemma-4-26b-a4b-it');
    expect(modelsData.workers_ai_models).not.toContain('@cf/meta/llama-3.2-3b-instruct');
    expect(modelsData.workers_ai_models).not.toContain('@cf/meta/llama-3.1-8b-instruct-fp8');
    expect(new Set(modelsData.workers_ai_models).size).toBe(modelsData.workers_ai_models.length);

    const cfgAiRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 61,
      method: 'tools/call',
      params: {
        name: 'manage_workers_ai',
        arguments: {
          action: 'configure',
          ai_fallback_enabled: true,
          ai_provider: 'workers_ai',
          ai_model: '@cf/google/gemma-4-26b-a4b-it',
        },
      },
    });
    expect(((await cfgAiRes.json()) as { result: { structuredContent: { ai_fallback_enabled: boolean } } }).result.structuredContent.ai_fallback_enabled).toBe(true);

    // 2. manage_regex_rules rejects ReDoS pattern, creates valid rule, and get_regex_and_ai_config inspects it
    const badRegexRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 62,
      method: 'tools/call',
      params: {
        name: 'manage_regex_rules',
        arguments: {
          action: 'create',
          rule: { name: 'Evil ReDoS', mode: 'regex', regex_pattern: '^(a+)+$' },
        },
      },
    });
    expect(((await badRegexRes.json()) as { result: { isError: boolean } }).result.isError).toBe(true);

    const createRuleRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 63,
      method: 'tools/call',
      params: {
        name: 'manage_regex_rules',
        arguments: {
          action: 'create',
          rule: {
            name: 'iPhone TPBank Custom',
            mode: 'regex',
            regex_pattern: String.raw`TPBank.*?PS:(?<amount>[+-]?[\d.,]+)VND.*?ND:\s*(?<description>[^\n]+?)\s*SO GD:\s*(?<transactionId>[A-Z0-9]+)`,
            sources: ['ios_shortcut'],
            bank_code: 'TPB',
            bank_name: 'TPBank',
            priority: 300,
          },
        },
      },
    });
    const createdRule = ((await createRuleRes.json()) as {
      result: { structuredContent: { rule: { id: string; sources: string[] } } };
    }).result.structuredContent.rule;
    expect(createdRule.sources).toEqual(['ios_shortcut']);

    const inspectRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 64,
      method: 'tools/call',
      params: {
        name: 'get_regex_and_ai_config',
        arguments: {
          validate_pattern: String.raw`TK\s+(?<account>\d+)`,
          sample_text: 'ShopPay cong 245.000d don DH7766 Ref: SP776699',
          sample_source: 'iphone',
        },
      },
    });
    const inspectData = ((await inspectRes.json()) as {
      result: { structuredContent: { parser_config: { rules: unknown[] }; regex_validation: { safe: boolean }; ai_prompts: { rule_generator: string } } };
    }).result.structuredContent;
    expect(inspectData.parser_config.rules).toHaveLength(1);
    expect(inspectData.regex_validation.safe).toBe(true);
    expect(inspectData.ai_prompts.rule_generator).toContain('ReDoS');

    // 3. manage_workers_ai: generate_regex_rule + test_classify
    const genRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 65,
      method: 'tools/call',
      params: {
        name: 'manage_workers_ai',
        arguments: {
          action: 'generate_regex_rule',
          sample_text: 'ShopPay cong 245.000d don DH7766 Ref: SP776699',
          source: 'iphone',
          sender: 'ShopPay',
          save: true,
        },
      },
    });
    const genData = ((await genRes.json()) as {
      result: { structuredContent: { ok: boolean; saved: boolean; rules: Array<{ name: string }>; dry_run: { matched: boolean; normalized: { amount: number } } } };
    }).result.structuredContent;
    expect(genData.ok).toBe(true);
    expect(genData.saved).toBe(true);
    expect(genData.rules[0].name).toBe('iPhone ShopPay Rule');
    expect(genData.dry_run.matched).toBe(true);
    expect(genData.dry_run.normalized.amount).toBe(245000);

    // 4. Upgraded parse_bank_message (5-stage trace + prompts) & ingest_notification + cross-channel dedupe
    const parseRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 66,
      method: 'tools/call',
      params: {
        name: 'parse_bank_message',
        arguments: {
          source: 'iphone',
          sender: 'ShopPay',
          text: 'ShopPay\u200b cong 245.000d don DH7766 Ref: SP776699',
          ai_mode: 'force',
        },
      },
    });
    const parseData = ((await parseRes.json()) as {
      result: {
        structuredContent: {
          used_ai: boolean;
          parsed: { amount: number; reference_code: string };
          stages: { preprocessing: { source: string; stripped_ios_noise: boolean }; workers_ai: { invoked: boolean; prompt: { system: string } } };
          ai_prompts: { classifier_system: string; rule_generator: string };
        };
      };
    }).result.structuredContent;
    expect(parseData.used_ai).toBe(true);
    expect(parseData.parsed.amount).toBe(245000);
    expect(parseData.parsed.reference_code).toBe('SP776699');
    expect(parseData.stages.preprocessing.source).toBe('ios_shortcut');
    expect(parseData.stages.preprocessing.stripped_ios_noise).toBe(true);
    expect(parseData.stages.workers_ai.invoked).toBe(true);
    expect(parseData.ai_prompts.classifier_system).toContain('Vietnamese banking');

    const ingest1 = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 67,
      method: 'tools/call',
      params: {
        name: 'ingest_notification',
        arguments: {
          source: 'iphone',
          sender: 'ShopPay',
          text: 'ShopPay cong 245.000d don DH7766 Ref: SP776699',
          ai_mode: 'force',
        },
      },
    });
    expect(((await ingest1.json()) as { result: { structuredContent: { status: string } } }).result.structuredContent.status).toBe('processed');

    // Repeat via email -> caught as duplicate by reference_code
    const ingest2 = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 68,
      method: 'tools/call',
      params: {
        name: 'ingest_notification',
        arguments: {
          source: 'email',
          sender: 'ShopPay',
          text: 'ShopPay cong 245.000d don DH7766 Ref: SP776699',
          ai_mode: 'force',
        },
      },
    });
    expect(((await ingest2.json()) as { result: { structuredContent: { status: string } } }).result.structuredContent.status).toBe('duplicate');

    // 5. Resource pay://parser/rules & Prompt tao-regex-thong-bao-iphone
    const resRules = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 69,
      method: 'resources/read',
      params: { uri: 'pay://parser/rules' },
    });
    expect(resRules.status).toBe(200);
    expect(JSON.stringify(await resRules.json())).toContain('iPhone ShopPay Rule');

    const iphonePromptRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 70,
      method: 'prompts/get',
      params: {
        name: 'tao-regex-thong-bao-iphone',
        arguments: { sample_text: 'TPBank +150.000VND ND: DH99', sender: 'TPBank' },
      },
    });
    expect(iphonePromptRes.status).toBe(200);
    const iphonePromptText = JSON.stringify(await iphonePromptRes.json());
    expect(iphonePromptText).toContain('parse_bank_message');
    expect(iphonePromptText).toContain('manage_workers_ai');

    // 6. Security regressions: F-002 owner_id='default' guard on set_builtin_fallback & F-003 MCP AI rate limit
    const nonDefaultFallbackRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 71,
      method: 'tools/call',
      params: {
        name: 'manage_regex_rules',
        arguments: {
          action: 'set_builtin_fallback',
          owner_id: 'shop_2',
          builtin_fallback_enabled: false,
        },
      },
    });
    const nonDefaultFallbackJson = (await nonDefaultFallbackRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(nonDefaultFallbackJson.result.isError).toBe(true);
    expect(nonDefaultFallbackJson.result.content[0].text).toContain('default');

    const defaultFallbackRes = await callMcp(env, mcpKey, {
      jsonrpc: '2.0',
      id: 72,
      method: 'tools/call',
      params: {
        name: 'manage_regex_rules',
        arguments: {
          action: 'set_builtin_fallback',
          owner_id: 'default',
          builtin_fallback_enabled: true,
        },
      },
    });
    const defaultFallbackJson = (await defaultFallbackRes.json()) as {
      result: { isError?: boolean; structuredContent: { builtin_fallback_enabled: boolean } };
    };
    expect(defaultFallbackJson.result.isError).not.toBe(true);
    expect(defaultFallbackJson.result.structuredContent.builtin_fallback_enabled).toBe(true);

    // F-003: Rate-limit burst AI calls (limit 20/60s per IP) from MCP client IP
    const rateIpHeaders = { 'CF-Connecting-IP': '198.51.100.77' };
    for (let i = 0; i < 20; i += 1) {
      const okAi = await callMcp(
        env,
        mcpKey,
        {
          jsonrpc: '2.0',
          id: 100 + i,
          method: 'tools/call',
          params: {
            name: 'parse_bank_message',
            arguments: {
              source: 'iphone',
              text: `ShopPay cong ${245000 + i}d Ref: RL${i}`,
              ai_mode: 'force',
            },
          },
        },
        '/mcp',
        rateIpHeaders,
      );
      const okAiJson = (await okAi.json()) as { result: { isError?: boolean } };
      expect(okAiJson.result.isError).not.toBe(true);
    }

    const blockedAi = await callMcp(
      env,
      mcpKey,
      {
        jsonrpc: '2.0',
        id: 121,
        method: 'tools/call',
        params: {
          name: 'parse_bank_message',
          arguments: {
            source: 'iphone',
            text: 'ShopPay cong 999000d Ref: RL99',
            ai_mode: 'force',
          },
        },
      },
      '/mcp',
      rateIpHeaders,
    );
    const blockedAiJson = (await blockedAi.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(blockedAiJson.result.isError).toBe(true);
    expect(blockedAiJson.result.content[0].text).toContain('quá nhanh');

    // Non-AI regex parsing (ai_mode='off') from the same IP remains unaffected
    const regexOnlyRes = await callMcp(
      env,
      mcpKey,
      {
        jsonrpc: '2.0',
        id: 122,
        method: 'tools/call',
        params: {
          name: 'parse_bank_message',
          arguments: {
            source: 'iphone',
            text: 'TPBank +150.000VND ND: DH99',
            ai_mode: 'off',
          },
        },
      },
      '/mcp',
      rateIpHeaders,
    );
    expect(((await regexOnlyRes.json()) as { result: { isError?: boolean } }).result.isError).not.toBe(true);
  });
});
