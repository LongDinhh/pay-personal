import { findBank } from './banks';
import type {
  BuilderFieldExtractor,
  ParsedTransactionResult,
  UniversalDirection,
  UniversalFieldName,
  UniversalParsedTransaction,
  UniversalParserConfig,
  UniversalParserEngineResult,
  UniversalParserRule,
  UniversalParserRuleVersion,
  UniversalParserSample,
  UniversalRuleTrace,
  UniversalValidationResult,
} from './types';

export const UNIVERSAL_PARSER_SCHEMA_VERSION = 1;
export const MAX_PARSER_PATTERN_CHARS = 1024;
export const MAX_PARSER_INPUT_CHARS = 4096;
export const MAX_STORED_RAW_MESSAGE_CHARS = 8192;
export const MAX_PARSER_WALL_MS = 25;
export const MAX_PREVIOUS_RULE_VERSIONS = 5;

export interface AdaptedSourceEnvelope {
  source: string;
  sender: string;
  subject: string;
  rawMessage: string;
  normalizedText: string;
  strippedIosNoise: boolean;
  html: string;
  externalEventId: string;
  occurredAtHint: string | null;
}

export interface SafeRegexCheckResult {
  safe: boolean;
  normalizedPattern: string;
  error?: string;
}

const VALID_FIELD_NAMES = new Set<UniversalFieldName>([
  'amount',
  'currency',
  'direction',
  'transactionId',
  'account',
  'description',
  'balance',
  'occurredAt',
  'senderName',
  'orderId',
]);

export function sanitizeOwnerId(raw: string | null | undefined): string {
  const clean = (raw || '').trim().toLowerCase().replace(/[^a-z0-9._@-]/g, '');
  return clean.slice(0, 64) || 'default';
}

const GENERIC_IOS_DEVICE_TITLE_RE = /^(?:i\s*phone|ios(?:\s+shortcut)?|ph[ií]m\s+t[aắ]t|shortcuts?)$/i;
const IOS_ZERO_WIDTH_BIDI_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export function stripIosNotificationArtifacts(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(IOS_ZERO_WIDTH_BIDI_RE, '')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/(?<=\d|\s)[\u2013\u2014](?=\s*\d)/g, '-');
}

export function sanitizeSourceName(raw: string | null | undefined): string {
  const clean = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9._-]/g, '');
  if (!clean) return 'webhook';
  if (
    clean === 'iphone' ||
    clean === 'ios' ||
    clean === 'ios_shortcut' ||
    clean === 'iphone_shortcut' ||
    clean === 'shortcuts'
  ) {
    return 'ios_shortcut';
  }
  if (clean === 'android' || clean === 'macrodroid') {
    return 'android_notification';
  }
  if (clean === 'mail' || clean === 'gmail') return 'email';
  if (clean === 'tg') return 'telegram';
  return clean.slice(0, 40);
}

export function sanitizeRuleSourcePattern(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim().toLowerCase();
  if (trimmed === '*' || trimmed === 'all') return '*';
  return sanitizeSourceName(raw);
}

export function normalizeRegexNamedGroups(pattern: string): string {
  return pattern.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?<$1>');
}

/**
 * Validates user-supplied regex patterns to prevent ReDoS and syntax incompatibility
 * across JavaScript `RegExp` and Rust `regex-lite` linear-time PikeVM.
 */
