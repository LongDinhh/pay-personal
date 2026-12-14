import { describe, expect, it } from 'vitest';
import { holdingValue, parseHolding, maxHoldings } from '../src/shared/precious-assets';
import { preciousRequest } from '../src/worker/precious';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { snapshot } from '../src/worker/ledger-backup';

const gold = { asset_type: 'gold', quantity: '1,005', unit: 'chỉ', unit_price: '100' };
const silver = { asset_type: 'silver', quantity: '2', unit: 'kg', unit_price: '123456' };
const fx = { asset_type: 'fx', quantity: '100', unit: 'USD', unit_price: '24000' };
const first = { revision: '', holdings: [gold, silver, fx] };
const toggle = (db: D1Database, on: boolean) => db.prepare(
  "INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_preferences',?)",
).bind(JSON.stringify({ enabled_modules: on ? ['precious'] : [] })).run();
const read = (db: D1Database) => preciousRequest(db, { method: 'GET', body: {} });
const put = (db: D1Database, body: unknown) => preciousRequest(db, { method: 'PUT', body });

describe('Manual precious holdings', () => {
  it('rounds in VND per line without adding unlike units or using floating point', () => {
    expect(first.holdings.map(parseHolding).map(holdingValue)).toEqual([101n, 246912n, 2400000n]);
    expect(holdingValue(parseHolding({ ...fx, quantity: '9999999999.9999', unit_price: '999999999999' })))
      .toBe(9999999999989900000000n);
  });

  it('refuses mixed units, unknown types, invalid precision and nonpositive entries', () => {
    for (const patch of [
      { asset_type: 'stocks' }, { asset_type: '__proto__' }, { asset_type: 'fx' }, { unit: 'USD' },
      { unit_price: '1.00' }, { unit_price: '100,000' }, { unit_price: '-5' }, { unit_price: '0' },
      { quantity: '1,5.8' }, { quantity: 'NaN' }, { quantity: '1e13' }, { quantity: '0' }, { quantity: '1.00001' },
    ]) expect(() => parseHolding({ ...gold, ...patch })).toThrow();
  });

  it('defaults off; preserves data on disable and never includes it in ledger export', async () => {
    const db = createMemoryD1();
    expect((await read(db))[0]).toBe(403);
    expect((await put(db, first))[0]).toBe(403);
    await toggle(db, true);
    expect(await read(db)).toEqual([200, { revision: '', holdings: [] }]);
    const [status, saved] = await put(db, first);
    expect(status).toBe(200);
    expect(saved).toEqual({ revision: expect.any(String), holdings: first.holdings.map(parseHolding) });
    await toggle(db, false);
    expect((await read(db))[0]).toBe(403);
    expect((await put(db, { ...saved, holdings: [] }))[0]).toBe(403);
    await toggle(db, true);
    expect(await read(db)).toEqual([200, saved]);
    const ledger = await snapshot(db);
    expect(ledger.settings.some((s) => s.key === 'manual_precious_holdings')).toBe(false);
    expect(ledger.transactions).toHaveLength(0);
    expect(ledger.payment_links).toHaveLength(0);
  });

  it('fails closed if module preferences are corrupt or the wrong shape', async () => {
    const db = createMemoryD1();
    for (const value of ['bad', '{"enabled_modules":"precious"}', '{"enabled_modules":{"key":"precious"}}']) {
      await db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_preferences',?)").bind(value).run();
      expect((await read(db))[0]).toBe(403);
      expect((await put(db, first))[0]).toBe(403);
    }
  });

  it('writes once across competing first inserts, edits and delete retries', async () => {
    const db = createMemoryD1();
    await toggle(db, true);
    const pair = await Promise.all([put(db, first), put(db, first)]);
    expect(pair.map(([code]) => code).sort()).toEqual([200, 409]);
    const [, saved] = await read(db);
    expect((await put(db, { ...saved, holdings: [fx] }))[0]).toBe(200);
    expect((await put(db, { ...saved, holdings: [] }))[0]).toBe(409);
    const [, updated] = await read(db);
    expect(updated).toMatchObject({ holdings: [fx] });
    const wiped = { ...updated, holdings: [] };
    expect((await put(db, wiped))[0]).toBe(200);
    expect((await put(db, wiped))[0]).toBe(409);
  });

  it('rejects invalid books and preserves corrupt persisted documents for recovery', async () => {
    const db = createMemoryD1();
    await toggle(db, true);
    for (const invalid of [null, {}, { ...first, holdings: [silver, {}] }, { ...first, holdings: Array(maxHoldings + 1).fill(fx) }]) {
      expect((await put(db, invalid))[0]).toBe(400);
    }
    expect((await preciousRequest(db, { method: 'DELETE', body: {} }))[0]).toBe(405);
    await db.prepare("INSERT INTO settings(key,value) VALUES ('manual_precious_holdings','bad')").run();
    expect((await put(db, first))[0]).toBe(409);
    expect((await read(db))[0]).toBe(409);
    expect(await db.prepare("SELECT value FROM settings WHERE key='manual_precious_holdings'").first('value')).toBe('bad');
  });
});
