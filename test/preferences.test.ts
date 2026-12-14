import { it, expect } from 'vitest';
import {
  defaults,
  enabled,
  menuPages,
  normalizePreferences,
  pageIds,
  salesNavMenu,
  visibleShortcuts,
} from '../src/shared/preferences';
import worker from '../src/worker/index';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { createDebt } from '../src/worker/debts';

it('preserves the original sidebar and mobile layout when upgrading existing settings', () => {
  const { nav_menu, ...legacy } = defaults;
  const prefs = normalizePreferences(legacy);
  expect(prefs.nav_menu).toEqual(nav_menu);
  expect(menuPages(prefs)).toEqual([
    'dashboard', 'orders', 'vietqr', 'qrdisplay', 'billing', 'voice', 'transactions',
    'inbound', 'mailbox', 'debts', 'webhooks', 'settings', 'parser', 'mcp',
  ]);
  expect(visibleShortcuts(prefs)).toEqual(defaults.mobile_quick_nav);
});

it('normalizes malformed navigation and never hides dashboard or settings', () => {
  const prefs = normalizePreferences({
    nav_menu: {
      order: ['orders', 'settings', 'bad', 'orders', null],
      hidden: ['dashboard', 'transactions', 'settings', 'transactions', '__proto__', 'bogus'],
    },
  });
  expect(prefs.nav_menu.order.slice(0, 2)).toEqual(['orders', 'settings']);
  expect(new Set(prefs.nav_menu.order)).toEqual(new Set(pageIds));
  expect(prefs.nav_menu.order).toHaveLength(pageIds.length);
  expect(prefs.nav_menu.hidden).toEqual(['transactions']);
  expect(menuPages(prefs)).toContain('dashboard');
  expect(menuPages(prefs)).toContain('settings');
  expect(normalizePreferences({ nav_menu: { order: null, hidden: 'all' } })).toEqual(defaults);
  expect(normalizePreferences(prefs)).toEqual(prefs);
});

it('keeps the sales preset independent of module state and preserves hidden shortcuts', () => {
  const prefs = normalizePreferences({
    nav_menu: salesNavMenu(),
    mobile_quick_nav: [{ id: 'debts', alias: 'Vay' }, { id: 'webhooks', alias: 'Báo đơn' }],
  });
  expect(menuPages(prefs)).toEqual(['dashboard', 'transactions', 'orders', 'settings']);
  expect(enabled(prefs, 'debts')).toBe(true);
  expect(enabled(prefs, 'webhooks')).toBe(true);
  expect(visibleShortcuts(prefs)).toEqual([{ id: 'dashboard', alias: '' }]);
  const restored = { ...prefs, nav_menu: defaults.nav_menu };
  expect(visibleShortcuts(restored)).toEqual(prefs.mobile_quick_nav);
  const disabled = { ...restored, enabled_modules: [] };
  expect(menuPages(disabled)).not.toContain('debts');
  expect(visibleShortcuts(disabled)).toEqual([{ id: 'webhooks', alias: 'Báo đơn' }]);
});

it('keeps core navigation available with missing, duplicate and disabled entries', () => {
  expect(normalizePreferences({})).toEqual(defaults);
  const config = normalizePreferences({
    enabled_modules: [],
    dashboard_layout: { order: ['recent', 'recent', 'unknown'], hidden: ['metrics', 'bad'] },
    mobile_quick_nav: [{ id: 'billing' }, { id: 'debtz' }, { id: 'billing' }],
  });
  expect(config.dashboard_layout).toEqual({
    order: ['recent', 'guide', 'metrics', 'accounts', 'cashflow'],
    hidden: ['metrics'],
  });
  expect(visibleShortcuts(config)).toEqual([{ id: 'dashboard', alias: '' }]);
  expect(visibleShortcuts({ ...config, enabled_modules: ['billing'] })).toEqual([{ id: 'billing', alias: '' }]);
});