export function validateSafeRegex(rawPattern: string): SafeRegexCheckResult {
  const pattern = (rawPattern || '').trim();
  if (!pattern) {
    return { safe: false, normalizedPattern: '', error: 'Regex Pattern không được để trống' };
  }
  if (pattern.length > MAX_PARSER_PATTERN_CHARS) {
    return {
      safe: false,
      normalizedPattern: '',
      error: `Regex Pattern vượt quá giới hạn ${MAX_PARSER_PATTERN_CHARS} ký tự`,
    };
  }
  if (pattern.includes('\0')) {
    return { safe: false, normalizedPattern: '', error: 'Regex chứa ký tự NULL không hợp lệ' };
  }
  if (/\\[1-9]|\\k</.test(pattern)) {
    return {
      safe: false,
      normalizedPattern: '',
      error: 'Không hỗ trợ backreference (\\1.. \\k<...>) để phòng chống ReDoS',
    };
  }
  if (/\(\?(?:=|!|<=|<!)/.test(pattern)) {
    return {
      safe: false,
      normalizedPattern: '',
      error: 'Không hỗ trợ lookaround (?= / (?! / (?<= / (?<!) để bảo đảm tương thích Rust & chống ReDoS',
    };
  }

  // Detect nested quantifiers (star height > 1), quantified alternation (a|aa)+,
  // chained/adjacent variable quantifiers, and multiple broad wildcards (.* / .+ / [\s\S]+ / [^x]+).
  const frames: Array<{ hasQuant: boolean; hasAlt: boolean }> = [{ hasQuant: false, hasAlt: false }];
  let inClass = false;
  let classStart = -1;
  let justOpenedGroup = false;
  let i = 0;
  let wildcardRuns = 0;
  let variableQuantCount = 0;
  let lastAtomBroad = false;
  let lastAtomWhitespace = false;
  let prevAtomVarQuant = false;
  let consecutiveVarQuantAtoms = 0;

  const beginAtom = (isBroad: boolean, isWhitespace = false) => {
    if (!prevAtomVarQuant) consecutiveVarQuantAtoms = 0;
    prevAtomVarQuant = false;
    lastAtomBroad = isBroad;
    lastAtomWhitespace = isWhitespace;
  };

  const recordVariableQuantifier = (isPlus: boolean, isWideRange: boolean): string | null => {
    variableQuantCount += 1;
    if (variableQuantCount > 32) {
      return 'Regex chứa quá nhiều quantifier biến thiên (tối đa 32)';
    }
    if (lastAtomBroad && isWideRange) {
      wildcardRuns += 1;
      if (wildcardRuns > 4) {
        return 'Quá nhiều wildcard rộng (.*, .+, [^...]+, [\\s\\S]+) trong cùng một Regex (nguy cơ ReDoS)';
      }
    }
    if (lastAtomWhitespace && isPlus) {
      // Strictly non-empty whitespace (\s+) acts as a token boundary rather than an ambiguous stretch.
      consecutiveVarQuantAtoms = 0;
      prevAtomVarQuant = false;
    } else {
      consecutiveVarQuantAtoms += 1;
      prevAtomVarQuant = true;
      if (consecutiveVarQuantAtoms >= 3) {
        return 'Phát hiện chuỗi 3+ quantifier biến thiên liên tiếp không có ký tự phân cách (nguy cơ ReDoS đa thức)';
      }
    }
    lastAtomBroad = false;
    lastAtomWhitespace = false;
    return null;
  };

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '\\') {
      justOpenedGroup = false;
      if (i + 1 >= pattern.length) {
        return {
          safe: false,
          normalizedPattern: '',
          error: 'Ký tự escape \\ ở cuối Regex không hợp lệ',
        };
      }
      if (!inClass) {
        beginAtom(false, pattern[i + 1] === 's');
      }
      i += 2;
      continue;
    }
    if (inClass) {
      if (ch === ']') {
        const innerClass = pattern.slice(classStart + 1, i);
        const isBroadClass =
          innerClass.startsWith('^') ||
          /\\s.*\\S|\\S.*\\s|\\d.*\\D|\\D.*\\d|\\w.*\\W|\\W.*\\w/.test(innerClass);
        inClass = false;
        lastAtomBroad = isBroadClass;
        lastAtomWhitespace = false;
      }
      i += 1;
      continue;
    }
    const wasOpenGroup = justOpenedGroup;
    justOpenedGroup = false;
    if (ch === '[') {
      beginAtom(false);
      inClass = true;
      classStart = i;
      i += 1;
      continue;
    }
    if (ch === '(') {
      beginAtom(false);
      frames.push({ hasQuant: false, hasAlt: false });
      justOpenedGroup = true;
      i += 1;
      continue;
    }
    if (ch === '|') {
      beginAtom(false);
      frames[frames.length - 1].hasAlt = true;
      i += 1;
      continue;
    }
    if (ch === '?') {
      if (!wasOpenGroup) {
        const next = pattern[i + 1];
        if (next === '*' || next === '+' || next === '{') {
          return { safe: false, normalizedPattern: '', error: 'Phát hiện quantifier lặp liên tiếp không hợp lệ' };
        }
        frames[frames.length - 1].hasQuant = true;
      }
      lastAtomBroad = false;
      lastAtomWhitespace = false;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (frames.length <= 1) {
        return { safe: false, normalizedPattern: '', error: 'Dấu ngoặc đóng ) không khớp trong Regex' };
      }
      beginAtom(false);
      const popped = frames.pop() ?? { hasQuant: false, hasAlt: false };
      const top = frames[frames.length - 1];
      if (popped.hasQuant) top.hasQuant = true;
      if (popped.hasAlt) top.hasAlt = true;
      const next = pattern[i + 1];
      if (next === '*' || next === '+' || next === '{') {
        if (popped.hasQuant || popped.hasAlt) {
          return {
            safe: false,
            normalizedPattern: '',
            error: 'Phát hiện nhóm lặp chứa quantifier hoặc nhánh | dễ gây ReDoS, ví dụ (a?)+ hoặc (a|aa)+',
          };
        }
        top.hasQuant = true;
      } else if (next === '?') {
        top.hasQuant = true;
      }
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '+') {
      const next = pattern[i + 1];
      if (next === '*' || next === '+' || next === '{') {
        return { safe: false, normalizedPattern: '', error: 'Phát hiện quantifier lặp liên tiếp không hợp lệ' };
      }
      const quantErr = recordVariableQuantifier(ch === '+', true);
      if (quantErr) return { safe: false, normalizedPattern: '', error: quantErr };
      frames[frames.length - 1].hasQuant = true;
      i += 1;
      continue;
    }
    if (ch === '{') {
      const braceClose = pattern.indexOf('}', i + 1);
      if (braceClose > i + 1) {
        const innerBrace = pattern.slice(i + 1, braceClose);
        if (/^[0-9]+(?:,[0-9]*)?$/.test(innerBrace)) {
          const commaIdx = innerBrace.indexOf(',');
          const minRep = Number(commaIdx >= 0 ? innerBrace.slice(0, commaIdx) : innerBrace);
          const maxRaw = commaIdx >= 0 ? innerBrace.slice(commaIdx + 1) : '';
          const maxRep = maxRaw ? Number(maxRaw) : undefined;
          if (
            !Number.isFinite(minRep) ||
            minRep > 512 ||
            (maxRep !== undefined && (!Number.isFinite(maxRep) || maxRep < minRep || maxRep > 512))
          ) {
            return {
              safe: false,
              normalizedPattern: '',
              error: 'Giới hạn lặp {m,n} không hợp lệ hoặc vượt quá 512',
            };
          }
          const afterBrace = pattern[braceClose + 1];
          if (afterBrace === '*' || afterBrace === '+' || afterBrace === '{') {
            return { safe: false, normalizedPattern: '', error: 'Phát hiện quantifier lồng sau {m,n}' };
          }
          if (commaIdx >= 0 && (maxRep === undefined || minRep !== maxRep)) {
            const isWideRange = maxRep === undefined || maxRep - minRep > 40;
            const quantErr = recordVariableQuantifier(minRep >= 1, isWideRange);
            if (quantErr) return { safe: false, normalizedPattern: '', error: quantErr };
            frames[frames.length - 1].hasQuant = true;
          } else {
            lastAtomBroad = false;
            lastAtomWhitespace = false;
          }
          i = braceClose + 1;
          continue;
        }
      }
    }
    beginAtom(ch === '.');
    i += 1;
  }

  if (inClass || frames.length !== 1) {
    return { safe: false, normalizedPattern: '', error: 'Dấu ngoặc () hoặc [] chưa được đóng đúng cách' };
  }

  const normalized = normalizeRegexNamedGroups(pattern);
  try {
    new RegExp(normalized, 'mu');
  } catch (err) {
    try {
      new RegExp(normalized, 'm');
    } catch {
      return {
        safe: false,
        normalizedPattern: '',
        error: `Cú pháp Regex không hợp lệ: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { safe: true, normalizedPattern: normalized };
}

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TEMPLATE_TOKENS: Record<string, string> = {
  amount:
    '(?<amount>[+-]?\\s*[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[+-]?\\s*[0-9]{1,15}(?:[.,][0-9]{1,2})?)',
  balance:
    '(?<balance>[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{1,15}(?:[.,][0-9]{1,2})?)',
  account: '(?<account>[0-9xX*]{4,24})',
  transactionId: '(?<transactionId>[A-Za-z0-9_.-]{4,48})',
  orderId: '(?<orderId>[A-Za-z0-9_-]{3,40})',
  currency: '(?<currency>[A-Za-z₫đĐ]{1,6})',
  direction: '(?<direction>[^\\r\\n]{1,32}?)',
  occurredAt: '(?<occurredAt>[0-9T:./\\s-]{8,32})',
  senderName: '(?<senderName>[^\\r\\n]{1,80}?)',
  description_end: '(?<description>[^\\r\\n]+)',
  description_mid: '(?<description>[^\\r\\n]{1,240}?)',
  wildcard: '[^\\r\\n]{0,120}?',
};

/**
 * Compiles human-readable template patterns like:
 *   `ACB: TK {account}(VND) {amount} luc {occurredAt}. So du {balance}. GD: {description}`
 * into a safe linear-time named-capture regex.
 */
export function compileTemplateToRegex(template: string): { ok: boolean; pattern: string; error?: string } {
  const src = (template || '').trim();
  if (!src) return { ok: false, pattern: '', error: 'Template không được để trống' };
  if (src.length > 768) return { ok: false, pattern: '', error: 'Template tối đa 768 ký tự' };

  const tokenRe = /\{([A-Za-z0-9_*]+)\}/g;
  let out = '';
  let lastIdx = 0;
  let hasField = false;

  const matches = Array.from(src.matchAll(tokenRe));
  for (let idx = 0; idx < matches.length; idx += 1) {
    const m = matches[idx];
    const mIndex = m.index ?? 0;
    const literalPart = src.slice(lastIdx, mIndex);
    if (literalPart) {
      out += escapeRegexLiteral(literalPart).replace(/\\?\s+/g, '\\s+');
    }
    const key = m[1];
    const trailing = src.slice(mIndex + m[0].length);
    const isAtLineEnd = trailing.trim().length === 0 || trailing.startsWith('\n') || trailing.startsWith('\r');

    if (key === '*') {
      out += TEMPLATE_TOKENS.wildcard;
    } else if (key === 'description') {
      hasField = true;
      out += isAtLineEnd ? TEMPLATE_TOKENS.description_end : TEMPLATE_TOKENS.description_mid;
    } else if (TEMPLATE_TOKENS[key]) {
      hasField = true;
      out += TEMPLATE_TOKENS[key];
    } else if (VALID_FIELD_NAMES.has(key as UniversalFieldName)) {
      hasField = true;
      out += `(?<${key}>[^\\r\\n]{1,160}?)`;
    } else {
      return { ok: false, pattern: '', error: `Biến template {${key}} không hợp lệ` };
    }
    lastIdx = mIndex + m[0].length;
  }

  const tail = src.slice(lastIdx);
  if (tail) {
    out += escapeRegexLiteral(tail).replace(/\\?\s+/g, '\\s+');
  }
  if (!hasField) {
    return {
      ok: false,
      pattern: '',
      error: 'Template cần ít nhất 1 biến trích xuất như {amount}, {account}, {description}...',
    };
  }
  const checked = validateSafeRegex(out);
  return checked.safe
    ? { ok: true, pattern: checked.normalizedPattern }
    : { ok: false, pattern: '', error: checked.error };
}

function builderKindPattern(kind: BuilderFieldExtractor['kind']): string {
  switch (kind) {
    case 'amount':
      return '([+-]?\\s*[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[+-]?\\s*[0-9]{1,15}(?:[.,][0-9]{1,2})?)';
    case 'digits':
      return '([0-9xX*]{4,24})';
    case 'token':
      return '([A-Za-z0-9_.-]{3,48})';
    case 'datetime':
      return '([0-9T:./\\s-]{8,32})';
    case 'line':
    default:
      return '([^\\r\\n]+?)';
  }
}

export function buildFieldRegexFromExtractor(ext: BuilderFieldExtractor): string {
  const pre = ext.prefix ? escapeRegexLiteral(ext.prefix).replace(/\\?\s+/g, '\\s*') + '\\s*' : '';
  const body = `(?<${ext.field}>${builderKindPattern(ext.kind).slice(1)}`;
  const suf = ext.suffix ? '\\s*' + escapeRegexLiteral(ext.suffix).replace(/\\?\s+/g, '\\s*') : '(?=\\r|\\n|$)';
  return `${pre}${body}${suf === '(?=\\r|\\n|$)' ? '$' : suf}`;
}

export function compileBuilderPreviewRegex(extractors: BuilderFieldExtractor[]): string {
  if (!extractors.length) return '';
  return extractors
    .map((ext) => {
      const pre = ext.prefix ? escapeRegexLiteral(ext.prefix).replace(/\\?\s+/g, '\\s*') + '\\s*' : '';
      const val = `(?<${ext.field}>${builderKindPattern(ext.kind).slice(1)}`;
      const suf = ext.suffix
        ? '\\s*' + escapeRegexLiteral(ext.suffix).replace(/\\?\s+/g, '\\s*')
        : ext.kind === 'line'
          ? '$'
          : '';
      return `${pre}${val}${suf}`;
    })
    .join('[\\s\\S]{0,120}?');
}

function decodeBasicHtml(raw: string): string {
  return raw
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(?:tr|div|p|li|h[1-6])>/gi, '\n')
    .replace(/<\/td>/gi, '\t')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

const MACRO_PLACEHOLDER_RE = /^\s*(?:\[(?:not_[a-z0-9_]+|sms_[a-z0-9_]+)\]|\{(?:not_[a-z0-9_]+|sms_[a-z0-9_]+)\})\s*$/i;

function cleanMacroToken(v: unknown): string {
  if (typeof v !== 'string') return '';
  const t = v.trim();
  if (!t || MACRO_PLACEHOLDER_RE.test(t)) return '';
  return t;
}

/** Stage 1 + Stage 2: Adapts heterogeneous input sources into a normalized envelope. */
export function adaptInputSource(
  rawPayload: unknown,
  explicitSource?: string | null,
  explicitSender?: string | null,
): AdaptedSourceEnvelope {
  let detectedSource = explicitSource ? sanitizeSourceName(explicitSource) : '';
  let sender = (explicitSender || '').trim();
  let subject = '';
  let html = '';
  let rawMessage = '';
  let externalEventId = '';
  let occurredAtHint: string | null = null;

  if (typeof rawPayload === 'string') {
    rawMessage = rawPayload;
  } else if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
    const obj = rawPayload as Record<string, unknown>;
    const rawSourceProp =
      typeof obj.source === 'string'
        ? obj.source
        : typeof obj.channel === 'string'
          ? obj.channel
          : '';
    if (!detectedSource && rawSourceProp) {
      detectedSource = sanitizeSourceName(rawSourceProp);
    }

    // Telegram Bot Update / message adapter
    const tgMsg =
      (obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null) ||
      (obj.channel_post && typeof obj.channel_post === 'object'
        ? (obj.channel_post as Record<string, unknown>)
        : null);
    if (tgMsg || obj.update_id !== undefined || detectedSource === 'telegram') {
      detectedSource = detectedSource || 'telegram';
      const msgObj = tgMsg || obj;
      const fromObj = (msgObj.from && typeof msgObj.from === 'object' ? msgObj.from : null) as
        | Record<string, unknown>
        | null;
      const chatObj = (msgObj.chat && typeof msgObj.chat === 'object' ? msgObj.chat : null) as
        | Record<string, unknown>
        | null;
      if (!sender) {
        sender = String(
          fromObj?.username ||
            fromObj?.first_name ||
            chatObj?.title ||
            chatObj?.username ||
            obj.sender ||
            'Telegram',
        ).trim();
      }
      rawMessage = String(msgObj.text || msgObj.caption || obj.rawMessage || obj.message || '');
      if (msgObj.message_id !== undefined) {
        externalEventId = `tg:${chatObj?.id ?? 'chat'}:${msgObj.message_id}`;
      }
      if (typeof msgObj.date === 'number' && Number.isFinite(msgObj.date)) {
        occurredAtHint = new Date(msgObj.date * 1000).toISOString();
      }
    } else if (
      obj.sms_body !== undefined ||
      obj.sms_from !== undefined ||
      detectedSource === 'sms'
    ) {
      detectedSource = detectedSource || 'sms';
      sender = sender || cleanMacroToken(obj.sms_from) || cleanMacroToken(obj.sender) || cleanMacroToken(obj.address) || 'SMS';
      rawMessage = String(obj.sms_body || obj.rawMessage || obj.message || obj.text || obj.body || '');
    } else if (
      obj.packageName !== undefined ||
      obj.package_name !== undefined ||
      obj.appName !== undefined ||
      obj.app_name !== undefined ||
      obj.not_title !== undefined ||
      obj.not_text_big !== undefined ||
      detectedSource === 'android_notification'
    ) {
      detectedSource = detectedSource || 'android_notification';
      const title = cleanMacroToken(obj.title) || cleanMacroToken(obj.not_title);
      const big = cleanMacroToken(obj.not_text_big) || cleanMacroToken(obj.big_text);
      const bodyStr = cleanMacroToken(obj.rawMessage) || cleanMacroToken(obj.message) || cleanMacroToken(obj.text) || cleanMacroToken(obj.body);
      const primary = big.length >= bodyStr.length ? big : bodyStr || big;
      sender =
        sender ||
        cleanMacroToken(obj.appName) ||
        cleanMacroToken(obj.app_name) ||
        cleanMacroToken(obj.sender) ||
        title ||
        'Android';
      subject = title;
      rawMessage =
        title && primary && !primary.toLowerCase().startsWith(title.toLowerCase())
          ? `${title}\n${primary}`
          : primary || title;
    } else if (
      obj.from !== undefined ||
      obj.html !== undefined ||
      obj.message_id !== undefined ||
      detectedSource === 'email'
    ) {
      detectedSource = detectedSource || 'email';
      sender = sender || String(obj.from || obj.sender || 'Email').trim();
      subject = String(obj.subject || '').trim();
      html = typeof obj.html === 'string' ? obj.html : '';
      rawMessage =
        (typeof obj.rawMessage === 'string' && obj.rawMessage) ||
        (typeof obj.text === 'string' && obj.text) ||
        (typeof obj.body === 'string' && obj.body) ||
        (typeof obj.message === 'string' && obj.message) ||
        (html ? decodeBasicHtml(html) : '');
      externalEventId = typeof obj.message_id === 'string' ? obj.message_id : '';
    } else {
      const rawTitle = String(obj.title || '').trim();
      const rawPlatform = String(obj.platform || obj.device || '').trim().toLowerCase();
      const isGenericIosTitle = GENERIC_IOS_DEVICE_TITLE_RE.test(rawTitle);
      const isIosPayload =
        detectedSource === 'ios_shortcut' ||
        isGenericIosTitle ||
        rawPlatform === 'ios' ||
        rawPlatform === 'iphone';
      detectedSource = detectedSource || (isIosPayload ? 'ios_shortcut' : 'webhook');
      const explicitObjSender = String(obj.sender || obj.from || obj.bank || obj.appName || obj.app_name || '').trim();
      sender = sender || explicitObjSender || (isGenericIosTitle ? 'iOS Shortcut' : rawTitle);
      subject = String(obj.subject || (isGenericIosTitle ? '' : rawTitle)).trim();
      rawMessage = String(
        obj.rawMessage || obj.message || obj.text || obj.body || obj.content || obj.description || '',
      );
      externalEventId = String(obj.event_id || obj.id || '');
    }
  }

  const trimmedRaw = (rawMessage || '').normalize('NFC').trim().slice(0, MAX_STORED_RAW_MESSAGE_CHARS);

  // Also detect MacroDroid plain text envelopes if rawMessage contains APP:/TITLE:/BIG:/TEXT: or SMS_FROM:
  const appEnv = trimmedRaw.match(
    /^APP:[ \t]*(.*)\r?\nTITLE:[ \t]*(.*)\r?\nBIG:[ \t]*([\s\S]*?)\r?\nTEXT:[ \t]*([\s\S]*)$/i,
  );
  if (appEnv) {
    detectedSource = 'android_notification';
    const app = cleanMacroToken(appEnv[1]);
    const title = cleanMacroToken(appEnv[2]);
    const big = cleanMacroToken(appEnv[3]);
    const txt = cleanMacroToken(appEnv[4]);
    const body = big.length >= txt.length ? big : txt || big;
    sender = sender || app || title || 'Android';
    subject = subject || title;
    rawMessage = title && body && !body.toLowerCase().startsWith(title.toLowerCase()) ? `${title}\n${body}` : body || title;
  } else {
    const smsEnv = trimmedRaw.match(/^SMS_FROM:[ \t]*(.*)\r?\nSMS_BODY:[ \t]*([\s\S]*)$/i);
    if (smsEnv) {
      detectedSource = 'sms';
      sender = sender || cleanMacroToken(smsEnv[1]) || 'SMS';
      rawMessage = cleanMacroToken(smsEnv[2]);
    } else {
      rawMessage = trimmedRaw;
    }
  }

  const normalizedText = normalizeNotificationInput(rawMessage, html);
  const preStripSource = (rawMessage || '').trim() ? rawMessage : decodeBasicHtml(html || '');
  const strippedIosNoise = stripIosNotificationArtifacts(preStripSource) !== preStripSource;
  return {
    source: detectedSource || 'webhook',
    sender: sender || 'Unknown',
    subject,
    rawMessage,
    normalizedText,
    strippedIosNoise,
    html,
    externalEventId,
    occurredAtHint,
  };
}

/** Stage 2: Normalizes Unicode NFC, strips iOS bidi/zero-width artifacts & control chars, and enforces ReDoS length ceiling. */
export function normalizeNotificationInput(rawMessage: string, html = ''): string {
  const source = (rawMessage || '').trim() ? rawMessage : decodeBasicHtml(html || '');
  return stripIosNotificationArtifacts(source)
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .slice(0, MAX_PARSER_INPUT_CHARS)
    .trim();
}

/** Normalizes amounts across VN dot/comma thousand separators and US decimals. */
export function parseFlexibleAmount(raw: string | null | undefined): {
  amount: number | null;
  directionHint: UniversalDirection | null;
} {
  if (!raw) return { amount: null, directionHint: null };
  const trimmed = raw.trim();
  if (!trimmed) return { amount: null, directionHint: null };

  let directionHint: UniversalDirection | null = null;
  if (/^\s*\+|t[aă]ng|nh[aậ]n|c[oộ]ng|ghi\s*c[oó]|\bcredit\b|\bIN\b/i.test(trimmed)) {
    directionHint = 'IN';
  } else if (/^\s*-|gi[aả]m|tr[uừ]|ghi\s*n[oợ]|\bdebit\b|\bOUT\b/i.test(trimmed)) {
    directionHint = 'OUT';
  }

  let numStr = trimmed.replace(/[^0-9.,]/g, '');
  if (!numStr) return { amount: null, directionHint };

  let parsedNum: number | null = null;
  if (numStr.includes('.') && numStr.includes(',')) {
    const lastDot = numStr.lastIndexOf('.');
    const lastComma = numStr.lastIndexOf(',');
    if (lastDot > lastComma) {
      const cleaned = numStr.replace(/,/g, '');
      const decLen = cleaned.length - cleaned.lastIndexOf('.') - 1;
      parsedNum = decLen <= 2 ? Number(cleaned) : Number(cleaned.replace(/\./g, ''));
    } else {
      const cleaned = numStr.replace(/\./g, '').replace(',', '.');
      const decLen = cleaned.length - cleaned.lastIndexOf('.') - 1;
      parsedNum = decLen <= 2 ? Number(cleaned) : Number(cleaned.replace(/\./g, ''));
    }
  } else if (numStr.includes('.')) {
    const parts = numStr.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      parsedNum = Number(`${parts[0]}.${parts[1]}`);
    } else {
      parsedNum = Number(parts.join(''));
    }
  } else if (numStr.includes(',')) {
    const parts = numStr.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      parsedNum = Number(`${parts[0]}.${parts[1]}`);
    } else {
      parsedNum = Number(parts.join(''));
    }
  } else {
    parsedNum = Number(numStr);
  }

  if (parsedNum === null || !Number.isFinite(parsedNum) || parsedNum <= 0) {
    return { amount: null, directionHint };
  }
  const rounded = Math.abs(parsedNum);
  return {
    amount: Math.abs(rounded - Math.round(rounded)) < 1e-6 ? Math.round(rounded) : Number(rounded.toFixed(2)),
    directionHint,
  };
}

/** Normalizes VN/ISO date-time strings to `+07:00` or ISO-8601. */
export function parseFlexibleDateTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const val = raw.trim();
  if (!val) return null;

  // 1. ISO-8601 / YYYY-MM-DD HH:mm(:ss)
  const ymd = val.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (ymd) {
    const [, yyyy, mm, dd, hh, mi, ss = '00'] = ymd;
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+07:00`;
    }
  }

  // 2. DD/MM/YYYY HH:mm(:ss)
  const dmy = val.match(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})[,;\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (dmy) {
    const [, dd, mm, rawY, hh, mi, ss = '00'] = dmy;
    const yyyy = rawY.length === 2 ? `20${rawY}` : rawY;
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
    }
  }

  // 3. HH:mm(:ss) DD/MM/YYYY
  const hmdmy = val.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?[,\s;]+(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/);
  if (hmdmy) {
    const [, hh, mi, ss = '00', dd, mm, rawY] = hmdmy;
    const yyyy = rawY.length === 2 ? `20${rawY}` : rawY;
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
    }
  }

  // 4. Compact ACB DDMMYY-HH:mm:ss
  const acbCompact = val.match(/\b(\d{2})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})\b/);
  if (acbCompact) {
    const [, dd, mm, yy, hh, mi, ss] = acbCompact;
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `20${yy}-${mm}-${dd}T${hh}:${mi}:${ss}+07:00`;
    }
  }

  return null;
}

