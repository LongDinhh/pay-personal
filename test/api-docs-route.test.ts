import { describe, expect, it } from 'vitest';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';
import { createMemoryD1 } from './helpers/d1-sqlite';

function staticHost(status = 404) {
  const calls: string[] = [];
  const env = {
    DB: createMemoryD1(),
    ASSETS: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        calls.push(request.method + ' ' + path);
        if (path === '/') {
          return new Response(request.method === 'HEAD' ? null : '<div id="root"></div>', {
            headers: { 'Content-Type': 'text/html' },
          });
        }
        return new Response(status === 200 ? 'existing page' : null, { status });
      },
    },
  } as unknown as Env;
  return { env, calls };
}

describe('Public API docs', () => {
  it.each(['/docs', '/docs/'])('serves the React shell at %s on file-only hosts', async path => {
    const { env, calls } = staticHost();
    const res = await worker.fetch(new Request('https://demo.invalid' + path + '?view=api'), env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.has('content-security-policy')).toBe(true);
    expect(await res.text()).toContain('id="root"');
    expect(calls).toEqual(['GET ' + path, 'GET /']);
  });

  it('preserves HEAD and does not rewrite other paths or methods', async () => {
    const { env, calls } = staticHost();
    for (const [method, path, status] of [['HEAD', '/docs', 200], ['POST', '/docs', 404], ['GET', '/docs/missing.js', 404]] as const) {
      const res = await worker.fetch(new Request('https://demo.invalid' + path, { method }), env);
      expect(res.status).toBe(status);
    }
    expect(calls).toEqual(['HEAD /docs', 'HEAD /', 'POST /docs', 'GET /docs/missing.js']);
  });

  it.each([200, 403, 503])('keeps an existing asset response (%s)', async status => {
    const { env, calls } = staticHost(status);
    const res = await worker.fetch(new Request('https://demo.invalid/docs'), env);
    expect(res.status).toBe(status);
    expect(calls).toEqual(['GET /docs']);
  });

  it('returns the public v1 REST and WebSocket spec without a key', async () => {
    const { env, calls } = staticHost();
    const res = await worker.fetch(new Request('https://demo.invalid/api/v1/openapi.json'), env);
    expect(res.status).toBe(200);
    const spec = await res.json() as { openapi: string; paths: Record<string, { get: { summary: string } }> };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths['/api/v1/stream'].get.summary).toContain('links:read');
    expect(spec.paths['/api/v1/transactions'].get).toBeDefined();
    expect(spec.paths['/api/v1/payment-links'].get).toBeDefined();
    expect(calls).toEqual([]);
  });
});
