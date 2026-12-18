import { describe, expect, it, vi } from 'vitest';
import { buildExtractionInput, normalizeExtraction } from '../src/worker/ai-extraction';
import { buildWorkersChatInput, modelProfile } from '../src/worker/ai-model-registry';
import { classifyWithWorkersAi } from '../src/worker/ai-classifier';
import { parseBankNotification } from '../src/worker/parser';
import type { AppSettings } from '../src/shared/types';
const model = '@cf/cloudflare/clairic-flash';
const text = '- VND 182,000\nSo du: -100,000,000\nMa tham chieu 351791';
const answer = (value: unknown, confidence = 0.99) => ({ value, confidence, valid: true, complete: true });
const raw = { truncated: false, answers: { is_transaction: answer(true), is_debit: answer(null), amount: answer(182000), balance_after: answer(-100000000), reference_code: answer('351791') } };
describe('Clairic extraction adapter', () => {
  it('selects typed extraction instead of chat', () => {
    expect(modelProfile(model).adapter).toBe('extraction');
    expect(buildExtractionInput(model, { sender: 'Fixture', subject: '', text })).toMatchObject({ model: 'clairic-flash', fields: { amount: { type: 'number' }, is_transaction: { type: 'boolean' } } });
    expect(() => buildWorkersChatInput(model, [], { maxTokens: 512, temperature: 0, jsonMode: true })).toThrow();
  });
  it('normalizes signed debit and negative balance', () => {
    expect(normalizeExtraction(raw, text)).toMatchObject({ is_transaction: true, transaction_type: 'debit', amount: 182000, balance_after: -100000000, reference_code: '351791' });
  });
  it('rejects fabricated amount, incomplete results and uncertain negative classification', () => {
    expect(() => normalizeExtraction({ ...raw, truncated: true }, text)).toThrow();
    expect(() => normalizeExtraction({ answers: { ...raw.answers, amount: answer(999) } }, text)).toThrow();
    expect(() => normalizeExtraction({ answers: { is_transaction: answer(false, 0.3) } }, 'Promo')).toThrow();
  });
  it('accepts confident negative and drops ungrounded optional fields', () => {
    expect(normalizeExtraction({ answers: { is_transaction: answer(false) } }, 'Promo')).toEqual({ is_transaction: false });
    expect(normalizeExtraction({ answers: { ...raw.answers, balance_after: answer(999), reference_code: answer('invented') } }, text)).toMatchObject({ balance_after: null, reference_code: null });
  });
  it('normalizes extraction through shared classifier and falls back on malformed responses', async () => {
    const run = vi.fn().mockResolvedValueOnce(raw).mockResolvedValueOnce({ truncated: true }).mockResolvedValueOnce({ response: '{"is_transaction":true,"transaction_type":"debit","amount":182000}' });
    const params = { ai: { run } as unknown as Ai, model, settings: { ai_fallback_models: ['@cf/test/chat'] } as AppSettings, sender: 'Fixture', subject: '', text, fallback: parseBankNotification({ sender: 'Fixture', text: 'Unknown' }) };
    expect(await classifyWithWorkersAi(params)).toMatchObject({ usedAi: true, modelUsed: model, result: { amount: 182000, transaction_type: 'debit' } });
    expect(await classifyWithWorkersAi(params)).toMatchObject({ usedAi: true, modelUsed: '@cf/test/chat', providerUsed: 'workers_ai_fallback' });
  });
});