function normalizeCurrency(raw: string | null | undefined, defaultCurrency: string): string {
  const c = (raw || '').trim().toUpperCase();
  if (!c || c === 'Đ' || c === '₫' || c === 'D' || c === 'VNĐ' || c === 'VND') return 'VND';
  if (/^[A-Z]{3}$/.test(c)) return c;
  return (defaultCurrency || 'VND').trim().toUpperCase() || 'VND';
}

function normalizeDirection(
  rawCapture: string | null | undefined,
  amtDirHint: UniversalDirection | null,
  ruleMode: UniversalParserRule['direction_mode'],
  fallbackText: string,
): UniversalDirection {
  if (ruleMode === 'in') return 'IN';
  if (ruleMode === 'out') return 'OUT';
  if (rawCapture) {
    if (/^\s*\+|t[aă]ng|nh[aậ]n|c[oộ]ng|ghi\s*c[oó]|\bcredit\b|\bIN\b/i.test(rawCapture)) return 'IN';
    if (/^\s*-|gi[aả]m|tr[uừ]|ghi\s*n[oợ]|\bdebit\b|\bOUT\b/i.test(rawCapture)) return 'OUT';
  }
  if (amtDirHint) return amtDirHint;
  if (/(?:ghi\s*c[oó]|\bcredit\b|v[uừ]a\s*nh[aậ]n|v[uừ]a\s*t[aă]ng|nh[aậ]n\s+ti[eề]n)/i.test(fallbackText)) {
    return 'IN';
  }
  if (/(?:ghi\s*n[oợ]|\bdebit\b|r[uú]t\s+ti[eề]n|tr[uừ]\s+ti[eề]n|v[uừ]a\s*gi[aả]m)/i.test(fallbackText)) {
    return 'OUT';
  }
  return 'UNKNOWN';
}

