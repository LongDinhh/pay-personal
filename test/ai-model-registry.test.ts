import { describe, expect, it, vi } from 'vitest';
import { buildWorkersChatInput, discoverWorkersModels } from '../src/worker/ai-model-registry';
import { validateAiFallbackModels } from '../src/shared/ai-config';
import { classifyWithWorkersAi } from '../src/worker/ai-classifier';
import { parseBankNotification } from '../src/worker/parser';
import type { AppSettings } from '../src/shared/types';
describe('AI model adapters', () => {
  const options = { maxTokens: 512, temperature: 0, jsonMode: true };
  it('uses legacy and modern request shapes', () => {
    expect(buildWorkersChatInput('@cf/qwen/qwen2.5-coder-32b-instruct', [], options)).toMatchObject({ max_tokens: 512 });
    expect(buildWorkersChatInput('@cf/google/gemma-4-26b-a4b-it', [], options)).toMatchObject({ max_completion_tokens: 512, chat_template_kwargs: { enable_thinking: false } });
    expect(buildWorkersChatInput('@cf/qwen/qwen3.8-27b', [], options)).toMatchObject({ max_completion_tokens: 512, reasoning_effort: 'low' });
  });
  it('has a local catalog without secrets', async () => {
    expect((await discoverWorkersModels({})).source).toBe('local');
  });
  it('does not enable storage for modern chat models', () => {
    expect(buildWorkersChatInput('@cf/google/gemma-4-26b-a4b-it', [], options)).toMatchObject({ store: false });
    expect(buildWorkersChatInput('@cf/qwen/qwen3.8-27b', [], options)).toMatchObject({ store: false });
  });
  it('bounds fallback chain', () => {
    expect(validateAiFallbackModels(['@cf/test/a', '@cf/test/a'])).toEqual(['@cf/test/a']);
    expect(() => validateAiFallbackModels(['invalid'])).toThrow();
  });
  it('falls back on invalid JSON and reports actual model', async () => {
    const run = vi.fn().mockResolvedValueOnce({ response: 'invalid' }).mockResolvedValueOnce({ choices: [{ message: { content: '{"is_transaction":true,"transaction_type":"debit","amount":123000}' } }] });
    const result = await classifyWithWorkersAi({ ai: { run } as unknown as Ai, model: '@cf/test/a', settings: { ai_fallback_models: ['@cf/test/b'] } as AppSettings, sender: 'Fixture', subject: '', text: '- VND 123000', fallback: parseBankNotification({ sender: 'Fixture', text: 'Unknown' }) });
    expect(result).toMatchObject({ usedAi: true, modelUsed: '@cf/test/b', providerUsed: 'workers_ai_fallback' });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

 it('does not fall back for a valid negative classification', async () => {
    const run = vi.fn().mockResolvedValue({ response: '{"is_transaction":false}' });
    const result = await classifyWithWorkersAi({ ai: { run } as unknown as Ai, model: '@cf/test/a', settings: { ai_fallback_models: ['@cf/test/b'] } as AppSettings, sender: 'Fixture', subject: '', text: 'Test notification', fallback: parseBankNotification({ sender: 'Fixture', text: 'Unknown' }) });
    expect(result).toMatchObject({ usedAi: true, modelUsed: '@cf/test/a', result: { is_transaction: false } });
    expect(run).toHaveBeenCalledTimes(1);
  });

describe('Cloudflare catalog discovery diagnostics', () => {
  const env = { CF_ACCOUNT_ID: 'a'.repeat(32), CF_AI_CATALOG_TOKEN: 'fixture-token' };
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  it('trims credentials, preserves query parameters and stops on a short filtered page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ success: true, result: [{ name: '@cf/test/model' }], result_info: { total_count: 348, per_page: 100 } }));
    const result = await discoverWorkersModels({ CF_ACCOUNT_ID: ' ' + env.CF_ACCOUNT_ID + '\n', CF_AI_CATALOG_TOKEN: ' fixture-token\n' }, { fetcher });
    expect(result).toMatchObject({ source: 'cloudflare', models: [{ id: '@cf/test/model' }], diagnostic: { code: 'ok', page: 1 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(new URL(String(url)).searchParams.get('task')).toBe('Text Generation');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer fixture-token', Accept: 'application/json' });
    expect(init?.redirect).toBe('manual');
  });
  it('returns sanitized HTTP error codes without exposing upstream messages', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ success: false, errors: [{ code: 10000, message: 'fixture-token' }] }, 403));
    const result = await discoverWorkersModels(env, { fetcher });
    expect(result).toMatchObject({ source: 'local', diagnostic: { code: 'http_error', http_status: 403, api_error_codes: [10000] } });
    expect(JSON.stringify(result)).not.toContain('fixture-token');
  });
  it('distinguishes network errors and never leaks the exception', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('fixture-token'));
    const result = await discoverWorkersModels(env, { fetcher });
    expect(result.diagnostic.code).toBe('network_error');
    expect(JSON.stringify(result)).not.toContain('fixture-token');
  });
  it('distinguishes timeout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    expect((await discoverWorkersModels(env, { fetcher, timeoutMs: 5 })).diagnostic.code).toBe('timeout');
  });
  it('distinguishes invalid JSON, redirect and empty catalogs', async () => {
    const bad = vi.fn<typeof fetch>().mockResolvedValue(new Response('not json'));
    expect((await discoverWorkersModels(env, { fetcher: bad })).diagnostic.code).toBe('invalid_json');
    const redirect = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302 }));
    expect((await discoverWorkersModels(env, { fetcher: redirect })).diagnostic.code).toBe('redirect');
    const empty = vi.fn<typeof fetch>().mockResolvedValue(response({ success: true, result: [null, { name: 'invalid' }] }));
    expect((await discoverWorkersModels(env, { fetcher: empty })).diagnostic.code).toBe('empty_catalog');
  });
  it('paginates full pages and deduplicates model IDs', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ name: '@cf/test/model-' + i }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ success: true, result: rows })).mockResolvedValueOnce(response({ success: true, result: [rows[0], { name: '@cf/test/last' }] }));
    const result = await discoverWorkersModels(env, { fetcher });
    expect(result.source).toBe('cloudflare');
    expect(result.models).toHaveLength(101);
    expect(result.diagnostic.page).toBe(2);
  });
});
