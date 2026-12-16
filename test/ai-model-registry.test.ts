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