const MAX_COMPILED_REGEX_CACHE = 256;
const compiledRuleRegexCache = new Map<string, { re?: RegExp; error?: string }>();

function cacheSetBounded(key: string, val: { re?: RegExp; error?: string }): void {
  if (compiledRuleRegexCache.has(key)) {
    compiledRuleRegexCache.delete(key);
  } else if (compiledRuleRegexCache.size >= MAX_COMPILED_REGEX_CACHE) {
    const oldest = compiledRuleRegexCache.keys().next().value;
    if (oldest !== undefined) compiledRuleRegexCache.delete(oldest);
  }
  compiledRuleRegexCache.set(key, val);
}

function getOrCompileSafeRegex(rawPattern: string, flags: string): { re?: RegExp; error?: string } {
  const key = `re\0${flags}\0${rawPattern}`;
  const hit = compiledRuleRegexCache.get(key);
  if (hit) {
    compiledRuleRegexCache.delete(key);
    compiledRuleRegexCache.set(key, hit);
    return hit;
  }
  const check = validateSafeRegex(rawPattern);
  if (!check.safe) {
    const res = { error: check.error };
    cacheSetBounded(key, res);
    return res;
  }
  try {
    const res = { re: new RegExp(check.normalizedPattern, flags) };
    cacheSetBounded(key, res);
    return res;
  } catch (err) {
    const res = { error: err instanceof Error ? err.message : 'Regex không hợp lệ' };
    cacheSetBounded(key, res);
    return res;
  }
}

function getOrCompileTemplateRegex(templatePattern: string, flags: string): { re?: RegExp; error?: string } {
  const key = `tpl\0${flags}\0${templatePattern}`;
  const hit = compiledRuleRegexCache.get(key);
  if (hit) {
    compiledRuleRegexCache.delete(key);
    compiledRuleRegexCache.set(key, hit);
    return hit;
  }
  const compiled = compileTemplateToRegex(templatePattern);
  if (!compiled.ok) {
    const res = { error: compiled.error };
    cacheSetBounded(key, res);
    return res;
  }
  const reRes = getOrCompileSafeRegex(compiled.pattern, flags);
  cacheSetBounded(key, reRes);
  return reRes;
}

