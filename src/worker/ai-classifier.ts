import { buildExtractionInput, normalizeExtraction } from './ai-extraction';
import { buildWorkersChatInput, modelProfile } from './ai-model-registry';
import { resolveAiTuning } from '../shared/ai-config';
import { DEFAULT_AI_MODEL } from '../shared/ai-model';
import { escapeHtml, sendTelegramMessage } from './dispatcher';
import { findBank } from '../shared/banks';
import type { AiGeneratedRuleOutcome, AppSettings, ParsedTransactionResult, ParserAiStatus } from '../shared/types';
import {
  buildAiRuleGeneratorPrompt,
  parseAiGeneratedParserPayload,
  runUniversalParserEngine,
} from '../shared/universal-parser';
import { callOpenAiCompatibleChat, extractOpenAiTextAndJson } from './openai-compat';
import { extractOrderId, isExplicitNonTransactionNotice } from './parser';

export type AiClassifierProviderUsed =
  | 'openai_compatible'
  | 'workers_ai'
  | 'workers_ai_fallback'
  | 'none';

export { DEFAULT_AI_MODEL };

export const RECOMMENDED_WORKERS_AI_MODELS = [
  DEFAULT_AI_MODEL,
  '@cf/qwen/qwen3.8-27b',
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/google/gemma-3-12b-it',
] as const;

export function buildParserAiStatus(env: { AI?: unknown }, settings: AppSettings): ParserAiStatus {
  return {
    ai_bound: Boolean(env.AI),
    ai_runtime_available: isAiRuntimeAvailable(env, settings),
    ai_fallback_enabled: settings.ai_fallback_enabled,
    ai_provider: settings.ai_provider,
    ai_model: settings.ai_model,
    ...resolveAiTuning(settings),
    ai_fallback_models: settings.ai_fallback_models ?? [],
    ai_custom_text_model: settings.ai_custom_text_model,
    ai_workers_fallback: settings.ai_workers_fallback,
  };
}

let lastAiFallbackAlertAt: number | undefined;

async function notifyAiFallbackTelegram(
  settings: AppSettings,
  context: string,
  error: string,
  canFallback: boolean,
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<void> {
  if (!settings.telegram_enabled || settings.ai_fallback_telegram_notify !== true) return;
  const token = settings.telegram_bot_token?.trim();
  const chat = settings.telegram_chat_id?.trim().split(/[\s,;]+/).find(Boolean);
  if (!token || !chat || !/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)) return;
  const now = Date.now();
  if (lastAiFallbackAlertAt !== undefined && now >= lastAiFallbackAlertAt && now - lastAiFallbackAlertAt < 60_000) return;
  lastAiFallbackAlertAt = now;

  // Do not forward the upstream response, which can echo secrets or transaction data.
  const reason = error.includes('(429)') ? 'API AI đã chạm giới hạn (429)'
    : error.includes('cấu trúc JSON') ? 'Phản hồi AI không đúng định dạng'
    : 'API AI riêng không trả về kết quả';
  const status = canFallback
    ? 'Đang thử lại bằng Workers AI.'
    : 'Không thể dùng Workers AI vì đã tắt dự phòng hoặc thiếu binding AI.';
  const key = settings.ai_custom_api_key?.trim();
  const model = key ? settings.ai_custom_text_model.split(key).join('***') : settings.ai_custom_text_model;
  const html = `⚠️ <b>Cảnh báo AI · ${context}</b>\n<code>${escapeHtml(model)}</code> · ${reason}\n${status}`;
  const task = sendTelegramMessage(token, chat, html).catch(() => ({ ok: false })).then(({ ok }) => {
    if (!ok) console.warn('[pay-personal] AI fallback alert delivery failed');
  });
  if (waitUntil) waitUntil(task);
  else await task;
}

const COMPLETED_TX_VERB_AMOUNT_RE =
  /(?:(?:vừa|vua|đã|da)\s+nhận(?:\s+được|\s+duoc)?|nhận\s+tiền\s+thành\s+công|nhan\s+tien\s+thanh\s+cong|thanh\s+toán\s+thành\s+công|thanh\s+toan\s+thanh\s+cong|chuyển\s+tiền\s+thành\s+công|chuyen\s+tien\s+thanh\s+cong|giao\s+dịch\s+thành\s+công|giao\s+dich\s+thanh\s+cong)\s*:?\s*[+-]?\s*[0-9]/i;

