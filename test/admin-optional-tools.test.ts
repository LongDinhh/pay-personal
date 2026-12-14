import { expect, it } from 'vitest';
import worker from '../src/worker/index';
import { type Preferences, salesNavMenu } from '../src/shared/preferences';
import { createMemoryD1 } from './helpers/d1-sqlite';

const origin = 'https://pay.test';
function fixture() {
  const env = { DB: createMemoryD1(), ADMIN_PASSWORD: 'demo-not-real' };
  let cookie = '';
  const req = (route: string, method = 'GET', body?: unknown, from = origin) =>
    worker.fetch(new Request(origin + '/api/' + route, {
      method,
      headers: { cookie, origin: from, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
  const login = async () => {
    const res = await req('auth/login', 'POST', { password: env.ADMIN_PASSWORD });
    expect(res.status).toBe(200);
    cookie = res.headers.get('set-cookie')!.split(';')[0];
  };
  const get = async () => (await (await req('preferences')).json()) as Preferences;
  return { req, login, get };
}

it('keeps private tools behind admin and explicit opt-in, not menu visibility', async () => {
  const { req, login, get } = fixture();
  for (const route of ['credit-cards', 'precious']) {
    expect((await req(route)).status).toBe(401);
  }
  await login();
  for (const route of ['credit-cards', 'precious']) {
    expect((await req(route)).status).toBe(403);
  }
  let prefs = await get();
  expect((await req('preferences', 'PUT', {
    ...prefs, enabled_modules: [...prefs.enabled_modules, 'creditcards', 'precious'], nav_menu: salesNavMenu(),
  })).status).toBe(200);
  for (const [route, method] of [['credit-cards', 'POST'], ['precious', 'PUT']]) {
    const read = await req(route);
    expect(read.status).toBe(200);
    expect(read.headers.get('cache-control')).toContain('no-store');
    // The cookie authenticator itself rejects cross-origin mutations.
    expect((await req(route, method, {}, 'https://different.test')).status).toBe(401);
  }
  prefs = await get();
  expect(prefs.nav_menu.hidden).toEqual(expect.arrayContaining(['creditcards', 'precious', 'webhooks']));
  expect((await req('preferences', 'PUT', { ...prefs, enabled_modules: [] })).status).toBe(200);
  expect((await req('credit-cards')).status).toBe(403);
  expect((await req('precious')).status).toBe(403);
});

it('preserves the menu when an older settings client saves without the new property', async () => {
  const { req, login, get } = fixture();
  await login();
  const current = await get();
  expect((await req('preferences', 'PUT', { ...current, nav_menu: salesNavMenu() })).status).toBe(200);
  const { nav_menu, ...oldClient } = await get();
  expect((await req('preferences', 'PUT', oldClient)).status).toBe(200);
  expect((await get()).nav_menu).toEqual(nav_menu);
});