function extractViaBuilderFields(
  rule: UniversalParserRule,
  text: string,
): { matched: boolean; captures: Record<string, string>; error?: string } {
  const captures: Record<string, string> = {};
  const flags = rule.case_insensitive ? 'im' : 'm';
  let hits = 0;

  for (const ext of rule.builder_fields || []) {
    const pre = ext.prefix ? escapeRegexLiteral(ext.prefix).replace(/\\?\s+/g, '\\s*') + '\\s*' : '';
    const suf = ext.suffix
      ? '\\s*' + escapeRegexLiteral(ext.suffix).replace(/\\?\s+/g, '\\s*')
      : ext.kind === 'line'
        ? '$'
        : '';
    const rawRe = `${pre}${builderKindPattern(ext.kind)}${suf}`;
    const compiled = getOrCompileSafeRegex(rawRe, flags);
    if (!compiled.re) continue;
    const m = compiled.re.exec(text);
    if (m && m[1] !== undefined) {
      captures[ext.field] = m[1].trim();
      hits += 1;
    }
  }
  return { matched: hits > 0, captures, error: undefined };
}

function extractViaRegexRule(
  rule: UniversalParserRule,
  text: string,
): { matched: boolean; captures: Record<string, string>; error?: string } {
  const flags = rule.case_insensitive ? 'im' : 'm';
  const compiled =
    rule.mode === 'template'
      ? getOrCompileTemplateRegex(rule.template_pattern, flags)
      : getOrCompileSafeRegex(rule.regex_pattern, flags);

  if (!compiled.re) {
    return { matched: false, captures: {}, error: compiled.error };
  }

  const m = compiled.re.exec(text);
  if (!m) {
    return { matched: false, captures: {} };
  }

  const captures: Record<string, string> = {};
  if (m.groups) {
    for (const [k, v] of Object.entries(m.groups)) {
      if (typeof v === 'string') captures[k] = v.trim();
    }
  }
  for (let i = 1; i < m.length; i += 1) {
    if (typeof m[i] === 'string') {
      captures[String(i)] = m[i].trim();
    }
  }
  return { matched: true, captures };
}

/** Stage 4: Validates extracted normalized fields before any storage commit. */
export function validateUniversalOutput(
  tx: UniversalParsedTransaction,
  rule?: Pick<UniversalParserRule, 'required_fields'> | null,
): UniversalValidationResult {
  const missing: string[] = [];
  const invalid: string[] = [];
  const warnings: string[] = [];

  if (tx.amount === null) {
    missing.push('amount');
  } else if (!Number.isFinite(tx.amount) || tx.amount <= 0) {
    invalid.push('amount');
  }

  if (tx.balance !== null && (!Number.isFinite(tx.balance) || tx.balance < 0)) {
    invalid.push('balance');
  }

  if (tx.currency && !/^[A-Z]{3}$/.test(tx.currency)) {
    invalid.push('currency');
  }

  if (tx.direction === 'UNKNOWN') {
    warnings.push('Không xác định rõ chiều giao dịch (IN/OUT), đặt mặc định UNKNOWN');
  }

  for (const reqField of rule?.required_fields || []) {
    if (reqField === 'amount') continue;
    const val =
      reqField === 'currency'
        ? tx.currency
        : reqField === 'direction'
          ? tx.direction === 'UNKNOWN'
            ? null
            : tx.direction
          : reqField === 'transactionId'
            ? tx.transactionId
            : reqField === 'account'
              ? tx.account
              : reqField === 'description'
                ? tx.description
                : reqField === 'balance'
                  ? tx.balance
                  : reqField === 'occurredAt'
                    ? tx.occurredAt
                    : null;
    if (val === null || val === undefined || val === '') {
      if (!missing.includes(reqField)) missing.push(reqField);
    }
  }

  return {
    valid: missing.length === 0 && invalid.length === 0,
    missing_fields: missing,
    invalid_fields: invalid,
    warnings,
  };
}

export function ruleMatchesConditions(
  rule: UniversalParserRule,
  envelope: AdaptedSourceEnvelope,
): { ok: boolean; reason?: string } {
  if (!rule.enabled) {
    return { ok: false, reason: 'disabled' };
  }
  if (rule.sources.length > 0 && !rule.sources.includes('*')) {
    let matchedSource = false;
    for (const s of rule.sources) {
      const normalizedRuleSource = sanitizeRuleSourcePattern(s);
      if (normalizedRuleSource === '*' || normalizedRuleSource === envelope.source) {
        matchedSource = true;
        break;
      }
    }
    if (!matchedSource) {
      return { ok: false, reason: `source_mismatch:${envelope.source}` };
    }
  }
  if (rule.sender_filter.trim()) {
    const sf = rule.sender_filter.trim().toLowerCase();
    const hay = `${envelope.sender} ${envelope.subject}`.toLowerCase();
    if (!hay.includes(sf)) {
      return { ok: false, reason: 'sender_mismatch' };
    }
  }
  if (rule.include_keywords.length > 0 || rule.exclude_keywords.length > 0) {
    const bodyLower = `${envelope.sender}\n${envelope.subject}\n${envelope.normalizedText}`.toLowerCase();
    for (const rawKw of rule.include_keywords) {
      const kw = rawKw.trim().toLowerCase();
      if (kw && !bodyLower.includes(kw)) {
        return { ok: false, reason: 'missing_include_keyword' };
      }
    }
    for (const rawEx of rule.exclude_keywords) {
      const ex = rawEx.trim().toLowerCase();
      if (ex && bodyLower.includes(ex)) {
        return { ok: false, reason: `excluded_keyword:${ex}` };
      }
    }
  }
  return { ok: true };
}

export function universalFromLegacyParsed(
  legacy: ParsedTransactionResult,
  source: string,
  rawMessage: string,
): UniversalParsedTransaction {
  return {
    amount: legacy.is_transaction && legacy.amount > 0 ? legacy.amount : null,
    currency: 'VND',
    direction: !legacy.is_transaction
      ? 'UNKNOWN'
      : legacy.transaction_type === 'debit'
        ? 'OUT'
        : 'IN',
    transactionId: legacy.reference_code ?? null,
    account: legacy.account_number ?? null,
    description: legacy.description ?? null,
    balance: legacy.balance_after ?? null,
    occurredAt: legacy.transaction_date ?? null,
    source,
    rawMessage,
  };
}

export function universalToLegacyParsed(
  res: UniversalParserEngineResult,
  extractOrderFn?: (desc: string | null) => string | null,
): ParsedTransactionResult {
  const n = res.normalized;
  const amountInt = n.amount !== null && Number.isFinite(n.amount) ? Math.round(n.amount) : 0;
  const balInt = n.balance !== null && Number.isFinite(n.balance) ? Math.round(n.balance) : null;
  const bankInfo = findBank(res.bank_code || res.bank_name);
  const rawFields: Record<string, string> = {};
  if (res.matched_rule) {
    rawFields._parser_rule_id = res.matched_rule.id;
    rawFields._parser_rule_name = res.matched_rule.name;
    rawFields._parser_rule_version = String(res.matched_rule.version);
  }
  if (n.currency) {
    rawFields.currency = n.currency;
  }

  return {
    is_transaction: res.validation.valid && amountInt > 0,
    bank_code: bankInfo?.code || res.bank_code || 'OTHER',
    bank_name: bankInfo?.shortName || res.bank_name || 'Universal',
    amount: amountInt,
    transaction_type: n.direction === 'OUT' ? 'debit' : 'credit',
    order_id: res.order_id ?? (extractOrderFn ? extractOrderFn(n.description || n.rawMessage) : null),
    reference_code: n.transactionId ?? null,
    account_number: n.account ?? null,
    sender_name: res.sender_name ?? null,
    sender_account: null,
    sender_bank: null,
    transaction_date: n.occurredAt ?? null,
    balance_after: balInt,
    description: n.description ?? null,
    raw_fields: rawFields,
  };
}

/**
 * Stage 3+4 Entrypoint: Executes owner-scoped rules by priority with fallback, validation,
 * ReDoS time budgeting, and optional built-in bank parser fallback.
 */
