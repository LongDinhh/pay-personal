import { describe, expect, it, vi } from 'vitest';
import { resolveAiTuning, validateAiTuning, validateWorkersModel } from '../src/shared/ai-config';
import { classifyWithWorkersAi } from '../src/worker/ai-classifier';
import { parseBankNotification } from '../src/worker/parser';
import type { AppSettings } from '../src/shared/types';
describe('dynamic AI configuration', () => {
  it('uses bounded defaults for legacy or invalid stored configuration', () => {
    expect(resolveAiTuning()).toEqual({ ai_timeout_ms: 15000, ai_max_tokens: 512, ai_json_mode: true, ai_regex_timeout_ms: 30000 });
    expect(resolveAiTuning({ ai_timeout_ms: 0 }).ai_timeout_ms).toBe(15000);
  });
  it('rejects invalid values and model IDs', () => {
    expect(() => validateAiTuning({ ai_timeout_ms: 60001 })).toThrow();
    expect(() => validateAiTuning({ ai_max_tokens: '512' })).toThrow();
    expect(() => validateAiTuning({ ai_json_mode: 'false' })).toThrow();
    expect(() => validateWorkersModel('https://example.com')).toThrow();
  });
  it('honors request tuning and normalizes signed transaction data', async () => {
    const run = vi.fn(async (_model: string, _input: Record<string, unknown>) => ({ response: JSON.stringify({ is_transaction: true, transaction_type: 'credit', amount: 123000, balance_after: -500, reference_code: 'Ma tham chieu 123456' }) }));
    const fallback = parseBankNotification({ sender: 'Fixture', text: 'Unknown' });
    const out = await classifyWithWorkersAi({ ai: { run } as unknown as Ai, model: '@cf/test/model', settings: { ai_timeout_ms: 10000, ai_max_tokens: 768, ai_json_mode: false } as AppSettings, sender: 'Fixture', subject: '', text: '- VND 123,000', fallback });
    expect(run).toHaveBeenCalledWith('@cf/test/model', expect.objectContaining({ max_tokens: 768 }));
    expect(run.mock.calls[0][1]).not.toHaveProperty('response_format');
    expect(out.result).toMatchObject({ amount: 123000, transaction_type: 'debit', balance_after: -500, reference_code: '123456' });
  });
});
