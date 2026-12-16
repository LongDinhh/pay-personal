import { readResponseBytesBounded } from './catalog-fetcher';
import { assertAllowedWebhookUrl } from './dispatcher';

const MAX_OPENAI_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_CHAT_TIMEOUT_MS = 6500;
const DEFAULT_MODELS_TIMEOUT_MS = 5000;

export interface ResolvedOpenAiEndpoints {
  origin: string;
  hostname: string;
  basePath: string;
  chatCompletionsUrl: string;
  modelsUrl: string;
}

/**
 * Validates an OpenAI-compatible Base URL against SSRF rules and derives
 * canonical `/chat/completions` and `/models` URLs.
 */
export function resolveOpenAiEndpoints(rawBaseUrl: string, allowLocal = false): ResolvedOpenAiEndpoints {
  const url = assertAllowedWebhookUrl(rawBaseUrl, allowLocal);
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.toLowerCase().endsWith('/chat/completions')) {
    pathname = pathname.slice(0, -'/chat/completions'.length);
  } else if (pathname.toLowerCase().endsWith('/models')) {
    pathname = pathname.slice(0, -'/models'.length);
  }
  if (!pathname) {
    pathname = '/v1';
  }
  return {
    origin: url.origin,
    hostname: url.hostname.toLowerCase(),
    basePath: pathname,
    chatCompletionsUrl: `${url.origin}${pathname}/chat/completions`,
    modelsUrl: `${url.origin}${pathname}/models`,
  };
}

export function isMaskedSecretPlaceholder(val: string | undefined | null): boolean {
  return typeof val === 'string' && val.includes('••••');
}