export function runUniversalParserEngine(params: {
  payload: unknown;
  source?: string | null;
  sender?: string | null;
  ownerId?: string | null;
  config: UniversalParserConfig;
  draftRule?: UniversalParserRule | null;
  builtinFallback?: (env: AdaptedSourceEnvelope) => ParsedTransactionResult;
  extractOrderFn?: (desc: string | null) => string | null;
}): UniversalParserEngineResult {
  const envelope = adaptInputSource(params.payload, params.source, params.sender);
  const targetOwner = sanitizeOwnerId(params.ownerId);

  const emptyNormalized: UniversalParsedTransaction = {
    amount: null,
    currency: null,
    direction: 'UNKNOWN',
    transactionId: null,
    account: null,
    description: null,
    balance: null,
    occurredAt: envelope.occurredAtHint,
    source: envelope.source,
    rawMessage: envelope.rawMessage,
  };

  const candidates: UniversalParserRule[] = params.draftRule
    ? [{ ...params.draftRule, enabled: true }]
    : params.config.rules
        .filter((r) => sanitizeOwnerId(r.owner_id) === targetOwner)
        .slice()
        .sort((a, b) => (b.priority - a.priority) || a.id.localeCompare(b.id));

  const traces: UniversalRuleTrace[] = [];
  const engineStart = performance.now();

  for (const rule of candidates) {
    if (performance.now() - engineStart > MAX_PARSER_WALL_MS) {
      traces.push({
        rule_id: rule.id,
        rule_name: rule.name,
        priority: rule.priority,
        mode: rule.mode,
        version: rule.version,
        skipped_reason: 'time_budget_exceeded',
        matched: false,
        valid: false,
        captures: {},
        validation_errors: ['Quá giới hạn thời gian xử lý Parser Engine'],
        elapsed_ms: 0,
      });
      break;
    }

    const t0 = performance.now();
    const cond = ruleMatchesConditions(rule, envelope);
    if (!cond.ok) {
      traces.push({
        rule_id: rule.id,
        rule_name: rule.name,
        priority: rule.priority,
        mode: rule.mode,
        version: rule.version,
        skipped_reason: cond.reason || 'filtered',
        matched: false,
        valid: false,
        captures: {},
        validation_errors: [],
        elapsed_ms: Number((performance.now() - t0).toFixed(3)),
      });
      continue;
    }

    const extract =
      rule.mode === 'builder'
        ? extractViaBuilderFields(rule, envelope.normalizedText)
        : extractViaRegexRule(rule, envelope.normalizedText);

    if (!extract.matched) {
      traces.push({
        rule_id: rule.id,
        rule_name: rule.name,
        priority: rule.priority,
        mode: rule.mode,
        version: rule.version,
        skipped_reason: extract.error ? `regex_error:${extract.error}` : null,
        matched: false,
        valid: false,
        captures: {},
        validation_errors: extract.error ? [extract.error] : [],
        elapsed_ms: Number((performance.now() - t0).toFixed(3)),
      });
      continue;
    }

    // Apply named captures & explicit field_mappings
    const mapped: Partial<Record<UniversalFieldName, string>> = {};
    for (const [k, v] of Object.entries(extract.captures)) {
      if (VALID_FIELD_NAMES.has(k as UniversalFieldName)) {
        mapped[k as UniversalFieldName] = v;
      }
      const alias = rule.field_mappings?.[k];
      if (alias && VALID_FIELD_NAMES.has(alias)) {
        mapped[alias] = v;
      }
    }

    const amtParsed = parseFlexibleAmount(mapped.amount);
    const balParsed = parseFlexibleAmount(mapped.balance);
    const occurredIso = parseFlexibleDateTime(mapped.occurredAt) || parseFlexibleDateTime(envelope.normalizedText) || envelope.occurredAtHint;
    const desc = mapped.description?.trim() || null;

    const normalized: UniversalParsedTransaction = {
      amount: amtParsed.amount,
      currency: normalizeCurrency(mapped.currency, rule.currency || 'VND'),
      direction: normalizeDirection(mapped.direction, amtParsed.directionHint, rule.direction_mode, envelope.normalizedText),
      transactionId: mapped.transactionId?.trim() || null,
      account: mapped.account?.trim() || null,
      description: desc,
      balance: balParsed.amount,
      occurredAt: occurredIso,
      source: envelope.source,
      rawMessage: envelope.rawMessage,
    };

    const validation = validateUniversalOutput(normalized, rule);
    const errs = [
      ...validation.missing_fields.map((f) => `Thiếu trường: ${f}`),
      ...validation.invalid_fields.map((f) => `Không hợp lệ: ${f}`),
    ];

    traces.push({
      rule_id: rule.id,
      rule_name: rule.name,
      priority: rule.priority,
      mode: rule.mode,
      version: rule.version,
      matched: true,
      valid: validation.valid,
      captures: extract.captures,
      validation_errors: errs,
      elapsed_ms: Number((performance.now() - t0).toFixed(3)),
    });

    if (validation.valid) {
      const bankHint = rule.bank_code || rule.bank_name || envelope.sender;
      const bank = findBank(bankHint);
      const orderId =
        mapped.orderId?.trim().toUpperCase() ||
        (params.extractOrderFn ? params.extractOrderFn(desc || envelope.normalizedText) : null);

      return {
        matched: true,
        used_builtin_fallback: false,
        matched_rule: {
          id: rule.id,
          name: rule.name,
          version: rule.version,
          priority: rule.priority,
          mode: rule.mode,
          bank_code: bank?.code || rule.bank_code || 'OTHER',
          bank_name: bank?.shortName || rule.bank_name || rule.name,
        },
        normalized,
        validation,
        bank_code: bank?.code || rule.bank_code || 'OTHER',
        bank_name: bank?.shortName || rule.bank_name || rule.name,
        order_id: orderId,
        sender_name: mapped.senderName?.trim() || null,
        rule_traces: traces,
      };
    }
  }

  // Fallback to built-in VN bank parser when enabled
  if (!params.draftRule && params.config.builtin_fallback_enabled && params.builtinFallback) {
    const legacy = params.builtinFallback(envelope);
    if (legacy.is_transaction) {
      const normalized = universalFromLegacyParsed(legacy, envelope.source, envelope.rawMessage);
      return {
        matched: true,
        used_builtin_fallback: true,
        matched_rule: null,
        normalized,
        validation: validateUniversalOutput(normalized, null),
        bank_code: legacy.bank_code,
        bank_name: legacy.bank_name,
        order_id: legacy.order_id,
        sender_name: legacy.sender_name,
        rule_traces: traces,
      };
    }
  }

  return {
    matched: false,
    used_builtin_fallback: false,
    matched_rule: null,
    normalized: emptyNormalized,
    validation: validateUniversalOutput(emptyNormalized, null),
    bank_code: 'OTHER',
    bank_name: envelope.sender || 'Universal',
    order_id: null,
    sender_name: null,
    rule_traces: traces,
  };
}