interface AiClassifierPayload {
  is_transaction?: unknown;
  transaction_type?: unknown;
  amount?: unknown;
  bank_name?: unknown;
  bank_code?: unknown;
  account_number?: unknown;
  order_id?: unknown;
  reference_code?: unknown;
  balance_after?: unknown;
  sender_name?: unknown;
  description?: unknown;
  reason?: unknown;
}

/** A payer's completed Agribank merchant receipt is not a credit alert. */
function isConfirmedAgribankPayment(parsed: ParsedTransactionResult, text: string): boolean {
  if (!parsed.is_transaction || parsed.amount <= 0 || parsed.transaction_type !== 'debit'
    || !['VBA', 'AGRIBANK'].includes(parsed.bank_code)) {
    return false;
  }
  const folded = text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ₫]/g, 'd')
    .toLowerCase().replace(/\s+/g, ' ');
  return /\bquy khach (?:da|vua) thanh toan thanh cong(?: so tien)? [0-9][0-9.,]{0,19}\s*(?:vnd|d) cho\b/.test(folded);
}

export function shouldInvokeAiFallback(
  regexResult: ParsedTransactionResult,
  subject: string,
  text: string,
): boolean {
  const cleanText = (text || '').trim();
  if (!cleanText) return false;
  if (isExplicitNonTransactionNotice(subject, cleanText)) return false;
  if (isConfirmedAgribankPayment(regexResult, cleanText)) return false;

  // High-confidence regex match requires structural anchors (balance snapshot, +/- sign, or known bank with account/ref/completed verb+amount)
  const hasStructuralAnchor =
    regexResult.balance_after !== null ||
    /[+-]\s*[0-9]/.test(cleanText) ||
    (regexResult.bank_code !== 'OTHER' &&
      (regexResult.account_number !== null ||
        regexResult.reference_code !== null ||
        COMPLETED_TX_VERB_AMOUNT_RE.test(cleanText)));

  if (regexResult.is_transaction && hasStructuralAnchor) {
    return false;
  }

  // Ambiguous positive match (unknown bank, unsigned amount, no balance snapshot) -> verify with AI
  if (regexResult.is_transaction) {
    return true;
  }

  // Regex rejected, but text contains currency/payment cues -> let AI rescue novel app/wallet formats
  const hasMoneyOrPaymentCue =
    /\d[\d.,]*\s*(?:k|nghìn|nghin|ngàn|triệu|trieu|tr|đ|₫|d|vnd|vnđ)(?![A-Za-z0-9_])/i.test(cleanText) ||
    /\b(?:vnd|vnđ)\s*[0-9]|[+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+|nhận|nhan|chuyển|chuyen|thanh toán|thanh toan|nạp|nap|rút|rut|tiền|tien|số dư|so du|biến động|bien dong|thu hộ|thu ho|giao dịch|giao dich|balance|credit|debit|transfer|payment|received/i.test(cleanText) ||
    (/[0-9]/.test(cleanText) &&
      /tài khoản|tai khoan|\btk\s*[0-9]|\b(?:ck|momo|zalopay|vnpay|vietcombank|vcb|techcombank|tcb|mbbank|mb|acb|bidv|vietinbank|tpbank|vpbank|sacombank|vib|hdbank|msb|ocb|seabank|cake|timo|hsbc)\b/i.test(cleanText));
  return hasMoneyOrPaymentCue;
}

export function isAiRuntimeAvailable(
  env: { AI?: unknown },
  settings?: Pick<AppSettings, 'ai_provider' | 'ai_custom_base_url' | 'ai_custom_text_model'>,
): boolean {
  const hasCustom =
    settings?.ai_provider === 'openai_compatible' &&
    Boolean(settings.ai_custom_base_url?.trim()) &&
    Boolean(settings.ai_custom_text_model?.trim());
  return hasCustom || Boolean(env.AI);
}

function parseAiAmount(raw: unknown): number {
  if (typeof raw !== 'number' && typeof raw !== 'string') return 0;

  let amount = Number(raw);
  if (typeof raw === 'string') {
    const shorthand = raw.trim().match(/^([+-]?[0-9]+(?:[.,][0-9]+)?)\s*(k|nghin|nghìn|ngàn|tr|trieu|triệu)$/i);
    if (shorthand) {
      const multiplier = shorthand[2].toLowerCase().startsWith('tr') ? 1_000_000 : 1_000;
      amount = Number(shorthand[1].replace(',', '.')) * multiplier;
    }
  }
  const rounded = Math.round(amount);
  return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : 0;
}

function applyClassifiedPayload(params: {
  data: AiClassifierPayload;
  sender: string;
  text: string;
  customPrefixes?: string[];
  fallback: ParsedTransactionResult;
}): { result: ParsedTransactionResult; usedAi: boolean; aiReason?: string } {
  const { data } = params;
  const aiReason = typeof data.reason === 'string' ? data.reason.slice(0, 180) : undefined;
  if (!data.is_transaction) {
    return {
      usedAi: true,
      aiReason,
      result: {
        ...params.fallback,
        is_transaction: false,
        amount: 0,
        order_id: null,
      },
    };
  }

  const numericAmt = parseAiAmount(data.amount);
  if (numericAmt === 0) {
    return {
      usedAi: true,
      aiReason,
      result: { ...params.fallback, is_transaction: false, amount: 0 },
    };
  }

  // Missing or invalid direction is not evidence of money in. Keep the
  // deterministic result (including a rejected parse) instead of guessing.
  if (data.transaction_type !== 'debit' && data.transaction_type !== 'credit') {
    return { usedAi: false, aiReason: 'AI chưa xác định được chiều giao dịch.', result: params.fallback };
  }
  const signedAmount = params.text.match(/^[ \t]*(?:PS:[ \t]*)?([+-])[ \t]*(?:VND[ \t]*)?[0-9]/im);
  const direction = signedAmount ? (signedAmount[1] === '-' ? 'debit' : 'credit') : data.transaction_type;
  const bankHint =
    (typeof data.bank_code === 'string' && data.bank_code.trim()) ||
    (typeof data.bank_name === 'string' && data.bank_name.trim()) ||
    params.fallback.bank_code;
  const bank = findBank(bankHint);
  const desc =
    (typeof data.description === 'string' && data.description.trim()) ||
    params.fallback.description ||
    params.text.replace(/\s+/g, ' ').trim().slice(0, 240);
  const rawOrderId = typeof data.order_id === 'string' && data.order_id.trim() ? data.order_id.trim() : null;
  const resolvedOrderId =
    extractOrderId(desc || params.text, params.customPrefixes, rawOrderId) || params.fallback.order_id;

  return {
    usedAi: true,
    aiReason,
    result: {
      ...params.fallback,
      is_transaction: true,
      amount: numericAmt,
      transaction_type: direction,
      bank_code:
        bank?.code ||
        (typeof data.bank_code === 'string' && data.bank_code.trim().toUpperCase()) ||
        params.fallback.bank_code,
      bank_name:
        bank?.shortName ||
        (typeof data.bank_name === 'string' && data.bank_name.trim()) ||
        params.fallback.bank_name,
      account_number:
        (typeof data.account_number === 'string' && data.account_number.trim()) ||
        params.fallback.account_number,
      sender_name:
        (typeof data.sender_name === 'string' && data.sender_name.trim()) || params.fallback.sender_name,
      reference_code:
        (typeof data.reference_code === 'string' && data.reference_code.trim().replace(/^(?:m[aã] tham chi[eế]u|s[oố] gd|ref(?:erence)?)[ :]+/i, '')) ||
        params.fallback.reference_code,
      balance_after: params.fallback.balance_after ?? (typeof data.balance_after === 'number' && Number.isSafeInteger(data.balance_after) ? data.balance_after : null),
      order_id: resolvedOrderId,
      description: desc,
    },
  };
}

export function buildAiClassifierPrompts(params: {
  sender: string;
  subject?: string;
  text: string;
}): { system: string; user: string } {
  const system = [
    'You are a strict Vietnamese banking & e-wallet notification classifier (including iOS/iPhone Lock Screen & Shortcuts push notifications, SMS, and Email).',
    'Decide whether a notification represents an ACTUAL COMPLETED balance change (money received or money spent/transferred).',
    'Return ONLY a JSON object with keys:',
    '{"is_transaction":boolean,"transaction_type":"credit"|"debit","amount":number,"bank_code":string|null,"bank_name":string|null,"account_number":string|null,"order_id":string|null,"reference_code":string|null,"balance_after":number|null,"sender_name":string|null,"description":string|null,"reason":string}',
    'Rules:',
    '- Mark is_transaction=false for bill-due reminders (hóa đơn đến kỳ, chưa thanh toán, chạm để thanh toán), payment requests (yêu cầu chuyển tiền), promos/cashback/card ads (tặng quà, hoàn X% tối đa ...đ/tháng, hoàn tiền lên đến, ưu đãi, xài/mở thẻ Visa Debit nhận ưu đãi, khám phá ngay), OTP, or failed/cancelled transactions.',
    '- Only mark is_transaction=true when money actually entered ("credit") or left ("debit") an account/wallet.',
    '- Extract VietQR/Napas reference codes (e.g. FT..., SO GD, Ma tham chieu, Ref) into "reference_code" and merchant order codes (e.g. DH1024, ORD..., PAY...) into "order_id".',
    '- "amount" must be a positive integer in VND (no dots/commas).',
    '- A leading minus sign on the transaction amount means debit, plus means credit. Never confuse the balance with the amount.',
    '- balance_after is the explicit account balance as a signed integer (zero and negative allowed), or null if absent. reference_code must contain the code only, without its label.',
  ].join('\n');

  const user = [
    `Sender: ${params.sender || 'Unknown'}`,
    params.subject ? `Subject: ${params.subject}` : null,
    `Message: ${params.text.slice(0, 1400)}`,
  ]
    .filter(Boolean)
    .join('\n');

  return { system, user };
}

function formatRawAiOutput(raw: unknown, apiKey?: string, maxLen = 2000): string {
  let out: string;
  if (typeof raw === 'string') {
    out = raw;
  } else {
    try {
      out = JSON.stringify(raw, null, 2);
    } catch {
      out = String(raw ?? '');
    }
  }
  const cleanKey = (apiKey || '').trim();
  if (cleanKey.length >= 6) {
    out = out.split(cleanKey).join('***');
  }
  return out.slice(0, maxLen);
}

export async function classifyWithWorkersAi(params: {
  waitUntil?: (task: Promise<unknown>) => void;
  ai?: Ai;
  model?: string;
  settings?: AppSettings;
  allowLocal?: boolean;
  sender: string;
  subject: string;
  text: string;
  customPrefixes?: string[];
  fallback: ParsedTransactionResult;
}): Promise<{
  result: ParsedTransactionResult;
  usedAi: boolean;
  aiReason?: string;
  aiError?: string;
  providerUsed: AiClassifierProviderUsed;
  modelUsed: string;
  endpointUsed?: string;
  promptUsed: { system: string; user: string };
  rawOutput?: string;
  latencyMs: number;
}> {
  const t0 = Date.now();
  const selectedModel = params.model?.trim() || DEFAULT_AI_MODEL;
  const tuning = resolveAiTuning(params.settings);
  const promptUsed = buildAiClassifierPrompts({
    sender: params.sender,
    subject: params.subject,
    text: params.text,
  });

  // Also protect the direct/diagnostic classifier, not just the automatic gate.
  if (isConfirmedAgribankPayment(params.fallback, params.text)) {
    return {
      result: params.fallback,
      usedAi: false,
      aiReason: 'Mẫu Agribank báo đã thanh toán: tiền ra.',
      providerUsed: 'none',
      modelUsed: selectedModel,
      promptUsed,
      latencyMs: Math.max(1, Date.now() - t0),
    };
  }

  let customErrorMsg: string | undefined;
  const customSettings = params.settings;
  const canUseCustomOpenAi =
    customSettings?.ai_provider === 'openai_compatible' &&
    Boolean(customSettings.ai_custom_base_url?.trim()) &&
    Boolean(customSettings.ai_custom_text_model?.trim());

  if (canUseCustomOpenAi && customSettings) {
    const customModel = customSettings.ai_custom_text_model.trim();
    try {
      const chatRes = await callOpenAiCompatibleChat({
        baseUrl: customSettings.ai_custom_base_url,
        apiKey: customSettings.ai_custom_api_key,
        model: customModel,
        messages: [
          { role: 'system', content: promptUsed.system },
          { role: 'user', content: promptUsed.user },
        ],
        maxTokens: tuning.ai_max_tokens,
        temperature: 0,
        jsonMode: tuning.ai_json_mode,
        // Reserve part of the shared deadline for the Workers AI failover.
        timeoutMs: customSettings.ai_workers_fallback !== false && params.ai
          ? Math.floor(tuning.ai_timeout_ms / 2) : tuning.ai_timeout_ms,
        allowLocal: params.allowLocal,
      });

      const data = (chatRes.parsedJson || extractOpenAiTextAndJson(chatRes.rawText).json) as AiClassifierPayload | null;
      const rawOutput = formatRawAiOutput(chatRes.parsedJson || chatRes.rawText, customSettings.ai_custom_api_key);
      if (data && typeof data.is_transaction === 'boolean') {
        const applied = applyClassifiedPayload({
          data,
          sender: params.sender,
          text: params.text,
          customPrefixes: params.customPrefixes,
          fallback: params.fallback,
        });
        if (!applied.usedAi || (data.is_transaction && !applied.result.is_transaction)) {
          throw new Error(applied.aiReason || 'Invalid AI transaction classification');
        }
        return {
          ...applied,
          providerUsed: 'openai_compatible',
          modelUsed: chatRes.modelUsed,
          endpointUsed: chatRes.endpointUsed,
          promptUsed,
          rawOutput,
          latencyMs: Math.max(1, Date.now() - t0),
        };
      }
      customErrorMsg = `Model ${customModel} trả về phản hồi không đúng cấu trúc JSON phân loại`;
    } catch (err) {
      customErrorMsg = err instanceof Error ? err.message : String(err);
      console.warn('[pay-personal] OpenAI-compatible AI classifier failed');
    }

    const canFallback = customSettings.ai_workers_fallback !== false && Boolean(params.ai);
    await notifyAiFallbackTelegram(customSettings, 'Phân loại giao dịch', customErrorMsg, canFallback, params.waitUntil);
    if (!canFallback) {
      return {
        result: params.fallback,
        usedAi: false,
        aiError: customErrorMsg,
        providerUsed: 'none',
        modelUsed: customModel,
        promptUsed,
        latencyMs: Math.max(1, Date.now() - t0),
      };
    }
  }

  if (!params.ai) {
    return {
      result: params.fallback,
      usedAi: false,
      aiError: customErrorMsg || 'Workers AI binding chưa khả dụng ở môi trường hiện tại',
      providerUsed: 'none',
      modelUsed: selectedModel,
      promptUsed,
      latencyMs: Math.max(1, Date.now() - t0),
    };
  }

  const models = [...new Set([selectedModel, ...(params.settings?.ai_fallback_models ?? [])])].slice(0, 4);
  const errors: string[] = customErrorMsg ? [customErrorMsg] : [];
  let lastRaw: string | undefined;
  let lastModel = selectedModel;
  // One shared deadline, with reserved time for remaining candidates.
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const remaining = tuning.ai_timeout_ms - (Date.now() - t0);
    if (remaining <= 0) break;
    lastModel = model;
    lastRaw = undefined;
    const attemptMs = Math.max(1, Math.floor(remaining / (models.length - i)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const runner = params.ai as unknown as { run(model: string, input: Record<string, unknown>): Promise<unknown> };
      const extraction = modelProfile(model).adapter === 'extraction';
      const request = extraction ? buildExtractionInput(model, params) : buildWorkersChatInput(model, [
        { role: 'system', content: promptUsed.system },
        { role: 'user', content: promptUsed.user },
      ], { maxTokens: tuning.ai_max_tokens, temperature: 0, jsonMode: tuning.ai_json_mode });
      const raw = await Promise.race([runner.run(model, request), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Workers AI timeout')), attemptMs);
      })]);
      const extracted = extraction ? null : extractOpenAiTextAndJson(raw);
      lastRaw = formatRawAiOutput(extraction ? raw : extracted?.json || extracted?.text || raw);
      const data = (extraction ? normalizeExtraction(raw, params.text) : extracted?.json) as AiClassifierPayload | null;
      if (!data || typeof data.is_transaction !== 'boolean') throw new Error('Workers AI trả về JSON không đúng cấu trúc phân loại');
      // Invalid positive classifications may fall back, but explicit non-transactions must not.
      const applied = applyClassifiedPayload({ data, sender: params.sender, text: params.text, customPrefixes: params.customPrefixes, fallback: params.fallback });
      if (!applied.usedAi) throw new Error(applied.aiReason || 'Invalid AI classification');
      if (data.is_transaction && !applied.result.is_transaction && models.length > 1) throw new Error('Invalid AI transaction amount');
      return { ...applied, aiError: errors.length ? errors.join(' | ') : undefined,
        providerUsed: customErrorMsg || i > 0 ? 'workers_ai_fallback' : 'workers_ai',
        modelUsed: model, promptUsed, rawOutput: lastRaw, latencyMs: Math.max(1, Date.now() - t0) };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  return { result: params.fallback, usedAi: false, aiError: errors.join(' | ') || 'Workers AI timeout',
    providerUsed: 'none', modelUsed: lastModel, promptUsed, rawOutput: lastRaw, latencyMs: Math.max(1, Date.now() - t0) };
}

export async function generateRegexRuleWithWorkersAi(params: {
  waitUntil?: (task: Promise<unknown>) => void;
  ai?: Ai;
  settings: AppSettings;
  allowLocal?: boolean;
  sampleText: string;
  source?: string;
  sender?: string;
  ownerId?: string;
}): Promise<Omit<AiGeneratedRuleOutcome, 'saved'>> {
  const t0 = Date.now();
  const sampleText = (params.sampleText || '').trim();
  const promptUsed = buildAiRuleGeneratorPrompt({
    sampleText,
    source: params.source,
    sender: params.sender,
  });
  const selectedModel = params.settings.ai_model?.trim() || DEFAULT_AI_MODEL;
  const tuning = resolveAiTuning(params.settings);
  const ownerId = params.ownerId || 'default';

  if (!sampleText) {
    return {
      ok: false,
      rules: [],
      dry_run: null,
      provider_used: 'none',
      model_used: selectedModel,
      latency_ms: 0,
      prompt_used: promptUsed,
      raw_reply: '',
      error: 'Thiếu nội dung thông báo mẫu (sample_text) để AI phân tích',
    };
  }

  const ruleGenSystem =
    'Return ONLY one valid JSON block matching {"rules":[...]} with ReDoS-safe linear regex (no lookarounds, no backreferences, named group (?<amount>...)).';

  let rawReply = '';
  let providerUsed: AiClassifierProviderUsed = 'none';
  let modelUsed = selectedModel;
  let customErrorMsg: string | undefined;

  const canUseCustomOpenAi =
    params.settings.ai_provider === 'openai_compatible' &&
    Boolean(params.settings.ai_custom_base_url?.trim()) &&
    Boolean(params.settings.ai_custom_text_model?.trim());

  if (canUseCustomOpenAi) {
    const customModel = params.settings.ai_custom_text_model.trim();
    modelUsed = customModel;
    try {
      const chatRes = await callOpenAiCompatibleChat({
        baseUrl: params.settings.ai_custom_base_url,
        apiKey: params.settings.ai_custom_api_key,
        model: customModel,
        messages: [
          { role: 'system', content: ruleGenSystem },
          { role: 'user', content: promptUsed },
        ],
        maxTokens: 900,
        temperature: 0.1,
        jsonMode: false,
        timeoutMs: tuning.ai_regex_timeout_ms,
        allowLocal: params.allowLocal,
      });
      rawReply = formatRawAiOutput(
        chatRes.rawText || (chatRes.parsedJson ? JSON.stringify(chatRes.parsedJson, null, 2) : ''),
        params.settings.ai_custom_api_key,
        4000,
      );
      providerUsed = 'openai_compatible';
      modelUsed = chatRes.modelUsed;
    } catch (err) {
      customErrorMsg = err instanceof Error ? err.message : String(err);
      const canFallback = params.settings.ai_workers_fallback !== false && Boolean(params.ai);
      await notifyAiFallbackTelegram(params.settings, 'Sinh Regex', customErrorMsg, canFallback, params.waitUntil);
      if (!canFallback) {
        return {
          ok: false,
          rules: [],
          dry_run: null,
          provider_used: 'none',
          model_used: customModel,
          latency_ms: Math.max(1, Date.now() - t0),
          prompt_used: promptUsed,
          raw_reply: '',
          error: customErrorMsg,
        };
      }
    }
  }

  if (!rawReply) {
    if (!params.ai) {
      return {
        ok: false,
        rules: [],
        dry_run: null,
        provider_used: 'none',
        model_used: selectedModel,
        latency_ms: Math.max(1, Date.now() - t0),
        prompt_used: promptUsed,
        raw_reply: '',
        error: customErrorMsg || 'Workers AI binding chưa khả dụng ở môi trường hiện tại',
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const aiRunner = params.ai as unknown as {
        run(model: string, input: Record<string, unknown>): Promise<unknown>;
      };
      // Extraction models cannot generate arbitrary regex rules. Use the default chat model.
      const regexModel = modelProfile(selectedModel).adapter === 'extraction' ? DEFAULT_AI_MODEL : selectedModel;
      const aiPromise = aiRunner.run(regexModel, buildWorkersChatInput(regexModel, [
        { role: 'system', content: ruleGenSystem },
        { role: 'user', content: promptUsed },
      ], { temperature: 0.1, maxTokens: 900, jsonMode: false }));
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Workers AI timeout')), tuning.ai_regex_timeout_ms);
      });
      const rawOut = await Promise.race([aiPromise, timeoutPromise]);
      const extracted = extractOpenAiTextAndJson(rawOut);
      rawReply = extracted.text || (extracted.json ? JSON.stringify(extracted.json, null, 2) : formatRawAiOutput(rawOut));
      providerUsed = customErrorMsg ? 'workers_ai_fallback' : 'workers_ai';
      modelUsed = regexModel;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        rules: [],
        dry_run: null,
        provider_used: 'none',
        model_used: selectedModel,
        latency_ms: Math.max(1, Date.now() - t0),
        prompt_used: promptUsed,
        raw_reply: '',
        error: customErrorMsg ? `${customErrorMsg} | Workers AI: ${msg}` : msg,
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const parsed = parseAiGeneratedParserPayload(rawReply, ownerId);
  if (!parsed.ok || parsed.rules.length === 0) {
    return {
      ok: false,
      rules: [],
      dry_run: null,
      provider_used: providerUsed,
      model_used: modelUsed,
      latency_ms: Math.max(1, Date.now() - t0),
      prompt_used: promptUsed,
      raw_reply: rawReply.slice(0, 4000),
      error: parsed.error || 'AI không trả về quy tắc Regex hợp lệ',
    };
  }

  const dryRun = runUniversalParserEngine({
    payload: sampleText,
    source: params.source,
    sender: params.sender,
    ownerId,
    config: {
      schema_version: 1,
      builtin_fallback_enabled: false,
      rules: parsed.rules.map((r) => ({ ...r, enabled: true })),
      saved_samples: [],
    },
  });

  return {
    ok: true,
    rules: parsed.rules,
    dry_run: dryRun,
    provider_used: providerUsed,
    model_used: modelUsed,
    latency_ms: Math.max(1, Date.now() - t0),
    prompt_used: promptUsed,
    raw_reply: rawReply.slice(0, 4000),
  };
}
