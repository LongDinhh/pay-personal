import { validateWorkersModel } from '../shared/ai-config';
export type ModelProfile = { id: string; adapter: 'legacy-chat' | 'modern-chat' | 'extraction'; reasoning: 'none' | 'gemma' | 'qwen'; verified: boolean };
const profiles: ModelProfile[] = [
  { id: '@cf/cloudflare/clairic', adapter: 'extraction', reasoning: 'none', verified: false },
  { id: '@cf/cloudflare/clairic-flash', adapter: 'extraction', reasoning: 'none', verified: false },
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
  if (profile.adapter === 'extraction') throw new Error('Extraction models do not support chat requests');
  return {
    messages, temperature: options.temperature,
    ...(profile.adapter === 'modern-chat' ? { max_completion_tokens: options.maxTokens, store: false } : { max_tokens: options.maxTokens }),
    ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(profile.reasoning === 'gemma' ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...(profile.reasoning === 'qwen' ? { reasoning_effort: 'low' } : {}),
  };
}
export type CatalogDiagnostic = {
  code: 'credentials_missing' | 'account_id_invalid' | 'http_error' | 'redirect' | 'timeout' | 'network_error' | 'invalid_json' | 'invalid_response' | 'empty_catalog' | 'page_limit' | 'ok';
  elapsed_ms: number;
  page: number;
  http_status?: number;
  api_error_codes?: number[];
};
const CATALOG_TIMEOUT_MS = 15000;
const CATALOG_PAGE_SIZE = 100;
const CATALOG_MAX_PAGES = 5;

export async function discoverWorkersModels(
  env: { CF_ACCOUNT_ID?: string; CF_AI_CATALOG_TOKEN?: string },
  options: { fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ source: 'cloudflare' | 'local'; models: ModelProfile[]; warning?: string; diagnostic: CatalogDiagnostic }> {
  const started = Date.now();
  let page = 1;
  const diagnostic = (code: CatalogDiagnostic['code'], extra: Partial<CatalogDiagnostic> = {}): CatalogDiagnostic =>
    ({ code, elapsed_ms: Math.max(0, Date.now() - started), page, ...extra });
  const local = (warning: string, code: CatalogDiagnostic['code'], extra?: Partial<CatalogDiagnostic>) =>
    ({ source: 'local' as const, models: profiles, warning, diagnostic: diagnostic(code, extra) });
  const account = env.CF_ACCOUNT_ID?.trim();
  const token = env.CF_AI_CATALOG_TOKEN?.trim();
  if (!account || !token) return local('Cloudflare catalog credentials not configured', 'credentials_missing');
  if (!/^[a-f0-9]{32}$/i.test(account)) return local('Invalid Cloudflare catalog account ID', 'account_id_invalid');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CATALOG_TIMEOUT_MS);
  const fetcher = options.fetcher ?? fetch;
  const ids = new Set<string>();
  try {
    for (page = 1; page <= CATALOG_MAX_PAGES; page++) {
      const url = new URL('https://api.cloudflare.com/client/v4/accounts/' + account + '/ai/models/search');
      url.searchParams.set('task', 'Text Generation');
      url.searchParams.set('include_deprecated', 'false');
      url.searchParams.set('per_page', String(CATALOG_PAGE_SIZE));
      url.searchParams.set('page', String(page));
      // Use manual redirects to identify them without forwarding credentials.
      const res = await fetcher(url.toString(), { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, redirect: 'manual', signal: controller.signal });
      if (res.status >= 300 && res.status < 400) return local('Cloudflare model catalog redirected', 'redirect', { http_status: res.status });
      let data: unknown;
      try { data = await res.json(); }
      catch {
        if (controller.signal.aborted) return local('Cloudflare model catalog timeout', 'timeout', { http_status: res.status });
        return local(res.ok ? 'Invalid Cloudflare model catalog JSON' : 'Cloudflare model catalog unavailable: HTTP ' + res.status, res.ok ? 'invalid_json' : 'http_error', { http_status: res.status });
      }
      const envelope = data && typeof data === 'object' ? data as { success?: boolean; result?: unknown; errors?: unknown; result_info?: { total_pages?: number } } : {};
      const codes = Array.isArray(envelope.errors) ? envelope.errors.flatMap((e: unknown) => {
        const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
        return typeof code === 'number' && Number.isSafeInteger(code) ? [code] : [];
      }).slice(0, 10) : [];
      const detail = { http_status: res.status, api_error_codes: codes };
      if (!res.ok) return local('Cloudflare model catalog unavailable: HTTP ' + res.status, 'http_error', detail);
      if (!envelope.success || !Array.isArray(envelope.result)) return local('Invalid Cloudflare model catalog response', 'invalid_response', detail);
      for (const row of envelope.result) {
        if (!row || typeof row !== 'object') continue;
        try { ids.add(validateWorkersModel((row as { name?: unknown }).name)); } catch { /* skip invalid model IDs */ }
      }
      // total_count may describe the unfiltered catalog. A short filtered page is final.
      if (envelope.result.length < CATALOG_PAGE_SIZE || (typeof envelope.result_info?.total_pages === 'number' && page >= envelope.result_info.total_pages)) {
        if (!ids.size) return local('Cloudflare model catalog returned no valid model IDs', 'empty_catalog', detail);
        return { source: 'cloudflare', models: [...ids].sort().map(modelProfile), diagnostic: diagnostic('ok', detail) };
      }
    }
    page = CATALOG_MAX_PAGES;
    return { source: 'cloudflare', models: [...ids].sort().map(modelProfile), warning: 'Cloudflare model catalog pagination limit reached', diagnostic: diagnostic('page_limit') };
  } catch {
    // Never return raw exception messages, request URLs, response bodies or credentials.
    return controller.signal.aborted
      ? local('Cloudflare model catalog timeout', 'timeout')
      : local('Cloudflare model catalog network request failed', 'network_error');
  } finally { clearTimeout(timer); }
}
