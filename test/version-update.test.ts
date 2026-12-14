import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateModal } from '../src/client/components/UpdateModal';
import { APP_VERSION, isNewerSemver, normalizeUpstreamRepo } from '../src/shared/version';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { createMemoryD1 } from './helpers/d1-sqlite';

async function loginAndGetCookie(env: Env): Promise<string> {
  const res = await worker.fetch(
    new Request('https://pay.example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
    }),
    env,
  );
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(/pp_session=([^;]+)/);
  if (!match) throw new Error('Missing pp_session cookie');
  return `pp_session=${decodeURIComponent(match[1])}`;
}

function installMockEdgeCache() {
  const store = new Map<string, { body: ArrayBuffer; status: number; headers: Array<[string, string]> }>();
  const mockCache = {
    async match(req: Request | string): Promise<Response | undefined> {
      const key = typeof req === 'string' ? req : req.url;
      const hit = store.get(key);
      if (!hit) return undefined;
      return new Response(hit.body.slice(0), {
        status: hit.status,
        headers: new Headers(hit.headers),
      });
    },
    async put(req: Request | string, res: Response): Promise<void> {
      const cc = (res.headers.get('cache-control') || '').toLowerCase();
      if (cc.includes('private') || cc.includes('no-store') || !cc.includes('max-age=')) {
        return;
      }
      const key = typeof req === 'string' ? req : req.url;
      const body = await res.arrayBuffer();
      store.set(key, {
        body,
        status: res.status,
        headers: Array.from(res.headers.entries()),
      });
    },
  };
  (globalThis as unknown as { caches?: unknown }).caches = { default: mockCache };
  return store;
}

