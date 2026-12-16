/** Shared bounds for persisted and request-scoped AI settings. */
export const AI_DEFAULTS = { ai_timeout_ms: 15000, ai_max_tokens: 512, ai_json_mode: true, ai_regex_timeout_ms: 30000 } as const;
export type AiTuning = { ai_timeout_ms?: number; ai_max_tokens?: number; ai_json_mode?: boolean; ai_regex_timeout_ms?: number };
const bounds = { ai_timeout_ms: [1000, 60000], ai_max_tokens: [128, 4096], ai_regex_timeout_ms: [1000, 60000] } as const;
export function validateAiTuning(input: Record<string, unknown>): AiTuning {
  const out: AiTuning = {};
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const value = input[key];
    if (value === undefined) continue;
    const [min, max] = bounds[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}: expected integer ${min}..${max}`);
    out[key] = value;
  }
  if (input.ai_json_mode !== undefined) {
    if (typeof input.ai_json_mode !== 'boolean') throw new Error('Invalid ai_json_mode');
    out.ai_json_mode = input.ai_json_mode;
  }
  return out;
}
export function resolveAiTuning(input?: AiTuning): Required<AiTuning> {
  const out = { ...AI_DEFAULTS } as Required<AiTuning>;
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const value = input?.[key];
    const [min, max] = bounds[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) out[key] = value;
  }
  if (typeof input?.ai_json_mode === 'boolean') out.ai_json_mode = input.ai_json_mode;
  return out;
}
export function validateWorkersModel(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length > 120 || !/^@(?:cf|hf)\/[a-zA-Z0-9._/-]+$/.test(value.trim())) throw new Error('Invalid Workers AI model ID');
  return value.trim();
}

/** Explicit opt-in fallback chain; never used by isolated model tests. */
export function validateAiFallbackModels(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 3) throw new Error('Expected up to 3 Workers AI fallback model IDs');
  return [...new Set(value.map(validateWorkersModel))];
}
export function readAiFallbackModels(raw: string | undefined): string[] {
  try { return validateAiFallbackModels(JSON.parse(raw || '[]')); } catch { return []; }
}
