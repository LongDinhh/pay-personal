import { describe, expect, it } from 'vitest';
import {
  installmentSchedule, latestStatementMonth, MAX_PLANS, parseCreditCard, statementCycle, type CreditCard,
} from '../src/shared/credit-cards';
import { creditCardsRequest } from '../src/worker/credit-cards-db';
import { createMemoryD1 } from './helpers/d1-sqlite';

const plan = { title: 'Laptop', total_amount: 10_000_001, total_months: 3, paid_months: 1, start_date: '2024-01-31' };
const sample: CreditCard = {
  issuer: 'Demo', nickname: 'Chi tiêu', last4: '0021', credit_limit: 20_000_000, statement_day: 25,
  payment_due_day: 10, statement_month: '2024-12', billed_amount: 1_000_000, unbilled_amount: 200_000,
  installments: [plan],
};

describe('manual credit cards', () => {
  it('anchors the cycle to the Vietnam calendar, retaining overdue balances', () => {
    expect(latestStatementMonth(25, new Date('2025-01-24T16:59:59Z'))).toBe('2024-12');
    expect(latestStatementMonth(25, new Date('2025-01-24T17:00:00Z'))).toBe('2025-01');
    expect(statementCycle(sample, new Date('2025-01-10T17:00:00Z'))).toEqual({
      statementDate: '2024-12-25', nextStatementDate: '2025-01-25', dueDate: '2025-01-10', daysUntilDue: -1,
    });
    const short = { ...sample, statement_month: '2025-02', statement_day: 29, payment_due_day: 31 };
    expect(statementCycle(short)).toMatchObject({ statementDate: '2025-02-28', dueDate: '2025-03-31' });
    expect(statementCycle({ ...short, statement_day: 5 })).toMatchObject({ dueDate: '2025-02-28' });
  });

  it('does not lose money to rounding or drift after a short month', () => {
    const rows = installmentSchedule(plan);
    expect(rows.map((r) => r.date)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31']);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(plan.total_amount);
    expect(rows.map((r) => r.paid)).toEqual([true, false, false]);
    expect(rows[0].amount - rows[2].amount).toBe(1);
  });

  it('rejects extra fields, card numbers, invalid dates, and invalid amounts rather than truncating', () => {
    for (const change of [
      { last4: '1234567890123456' }, { last4: 1234 }, { last4: 'a123' }, { cvv: 'demo' },
      { nickname: 'Demo 1234 5678 9012 3456' }, { issuer: 'Demo １２３４５６７８９' }, { credit_limit: 1e13 },
      { payment_due_day: 32 }, { statement_month: '2099-12' }, { billed_amount: -1 }, { unbilled_amount: 1.2 },
      { installments: Array(MAX_PLANS + 1).fill(plan) },
      ...[{ start_date: '2025-02-29' }, { paid_months: 4 }, { total_amount: 2 }, { number: 'demo' }]
        .map((entry) => ({ installments: [{ ...plan, ...entry }] })),
    ]) {
      expect(() => parseCreditCard({ ...sample, ...change }, new Date('2026-12-01'))).toThrow();
    }
  });

  it('requires opt-in, isolates same-tail cards, rejects stale writes and keeps data on disable', async () => {
    const db = createMemoryD1();
    const get = () => creditCardsRequest(db, 'GET', {});
    const post = (body: Record<string, unknown>) => creditCardsRequest(db, 'POST', body);
    const configure = (value: string) => db.prepare(
      "INSERT OR REPLACE INTO settings(key,value) VALUES ('ui_preferences',?)",
    ).bind(value).run();
    const enable = () => configure('{"enabled_modules":["creditcards"]}');
    const id = crypto.randomUUID();
    const add = { id, card: sample, action: 'save', revision: '' };
    expect((await get())[0]).toBe(403);
    await configure('{"enabled_modules":"creditcards"}');
    expect((await post(add))[0]).toBe(403);
    await configure('{broken');
    expect((await post(add))[0]).toBe(403);
    await enable();
    expect((await post({ ...add, cvv: 'demo' }))[0]).toBe(400);
    expect((await post({ ...add, card: { ...sample, pan: 'demo' } }))[0]).toBe(400);
    expect(await get()).toEqual([200, { cards: [] }]);
    const [status, created] = await post(add);
    expect(status).toBe(201);
    if (!('card' in created)) throw Error('missing card');
    expect(created.card.card.last4).toBe('0021');
    expect((await post(add))[0]).toBe(409);
    expect((await post({ ...add, id: crypto.randomUUID() }))[0]).toBe(201);
    const edit = { ...add, revision: created.card.revision, card: { ...sample, billed_amount: 0 } };
    const [updatedStatus, updated] = await post(edit);
    expect(updatedStatus).toBe(200);
    if (!('card' in updated)) throw Error('missing card');
    expect((await post(edit))[0]).toBe(409);
    expect((await post({ action: 'delete', id, revision: edit.revision }))[0]).toBe(409);
    await configure('{"enabled_modules":[]}');
    const remove = { action: 'delete', id, revision: updated.card.revision };
    expect((await post(remove))[0]).toBe(403);
    expect((await get())[0]).toBe(403);
    await enable();
    const [, listed] = await get();
    if (!('cards' in listed)) throw Error('missing cards');
    expect(listed.cards).toHaveLength(2);
    expect(listed.cards).toContainEqual(updated.card);
    expect((await post(remove))[0]).toBe(200);
    expect((await post(edit))[0]).toBe(409);
    for (const table of ['transactions', 'bank_accounts', 'payment_allocations', 'webhook_deliveries']) {
      expect(await db.prepare('SELECT count(*) AS n FROM ' + table).first('n')).toBe(0);
    }
    await db.prepare('UPDATE personal_credit_cards SET payload=?').bind(JSON.stringify({ ...sample, secret: 'demo' })).run();
    expect((await get())[0]).toBe(409);
  });

  it('guards the mutation if the module is turned off after request admission', async () => {
    const db = createMemoryD1();
    await db.prepare("INSERT INTO settings(key,value) VALUES ('ui_preferences',?)")
      .bind('{"enabled_modules":["creditcards"]}').run();
    const prepare = db.prepare;
    db.prepare = (sql) => {
      if (sql.includes('INSERT INTO personal_credit_cards')) {
        void prepare("UPDATE settings SET value='{}' WHERE key='ui_preferences'").run();
      }
      return prepare(sql);
    };
    const [status] = await creditCardsRequest(db, 'POST', {
      id: crypto.randomUUID(), card: sample, action: 'save', revision: '',
    });
    expect(status).toBe(409);
    expect(await db.prepare('SELECT count(*) AS n FROM personal_credit_cards').first('n')).toBe(0);
  });
});
