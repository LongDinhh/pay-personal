import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/worker/index';
import * as db from '../src/worker/db';
import type { Env } from '../src/worker/env';
import {
  buildOpenApiSpec,
  handleGptActionRequest,
  handleMcpRequest,
  MCP_TOOL_GROUPS,
  MCP_TOOLS,
} from '../src/worker/mcp';
import { extractBasicClientCredentials, validateOauthClientRedirectUri } from '../src/worker/oauth';
import { createMemoryD1 } from './helpers/d1-sqlite';

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function basicHeader(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`;
}

async function loginAndGetCookie(env: Env): Promise<string> {
  const res = await worker.fetch(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    }),
    env,
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/pp_session=([^;]+)/);
  if (!match) throw new Error('Missing pp_session cookie');
  return `pp_session=${match[1]}`;
}

async function issueOauthTokens(
  env: Env,
  opts: {
    authMethod?: 'none' | 'client_secret_post' | 'client_secret_basic';
    scope?: 'mcp:read' | 'mcp:read mcp:write';
    redirectUri?: string;
    ip?: string;
  } = {},
) {
  const redirectUri = opts.redirectUri || 'https://chatgpt.com/connector_platform_oauth_redirect';
  const authMethod = opts.authMethod || 'none';
  const ip = opts.ip || '10.20.30.40';

  const regRes = await worker.fetch(
    new Request('https://pay.example.com/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
      body: JSON.stringify({
        client_name: 'Otter Test Client',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: authMethod,
      }),
    }),
    env,
  );
  expect(regRes.status).toBe(201);
  const regJson = (await regRes.json()) as {
    client_id: string;
    client_secret?: string;
    token_endpoint_auth_method: string;
  };

  const verifier = 'otter_pkce_verifier_0123456789_abcdefghijklmnopqrstuvwxyz';
  const challenge = await pkceChallenge(verifier);
  const authRes = await worker.fetch(
    new Request('https://pay.example.com/oauth/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://pay.example.com',
      },
      body: new URLSearchParams({
        response_type: 'code',
        client_id: regJson.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: opts.scope || 'mcp:read mcp:write',
        password: env.ADMIN_PASSWORD!,
        decision: 'allow',
      }),
    }),
    env,
  );
  expect(authRes.status).toBe(302);
  const code = new URL(authRes.headers.get('location')!).searchParams.get('code')!;

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'CF-Connecting-IP': ip,
  };
  const bodyParams: Record<string, string> = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  };
  if (authMethod === 'client_secret_basic') {
    headers.Authorization = basicHeader(regJson.client_id, regJson.client_secret!);
  } else {
    bodyParams.client_id = regJson.client_id;
    if (regJson.client_secret) bodyParams.client_secret = regJson.client_secret;
  }

  const tokRes = await worker.fetch(
    new Request('https://pay.example.com/oauth/token', {
      method: 'POST',
      headers,
      body: new URLSearchParams(bodyParams),
    }),
    env,
  );
  expect(tokRes.status).toBe(200);
  const tokJson = (await tokRes.json()) as {
    access_token: string;
    refresh_token: string;
    scope: string;
  };

  return {
    clientId: regJson.client_id,
    clientSecret: regJson.client_secret,
    redirectUri,
    ...tokJson,
  };
}

describe('Otter OAuth 2.1 + MCP Tool Groups + OpenAPI GPT Actions', () => {
  let env: Env;
  let sessionCookie: string;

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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses RFC 6749 Basic credentials safely', () => {
    const req1 = new Request('https://pay.example.com/oauth/token', {
      headers: { Authorization: basicHeader('dcr_abc', 'dcs_xyz') },
    });
    expect(extractBasicClientCredentials(req1)).toEqual({
      clientId: 'dcr_abc',
      clientSecret: 'dcs_xyz',
    });

    const reqEncoded = new Request('https://pay.example.com/oauth/token', {
      headers: { Authorization: basicHeader('id:with:colon', 'sec%with:chars') },
    });
    expect(extractBasicClientCredentials(reqEncoded)).toEqual({
      clientId: 'id:with:colon',
      clientSecret: 'sec%with:chars',
    });

    expect(
      extractBasicClientCredentials(
        new Request('https://pay.example.com/oauth/token', { headers: { Authorization: 'Bearer abc' } }),
      ),
    ).toBeNull();
    expect(
      extractBasicClientCredentials(
        new Request('https://pay.example.com/oauth/token', { headers: { Authorization: 'Basic !!!' } }),
      ),
    ).toBeNull();
    expect(
      extractBasicClientCredentials(
        new Request('https://pay.example.com/oauth/token', {
          headers: { Authorization: `Basic ${btoa('nocolon')}` },
        }),
      ),
    ).toBeNull();
    expect(
      extractBasicClientCredentials(
        new Request('https://pay.example.com/oauth/token', {
          headers: { Authorization: `Basic ${btoa('bad%ZZ:secret')}` },
        }),
      ),
    ).toBeNull();
  });

  it('supports client_secret_basic DCR, discovery advertisement, token exchange, refresh rotation, and /oauth/revoke', async () => {
    const asRes = await worker.fetch(
      new Request('https://pay.example.com/.well-known/oauth-authorization-server'),
      env,
    );
    expect(asRes.status).toBe(200);
    const asJson = (await asRes.json()) as { token_endpoint_auth_methods_supported: string[] };
    expect(asJson.token_endpoint_auth_methods_supported).toEqual([
      'none',
      'client_secret_post',
      'client_secret_basic',
    ]);

    const issued = await issueOauthTokens(env, {
      authMethod: 'client_secret_basic',
      scope: 'mcp:read mcp:write',
      ip: '11.22.33.44',
    });
    expect(issued.clientSecret?.startsWith('dcs_')).toBe(true);
    expect(issued.access_token.startsWith('mcp_oa_')).toBe(true);
    expect(issued.refresh_token.startsWith('mcp_rt_')).toBe(true);

    // Mismatched Basic client_id vs body client_id MUST fail with 401 invalid_client
    const mismatchRes = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '11.22.33.45',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: issued.refresh_token,
          client_id: 'dcr_other_client',
        }),
      }),
      env,
    );
    expect(mismatchRes.status).toBe(401);
    expect(((await mismatchRes.json()) as { error: string }).error).toBe('invalid_client');

    // Refresh token rotation via Basic auth
    const refRes = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '11.22.33.44',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: issued.refresh_token,
        }),
      }),
      env,
    );
    expect(refRes.status).toBe(200);
    const refJson = (await refRes.json()) as { access_token: string; refresh_token: string };
    expect(refJson.access_token).not.toBe(issued.access_token);
    expect(refJson.refresh_token).not.toBe(issued.refresh_token);

    // Confidential client registered as client_secret_basic can also authenticate with POST params
    const refViaPost = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'CF-Connecting-IP': '11.22.33.44',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refJson.refresh_token,
          client_id: issued.clientId,
          client_secret: issued.clientSecret!,
        }),
      }),
      env,
    );
    expect(refViaPost.status).toBe(200);
    const ref2Json = (await refViaPost.json()) as { access_token: string; refresh_token: string };

    // /oauth/revoke with wrong Basic secret fails 401
    const badRevoke = await worker.fetch(
      new Request('https://pay.example.com/oauth/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, 'dcs_wrong_secret'),
          'CF-Connecting-IP': '11.22.33.46',
        },
        body: new URLSearchParams({ token: ref2Json.access_token }),
      }),
      env,
    );
    expect(badRevoke.status).toBe(401);

    // /oauth/revoke with valid Basic header succeeds and revokes token
    const okRevoke = await worker.fetch(
      new Request('https://pay.example.com/oauth/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '11.22.33.44',
        },
        body: new URLSearchParams({ token: ref2Json.access_token }),
      }),
      env,
    );
    expect(okRevoke.status).toBe(200);

    const postRevokeRefresh = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '11.22.33.44',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: ref2Json.refresh_token,
        }),
      }),
      env,
    );
    expect(postRevokeRefresh.status).toBe(400);
  });

  it('rate-limits /oauth/token and /oauth/revoke after repeated invalid attempts (429 + Retry-After) and clears on success', async () => {
    const issued = await issueOauthTokens(env, {
      authMethod: 'client_secret_basic',
      ip: '55.66.77.88',
    });

    // 3 invalid attempts followed by 1 valid refresh MUST clear counter
    for (let i = 0; i < 3; i += 1) {
      const fail = await worker.fetch(
        new Request('https://pay.example.com/oauth/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: basicHeader(issued.clientId, 'dcs_bad'),
            'CF-Connecting-IP': '55.66.77.88',
          },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'invalid' }),
        }),
        env,
      );
      expect(fail.status).toBe(401);
    }

    const okRef = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '55.66.77.88',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: issued.refresh_token,
        }),
      }),
      env,
    );
    expect(okRef.status).toBe(200);
    const rotated = (await okRef.json()) as { refresh_token: string };

    // Now 8 failures on that IP trigger 429 on 9th request (even with valid credentials)
    for (let i = 0; i < 8; i += 1) {
      const fail = await worker.fetch(
        new Request('https://pay.example.com/oauth/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: basicHeader(issued.clientId, issued.clientSecret!),
            'CF-Connecting-IP': '55.66.77.88',
          },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'mcp_rt_bogus' }),
        }),
        env,
      );
      expect(fail.status).toBe(400);
    }

    const blockedTok = await worker.fetch(
      new Request('https://pay.example.com/oauth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '55.66.77.88',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: rotated.refresh_token,
        }),
      }),
      env,
    );
    expect(blockedTok.status).toBe(429);
    expect(Number(blockedTok.headers.get('retry-after'))).toBeGreaterThan(0);
    const blockedJson = (await blockedTok.json()) as { error: string; error_description: string };
    expect(blockedJson.error).toBe('too_many_requests');
    expect(blockedJson.error_description).toBeTruthy();

    const blockedRevoke = await worker.fetch(
      new Request('https://pay.example.com/oauth/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: basicHeader(issued.clientId, issued.clientSecret!),
          'CF-Connecting-IP': '55.66.77.88',
        },
        body: new URLSearchParams({ token: 'anything' }),
      }),
      env,
    );
    expect(blockedRevoke.status).toBe(429);
    expect(Number(blockedRevoke.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('validates ChatGPT Custom GPT wildcard callback templates strictly and rejects evil paths', async () => {
    expect(validateOauthClientRedirectUri('https://chatgpt.com/aip/*')).toBe('https://chatgpt.com/aip/*');
    expect(validateOauthClientRedirectUri(' https://chat.openai.com/aip/* ')).toBe('https://chat.openai.com/aip/*');
    expect(() => validateOauthClientRedirectUri('https://evil.example/aip/*')).toThrow();
    expect(() => validateOauthClientRedirectUri('https://chatgpt.com/*')).toThrow();
    expect(() => validateOauthClientRedirectUri('https://chatgpt.com/aip/*/oauth/callback')).toThrow();

    const regRes = await worker.fetch(
      new Request('https://pay.example.com/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '44.55.66.77' },
        body: JSON.stringify({
          client_name: 'Custom GPT Action',
          redirect_uris: ['https://chatgpt.com/aip/*'],
          token_endpoint_auth_method: 'client_secret_basic',
        }),
      }),
      env,
    );
    expect(regRes.status).toBe(201);
    const { client_id: clientId } = (await regRes.json()) as { client_id: string };
    const challenge = await pkceChallenge('chatgpt_gpt_verifier_0123456789_abcdefghijklmnopqrstuvwxyz');

    const checkAuth = async (redirectUri: string) => {
      const u = new URL('https://pay.example.com/oauth/authorize');
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('redirect_uri', redirectUri);
      u.searchParams.set('code_challenge', challenge);
      u.searchParams.set('code_challenge_method', 'S256');
      return worker.fetch(new Request(u.toString()), env);
    };

    const validRes = await checkAuth('https://chatgpt.com/aip/g-1234567890abcdef_XYZ/oauth/callback');
    expect(validRes.status).toBe(200);

    const evilPaths = [
      'https://chat.openai.com/aip/g-1234567890abcdef/oauth/callback', // hostname mismatch (registered chatgpt.com)
      'https://chatgpt.com/aip/ab/oauth/callback', // < 4 chars
      'https://chatgpt.com/aip/g-123456/oauth/callback?next=https://evil.example', // query
      'https://chatgpt.com/aip/g-123456/oauth/callback#frag', // fragment
      'https://chatgpt.com/aip/../admin/oauth/callback', // dot segment
      'https://chatgpt.com/aip/g-123456/oauth/callback/extra', // trailing path
      'https://user@chatgpt.com/aip/g-123456/oauth/callback', // userinfo
      'https://chatgpt.com/aip/*', // raw wildcard requested
    ];
    for (const evil of evilPaths) {
      const res = await checkAuth(evil);
      expect(res.status, `Expected 400 for evil redirect_uri ${evil}`).toBe(400);
    }
  });

  it('partitions all 38 MCP tools cleanly across MCP_TOOL_GROUPS and filters tools/list, tools/call, and buildOpenApiSpec', async () => {
    const groupedNames = MCP_TOOL_GROUPS.flatMap((g) => [...g.toolNames]);
    const mcpToolNames = MCP_TOOLS.map((t) => t.name);
    expect(MCP_TOOL_GROUPS).toHaveLength(4);
    expect(new Set(groupedNames).size).toBe(groupedNames.length);
    expect(new Set(groupedNames)).toEqual(new Set(mcpToolNames));
    expect(groupedNames).toHaveLength(38);
    for (const group of MCP_TOOL_GROUPS) {
      expect(group.label.length).toBeGreaterThan(0);
      expect(group.description.length).toBeGreaterThan(0);
      expect(group.approxTokens).toBeGreaterThan(0);
    }

    const baseSettings = await db.getSettings(env.DB, env);
    const settingsWithDisabled = {
      ...baseSettings,
      mcp_disabled_groups: ['ops', 'studio'],
    } as typeof baseSettings & { mcp_disabled_groups: string[] };

    vi.spyOn(db, 'getSettings').mockResolvedValue(settingsWithDisabled);

    // tools/list omits ops (7) and studio (7) -> leaves ledger (9) + pos_qr (9) = 18
    const listRes = await handleMcpRequest(
      new Request('https://pay.example.com/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${baseSettings.mcp_api_key}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env,
      undefined,
      false,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const listedNames = listJson.result.tools.map((t) => t.name);
    expect(listedNames).toHaveLength(24);
    expect(listedNames).not.toContain('get_shop_settings');
    expect(listedNames).not.toContain('manage_webhook');
    expect(listedNames).toContain('get_dashboard_summary');
    expect(listedNames).toContain('generate_vietqr');

    // tools/call on disabled group returns clear isError: true tool error
    const callDisabled = await handleMcpRequest(
      new Request('https://pay.example.com/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${baseSettings.mcp_api_key}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_shop_settings', arguments: {} },
        }),
      }),
      env,
      undefined,
      false,
    );
    expect(callDisabled.status).toBe(200);
    const callDisabledJson = (await callDisabled.json()) as {
      result: { isError: boolean; structuredContent: { error: string } };
    };
    expect(callDisabledJson.result.isError).toBe(true);
    expect(callDisabledJson.result.structuredContent.error).toContain('studio');
    expect(callDisabledJson.result.structuredContent.error).toContain('MCP Tool Groups');

    // buildOpenApiSpec omits disabled groups (and write tools when mcp_allow_write = false)
    const specFiltered = buildOpenApiSpec('https://pay.example.com', 'Otter Pay', settingsWithDisabled) as {
      paths: Record<string, unknown>;
    };
    expect(Object.keys(specFiltered.paths)).toHaveLength(24);
    expect(specFiltered.paths['/api/gpt/actions/get_shop_settings']).toBeUndefined();
    expect(specFiltered.paths['/api/gpt/actions/manage_webhook']).toBeUndefined();
    expect(specFiltered.paths['/api/gpt/actions/get_dashboard_summary']).toBeDefined();

    const readOnlySpec = buildOpenApiSpec('https://pay.example.com', 'Otter Pay', {
      ...settingsWithDisabled,
      mcp_allow_write: false,
    }) as { paths: Record<string, unknown> };
    expect(readOnlySpec.paths['/api/gpt/actions/create_payment_link']).toBeUndefined();
    expect(readOnlySpec.paths['/api/gpt/actions/get_dashboard_summary']).toBeDefined();
  });

  it('builds OpenAPI 3.1.0 spec and handles GPT Action requests (401 challenge, scope check, execution)', async () => {
    const baseSettings = await db.getSettings(env.DB, env);
    const spec = buildOpenApiSpec('https://pay.example.com/', 'Otter Shop', baseSettings) as {
      openapi: string;
      servers: Array<{ url: string }>;
      components: {
        securitySchemes: {
          oauth2: {
            type: string;
            flows: { authorizationCode: { authorizationUrl: string; tokenUrl: string; scopes: Record<string, string> } };
          };
          bearerAuth: { type: string; scheme: string };
        };
      };
      paths: Record<
        string,
        {
          post: {
            operationId: string;
            'x-openai-isConsequential': boolean;
            requestBody: { content: { 'application/json': { schema: unknown } } };
          };
        }
      >;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers).toEqual([{ url: 'https://pay.example.com' }]);
    expect(spec.components.securitySchemes.oauth2.flows.authorizationCode.authorizationUrl).toBe(
      'https://pay.example.com/oauth/authorize',
    );
    expect(spec.components.securitySchemes.oauth2.flows.authorizationCode.tokenUrl).toBe(
      'https://pay.example.com/oauth/token',
    );
    expect(Object.keys(spec.components.securitySchemes.oauth2.flows.authorizationCode.scopes)).toEqual([
      'mcp:read',
      'mcp:write',
    ]);
    expect(spec.components.securitySchemes.bearerAuth.scheme).toBe('bearer');
    expect(Object.keys(spec.paths)).toHaveLength(38);
    expect(spec.paths['/api/gpt/actions/get_dashboard_summary'].post['x-openai-isConsequential']).toBe(false);
    expect(spec.paths['/api/gpt/actions/create_payment_link'].post['x-openai-isConsequential']).toBe(true);

    // OPTIONS CORS preflight
    const optRes = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', { method: 'OPTIONS' }),
      env,
      'get_shop_settings',
      undefined,
      false,
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');

    // Unknown tool -> 404
    const unknownRes = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/nope', { method: 'POST', body: '{}' }),
      env,
      'nope',
      undefined,
      false,
    );
    expect(unknownRes.status).toBe(404);

    // Unauthenticated -> 401 + WWW-Authenticate
    const unauthRes = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      env,
      'get_shop_settings',
      undefined,
      false,
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('www-authenticate')).toContain('resource_metadata=');

    // OAuth read-only token (scope=mcp:read)
    const readTok = await issueOauthTokens(env, {
      authMethod: 'client_secret_basic',
      scope: 'mcp:read',
      ip: '77.88.99.10',
    });

    const readOk = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readTok.access_token}`,
        },
        body: '{}',
      }),
      env,
      'get_shop_settings',
      undefined,
      false,
    );
    expect(readOk.status).toBe(200);
    const readJson = (await readOk.json()) as { ok: boolean; can_write: boolean; shop_name: string };
    expect(readJson.ok).toBe(true);
    expect(readJson.can_write).toBe(false);

    // Write tool rejected with 400 when token only has mcp:read
    const writeBlocked = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/update_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readTok.access_token}`,
        },
        body: JSON.stringify({ shop_name: 'Blocked Write' }),
      }),
      env,
      'update_shop_settings',
      undefined,
      false,
    );
    expect(writeBlocked.status).toBe(400);
    const writeBlockedJson = (await writeBlocked.json()) as { ok: boolean; error: string };
    expect(writeBlockedJson.ok).toBe(false);
    expect(writeBlockedJson.error).toContain('mcp:read');

    // OAuth write token (scope=mcp:read mcp:write) succeeds
    const writeTok = await issueOauthTokens(env, {
      authMethod: 'client_secret_basic',
      scope: 'mcp:read mcp:write',
      ip: '77.88.99.11',
    });
    const writeOk = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/update_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${writeTok.access_token}`,
        },
        body: JSON.stringify({ shop_name: 'Otter Cafe' }),
      }),
      env,
      'update_shop_settings',
      undefined,
      false,
    );
    expect(writeOk.status).toBe(200);
    const writeOkJson = (await writeOk.json()) as { ok: boolean; shop_name: string; can_write: boolean };
    expect(writeOkJson.ok).toBe(true);
    expect(writeOkJson.shop_name).toBe('Otter Cafe');
    expect(writeOkJson.can_write).toBe(true);

    // 403 preserved when mcp_enabled is false
    vi.spyOn(db, 'getSettings').mockResolvedValueOnce({ ...baseSettings, mcp_enabled: false });
    const disabledRes = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readTok.access_token}`,
        },
        body: '{}',
      }),
      env,
      'get_shop_settings',
      undefined,
      false,
    );
    expect(disabledRes.status).toBe(403);

    // 429 + Retry-After preserved after repeated bad auth attempts on GPT action IP
    for (let i = 0; i < 8; i += 1) {
      const bad = await handleGptActionRequest(
        new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '88.77.66.55',
            Authorization: 'Bearer mcp_live_invalid',
          },
          body: '{}',
        }),
        env,
        'get_shop_settings',
        undefined,
        false,
      );
      expect(bad.status).toBe(401);
    }
    const rateLimited = await handleGptActionRequest(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '88.77.66.55',
          Authorization: `Bearer ${readTok.access_token}`,
        },
        body: '{}',
      }),
      env,
      'get_shop_settings',
      undefined,
      false,
    );
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThan(0);

    // Top-level worker.fetch routing for /openapi.json and /api/gpt/actions/:toolName
    const openApiOpt = await worker.fetch(
      new Request('https://pay.example.com/openapi.json', { method: 'OPTIONS' }),
      env,
    );
    expect(openApiOpt.status).toBe(204);
    expect(openApiOpt.headers.get('access-control-allow-origin')).toBe('*');

    const openApiRes = await worker.fetch(new Request('https://pay.example.com/openapi.json'), env);
    expect(openApiRes.status).toBe(200);
    expect(openApiRes.headers.get('access-control-allow-origin')).toBe('*');
    const openApiJson = (await openApiRes.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(openApiJson.openapi).toBe('3.1.0');
    expect(openApiJson.paths['/api/gpt/actions/get_shop_settings']).toBeDefined();

    const gptActionOpt = await worker.fetch(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', { method: 'OPTIONS' }),
      env,
    );
    expect(gptActionOpt.status).toBe(204);

    const gptActionHttp = await worker.fetch(
      new Request('https://pay.example.com/api/gpt/actions/get_shop_settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${readTok.access_token}`,
        },
        body: '{}',
      }),
      env,
    );
    expect(gptActionHttp.status).toBe(200);
    expect(((await gptActionHttp.json()) as { ok: boolean }).ok).toBe(true);

    // Suppress unused variable warning for sessionCookie
    expect(sessionCookie).toContain('pp_session=');
  });
});