export function maskSecretPreview(secret: string | undefined | null): string {
  const clean = (secret || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 3)}••••••••${clean.slice(-4)}`;
}

/**
 * Resolves a secret bound to a remote service origin while blocking credential
 * exfiltration across origins when the caller omits or passes a masked placeholder.
 */
export function resolveOriginBoundSecret(params: {
  storedUrl: string;
  storedSecret: string;
  targetUrl: string;
  submittedSecret?: string;
  allowLocal?: boolean;
  secretLabel?: string;
}): { shouldUpdate: boolean; secret: string } {
  const allowLocal = Boolean(params.allowLocal);
  const storedUrl = params.storedUrl.trim();
  const targetUrl = params.targetUrl.trim();
  const label = params.secretLabel || 'API Key';

  let oldOrigin: string | null = null;
  if (storedUrl) {
    try {
      oldOrigin = assertAllowedWebhookUrl(storedUrl, allowLocal).origin;
    } catch {
      oldOrigin = null;
    }
  }
  const newOrigin = targetUrl ? assertAllowedWebhookUrl(targetUrl, allowLocal).origin : null;
  const crossOriginWithStoredSecret = Boolean(
    params.storedSecret.trim() && newOrigin && newOrigin !== oldOrigin,
  );

  if (params.submittedSecret === undefined) {
    if (crossOriginWithStoredSecret) {
      throw new Error(
        `Khi đổi tên miền URL đích, vui lòng nhập lại ${label} tương ứng để bảo mật khoá hiện tại`,
      );
    }
    return { shouldUpdate: false, secret: params.storedSecret };
  }

  const cleanSubmitted = params.submittedSecret.trim();
  if (isMaskedSecretPlaceholder(cleanSubmitted)) {
    if (crossOriginWithStoredSecret) {
      throw new Error(
        `Khi đổi tên miền URL đích, vui lòng nhập lại ${label} tương ứng để bảo mật khoá hiện tại`,
      );
    }
    return { shouldUpdate: false, secret: params.storedSecret };
  }

  if (!cleanSubmitted) {
    return { shouldUpdate: true, secret: '' };
  }

  if (cleanSubmitted.length > 512 || /[\s\u0000-\u001f\u007f]/.test(cleanSubmitted)) {
    throw new Error(`${label} không hợp lệ (không được chứa khoảng trắng hoặc ký tự điều khiển)`);
  }

  return { shouldUpdate: true, secret: cleanSubmitted };
}

/**
 * Resolves the AI API key to use/persist for a target Base URL while blocking
 * cross-origin credential exfiltration when omitting or sending a masked key.
 */
export function resolveSubmittedAiApiKey(params: {
  storedBaseUrl: string;
  storedApiKey: string;
  targetBaseUrl: string;
  submittedApiKey?: string;
  allowLocal?: boolean;
}): { shouldUpdate: boolean; apiKey: string } {
  const res = resolveOriginBoundSecret({
    storedUrl: params.storedBaseUrl,
    storedSecret: params.storedApiKey,
    targetUrl: params.targetBaseUrl,
    submittedSecret: params.submittedApiKey,
    allowLocal: params.allowLocal,
    secretLabel: 'API Key AI',
  });
  return { shouldUpdate: res.shouldUpdate, apiKey: res.secret };
}

function redactKeyFromText(text: string, apiKey?: string): string {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey || cleanKey.length < 6) return text;
  return text.split(cleanKey).join('***');
}

function parseJsonSafely(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function extractOpenAiTextAndJson(raw: unknown): {
  text: string;
  json: Record<string, unknown> | null;
} {
  let rawText = '';

  if (typeof raw === 'string') {
    rawText = raw;
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as {
      response?: unknown;
      choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    };
    const msgContent = obj.choices?.[0]?.message?.content;
    // Only parse final answer content; never interpret reasoning tokens as transactions.
    if (typeof msgContent === 'string') {
      rawText = msgContent;
    } else if (Array.isArray(msgContent)) {
      rawText = msgContent
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
            return (part as { text: string }).text;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
    } else if (typeof obj.choices?.[0]?.text === 'string') {
      rawText = obj.choices[0].text;
    } else if (typeof obj.response === 'string') {
      rawText = obj.response;
    } else if (obj.response && typeof obj.response === 'object' && !Array.isArray(obj.response)) {
      return { text: JSON.stringify(obj.response), json: obj.response as Record<string, unknown> };
    } else if ('is_transaction' in obj || 'amount' in obj || 'items' in obj) {
      return { text: JSON.stringify(obj), json: obj as Record<string, unknown> };
    }
  }

  const trimmed = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/i, '')
    .trim();
  if (!trimmed) {
    return { text: '', json: null };
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();

  const direct = parseJsonSafely(candidate);
  if (direct) {
    return { text: trimmed, json: direct };
  }

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sliced = parseJsonSafely(candidate.slice(start, end + 1));
    if (sliced) {
      return { text: trimmed, json: sliced };
    }
  }

  return { text: trimmed, json: null };
}

function buildUpstreamHttpError(status: number, bodyText: string, apiKey?: string): Error {
  const obj = parseJsonSafely(bodyText);
  const rawErrMsg =
    typeof obj?.error === 'string'
      ? obj.error
      : obj?.error && typeof obj.error === 'object' && typeof (obj.error as { message?: unknown }).message === 'string'
        ? (obj.error as { message: string }).message
        : typeof obj?.message === 'string'
          ? obj.message
          : bodyText;
  const cleanDetail = redactKeyFromText(String(rawErrMsg || '').replace(/\s+/g, ' ').trim(), apiKey).slice(0, 160);

  if (status === 401 || status === 403) {
    return new Error(`API Key không hợp lệ hoặc bị từ chối (${status})${cleanDetail ? `: ${cleanDetail}` : ''}`);
  }
  if (status === 404) {
    return new Error(`Không tìm thấy đường dẫn hoặc model AI (404)${cleanDetail ? `: ${cleanDetail}` : ''}`);
  }
  if (status === 429) {
    return new Error(`API AI đã chạm giới hạn tần suất / hết hạn mức (429)${cleanDetail ? `: ${cleanDetail}` : ''}`);
  }
  return new Error(`API AI trả về lỗi HTTP ${status}${cleanDetail ? `: ${cleanDetail}` : ''}`);
}

async function fetchBoundedJsonOrThrow(params: {
  url: string;
  init: RequestInit;
  timeoutMs: number;
  apiKey?: string;
}): Promise<{ ok: true; status: number; json: Record<string, unknown> } | { ok: false; status: number; bodyText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const res = await fetch(params.url, {
      ...params.init,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`API AI trả về chuyển hướng HTTP ${res.status} (từ chối redirect để bảo mật)`);
    }
    const bytes = await readResponseBytesBounded(
      res,
      MAX_OPENAI_RESPONSE_BYTES,
      'Phản hồi từ API AI vượt quá 256 KB',
    );
    const bodyText = new TextDecoder().decode(bytes);
    if (!res.ok) {
      return { ok: false, status: res.status, bodyText };
    }
    const parsed = parseJsonSafely(bodyText);
    if (!parsed) {
      throw new Error('Máy chủ API AI trả về dữ liệu không phải JSON hợp lệ');
    }
    return { ok: true, status: res.status, json: parsed };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Hết thời gian chờ API AI (${Math.max(1, Math.round(params.timeoutMs / 1000))} giây)`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(redactKeyFromText(msg, params.apiKey));
  } finally {
    clearTimeout(timer);
  }
}

function buildAuthHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const cleanKey = (apiKey || '').trim();
  if (cleanKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }
  return headers;
}

export async function callOpenAiCompatibleChat(params: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  allowLocal?: boolean;
}): Promise<{
  rawText: string;
  parsedJson: Record<string, unknown> | null;
  modelUsed: string;
  endpointUsed: string;
}> {
  const model = params.model.trim();
  if (!model) {
    throw new Error('Thiếu tên model AI');
  }
  const endpoints = resolveOpenAiEndpoints(params.baseUrl, Boolean(params.allowLocal));
  const timeoutMs = params.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS;
  const headers = buildAuthHeaders(params.apiKey);

  const runOnce = (useJsonMode: boolean) =>
    fetchBoundedJsonOrThrow({
      url: endpoints.chatCompletionsUrl,
      timeoutMs,
      apiKey: params.apiKey,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: params.messages,
          temperature: params.temperature ?? 0,
          max_tokens: params.maxTokens ?? 350,
          ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
      },
    });

  let outcome = await runOnce(Boolean(params.jsonMode));
  // Compatibility fallback: some OpenAI-compatible proxies reject response_format: json_object with HTTP 400
  if (!outcome.ok && outcome.status === 400 && params.jsonMode) {
    outcome = await runOnce(false);
  }
  if (!outcome.ok) {
    throw buildUpstreamHttpError(outcome.status, outcome.bodyText, params.apiKey);
  }

  const { text, json } = extractOpenAiTextAndJson(outcome.json);
  const respModel = typeof outcome.json.model === 'string' && outcome.json.model.trim() ? outcome.json.model.trim() : model;
  return {
    rawText: text,
    parsedJson: json,
    modelUsed: respModel,
    endpointUsed: endpoints.chatCompletionsUrl,
  };
}

export async function fetchOpenAiCompatibleModels(params: {
  baseUrl: string;
  apiKey?: string;
  allowLocal?: boolean;
  timeoutMs?: number;
}): Promise<{ models: string[]; modelsUrl: string }> {
  const endpoints = resolveOpenAiEndpoints(params.baseUrl, Boolean(params.allowLocal));
  const headers: Record<string, string> = { Accept: 'application/json' };
  const cleanKey = (params.apiKey || '').trim();
  if (cleanKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  const outcome = await fetchBoundedJsonOrThrow({
    url: endpoints.modelsUrl,
    timeoutMs: params.timeoutMs ?? DEFAULT_MODELS_TIMEOUT_MS,
    apiKey: params.apiKey,
    init: {
      method: 'GET',
      headers,
    },
  });

  if (!outcome.ok) {
    throw buildUpstreamHttpError(outcome.status, outcome.bodyText, params.apiKey);
  }

  const rawList = Array.isArray(outcome.json.data)
    ? outcome.json.data
    : Array.isArray(outcome.json.models)
      ? outcome.json.models
      : [];

  const isGeminiEndpoint = endpoints.hostname === 'generativelanguage.googleapis.com';
  const models: string[] = [];
  const seen = new Set<string>();

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    let id =
      typeof item.id === 'string'
        ? item.id.trim()
        : typeof item.name === 'string'
          ? item.name.trim()
          : '';
    if (!id) continue;
    if (isGeminiEndpoint && id.startsWith('models/')) {
      id = id.slice('models/'.length);
    }
    if (!seen.has(id)) {
      seen.add(id);
      models.push(id);
      if (models.length >= 120) break;
    }
  }

  return {
    models,
    modelsUrl: endpoints.modelsUrl,
  };
}
