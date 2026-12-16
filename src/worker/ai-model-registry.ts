import { validateWorkersModel } from '../shared/ai-config';
export type ModelProfile = { id: string; adapter: 'legacy-chat' | 'modern-chat'; reasoning: 'none' | 'gemma' | 'qwen'; verified: boolean };
const profiles: ModelProfile[] = [
  { id: '@cf/qwen/qwen2.5-coder-32b-instruct', adapter: 'legacy-chat', reasoning: 'none', verified: true },
  { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', adapter: 'legacy-chat', reasoning: 'none', verified: true },
  { id: '@cf/meta/llama-3.1-8b-instruct-fast', adapter: 'legacy-chat', reasoning: 'none', verified: false },
  { id: '@cf/google/gemma-4-26b-a4b-it', adapter: 'modern-chat', reasoning: 'gemma', verified: false },
  { id: '@cf/qwen/qwen3.8-27b', adapter: 'modern-chat', reasoning: 'qwen', verified: false },
];
export function modelProfile(id: string): ModelProfile {
  return profiles.find(p => p.id === id) ?? { id, adapter: 'legacy-chat', reasoning: 'none', verified: false };
}
export function buildWorkersChatInput(id: string, messages: Array<{ role: string; content: string }>, options: { maxTokens: number; temperature: number; jsonMode: boolean }): Record<string, unknown> {
  const profile = modelProfile(id);
  return {
    messages, temperature: options.temperature,
    ...(profile.adapter === 'modern-chat' ? { max_completion_tokens: options.maxTokens, store: false } : { max_tokens: options.maxTokens }),
    ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(profile.reasoning === 'gemma' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...(profile.reasoning === 'qwen' ? { reasoning_effort: 'low' } : {}),
  };
}
export async function discoverWorkersModels(env: { CF_ACCOUNT_ID?: string; CF_AI_CATALOG_TOKEN?: string }): Promise<{ source: 'cloudflare' | 'local'; models: ModelProfile[]; warning?: string }> {
  const local = (warning?: string) => ({ source: 'local' as const, models: profiles, warning });
  if (!env.CF_ACCOUNT_ID || !/^[a-f0-9]{32}$/i.test(env.CF_ACCOUNT_ID) || !env.CF_AI_CATALOG_TOKEN) return local('Cloudflare catalog credentials not configured');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const ids = new Set<string>();
    for (let page = 1; page <= 5; page++) {
      const url = new URL('https://api.cloudflare.com/client/v4/accounts/' + env.CF_ACCOUNT_ID + '/ai/models/search');
      url.searchParams.set('task', 'Text Generation');
      url.searchParams.set('include_deprecated', 'false');
      url.searchParams.set('per_page', '100');
      url.searchParams.set('page', String(page));
      const res = await fetch(url, { headers: { Authorization: 'Bearer ' + env.CF_AI_CATALOG_TOKEN }, redirect: 'error', signal: controller.signal });
      if (!res.ok) return local('Cloudflare model catalog unavailable: HTTP ' + res.status);
      const data = await res.json() as { success?: boolean; result?: Array<{ name?: string }> };
      if (!data.success || !Array.isArray(data.result)) return local('Invalid Cloudflare model catalog response');
      for (const row of data.result) { try { ids.add(validateWorkersModel(row.name)); } catch { /* skip non-model entries */ } }
      if (data.result.length < 100) break;
    }
    return { source: 'cloudflare', models: [...ids].sort().map(modelProfile) };
  } catch { return local('Cloudflare model catalog request failed'); }
  finally { clearTimeout(timer); }
}