export function sanitizeUniversalParserRuleInput(
  raw: Record<string, unknown>,
  existing?: UniversalParserRule | null,
  ownerId = 'default',
  nowIso = new Date().toISOString(),
): { rule?: UniversalParserRule; error?: string } {
  const name = String(raw.name || existing?.name || '').trim().slice(0, 100);
  if (!name) return { error: 'Tên quy tắc không được để trống' };

  const rawMode = String(raw.mode || existing?.mode || 'regex');
  const mode = rawMode === 'template' || rawMode === 'builder' ? rawMode : 'regex';

  const regexPattern = String(raw.regex_pattern ?? existing?.regex_pattern ?? '').trim();
  const templatePattern = String(raw.template_pattern ?? existing?.template_pattern ?? '').trim();
  const builderFieldsRaw = Array.isArray(raw.builder_fields)
    ? raw.builder_fields
    : existing?.builder_fields || [];

  const builder_fields: BuilderFieldExtractor[] = [];
  for (const item of builderFieldsRaw.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const field = String(obj.field || '') as UniversalFieldName;
    if (!VALID_FIELD_NAMES.has(field)) continue;
    const kind = String(obj.kind || 'line');
    builder_fields.push({
      field,
      prefix: String(obj.prefix || '').slice(0, 80),
      suffix: String(obj.suffix || '').slice(0, 80),
      kind:
        kind === 'amount' || kind === 'digits' || kind === 'token' || kind === 'datetime'
          ? kind
          : 'line',
      required: Boolean(obj.required),
    });
  }

  if (mode === 'regex') {
    const check = validateSafeRegex(regexPattern);
    if (!check.safe) return { error: check.error };
  } else if (mode === 'template') {
    const comp = compileTemplateToRegex(templatePattern);
    if (!comp.ok) return { error: comp.error };
  } else if (builder_fields.length === 0) {
    return { error: 'Rule Builder cần ít nhất 1 trường trích xuất' };
  }

  const rawMappings =
    raw.field_mappings && typeof raw.field_mappings === 'object' && !Array.isArray(raw.field_mappings)
      ? (raw.field_mappings as Record<string, unknown>)
      : existing?.field_mappings || {};
  const field_mappings: Record<string, UniversalFieldName> = {};
  for (const [k, v] of Object.entries(rawMappings)) {
    if (k.trim() && VALID_FIELD_NAMES.has(v as UniversalFieldName)) {
      field_mappings[k.trim().slice(0, 48)] = v as UniversalFieldName;
    }
  }

  const rawSources = Array.isArray(raw.sources)
    ? Array.from(new Set(raw.sources.map((s) => sanitizeRuleSourcePattern(String(s))).filter(Boolean)))
    : existing?.sources || [];
  const sources = rawSources.includes('*') ? ['*'] : rawSources;

  const parseKwList = (v: unknown, fallback: string[]) =>
    Array.isArray(v)
      ? Array.from(new Set(v.map((x) => String(x).trim().slice(0, 64)).filter(Boolean))).slice(0, 20)
      : fallback;

  const required_fields = Array.isArray(raw.required_fields)
    ? Array.from(
        new Set(
          raw.required_fields
            .map((f) => String(f) as UniversalFieldName)
            .filter((f) => VALID_FIELD_NAMES.has(f)),
        ),
      )
    : existing?.required_fields || [];

  const dirRaw = String(raw.direction_mode || existing?.direction_mode || 'auto').toLowerCase();
  const direction_mode = dirRaw === 'in' || dirRaw === 'out' ? dirRaw : 'auto';
  const currency = normalizeCurrency(
    raw.currency !== undefined ? String(raw.currency) : existing?.currency,
    'VND',
  );
  const priorityNum = Number(raw.priority ?? existing?.priority ?? 100);
  const priority = Number.isFinite(priorityNum) ? Math.max(-1000, Math.min(10000, Math.round(priorityNum))) : 100;

  let previous_versions: UniversalParserRuleVersion[] = existing?.previous_versions
    ? [...existing.previous_versions]
    : [];
  let version = 1;
  if (existing) {
    version = existing.version + 1;
    const snapshot: UniversalParserRuleVersion = {
      version: existing.version,
      updated_at: existing.updated_at,
      name: existing.name,
      mode: existing.mode,
      regex_pattern: existing.regex_pattern,
      template_pattern: existing.template_pattern,
      builder_fields: existing.builder_fields,
      field_mappings: existing.field_mappings,
      sources: existing.sources,
      sender_filter: existing.sender_filter,
      include_keywords: existing.include_keywords,
      exclude_keywords: existing.exclude_keywords,
      direction_mode: existing.direction_mode,
      currency: existing.currency,
      bank_code: existing.bank_code,
      bank_name: existing.bank_name,
      priority: existing.priority,
      case_insensitive: existing.case_insensitive,
      required_fields: existing.required_fields,
    };
    previous_versions = [snapshot, ...previous_versions].slice(0, MAX_PREVIOUS_RULE_VERSIONS);
  }

  const ruleId =
    existing?.id ||
    (typeof raw.id === 'string' && /^[a-z0-9_-]{3,48}$/i.test(raw.id.trim())
      ? raw.id.trim()
      : `upr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);

  return {
    rule: {
      id: ruleId,
      owner_id: sanitizeOwnerId(existing?.owner_id || ownerId),
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : existing?.enabled ?? true,
      version,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
      name,
      mode,
      regex_pattern: mode === 'regex' ? normalizeRegexNamedGroups(regexPattern) : regexPattern,
      template_pattern: templatePattern,
      builder_fields,
      field_mappings,
      sources,
      sender_filter: String(raw.sender_filter ?? existing?.sender_filter ?? '').trim().slice(0, 80),
      include_keywords: parseKwList(raw.include_keywords, existing?.include_keywords || []),
      exclude_keywords: parseKwList(raw.exclude_keywords, existing?.exclude_keywords || []),
      direction_mode,
      currency,
      bank_code: String(raw.bank_code ?? existing?.bank_code ?? '').trim().toUpperCase().slice(0, 16),
      bank_name: String(raw.bank_name ?? existing?.bank_name ?? '').trim().slice(0, 60),
      priority,
      case_insensitive: raw.case_insensitive !== undefined ? Boolean(raw.case_insensitive) : existing?.case_insensitive ?? true,
      required_fields,
      previous_versions,
    },
  };
}

export const DEFAULT_UNIVERSAL_PARSER_CONFIG: UniversalParserConfig = {
  schema_version: UNIVERSAL_PARSER_SCHEMA_VERSION,
  builtin_fallback_enabled: true,
  rules: [],
  saved_samples: [],
};

export function parseUniversalParserConfigJson(raw: string | null | undefined): UniversalParserConfig {
  if (!raw || !raw.trim()) {
    return { ...DEFAULT_UNIVERSAL_PARSER_CONFIG, rules: [], saved_samples: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<UniversalParserConfig>;
    return {
      schema_version: UNIVERSAL_PARSER_SCHEMA_VERSION,
      builtin_fallback_enabled: parsed.builtin_fallback_enabled !== false,
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      saved_samples: Array.isArray(parsed.saved_samples) ? parsed.saved_samples : [],
    };
  } catch {
    return { ...DEFAULT_UNIVERSAL_PARSER_CONFIG, rules: [], saved_samples: [] };
  }
}

export const UNIVERSAL_PARSER_PRESETS: Array<Omit<UniversalParserRule, 'id' | 'owner_id' | 'created_at' | 'updated_at' | 'previous_versions'>> = [
  {
    enabled: true,
    version: 1,
    name: 'ACB SMS / App TK(VND) Regex chuẩn',
    mode: 'regex',
    regex_pattern:
      'ACB:\\s*TK\\s+(?<account>[0-9xX*]{6,19})(?:\\s*\\(\\s*(?<currency>[A-Z]{3})\\s*\\))?\\s*(?<amount>[+-]\\s*[0-9.,]+)\\s*(?:luc|lúc)\\s+(?<occurredAt>[0-9:]+\\s+[0-9/]+)\\.?\\s*So\\s+du\\s+(?<balance>[0-9.,]+)\\.?\\s*GD:\\s*(?<description>[^\\r\\n]+)',
    template_pattern: 'ACB: TK {account}({currency}) {amount} luc {occurredAt}. So du {balance}. GD: {description}',
    builder_fields: [],
    field_mappings: {},
    sources: ['sms', 'android_notification', 'webhook'],
    sender_filter: '',
    include_keywords: ['ACB:', 'TK '],
    exclude_keywords: [],
    direction_mode: 'auto',
    currency: 'VND',
    bank_code: 'ACB',
    bank_name: 'ACB',
    priority: 200,
    case_insensitive: true,
    required_fields: ['amount'],
  },
  {
    enabled: true,
    version: 1,
    name: 'Template mẫu (Tài khoản + Số tiền + Số dư + Nội dung)',
    mode: 'template',
    regex_pattern: '',
    template_pattern: 'TK {account} {amount} VND. SD: {balance} VND. ND: {description}',
    builder_fields: [],
    field_mappings: {},
    sources: [],
    sender_filter: '',
    include_keywords: [],
    exclude_keywords: [],
    direction_mode: 'auto',
    currency: 'VND',
    bank_code: 'OTHER',
    bank_name: 'Ngân hàng',
    priority: 120,
    case_insensitive: true,
    required_fields: ['amount'],
  },
  {
    enabled: true,
    version: 1,
    name: 'Telegram Bot Chuyển tiếp Biến động (USD / VND)',
    mode: 'regex',
    regex_pattern:
      '(?:BANK|VCB|MB|ACB|USDT).*?(?<direction>IN|OUT|\\+|-)\\s*(?<amount>[0-9.,]+)\\s*(?<currency>[A-Z]{3}|đ|₫)?\\s*(?:TX|ID|REF)[:\\s]*(?<transactionId>[A-Za-z0-9_-]{4,40})\\s*(?:ND|MEMO|DESC)?[:\\s]*(?<description>[^\\r\\n]+)?',
    template_pattern: '',
    builder_fields: [],
    field_mappings: {},
    sources: ['telegram'],
    sender_filter: '',
    include_keywords: [],
    exclude_keywords: [],
    direction_mode: 'auto',
    currency: 'VND',
    bank_code: 'OTHER',
    bank_name: 'Telegram Forwarder',
    priority: 110,
    case_insensitive: true,
    required_fields: ['amount'],
  },
  {
    enabled: true,
    version: 1,
    name: 'Rule Builder mẫu (Tách từng dòng không cần Regex)',
    mode: 'builder',
    regex_pattern: '',
    template_pattern: '',
    builder_fields: [
      { field: 'account', prefix: 'TK:', suffix: '', kind: 'digits', required: false },
      { field: 'amount', prefix: 'Số tiền:', suffix: 'VND', kind: 'amount', required: true },
      { field: 'balance', prefix: 'Số dư:', suffix: 'VND', kind: 'amount', required: false },
      { field: 'transactionId', prefix: 'Mã GD:', suffix: '', kind: 'token', required: false },
      { field: 'description', prefix: 'Nội dung:', suffix: '', kind: 'line', required: false },
    ],
    field_mappings: {},
    sources: [],
    sender_filter: '',
    include_keywords: ['Số tiền:'],
    exclude_keywords: [],
    direction_mode: 'auto',
    currency: 'VND',
    bank_code: 'OTHER',
    bank_name: 'Rule Builder',
    priority: 90,
    case_insensitive: true,
    required_fields: ['amount'],
  },
];

export function filterConfigForOwner(
  config: UniversalParserConfig,
  ownerId: string,
): UniversalParserConfig {
  const owner = sanitizeOwnerId(ownerId);
  return {
    schema_version: config.schema_version,
    builtin_fallback_enabled: config.builtin_fallback_enabled,
    rules: config.rules.filter((r) => sanitizeOwnerId(r.owner_id) === owner),
    saved_samples: config.saved_samples.filter((s) => sanitizeOwnerId(s.owner_id) === owner),
  };
}

/**
 * Generates an on-page prompt that the user can copy into ChatGPT/Claude/Gemini
 * to analyze sample bank/app notifications and return valid, ReDoS-safe Universal Parser rules JSON.
 */
export function buildAiRuleGeneratorPrompt(params?: {
  sampleText?: string;
  source?: string;
  sender?: string;
}): string {
  const source = sanitizeSourceName(params?.source || 'android_notification');
  const sender = (params?.sender || '').trim();
  const sample = (params?.sampleText || '').trim();
  const sampleBlock =
    sample || '[DÁN 1–3 THÔNG BÁO GIAO DỊCH MẪU CỦA BẠN VÀO ĐÂY]';

  return [
    'Bạn là chuyên gia phân tích thông báo ngân hàng & Regex tuyến tính cho hệ thống Pay Personal (Universal Notification Parser).',
    'Hãy phân tích thông báo mẫu bên dưới và trả về ĐÚNG 1 khối JSON theo schema quy tắc để tôi dán trực tiếp vào trang Universal Parser và bấm Áp dụng ngay.',
    '',
    '1) Thông tin đầu vào:',
    `- Nguồn thông báo (source): ${source}`,
    sender ? `- Người gửi / Ứng dụng / Bot (sender): ${sender}` : '- Người gửi / Ứng dụng / Bot (sender): (không cố định)',
    '- Nội dung mẫu:',
    '```text',
    sampleBlock,
    '```',
    '',
    '2) Ràng buộc kỹ thuật BẮT BUỘC (tương thích cả JavaScript RegExp & Rust regex-lite, chống ReDoS):',
    '- KHÔNG dùng lookaround (`(?=...)`, `(?!...)`, `(?<=...)`, `(?<!...)`).',
    '- KHÔNG dùng backreference (`\\1`, `\\k<...>`).',
    '- KHÔNG dùng quantifier lồng nhau như `(a+)+`, tối đa 3 lần `.*` và độ dài `regex_pattern` <= 1024 ký tự.',
    '- Với `mode: "regex"`, đặt tên Named Capture Groups chuẩn trong danh sách sau:',
    '  `amount`, `currency`, `direction`, `transactionId`, `account`, `description`, `balance`, `occurredAt`, `senderName`, `orderId`.',
    '- Hoặc dùng `mode: "template"` với biến `{amount}`, `{currency}`, `{direction}`, `{transactionId}`, `{account}`, `{balance}`, `{occurredAt}`, `{description}`, `{orderId}`, `{*}`.',
    '- Giá trị `direction_mode`: `"auto"` (tự nhận diện dấu `+`/`-`), `"in"` (tiền vào), hoặc `"out"` (tiền ra).',
    '',
    '3) Định dạng JSON đầu ra (chỉ trả về 1 code block ```json ... ``` hợp lệ):',
    '```json',
    '{',
    '  "rules": [',
    '    {',
    '      "name": "Tên quy tắc ngắn gọn (VD: ACB Push Biến động)",',
    '      "mode": "regex",',
    `      "regex_pattern": "TK\\\\s*(?<account>\\\\d+)[^+-]*(?<amount>[+-]?\\\\s*[\\\\d.,]+)",`,
    `      "sources": ["${source}"],`,
    sender ? `      "sender_filter": "${sender.replace(/"/g, '\\"')}",` : '      "sender_filter": "",',
    '      "include_keywords": [],',
    '      "exclude_keywords": ["OTP", "quang cao"],',
    '      "direction_mode": "auto",',
    '      "currency": "VND",',
    '      "bank_code": "",',
    '      "bank_name": "",',
    '      "priority": 200,',
    '      "case_insensitive": true,',
    '      "required_fields": ["amount"]',
    '    }',
    '  ]',
    '}',
    '```',
  ].join('\n');
}

