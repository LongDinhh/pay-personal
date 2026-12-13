import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyWithWorkersAi, generateRegexRuleWithWorkersAi } from '../src/worker/ai-classifier';
import { ensureSchema, getDashboardSummary, invalidateDashboardCache } from '../src/worker/db';
import { retryDueDeliveries } from '../src/worker/dispatcher';
import type { AppSettings, ParsedTransactionResult } from '../src/shared/types';
import { createMemoryD1 } from './helpers/d1-sqlite';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Workers Free', () => {
  it('shares schema initialization per database and retries failed bootstrap', async () => {
    const db = createMemoryD1();
    const prepare = vi.spyOn(db, 'prepare');
    const count = () => prepare.mock.calls.filter(([sql]) => sql === 'PRAGMA table_info(mcp_oauth_tokens)').length;
    const batch = vi.spyOn(db, 'batch').mockRejectedValueOnce(new Error('cold start'));
    await expect(Promise.all([ensureSchema(db), ensureSchema(db)])).rejects.toThrow('cold start');
    expect(batch).toHaveBeenCalledTimes(1);
    await Promise.all([ensureSchema(db), ensureSchema(db), ensureSchema(db)]);
    await ensureSchema(db);
    expect(count()).toBe(2);
  });

  it('reuses dashboard reads for five seconds, expires at local midnight and isolates databases', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T16:59:53.000Z'));
    const db = createMemoryD1();
    const other = createMemoryD1();
    await ensureSchema(db);
    const batch = vi.spyOn(db, 'batch');
    const first = await getDashboardSummary(db);
    await getDashboardSummary(other);
    vi.advanceTimersByTime(4999);
    expect(await getDashboardSummary(db)).toEqual(first);
    expect(batch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await getDashboardSummary(db);
    expect(batch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2000);
    await getDashboardSummary(db);
    expect(batch).toHaveBeenCalledTimes(3);
    invalidateDashboardCache(db);
    await getDashboardSummary(db);
    expect(batch).toHaveBeenCalledTimes(4);
  });

  it('bounds scheduled webhook retries to 15', async () => {
    const db = createMemoryD1();
    await ensureSchema(db);
    const prepare = vi.spyOn(db, 'prepare');
    await retryDueDeliveries(db, false, async () => {});
    expect(prepare).toHaveBeenCalledWith(expect.stringMatching(/next_attempt_at ASC LIMIT 15$/));
  });
});

it('sends opt-in AI warnings in the background with a shared 60s cooldown and no upstream content', async () => {
  vi.useFakeTimers();
  const sent: Array<{ chat_id: string; text: string }> = [];
  const tasks: Promise<unknown>[] = [];
  const waitUntil = (task: Promise<unknown>) => { tasks.push(task); };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      sent.push(JSON.parse(String(init.body)));
      throw new Error('telegram offline');
    }
    return Response.json({ error: { message: 'private-notification sk-demo-secret' } }, { status: 429 });
  }));
  const settings = {
    ai_provider: 'openai_compatible',
    ai_custom_base_url: 'https://ai.example.com/v1',
    ai_custom_api_key: 'sk-demo-secret',
    ai_custom_text_model: 'gemini<model>',
    ai_workers_fallback: true,
    telegram_enabled: true,
    telegram_bot_token: '123456:testsecret_abcdefghijklmnop',
    telegram_chat_id: '-1234567, -9876543',
  } as AppSettings;
  const ai = { run: async () => ({ response: JSON.stringify({ is_transaction: true, transaction_type: 'credit', amount: 12000 }) }) } as unknown as Ai;
  const run = () => classifyWithWorkersAi({
    settings, ai, waitUntil, text: 'private-notification', subject: '', sender: 'VCB',
    fallback: { amount: 0, bank_code: 'VCB' } as ParsedTransactionResult,
  });
  await run();
  expect(sent).toHaveLength(0);
  settings.ai_fallback_telegram_notify = true;
  settings.telegram_enabled = false;
  await run();
  expect(sent).toHaveLength(0);
  settings.telegram_enabled = true;
  const [a, b] = await Promise.all([run(), run()]);
  expect(a.result.amount).toBe(12000);
  expect(b.result.amount).toBe(12000);
  expect(tasks).toHaveLength(1);
  expect(sent[0].chat_id).toBe('-1234567');
  expect(sent[0].text).toContain('gemini&lt;model&gt;');
  expect(sent[0].text).toContain('429');
  expect(sent[0].text).not.toMatch(/private-notification|sk-demo-secret|testsecret/);
  vi.advanceTimersByTime(59999);
  await run();
  expect(sent).toHaveLength(1);
  vi.advanceTimersByTime(1);
  settings.ai_workers_fallback = false;
  await generateRegexRuleWithWorkersAi({ settings, sampleText: 'sample', waitUntil });
  await Promise.all(tasks);
  expect(sent).toHaveLength(2);
  expect(sent[1].text).toContain('Sinh Regex');
  expect(sent[1].text).toContain('Không thể dùng Workers AI');
});