it('requires explicit opt-in for each new finance module, even if a shortcut is present', () => {
  const shortcuts = [{ id: 'creditcards', alias: 'Thẻ' }, { id: 'precious', alias: 'Tài sản' }];
  for (const enabled_modules of [undefined, null, 'all', [], ['debts', 'voice', 'billing', 'qrdisplay']]) {
    const prefs = normalizePreferences({ enabled_modules, mobile_quick_nav: shortcuts });
    expect(enabled(prefs, 'creditcards')).toBe(false);
    expect(enabled(prefs, 'precious')).toBe(false);
    expect(visibleShortcuts(prefs)).toEqual([{ id: 'dashboard', alias: '' }]);
  }
  for (const shortcut of shortcuts) {
    const prefs = normalizePreferences({ enabled_modules: [shortcut.id], mobile_quick_nav: shortcuts });
    expect(menuPages(prefs)).toContain(shortcut.id);
    expect(visibleShortcuts(prefs)).toEqual([shortcut]);
    expect(visibleShortcuts({ ...prefs, nav_menu: salesNavMenu() })).toEqual([{ id: 'dashboard', alias: '' }]);
  }
});

it('persists preferences after sign-in, rejects conflicting edits and preserves debts when disabled', async () => {
  const origin = 'https://pay.test';
  const env = { DB: createMemoryD1(), ADMIN_PASSWORD: 'demo-password' };
  let cookie = '';
  const request = (path: string, method = 'GET', body?: unknown) =>
    worker.fetch(
      new Request(origin + '/api/' + path, {
        method,
        headers: { origin, cookie, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
    );
  expect((await request('preferences')).status).toBe(401);
  const result = await request('auth/login', 'POST', { password: env.ADMIN_PASSWORD });
  cookie = result.headers.get('set-cookie')!.split(';')[0];
  const d = await createDebt(env.DB, {
    direction: 'lend',
    title: 'Demo',
    counterparty_name: 'An',
    principal_amount: 120000,
    started_at: '2026-12-01',
  });
  const stale = (await (await request('preferences')).json()) as typeof defaults;
  const save = await request('preferences', 'PUT', { ...stale, nav_menu: salesNavMenu(), enabled_modules: [] });
  expect(save.status).toBe(200);
  const prefs = (await save.json()) as typeof defaults;
  expect(menuPages(prefs)).toEqual(['dashboard', 'transactions', 'orders', 'settings']);
  expect((await request('preferences', 'PUT', stale)).status).toBe(409);
  expect(((await (await request('auth/me')).json()) as { preferences: unknown }).preferences).toEqual(prefs);
  expect((await request('debts/' + d.id)).status).toBe(403);
  expect((await request('debts/' + d.id, 'DELETE')).status).toBe(403);
  expect((await request('preferences', 'PUT', { ...prefs, enabled_modules: ['debts'] })).status).toBe(200);
  const hidden = (await (await request('preferences')).json()) as typeof defaults;
  expect(menuPages(hidden)).not.toContain('debts');
  expect((await request('debts/' + d.id)).status).toBe(200);
});

it('requires an explicit preview and admin confirmation to reset or restore', async () => {
  const origin = 'https://pay.test';
  const env = { DB: createMemoryD1(), ADMIN_PASSWORD: 'demo-password' };
  let cookie = '';
  const request = (path: string, body: object) =>
    worker.fetch(
      new Request(origin + '/api/' + path, {
        method: 'POST',
        headers: { origin, cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
  const result = await request('auth/login', { password: env.ADMIN_PASSWORD });
  cookie = result.headers.get('set-cookie')!.split(';')[0];
  await env.DB.prepare("INSERT INTO transaction_tags (name) VALUES ('A')").run();
  const operation = { operation: 'reset', groups: ['tags'] };
  const preview = (await (await request('data/preview', operation)).json()) as {
    next: { transaction_tags: unknown[] };
    digest: string;
    current: unknown;
  };
  expect(preview.next.transaction_tags).toEqual([]);
  const reset = { ...operation, confirm: 'RESET', digest: preview.digest };
  expect((await request('data/apply', reset)).status).toBe(403);
  const password = env.ADMIN_PASSWORD;
  expect((await request('data/apply', { ...reset, password })).status).toBe(200);
  expect((await request('data/apply', { ...reset, password })).status).toBe(400);
  const restore = { operation: 'restore', file: preview.current };
  const plan = (await (await request('data/preview', restore)).json()) as { digest: string };
  expect(
    (await request('data/apply', { ...restore, digest: plan.digest, password, confirm: 'RESTORE' })).status,
  ).toBe(200);
  expect(await env.DB.prepare('SELECT name FROM transaction_tags').first('name')).toBe('A');
});
