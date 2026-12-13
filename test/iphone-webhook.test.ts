import { describe, expect, it } from 'vitest';
import { createMemoryD1 } from './helpers/d1-sqlite';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';

const message = 'Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +21,000VND. Nội dung giao dịch: DH1021 chuyển tiền. Số dư cuối: 76,056VND';
const fields = { title: 'Iphone', message };

function shortcutForm() {
  const form = new FormData();
  form.append('title', fields.title);
  form.append('message', message);
  return form;
}

function webhook(body: BodyInit, env: Env) {
  const headers = new Headers({ 'X-Api-Key': env.INGEST_SECRET! });
  if (typeof body === 'string' && body.startsWith('{')) headers.set('Content-Type', 'application/json');
  return worker.fetch(new Request('https://shop.example/api/ingest/webhook', {
    method: 'POST', headers, body,
  }), env);
}

function fixture(): Env {
  return { DB: createMemoryD1(), ADMIN_PASSWORD: 'local-test-admin', SESSION_SECRET: 'local-test-session',
    INGEST_SECRET: 'local-test-webhook' };
}

describe('iPhone Shortcuts legacy webhook', () => {
  it.each([
    ['Form URL-encoded', () => new URLSearchParams(fields)],
    ['Form multipart', shortcutForm],
    ['text/plain', () => message],
    ['JSON', () => JSON.stringify(fields)],
  ] as const)('books one credit for %s', async (_, makeBody) => {
    const env = fixture();
    const response = await webhook(makeBody(), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'processed' });
    const row = await env.DB.prepare('SELECT amount, transaction_type FROM transactions').first();
    expect(row).toMatchObject({ amount: 21000, transaction_type: 'credit' });
  });

  it('rejects ambiguous or missing multipart text without booking', async () => {
    const env = fixture();
    const form = shortcutForm();
    form.append('message', message);
    expect((await webhook(form, env)).status).toBe(400);
    form.delete('message');
    expect((await webhook(form, env)).status).toBe(400);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM transactions').first('n')).toBe(0);
  });
});