function tryExtractJsonCandidates(rawText: string): unknown[] {
  const out: unknown[] = [];
  const trimmed = rawText.trim();
  if (!trimmed) return out;

  const fenceRe = /```(?:json|jsonc)?\s*([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(trimmed)) !== null) {
    try {
      out.push(JSON.parse(m[1].trim()));
    } catch {
      // ignore invalid fence
    }
  }
  if (out.length > 0) return out;

  try {
    out.push(JSON.parse(trimmed));
    return out;
  } catch {
    // continue searching embedded object/array
  }

  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      out.push(JSON.parse(trimmed.slice(firstObj, lastObj + 1)));
      return out;
    } catch {
      // fallback to array extraction
    }
  }

  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      out.push(JSON.parse(trimmed.slice(firstArr, lastArr + 1)));
    } catch {
      // no valid json
    }
  }

  return out;
}

/**
 * Parses and validates rules from an AI response (markdown ```json```, raw JSON, single rule,
 * or a bare regex pattern with named capture groups) for safe one-click apply in UniversalParserView.
 */
export function parseAiGeneratedParserPayload(
  rawText: string,
  ownerId = 'default',
  nowIso = new Date().toISOString(),
): { ok: boolean; rules: UniversalParserRule[]; error?: string } {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    return { ok: false, rules: [], error: 'Chưa có nội dung kết quả từ AI' };
  }

  const rawRuleObjects: Array<Record<string, unknown>> = [];
  const candidates = tryExtractJsonCandidates(trimmed);

  for (const cand of candidates) {
    if (Array.isArray(cand)) {
      for (const item of cand) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rawRuleObjects.push(item as Record<string, unknown>);
        }
      }
    } else if (cand && typeof cand === 'object') {
      const obj = cand as Record<string, unknown>;
      if (Array.isArray(obj.rules)) {
        for (const item of obj.rules) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            rawRuleObjects.push(item as Record<string, unknown>);
          }
        }
      } else if (obj.rule && typeof obj.rule === 'object' && !Array.isArray(obj.rule)) {
        rawRuleObjects.push(obj.rule as Record<string, unknown>);
      } else if (
        typeof obj.regex_pattern === 'string' ||
        typeof obj.template_pattern === 'string' ||
        Array.isArray(obj.builder_fields)
      ) {
        rawRuleObjects.push(obj);
      }
    }
  }

  if (rawRuleObjects.length === 0 && /\(\?P?<amount>/.test(trimmed)) {
    const cleanPattern = trimmed.replace(/^`+|`+$/g, '').trim();
    rawRuleObjects.push({
      name: 'Quy tắc từ AI',
      mode: 'regex',
      regex_pattern: cleanPattern,
      sources: ['*'],
      required_fields: ['amount'],
    });
  }

  if (rawRuleObjects.length === 0) {
    return {
      ok: false,
      rules: [],
      error:
        'Không tìm thấy JSON quy tắc hợp lệ (hoặc Regex chứa `(?<amount>...)`) trong phản hồi của AI.',
    };
  }

  const sanitized: UniversalParserRule[] = [];
  for (const rawRule of rawRuleObjects.slice(0, 20)) {
    const res = sanitizeUniversalParserRuleInput(rawRule, undefined, ownerId, nowIso);
    if (res.error || !res.rule) {
      return {
        ok: false,
        rules: [],
        error: `Quy tắc "${String(rawRule.name || '(không tên)')}" không hợp lệ: ${res.error || 'Lỗi cấu trúc'}`,
      };
    }
    sanitized.push(res.rule);
  }

  return { ok: true, rules: sanitized };
}

export type { UniversalParserSample };