describe('GitHub Release Version Checker & Sync Updater', () => {
  let env: Env;
  let sessionCookie: string;
  let cacheStore: Map<string, { body: ArrayBuffer; status: number; headers: Array<[string, string]> }>;

  beforeEach(async () => {
    cacheStore = installMockEdgeCache();
    env = {
      DB: createMemoryD1(),
      ADMIN_PASSWORD: 'version-admin-pass-2026',
      SESSION_SECRET: 'version-session-secret-2026',
      INGEST_SECRET: 'pp_live_ver_ingest_key',
      APP_TITLE: 'Pay Version Shop',
    };
    sessionCookie = await loginAndGetCookie(env);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as unknown as { caches?: unknown }).caches;
  });

  it('keeps APP_VERSION synced with package.json and compares SemVer & upstream repos safely', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
    expect(isNewerSemver('1.6.0', APP_VERSION)).toBe(true);
    expect(isNewerSemver(APP_VERSION, 'v' + APP_VERSION)).toBe(false);

    expect(isNewerSemver('1.2.0', 'v1.3.0')).toBe(true);
    expect(isNewerSemver('1.2.0', '1.10.0')).toBe(true);
    expect(isNewerSemver('1.2.0', '1.2.0')).toBe(false);
    expect(isNewerSemver('1.2.0', '1.1.9')).toBe(false);
    expect(isNewerSemver('1.2.0', '1.3.0-rc.1')).toBe(false);
    expect(isNewerSemver('1.2.0', 'nightly')).toBe(false);

    expect(normalizeUpstreamRepo('evil.com/../../x')).toBe('ptn1411/pay-personal');
    expect(normalizeUpstreamRepo('myuser/my-fork')).toBe('myuser/my-fork');
  });

  it('requires Admin auth, caches GitHub Releases 30m in Edge Cache, sanitizes URLs, falls back on 404/403, and rate-limits ?force=1', async () => {
    const unauth = await worker.fetch(new Request('https://pay.example.com/api/system/version'), env);
    expect(unauth.status).toBe(401);

    const nextVersion = APP_VERSION.replace(/\d+$/, (patch) => String(Number(patch) + 1));
    let githubCalls = 0;
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u === 'https://api.github.com/repos/ptn1411/pay-personal/releases/latest') {
        githubCalls += 1;
        return new Response(
          JSON.stringify({
            tag_name: 'v' + nextVersion,
            name: 'Pay Personal v' + nextVersion,
            body: '### Mới\n- Web Push',
            html_url: 'https://evil.example/phish',
            draft: false,
            prerelease: false,
            published_at: '2026-12-05T10:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return origFetch(input, init);
    });

    // First call fetches upstream and caches
    const res1 = await worker.fetch(
      new Request('https://pay.example.com/api/system/version', { headers: { Cookie: sessionCookie } }),
      env,
    );
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      data: {
        current_version: string;
        latest_version: string;
        update_available: boolean;
        release_url: string;
        cached: boolean;
        source: string;
      };
    };
    expect(json1.data.current_version).toBe(APP_VERSION);
    expect(json1.data.latest_version).toBe(nextVersion);
    expect(json1.data.update_available).toBe(true);
    expect(json1.data.release_url).toBe('https://github.com/ptn1411/pay-personal/releases');
    expect(json1.data.cached).toBe(false);
    expect(json1.data.source).toBe('github_release');
    expect(githubCalls).toBe(1);

    // Second call hits Edge Cache without hitting GitHub
    const res2 = await worker.fetch(
      new Request('https://pay.example.com/api/system/version', { headers: { Cookie: sessionCookie } }),
      env,
    );
    const json2 = (await res2.json()) as { data: { cached: boolean; latest_version: string } };
    expect(json2.data.cached).toBe(true);
    expect(json2.data.latest_version).toBe(nextVersion);
    expect(githubCalls).toBe(1);

    // ?force=1 bypasses cache and enforces 6/60s rate limit per IP
    for (let i = 1; i <= 6; i += 1) {
      const fRes = await worker.fetch(
        new Request('https://pay.example.com/api/system/version?force=1', {
          headers: { Cookie: sessionCookie, 'CF-Connecting-IP': '198.51.100.55' },
        }),
        env,
      );
      expect(fRes.status).toBe(200);
      const fJson = (await fRes.json()) as { data: { cached: boolean } };
      expect(fJson.data.cached).toBe(false);
    }
    expect(githubCalls).toBe(7);

    const f7 = await worker.fetch(
      new Request('https://pay.example.com/api/system/version?force=1', {
        headers: { Cookie: sessionCookie, 'CF-Connecting-IP': '198.51.100.55' },
      }),
      env,
    );
    expect(f7.status).toBe(429);

    // Clear cache and test 404 -> fallback to raw.githubusercontent.com package.json
    cacheStore.clear();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u === 'https://api.github.com/repos/ptn1411/pay-personal/releases/latest') {
        return new Response('Not Found', { status: 404 });
      }
      if (u === 'https://raw.githubusercontent.com/ptn1411/pay-personal/main/package.json') {
        return new Response(JSON.stringify({ version: nextVersion }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(input, init);
    });

    const pkgFallbackRes = await worker.fetch(
      new Request('https://pay.example.com/api/system/version', { headers: { Cookie: sessionCookie } }),
      env,
    );
    expect(pkgFallbackRes.status).toBe(200);
    const pkgFallbackJson = (await pkgFallbackRes.json()) as {
      data: { latest_version: string; update_available: boolean; source: string };
    };
    expect(pkgFallbackJson.data.latest_version).toBe(nextVersion);
    expect(pkgFallbackJson.data.update_available).toBe(true);
    expect(pkgFallbackJson.data.source).toBe('github_package_json');

    // Clear cache and test 403 rate limit -> fallback, not cached
    cacheStore.clear();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('api.github.com')) {
        return new Response('rate limit exceeded', { status: 403 });
      }
      return origFetch(input, init);
    });

    const errRes = await worker.fetch(
      new Request('https://pay.example.com/api/system/version', { headers: { Cookie: sessionCookie } }),
      env,
    );
    expect(errRes.status).toBe(200);
    const errJson = (await errRes.json()) as {
      data: { update_available: boolean; source: string; check_error?: string };
    };
    expect(errJson.data.update_available).toBe(false);
    expect(errJson.data.source).toBe('fallback');
    expect(errJson.data.check_error).toBeTruthy();
    expect(cacheStore.size).toBe(0);
  });

  it('renders Facebook author, Facebook community group, and MoMo Donate links safely in UpdateModal', () => {
    const html = renderToStaticMarkup(
      React.createElement(UpdateModal, {
        open: true,
        status: null,
        checking: false,
        onClose: () => {},
        onCheckNow: () => {},
        onDismissVersion: () => {},
      }),
    );

    const expectedUrls = [
      'https://www.facebook.com/ptn1411/',
      'https://www.facebook.com/groups/1131270302617994',
      'https://me.momo.vn/ptn1411',
    ];
    for (const url of expectedUrls) {
      expect(html).toContain(`href="${url}"`);
      const anchorRe = new RegExp(`<a[^>]*href="${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`);
      const match = html.match(anchorRe);
      expect(match?.[0]).toContain('target="_blank"');
      expect(match?.[0]).toContain('rel="noopener noreferrer"');
    }
  });
});
