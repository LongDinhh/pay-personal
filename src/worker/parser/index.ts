import type { ForwardConfirmationResult, ParsedTransactionResult } from '../../shared/types';
import { findBank } from '../../shared/banks';

const BANK_REF_RE =
  /^(?:(?:[0-9]{0,8}[X*]{1,16}[0-9]{3,6}|[X*]{2,16}[-_ ]?[0-9]{2,12})|ft[0-9a-z]{6,}|zp\d{8,}|o5[0-9a-z]{6,}|mbvcb\b.*|ibft\w*|napas\w*|trace\d+|vqrq[0-9a-z]+|\d{4}[0-9a-z]*bftvg[0-9a-z]+)$/i;

const VIETNAMESE_STOP_WORDS =
  /^(giao|dich|chuyen|tien|nhan|khoan|thanh|toan|dong|ung|phi|stk|tai|cho|vay|tra|mua|ban|nap|shop|acc|nhanh|qua|lai|le|nguyen|tran|pham|hoang|vu|vo|dang|bui|do|ho|ngo|duong|ly|huynh|phan|trinh|ta|dinh|mai|dao|luong|truong|chau|ha|thai|doan|cao|trieu|phung|lam|van|thi|huu|duc|ngoc|minh|quang|xuan|anh|hai|ba|gia|kim|nhat|bao|tan|duy|quoc|chi|cafe|com|nuoc|cake|acb|vcb|tcb|tpb|vpb|bidv|mbb|ctg|timo)$/i;

function toNfc(str: string | null | undefined): string {
  return str
    ? str
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
        .replace(/[\u00a0\u202f]/g, ' ')
        .normalize('NFC')
    : '';
}

export function decodeHtmlEntities(str: string): string {
  if (!str) return '';
  const entities: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã',
    eacute: 'é', egrave: 'è', ecirc: 'ê',
    iacute: 'í', igrave: 'ì', icirc: 'î',
    oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ',
    uacute: 'ú', ugrave: 'ù', ucirc: 'û',
    yacute: 'ý', mdash: '—', ndash: '–', hellip: '…',
  };

  const safeCodePointToChar = (code: number): string =>
    Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';

  return str
    .replace(/&#(\d+);/g, (_, dec) => safeCodePointToChar(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeCodePointToChar(Number.parseInt(hex, 16)))
    .replace(/&([a-zA-Z]+);/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(entities, name) ? entities[name] : m,
    )
    .normalize('NFC');
}

export function htmlToCleanText(html: string): string {
  if (!html) return '';
  const cleaned = html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/td>/gi, '\t')
    .replace(/<\/(?:div|p|li|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ');

  return decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

export function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function foldVietnamese(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ₫]/g, 'd')
    .toLowerCase();
}

function stripCardProductNames(folded: string): string {
  return folded
    .replace(
      /\b(?:visa|mastercard|master|jcb|amex|unionpay|napas|the(?:\s+(?:quoc\s+te|thanh\s+toan|ghi\s+no|tin\s+dung|ngan\s+hang|tpbank|vib|vpbank|acb|vcb|mbbank|techcombank|sacombank|bidv|vietinbank|hdbank|msb|ocb|timo|cake))?|card)\s+(?:debit|credit)\b/gi,
      'the_nh',
    )
    .replace(/\b(?:debit|credit)\s+card\b/gi, 'the_nh');
}

export function stripNoiseForBankParsing(text: string): string {
  if (!text) return '';
  return text
    .replace(/!\[.*?\]\([^)]*\)/gi, ' ')
    .replace(/\[https?:\/\/[^\]]*\]/gi, ' ')
    .replace(/\[.*?\]\((?:https?:\/\/|\/)[^)]*\)/gi, ' ')
    .replace(/https?:\/\/[^\s<>"'\])]+/gi, ' ')
    .replace(/\b[A-Za-z0-9_-]{45,}\b/g, ' ');
}

export function extractHtmlTableKeyValues(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!html) return fields;
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const textCell = decodeHtmlEntities(
        cellMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      );
      if (textCell) cells.push(textCell);
    }
    if (cells.length >= 2 && cells[0].length < 80) {
      fields[cells[0]] = cells.slice(1).join(' - ');
    }
  }
  return fields;
}

export function parseNumericVnd(raw: string | null | undefined): {
  amount: number;
  direction: 'credit' | 'debit' | null;
} {
  if (!raw) return { amount: 0, direction: null };
  const trimmed = raw.trim();
  let direction: 'credit' | 'debit' | null = null;
  if (trimmed.startsWith('+') || /t[aă]ng|nh[aậ]n|c[oộ]ng|ghi\s*c[oó]|credit|\+/i.test(trimmed)) {
    direction = 'credit';
  } else if (trimmed.startsWith('-') || /gi[aả]m|tr[uừ]|ghi\s*n[oợ]|debit|-/i.test(trimmed)) {
    direction = 'debit';
  }

  let numStr = trimmed.replace(/[^0-9.,]/g, '');
  if (!numStr) return { amount: 0, direction };

  if (numStr.includes('.') && numStr.includes(',')) {
    const lastDot = numStr.lastIndexOf('.');
    const lastComma = numStr.lastIndexOf(',');
    if (lastDot > lastComma) {
      numStr = numStr.replace(/,/g, '').split('.')[0];
    } else {
      numStr = numStr.replace(/\./g, '').split(',')[0];
    }
  } else if (numStr.includes('.')) {
    const parts = numStr.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      numStr = parts[0];
    } else {
      numStr = parts.join('');
    }
  } else if (numStr.includes(',')) {
    const parts = numStr.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      numStr = parts[0];
    } else {
      numStr = parts.join('');
    }
  }

  const amount = Number.parseInt(numStr.replace(/[^0-9]/g, ''), 10) || 0;
  return { amount, direction };
}

function parseVnDateTimeToIso(val: string | null | undefined): string | null {
  if (!val) return null;
  // Format 1: YYYY-MM-DD HH:mm:ss (must run BEFORE 2-digit year DD-MM-YY so "2026-11-01" is never sliced as "26-11-01")
  const ymd = val.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (ymd) {
    const [, yyyy, mm, dd, hh, mi, ss = '00'] = ymd;
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+07:00`;
  }
  // Format 2: DD/MM/YYYY, HH:mm(:ss) or DD/MM/YY;HH:mm (TPBank, MBBank, Cake)
  const dmy = val.match(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})[,;\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (dmy) {
    const [, dd, mm, rawYear, hh, mi, ss = '00'] = dmy;
    const yyyy = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }
  // Format 3: HH:mm(:ss) DD/MM/YYYY (Agribank notifications: "21:00 26/11/2026")
  const hmdmy = val.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?[,\s;]+(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/);
  if (hmdmy) {
    const [, hh, mi, ss = '00', dd, mm, rawYear] = hmdmy;
    const yyyy = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }
  // Date-only card notices use midnight in Vietnam. Ignore dates in transfer notes.
  const dateOnly = val.split(/(?:\bND|N[oộ]i dung|M[oô] t[aả])\s*:/i, 1)[0].match(/\b([0-9]{1,2})[\/-]([0-9]{1,2})[\/-](20[0-9]{2})\b/);
  if (dateOnly) {
    const [, dd, mm, yyyy] = dateOnly;
    const d = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd)));
    if (d.getUTCMonth() === Number(mm) - 1 && d.getUTCDate() === Number(dd)) {
      return `${d.toISOString().slice(0, 10)}T00:00:00+07:00`;
    }
  }
  return null;
}

const NOTIF_BOUNDARY_RE =
  /(?=Agribank\s*:\s*\d{1,2}:\d{2}|(?:\(TPBank\)|TPBank)\s*:\s*\d{1,2}[/-]\d{1,2}|Th[oô]ng\s+b[aá]o\s+VCB\s+S[oố]\s+d[uư]\s+TK|Th[oô]ng\s+b[aá]o\s+bi[eế]n\s+đ[oộ]ng\s+s[oố]\s+d[uư]\s+S[oố]\s+d[uư]\s+t[aà]i\s+kho[aả]n|Tin\s+bi[eế]n\s+đ[oộ]ng\s+s[oố]\s+d[uư]\s+Th[oờ]i\s+gian\s*:|(?:Vietcombank|VCB|MBBank|Techcombank|TCB|BIDV|ACB|VPBank|VietinBank|Sacombank)\s*:\s*(?:S[oố]\s+d[uư]|So\s+du|SD\s+TK|TK|STK|T[aà]i\s+kho[aả]n|\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|[+-]))/gi;

export function splitNotificationBatch(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const preCleaned = toNfc(raw).replace(/Agribank\s+th[oô]ng\s+b[aá]o\s*(?=Agribank\s*:)/gi, '\n');
  const parts = preCleaned
    .split(NOTIF_BOUNDARY_RE)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [toNfc(raw).trim()];
}

export function normalizePushNotificationText(text: string): string {
  if (!text) return '';
  return toNfc(text)
    .replace(/Agribank\s+th[oô]ng\s+b[aá]o\s*(?=Agribank\s*:)/gi, '')
    .replace(/(\d{1,2}:\d{2}(?::\d{2})?)(?=(?:TK|STK)\s*:)/gi, '$1\n')
    .replace(/([xX*0-9]{6,20})(?=(?:PS|GD|SD)\s*:)/g, '$1\n')
    .replace(
      /(VND|vnd|đ|Đ|₫)(?=(?:SD(?:\s+KHA\s+DUNG|\s+KH[AẢ]\s+D[UỤ]NG)?|ND|N[oộ]i\s+dung|SO\s+GD|S[oố]\s+GD|M[aã]\s+GD|Ref)\s*:)/g,
      '$1\n',
    )
    .replace(/(VND|vnd|đ|Đ|₫)\.\s*(?=Ref\b)/gi, '$1\n')
    .replace(/\s*(?=(?:SO\s+GD|S[oố]\s+GD|M[aã]\s+GD)\s*:)/gi, '\n')
    .replace(
      /\.\s*(?=(?:S[oố]\s+d[uư](?:\s+cu[oố]i|\s+m[oớ]i|\s+hi[eệ]n\s+t[aạ]i)?|So\s+du(?:\s+cuoi|\s+moi|\s+hien\s+tai)?)(?:\s*:|\s+l[aà]\b|\s+c[uủ]a\s+t[aà]i\s+kho[aả]n\b|\s+[0-9]))/gi,
      '\n',
    );
}

/**
 * Unwraps interbank Napas / Vietcombank / ZaloPay transfer envelopes to expose the customer's actual note.
 * Example VCB -> Cake:
 *   "MBVCB.12345678901.6307BFTVGLFQJZ74.ORD2026001.CT tu 1012345678 NGUYEN VAN A toi 0901234567..."
 *   -> "ORD2026001"
 */
function stripInterbankWrapperNoise(raw: string): string {
  let s = stripNoiseForBankParsing(toNfc(raw));

  // Unwrap MBVCB.<trace>.<bftvg_ref>.<customer_note>.CT tu ...
  const mbvcbMatch = s.match(/\bMBVCB\.\d+\.[A-Za-z0-9]+\.([^.\n\r]+)(?:\.CT\s+tu\b.*)?/i);
  if (mbvcbMatch && mbvcbMatch[1].trim()) {
    s = mbvcbMatch[1].trim();
  }

  // Strip VCB Digibank Napas envelope: Ref <ref>.<note>.YYYYMMDD.HHMMSS.<sender_acc>.<sender_name>[.<bin>]
  s = s
    .replace(/\bRef[:\s]+[A-Za-z0-9_-]{4,36}\./gi, ' ')
    .replace(/\.(?:20\d{6})\.(?:\d{6})\.[A-Za-z0-9_-]{3,28}\.[^.\n\r]{2,60}(?:\.\d{6})?(?=\r|\n|$)/g, ' ');

  return s
    // Strip ACB GD reference + DDMMYY-HH:mm:ss timestamp
    .replace(/\bGD\s+[0-9A-Za-z]{8,30}\b/gi, ' ')
    .replace(/\b\d{6}-\d{2}:\d{2}:\d{2}\b/g, ' ')
    // Strip FT..., ZP..., O5..., BFTVG..., IBFT, QR - prefixes/suffixes
    .replace(/\bFT[0-9A-Za-z]{8,40}\b/gi, ' ')
    .replace(/\bZP\d{8,30}\b/gi, ' ')
    .replace(/\bO5[0-9A-Za-z]{6,30}\b/gi, ' ')
    .replace(/\b\d{4}[0-9A-Za-z]*BFTVG[0-9A-Za-z]+\b/gi, ' ')
    .replace(/\b(?:IBFT|MBVCB)\b/gi, ' ')
    .replace(/^\s*QR\s*[-:]\s*/i, ' ')
    .replace(/\bCT\s+tu\s+\d+.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BANK_OR_CURRENCY_TOKEN_RE =
  /^(?:VND|VNĐ|USD|EUR|JPY|GBP|SGD|AUD|CAD|CHF|CNY|KRW|THB|ACB|VCB|TCB|TPB|VPB|BIDV|TIMO|CAKE|MBB|CTG|STB|VIB|MSB|HDB|HSBC)[0-9]*$/i;

export function extractOrderId(
  text: string | null | undefined,
  customPrefixes: string[] = ['DH', 'ORD', 'PAY'],
  parserHint?: string | null,
): string | null {
  if (
    parserHint &&
    parserHint.trim() &&
    !BANK_REF_RE.test(parserHint.trim()) &&
    !BANK_OR_CURRENCY_TOKEN_RE.test(parserHint.trim()) &&
    !/^\d{5,30}$/.test(parserHint.trim())
  ) {
    return parserHint.trim();
  }
  if (!text) return null;

  // Narrow to ND / Nội dung / Mô tả clause if present, then strip interbank wrappers
  const rawClean = normalizePushNotificationText(stripNoiseForBankParsing(text));
  const ndMatch = rawClean.match(
    /(?:(?:\bND\b|\bNoiDung\b|ma don|don hang|m[oô]\s*t[aả]|description|l[oờ]i\s*nh[aắ]n|loi\s*nhan|n[oộ]i dung(?: giao d[iị]ch)?|noi dung(?: giao dich)?)[:\s\t-]+|(?:\.\s*|(?:[0-9]|VND|vnd|đ|Đ|₫)\s+)GD\s*:\s*)([^\n\r|]+)/i,
  );
  const candidateSource = ndMatch ? ndMatch[1].trim() : rawClean;
  const cleaned = stripInterbankWrapperNoise(candidateSource);
  if (!cleaned) return null;

  // 1. User-configured custom prefixes first (e.g. DH1024, SHOP88123, PAY247...)
  for (const rawPrefix of customPrefixes) {
    const p = rawPrefix.trim().slice(0, 24);
    if (!p) continue;
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b(${escaped}[-_]?[0-9A-Za-z_-]{2,32})\\b`, 'i');
    const m = cleaned.match(re);
    if (m && /\d/.test(m[1]) && !BANK_REF_RE.test(m[1])) {
      return m[1].toUpperCase();
    }
  }

  // 2. Built-in common VN merchant prefixes (TT, ORDER, BILL, INV, HD, DH, ORD, PAY, AUTO)
  const builtinMatch = cleaned.match(
    /\b((?:TT|ORDER|BILL|INV|HD|DH|ORD|PAY|AUTO)[-_]?[0-9A-Za-z_-]{3,36})\b/i,
  );
  if (builtinMatch && /\d/.test(builtinMatch[1]) && !BANK_REF_RE.test(builtinMatch[1])) {
    return builtinMatch[1].replace(/\s+/g, '').toUpperCase();
  }

  // 3. Alphanumeric merchant order token starting with 2-8 letters and containing digits (e.g. ABC247XYZ, ORD5566, AUTO1A2B3C)
  const tokenMatches = cleaned.matchAll(/\b([A-Za-z]{2,8}[-_]?(?:[0-9]{2,12}|[0-9][A-Za-z0-9]{2,20}))\b/g);
  for (const m of tokenMatches) {
    const candidate = m[1];
    if (
      !BANK_REF_RE.test(candidate) &&
      !BANK_OR_CURRENCY_TOKEN_RE.test(candidate) &&
      !/-3d$/i.test(candidate)
    ) {
      return candidate.toUpperCase();
    }
  }

  return null;
}

function emptyResult(bankCode = 'OTHER', bankName = 'Ngân hàng'): ParsedTransactionResult {
  return {
    is_transaction: false,
    bank_code: bankCode,
    bank_name: bankName,
    amount: 0,
    transaction_type: 'credit',
    order_id: null,
    reference_code: null,
    account_number: null,
    sender_name: null,
    sender_account: null,
    sender_bank: null,
    transaction_date: null,
    balance_after: null,
    description: null,
    raw_fields: {},
  };
}

function cleanOwnerAccount(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.replace(/\s*[-–].*$/, '').trim();
  const digits = stripped.match(/^[0-9]{6,18}$/);
  return digits ? digits[0] : stripped || null;
}

function parseCakeEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('CAKE', 'Cake by VPBank');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;
  let recvAcc: string | null = null;
  let sendAcc: string | null = null;
  let genericAcc: string | null = null;
  let senderName: string | null = null;
  let receiverName: string | null = null;
  let senderBank: string | null = null;
  let txTypeLabel: string | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('sotien') || k === 'amount') {
      rawAmount = val;
    } else if (k.includes('sotaikhoannhan') || k.includes('taikhoannhan') || k === 'tknhan') {
      recvAcc = val.trim();
    } else if (k.includes('sotaikhoanchuyen') || k.includes('taikhoanchuyen') || k === 'tkchuyen') {
      sendAcc = val.trim();
    } else if (k === 'taikhoan' || k === 'sotaikhoan') {
      genericAcc = val.trim();
    } else if (k.includes('tennguoichuyen') || k === 'nguoichuyen') {
      senderName = val.trim();
    } else if (k.includes('tennguoinhan') || k === 'nguoinhan') {
      receiverName = val.trim();
    } else if (k.includes('nganhangchuyen') || k.includes('nganhangnhan')) {
      senderBank = val.trim();
    } else if (k.includes('loaigiaodich')) {
      txTypeLabel = val.trim();
    } else if (k.includes('magiaodich') || k === 'magd' || k === 'refno') {
      const m = val.match(/[0-9A-Za-z_-]{4,30}/);
      res.reference_code = m ? m[0] : val.trim();
    } else if (k.includes('ngaygiogiaodich') || k.includes('thoigian') || k.includes('ngaygiaodich')) {
      res.transaction_date = parseVnDateTimeToIso(val);
    } else if (k.includes('noidunggiao') || k.includes('noidung') || k.includes('loinhan') || k.includes('mota')) {
      res.description = val.trim();
    } else if (k.includes('sodumoi') || k.includes('soduhientai') || k.includes('sodusaugiaodich')) {
      rawBalance = val;
    }
  }

  // Plain-text / multiline label\nvalue fallbacks when HTML table is absent
  if (!recvAcc) {
    const m = cleanText.match(/(?:tài khoản nhận|tai khoan nhan)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) recvAcc = m[1].trim();
  }
  if (!sendAcc) {
    const m = cleanText.match(/(?:tài khoản chuyển|tai khoan chuyen)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) sendAcc = m[1].trim();
  }
  if (!genericAcc && !recvAcc && !sendAcc) {
    const m = cleanText.match(/(?:tài khoản|tai khoan)(?:\s+thanh\s+toán|\s+thanh\s+toan)?[:\t ]*\r?\n?\s*([0-9]{6,16})/i);
    if (m) genericAcc = m[1].trim();
  }
  if (!senderName) {
    const m = cleanText.match(/(?:tên người chuyển|ten nguoi chuyen)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) senderName = m[1].trim();
  }
  if (!rawAmount) {
    const m =
      cleanText.match(
        /(?:số tiền(?: giao dịch)?|so tien(?: giao dich)?)[:\t ]*\r?\n?\s*([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
      ) ||
      cleanText.match(
        /(?<![0-9A-Za-z])([+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+|[+-]\s*[0-9]{1,6})\s*(?:đ|vnd|\s+d)\b/i,
      );
    if (m) rawAmount = m[1];
  }
  if (!res.description) {
    const m = cleanText.match(/(?:nội dung giao dịch|noi dung giao dich|nội dung|noi dung)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) res.description = m[1].trim();
  }
  if (!res.reference_code) {
    const m = cleanText.match(/(?:mã giao dịch|ma giao dich|ma gd)[:\t ]*\r?\n?\s*([0-9A-Za-z_-]{4,30})/i);
    if (m) res.reference_code = m[1];
  }
  if (!res.transaction_date) {
    const m = cleanText.match(/(?:ngày giờ giao dịch|ngay gio giao dich)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) res.transaction_date = parseVnDateTimeToIso(m[1]);
  }

  const parsedAmt = parseNumericVnd(rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;

  if (parsedAmt.direction) {
    res.transaction_type = parsedAmt.direction;
  } else if (
    (txTypeLabel && /thanh toán|rút tiền/i.test(txTypeLabel) && !/trả lãi/i.test(txTypeLabel)) ||
    (/chuyển tiền đến|chuyển tiền đi|rút tiền|ghi nợ/i.test(cleanText) && rawAmount?.includes('-'))
  ) {
    res.transaction_type = 'debit';
  } else {
    res.transaction_type = 'credit';
  }

  // Cake owner-account mapping:
  // - On CREDIT (+): 'Tài khoản nhận' (or 'Tài khoản' on interest emails) is the Cake owner's account.
  // - On DEBIT  (-): 'Tài khoản chuyển' ('0901234567 - Tài khoản thanh toán') is the Cake owner's account,
  //                  while 'Tài khoản nhận' (external alias/account) is the recipient.
  if (res.transaction_type === 'debit') {
    res.account_number = cleanOwnerAccount(sendAcc || genericAcc);
    res.sender_account = recvAcc ? recvAcc.replace(/\s*[-–].*$/, '').trim() : null;
    res.sender_name = receiverName || senderName;
  } else {
    res.account_number = cleanOwnerAccount(recvAcc || genericAcc);
    res.sender_account = sendAcc ? sendAcc.replace(/\s*[-–].*$/, '').trim() : null;
    res.sender_name = senderName;
  }
  res.sender_bank = senderBank;

  res.order_id = extractOrderId(res.description, customPrefixes) || extractOrderId(cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function parseAcbEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('ACB', 'ACB');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('giaodichmoinhat') || k.includes('latesttransaction')) {
      rawAmount = val;
    } else if (k.includes('noidung') || k.includes('content')) {
      res.description = val.trim();
    } else if (k.includes('sodumoi') || k.includes('updatedaccountbalance')) {
      rawBalance = val;
    }
  }

  // ACB SMS / App Push format:
  // "ACB: TK 10203040(VND) + 250,000 luc 09:15 03/12/2026. So du 15,250,000. GD: ..."
  // Only the bank's amount field can supply a direction. Never inspect the memo.
  const header = cleanText.split(/\bGD\s*:|(?:n[oộ]i dung giao d[iị]ch|content)\s*:/i, 1)[0];
  const smsHeaderMatch = header.match(
    /\bTK\s+([0-9xX*]{6,19})(?:\s*\(\s*([A-Za-z]{3})\s*\))?\s*([+-]\s*[0-9][0-9.,]*)\s*(?:VND|vnd|đ|Đ|₫)?(?:\s+(?:luc|lúc)\s+(\d{1,2}:\d{2}(?::\d{2})?[,\s]+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}[,\s]+\d{1,2}:\d{2}(?::\d{2})?|[^\r\n.]+))?/i,
  );
  if (smsHeaderMatch) {
    if (!res.account_number) res.account_number = smsHeaderMatch[1].trim();
    if (!rawAmount) rawAmount = smsHeaderMatch[3].trim();
  }

  if (!rawAmount) {
    const m = header.match(
      /(?:giao d[iị]ch m[oớ]i nh[aấ]t|latest transaction)[:\s]*((?:ghi c[oó]|ghi n[oợ]|credit|debit)?[:\s]*[+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
    );
    if (m) rawAmount = m[1];
  }
  if (!rawBalance) {
    const m =
      cleanText.match(
        /(?:s[oố] d[uư] m[oớ]i(?: c[uủ]a t[aà]i kho[aả]n tr[eê]n)? l[aà]|updated account balance)[:\s]*([0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
      ) ||
      cleanText.match(/(?:s[oố]\s*d[uư]|so\s*du|\bSD)\s*[:\s]*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9][0-9.,]*)\s*(?:đ|vnd|d)?/i);
    if (m) rawBalance = m[1];
  }
  if (!res.description) {
    const m =
      cleanText.match(/(?:n[oộ]i dung giao d[iị]ch|content)[^\n\r:]{0,10}[:\t]([^\n\r]+)/i) ||
      cleanText.match(/(?:\.\s*|\n|(?:[0-9]|VND|vnd|đ|Đ|₫)\s+)GD\s*:\s*(?![+-]\s*\d)([^\n\r]+)/i);
    if (m) res.description = m[1].replace(/\s*\.\s*$/, '').trim();
  }

  if (!res.account_number) {
    const accMatch =
      cleanText.match(/(?:t[aà]i kho[aả]n|tai khoan|account|updates your)\s*(?:s[oố]|no\.?)?[:\s]*([0-9]{6,16})/i) ||
      cleanText.match(/([0-9]{6,16})\s*(?:account|c[uủ]a Qu[yý] kh[aá]ch)/i);
    if (accMatch) res.account_number = accMatch[1].trim();
  }

  const gdMatch = (res.description || cleanText).match(/\bGD\s+([0-9A-Za-z]{6,30})\b/);
  if (gdMatch) {
    res.reference_code = gdMatch[1];
  } else if (res.description) {
    const ckRefMatch = res.description.match(/(?:^|\bCK\s*,\s*)(\d{8,20})-\d{9,12}-/i);
    if (ckRefMatch) res.reference_code = ckRefMatch[1];
  }

  const timeMatch = (res.description || cleanText).match(/\b(\d{2})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})\b/);
  if (timeMatch) {
    const [, p1, p2, p3, hh, mm, ss] = timeMatch;
    let day = Number(p1);
    let month = Number(p2);
    const year = 2000 + Number(p3);
    if (month > 12 && day <= 12) [day, month] = [month, day];
    res.transaction_date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hh}:${mm}:${ss}+07:00`;
  } else {
    res.transaction_date = parseVnDateTimeToIso(smsHeaderMatch?.[4] || cleanText);
  }

  if (res.description) {
    const senderMatch = res.description.match(/^([A-Z\s]{3,60}?)\s+(?:CHUYEN TIEN|CHUYEN KHOAN|CK|THANH TOAN|GD)\b/i);
    if (
      senderMatch &&
      !/^(?:ACB|MB|VCB|TCB|TPB|VPB|BIDV|TIMO|NGAN HANG|CHUYEN TIEN|CHUYEN KHOAN|THANH TOAN|NAP TIEN|RUT TIEN|HOA DON|DON HANG|MUA HANG|GUI TIEN|NHAN TIEN)$/i.test(
        senderMatch[1].trim(),
      )
    ) {
      res.sender_name = senderMatch[1].replace(/,\s*$/, '').trim();
    }
  }

  const signedAmount = rawAmount?.match(/[+-]\s*[0-9][0-9.,]*/)?.[0];
  const parsedAmt = parseNumericVnd(signedAmount || rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;
  res.transaction_type = parsedAmt.direction || 'credit';
  res.order_id = extractOrderId(res.description, customPrefixes) || extractOrderId(cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function parseTimoEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('TIMO', 'Timo');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);

  const accMatch =
    cleanText.match(/(?:T[aà]i kho[aả]n|Tai khoan)\s+([A-Za-z0-9\s]{3,25}?)\s+v[uừ]a\s+(?:t[aă]ng|gi[aả]m)/i) ||
    cleanText.match(/(?:TK|T[aà]i kho[aả]n|Tai khoan)[:\s]*([0-9]{6,16})/i);
  if (accMatch) res.account_number = accMatch[1].trim();

  const timoAmountMatch =
    cleanText.match(/(?:v[uừ]a\s+)?t[aă]ng\s+([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)\b/i) ||
    cleanText.match(/(?:v[uừ]a\s+)?(?:gi[aả]m|tr[uừ])\s+([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)\b/i) ||
    cleanText.match(/(?:s[oố] ti[eề]n|amount)[:\s]*([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i);

  if (!timoAmountMatch) {
    return res;
  }

  const parsedAmt = parseNumericVnd(timoAmountMatch[1]);
  res.amount = parsedAmt.amount;
  res.transaction_type = /gi[aả]m|tr[uừ]/i.test(timoAmountMatch[0])
    ? 'debit'
    : parsedAmt.direction || 'credit';

  const balMatch = cleanText.match(/(?:s[oố] d[uư] hi[eệ]n t[aạ]i|s[oố] d[uư] sau giao d[iị]ch)[:\s]*([0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i);
  if (balMatch) {
    const pb = parseNumericVnd(balMatch[1]);
    res.balance_after = pb.amount > 0 ? pb.amount : null;
  }

  const descMatch = cleanText.match(/(?:m[oô] t[aả]|mo ta|n[oộ]i dung giao d[iị]ch|n[oộ]i dung|l[oờ]i nh[aắ]n)[^\n\r:]{0,10}[:\t]([^\n\r]+)/i);
  if (descMatch) {
    res.description = descMatch[1].replace(/\s*\.\s*$/, '').trim();
  }

  const ftMatch = (res.description || cleanText).match(/\b(FT[A-Z0-9]{6,40})\b/i);
  if (ftMatch) res.reference_code = ftMatch[1];

  const timeMatch = cleanText.match(
    /\b(?:v[aà]o|vao)\s+(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/i,
  );
  if (timeMatch) {
    const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = timeMatch;
    res.transaction_date = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }

  res.order_id = extractOrderId(res.description, customPrefixes) || extractOrderId(cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function detectGenericBank(sender: string, subject: string, text: string): { code: string; name: string } {
  const headerProbe = `${sender} ${subject}`;

  const patterns: Array<[RegExp, string, string]> = [
    [/\b(CAKE(?:\s+BANK|\s+BY\s+VPBANK)?)\b/i, 'CAKE', 'CAKE'],
    [/\b(TIMO(?:\s+BANK|\s+DIGITAL\s+BANK)?)\b/i, 'TIMO', 'Timo'],
    [/\b(VCB|VIETCOMBANK)\b/i, 'VCB', 'Vietcombank'],
    [/\b(MBBANK|MB BANK|\bMB\b)\b/i, 'MB', 'MBBank'],
    [/\b(TCB|TECHCOMBANK)\b/i, 'TCB', 'Techcombank'],
    [/\b(ACB)\b/i, 'ACB', 'ACB'],
    [/\b(TPB|TPBANK)\b/i, 'TPB', 'TPBank'],
    [/\b(VPB|VPBANK)\b/i, 'VPB', 'VPBank'],
    [/\b(BIDV)\b/i, 'BIDV', 'BIDV'],
    [/\b(ICB|VTB|CTG|VIETINBANK)\b/i, 'ICB', 'VietinBank'],
    [/\b(STB|SACOMBANK)\b/i, 'STB', 'Sacombank'],
    [/\b(VIB)\b/i, 'VIB', 'VIB'],
    [/\b(MSB)\b/i, 'MSB', 'MSB'],
    [/\b(HDB|HDBANK)\b/i, 'HDB', 'HDBank'],
    [/\b(SHB)\b/i, 'SHB', 'SHB'],
    [/\b(VBA|AGRIBANK)\b/i, 'VBA', 'Agribank'],
    [/\b(OCB)\b/i, 'OCB', 'OCB'],
    [/\b(LPB|LPBANK|LIENVIETPOSTBANK)\b/i, 'LPB', 'LPBank'],
    [/\b(SEAB|SEABANK)\b/i, 'SEAB', 'SeABank'],
    [/\b(EIB|EXIMBANK)\b/i, 'EIB', 'Eximbank'],
    [/\b(HSBC(?:\s+VIETNAM)?)\b/i, 'HSBC', 'HSBC'],
    [/\b(MOMO)\b/i, 'MOMO', 'MoMo'],
    [/\b(VIETTEL\s*MONEY)\b/i, 'VTLMONEY', 'ViettelMoney'],
    [/\b(VNPT\s*MONEY)\b/i, 'VNPTMONEY', 'VNPTMoney'],
  ];

  for (const [re, code, name] of patterns) {
    if (re.test(headerProbe)) return { code, name };
  }
  const foundHeader = findBank(sender) || findBank(subject);
  if (foundHeader) return { code: foundHeader.code, name: foundHeader.shortName };

  // Match the bank appearing earliest BEFORE transfer description so recipient banks in ND: (e.g. "-TPB;" or "toi VPBank") never hijack sender bank
  const preDescProbe =
    text.split(/(?:\|ND|\bND|N[oộ]i\s+dung|Noi\s+dung|L[oờ]i\s+nh[aắ]n|Loi\s+nhan|M[oô]\s+t[aả])\s*:/i)[0] ||
    text;
  for (const probe of [preDescProbe, text]) {
    let bestHit: { idx: number; code: string; name: string } | null = null;
    for (const [re, code, name] of patterns) {
      const m = re.exec(probe);
      if (m && (bestHit === null || m.index < bestHit.idx)) {
        bestHit = { idx: m.index, code, name };
      }
    }
    if (bestHit) return { code: bestHit.code, name: bestHit.name };
  }

  return { code: 'OTHER', name: sender || 'Ngân hàng' };
}

const NON_TRANSACTION_NOTICE_RE = new RegExp(
  [
    // Promotions, cashback rates/caps, card marketing CTAs, vouchers, ads, loan/credit offers, loyalty/gamification, system maintenance
    'uu dai|khuyen mai|mo the|hoan tien len den|khong phai giao dich|flash\\s+sale|san\\s+ve|than\\s+so\\s+hoc|mo\\s+khoa\\s+van\\s+menh',
    '(?:duoc\\s+)?hoan(?:\\s+tien)?\\s+\\d{1,3}\\s*%|(?:hoan(?:\\s+tien)?|giam(?:\\s+gia)?|thuong|tang|nhan)\\s+(?:toi\\s+da|len\\s+den|toi|den)\\b',
    '(?:-\\s*)?\\b(?:toi\\s+da|len\\s+den|giam\\s+den)\\s+[0-9]{1,3}(?:[.,][0-9]{3})*\\s*(?:dong|d|vnd)\\b',
    '[0-9]{1,3}(?:[.,][0-9]{3})+\\s*(?:dong|d|vnd)\\s*\\/\\s*(?:thang|tuan|ngay|nam|ky|luot|hoa\\s+don|don)\\b',
    '\\b(?:kham\\s+pha|dang\\s+ky|tham\\s+gia|mo|san|trai\\s+nghiem|xem|chuyen\\s+khoan)\\s+ngay\\b|\\b(?:xem\\s+)?chi\\s+tiet\\s+tai\\b',
    '\\b(?:xai|chi\\s+tieu|dung|quet)\\s+the\\b[^.\\n]{0,80}\\b(?:de\\s+duoc\\s+hoan|nhan\\s+hoan|moi\\s+ngay)\\b',
    '\\bcho\\s+(?:hoa\\s+don|don(?:\\s+hang)?)\\s+tu\\s+[0-9]{1,3}(?:[.,][0-9]{3})*\\s*(?:dong|d|vnd)\\b',
    'tang ban|nhan ngay|giam ngay|nhan qua (?:khi|ngay|tu)|vao app (?:de|nhan)|starpoint|tich diem|doi qua|\\bvoucher\\b|the qua|ma giam gia|co hoi trung|han muc vay|vay nhanh|mo vi tra sau',
    'nang\\s+cap\\s+he\\s+thong|bao\\s+tri(?:\\s+he\\s+thong)?|gian\\s+doan\\s+giao\\s+dich',
    '(?:giao dich|thanh toan).*dang cho (?:xu ly|xac nhan|xac thuc)|ma otp|\\botp(?: (?:cua|cho)|[: ]+\\d{4,8}\\b)|ma xac thuc|bi tu choi|khong thanh cong|bi huy|that bai|\\b(?:declined|unsuccessful)\\b',
    // Bill-due reminders, unpaid call-to-action notices, payment requests, statements
    'den (?:ky|han) thanh toan|(?:sap|qua) (?:den )?han(?: thanh toan)?|han thanh toan',
    'chua thanh toan|(?:cham|nhan|bam|click) de thanh toan|thanh toan ngay|dong tien ngay|vui long thanh toan|hay thanh toan',
    'nhac (?:nho )?(?:thanh toan|dong tien|tra no|lich thanh toan|ban tra)|(?:yeu cau|de nghi) (?:chuyen tien|thanh toan)',
    'thong bao (?:hoa don|cuoc|tien (?:dien|nuoc|mang|internet))',
    'hoa don\\b[^.\\n]{0,80}\\b(?:thang nay|ky nay|da co|can thanh toan|phai thanh toan|cua ban la)',
    'so tien (?:can|phai) thanh toan|ky sao ke|sao ke the|du no (?:cuoi ky|toi thieu|the)|thanh toan toi thieu',
    // Failed / cancelled / insufficient balance notices
    '(?:giao dich|thanh toan|chuyen tien|chuyen khoan) (?:that bai|khong thanh cong|bi huy|bi tu choi)',
    'khong du so du|so du khong du',
  ].join('|'),
  'i',
);

const STRONG_BALANCE_SIGNAL_RE =
  /(?:sd tk|\bsd(?:\s+kha\s+dung)?\s*:\s*[0-9]|so du (?:tk|moi|cuoi|hien tai|sau giao dich|kha dung)|giao dich moi nhat|\bgd\s*:\s*[+-]|\bps\s*:\s*[+-]|[+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+\s*(?:vnd|d)\b|(?:(?:vua|da) nhan(?: duoc)?|nhan tien thanh cong|nap tien thanh cong|chuyen tien thanh cong|thanh toan thanh cong|giao dich[^\n.]{0,40}thanh cong)\s*:?\s*[+-]?\s*[0-9])/i;

const UNSIGNED_TX_CONTEXT_RE =
  /(?:(?:vua|da) nhan|nhan duoc|nhan tien|cong tien|nap tien|ghi co|chuyen tien|chuyen khoan|(?:vua|da) chuyen|thanh toan thanh cong|giao dich thanh cong|(?:vua|da) thanh toan|rut tien|tru tien|ghi no|hoan tien thanh cong|bien dong|so du|\b(?:tk|stk|sd|gd|ps|nd)\b|tai khoan|\bcredit\b|\bdebit\b)/i;

const UNSIGNED_VND_RE =
  /(?<![A-Za-z0-9_=-])([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?)\s*(?:VND|vnd|đ|Đ|₫)(?![A-Za-z0-9_=-])/gi;

const CAP_OR_MIN_PREFIX_RE =
  /(?:toi\s+da|len\s+den|len\s+toi|(?:hoa\s+)?don\s+tu|chi\s+tu|gia\s+tu|han\s+muc(?:\s+len\s+den)?)\s*[:-]?\s*$/i;

const PERIODIC_RATE_SUFFIX_RE =
  /^\s*\/\s*(?:thang|tuan|ngay|nam|ky|luot|hoa\s+don|don|nguoi|the)\b/i;

function extractUnsignedVndAmount(clean: string): string | null {
  for (const m of clean.matchAll(UNSIGNED_VND_RE)) {
    const idx = m.index ?? 0;
    const prefix = foldVietnamese(clean.slice(Math.max(0, idx - 32), idx));
    const suffix = foldVietnamese(clean.slice(idx + m[0].length, idx + m[0].length + 24));
    if (CAP_OR_MIN_PREFIX_RE.test(prefix) || PERIODIC_RATE_SUFFIX_RE.test(suffix)) {
      continue;
    }
    return m[1];
  }
  return null;
}

export function isExplicitNonTransactionNotice(subject: string, text: string): boolean {
  const clean = normalizePushNotificationText(stripNoiseForBankParsing(decodeHtmlEntities(text || '')));
  const foldedClean = foldVietnamese(clean);
  const foldedNoticeProbe =
    foldedClean.split(/(?:\|nd|\bnd|noi\s+dung(?:\s+giao\s+dich)?|loi\s+nhan|mo\s+ta)\s*:/i)[0] ||
    foldedClean;
  const foldedHeaderAndNotice = `${foldVietnamese(subject || '')} ${foldedNoticeProbe}`;
  return NON_TRANSACTION_NOTICE_RE.test(foldedHeaderAndNotice) && !STRONG_BALANCE_SIGNAL_RE.test(foldedClean);
}

function parseGenericBankContent(
  sender: string,
  subject: string,
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const rawClean = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const clean = normalizePushNotificationText(stripNoiseForBankParsing(rawClean));
  const { code, name } = detectGenericBank(sender, subject, clean);
  const res = emptyResult(code, name);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  const foldedClean = foldVietnamese(clean);
  const strippedFoldedClean = stripCardProductNames(foldedClean);
  const foldedNoticeProbe =
    foldedClean.split(/(?:\|nd|\bnd|noi\s+dung(?:\s+giao\s+dich)?|loi\s+nhan|mo\s+ta)\s*:/i)[0] ||
    foldedClean;
  const strippedNoticeProbe = stripCardProductNames(foldedNoticeProbe);

  if (isExplicitNonTransactionNotice(subject, clean)) {
    return res;
  }

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('sotien') && !k.includes('sotienphi')) rawAmount = val;
    else if (k.includes('taikhoannhan') || k.includes('taikhoannguon') || k.includes('sotaikhoan')) {
      const m = val.match(/[0-9]{6,16}/);
      if (m) res.account_number = m[0];
    } else if (k.includes('magiaodich') || k.includes('solenhgiaodich') || k === 'refno') {
      res.reference_code = val.trim();
    } else if (k.includes('noidung') || k.includes('mota') || k === 'content') {
      res.description = val.trim();
    } else if (k.includes('sodu')) {
      rawBalance = val;
    }
  }

  // A labelled amount can match before the VND-prefix rule. Infer the card
  // direction from the notice itself, never from a transfer memo.
  const hsbcCharge = code === 'HSBC' &&
    /\b(?:thanh toan (?:bang|qua) the|the [^.;\n|]{0,100}\b(?:vua|da) (?:(?:duoc )?su dung tai|thuc hien giao dich)|card [^.;\n|]{0,80}\b(?:was|has been) charged)\b/.test(foldedNoticeProbe);
  let cardPayment = hsbcCharge;
  if (!rawAmount) {
    const hasUnsignedTxContext = UNSIGNED_TX_CONTEXT_RE.test(strippedFoldedClean);
    const preDescRaw =
      clean.split(
        /(?:\|ND|\bND|N[oộ]i\s+dung|Noi\s+dung|L[oờ]i\s+nh[aắ]n|Loi\s+nhan|M[oô]\s+t[aả]|(?:\.\s*|(?:[0-9]|VND|vnd|đ|Đ|₫)\s+)GD)\s*:/i,
      )[0] || clean;
    // A reference such as "Mã giao dịch VND123456" alone is not a charge.
    const hasPaymentContext = /thuc hien giao dich|(?:da|vua) (?:thanh toan|chi tieu)|thanh cong|\b(?:the|card)\b/i.test(foldedNoticeProbe);
    const prefixAmount = hasPaymentContext && preDescRaw.match(
      /(?:giao\s+d[iị]ch|thanh\s+to[aá]n|chi\s+ti[eê]u)(?:\s+th[aà]nh\s+c[oô]ng)?[\s:]*(?:VND|VNĐ)\s*([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{4,12})(?:$|[\s|;]|[.,](?:\s|$))/i,
    );
    const matchAmountIn = (probe: string): string | null => {
      const hit =
        // 1. Explicit labeled or verb-anchored transaction amount (require sign for bare GD: so description tokens starting with digits cannot hijack)
        probe.match(
          /(?:\bGD\s+m[oớ]i|\bGD\s*:\s*(?=[+-])|\bPS\b|\bso tien\b|\bs[oố] ti[eề]n\b|\bbi[eế]n d[oộ]ng\b|\bbien dong\b|\bgiao d[iị]ch m[oớ]i nh[aấ]t\b|\bgiao dich moi nhat\b|(?:v[uừ]a|vua|đ[aã]|da)\s+(?:t[aă]ng|tang|gi[aả]m|giam|tr[uừ]|tru|c[oộ]ng|cong))[:\s]*([+-]?\s*(?:[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{4,12}(?:[.,][0-9]{1,2})?))\s*(?:VND|vnd|đ|Đ|₫|d)?(?![A-Za-z0-9_=-])/i,
        ) ||
        // 2. Signed amount with mandatory currency or thousand-separators (never matches +84988888888 phone numbers or -3D tokens)
        probe.match(
          /(?<![A-Za-z0-9_=-])([+-]\s*(?:[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{4,12}(?:[.,][0-9]{1,2})?))\s*(?:VND|vnd|đ|Đ|₫|\s+d)(?![A-Za-z0-9_=-])/i,
        ) ||
        probe.match(
          /(?<![A-Za-z0-9_=-])([+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?)(?![0-9.,A-Za-z_=-])/i,
        );
      if (hit) return hit[1];
      if (prefixAmount) {
        cardPayment = true;
        return prefixAmount[1];
      }
      if (hsbcCharge) {
        const charge = foldedNoticeProbe.match(/\b(?:charged|so tien)\s*:?\s*vnd\s*([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,12})(?:$|[\s|;]|[.,](?:\s|$))/) ||
          foldedNoticeProbe.match(/\bcharged\s+([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]{4,12})\s*vnd\b/);
        if (charge) return charge[1];
      }
      return hasUnsignedTxContext ? extractUnsignedVndAmount(probe) : null;
    };
    rawAmount = matchAmountIn(preDescRaw) || (preDescRaw !== clean ? matchAmountIn(clean) : null);
  }

  if (!rawBalance) {
    const bm = clean.match(
      /(?:SD(?:\s+kh[aả]\s+d[uụ]ng|\s+kha\s+dung)?|s[oố]\s*d[uư](?:\s+cu[oố]i|\s+m[oớ]i|\s+hi[eệ]n\s+t[aạ]i|\s+sau\s+giao\s+d[iị]ch|\s+kh[aả]\s+d[uụ]ng)?|so\s*du(?:\s+cuoi|\s+moi|\s+hien\s+tai|\s+kha\s+dung)?)(?:\s+c[uủ]a\s+t[aà]i\s+kho[aả]n\s+[^\n\r:]{1,40}?)?(?:\s+l[aà]\b)?[:\s]*([0-9]{1,3}(?:[.,][0-9]{3})+)\s*(?:VND|vnd|đ|Đ|₫|d)?/i,
    );
    if (bm) rawBalance = bm[1];
  }

  if (!res.account_number) {
    const am = clean.match(
      /(?:SD\s+TK|S[oố]\s+d[uư]\s+TK|So\s+du\s+TK|TK|STK|T[aà]i\s+kho[aả]n|Tai\s+khoan|account)(?:\s+(?:thanh\s+to[aá]n|thanh\s+toan|VCB|Vietcombank|MBBank|MB|TCB|Techcombank|ACB|TPB|TPBank|VPB|VPBank|BIDV|VietinBank|CTG|ICB|STB|Sacombank|VIB|MSB|HDB|HDBank|SHB|Agribank|VBA|OCB|LPB|LPBank|SeABank|Eximbank))?(?:\s*:\s*|\s+)([0-9]{1,8}[xX*]{2,12}[0-9]{2,10}|[xX*]{2,12}[0-9]{2,12}|[0-9]{6,19})/i,
    );
    if (am) {
      res.account_number = am[1];
    } else {
      const potMatch = clean.match(
        /(?:S[oố]\s+d[uư]\s+)?t[aà]i\s+kho[aả]n\s+([^\n\r:.]{2,35}?)\s+(?:v[uừ]a|vua)\s+(?:t[aă]ng|tang|gi[aả]m|giam)/i,
      );
      if (
        potMatch &&
        !/^(?:c[uủ]a\s+b[aạ]n|cua\s+ban|thanh\s+to[aá]n|thanh\s+toan|ch[ií]nh|chinh)$/i.test(
          potMatch[1].trim(),
        )
      ) {
        res.account_number = potMatch[1].trim();
      }
    }
  }

  if (!res.account_number) {
    const card = clean.match(/(?:th[eẻ](?:\s+t[ií]n\s+d[uụ]ng)?(?:\s+HSBC)?(?:\s+c[uủ]a\s+qu[yý]\s+kh[aá]ch)?(?:\s+s[oố])?|card(?:\s+ending(?:\s+in)?)?)[\s:]+([0-9]{0,8}[X*]{1,16}[0-9]{3,6})\b/i);
    if (card) res.account_number = card[1].toUpperCase();
  }

  const vcbNapasMatch = clean.match(
    /\bRef[:\s]+([A-Za-z0-9_-]{4,36})\.(.+?)\.(20\d{6})\.(\d{6})\.([A-Za-z0-9_-]{3,28})\.([^.\n\r]{2,60}?)(?:\.(\d{6}))?(?=\r|\n|$)/im,
  );
  const mbvcbRefMatch = !vcbNapasMatch
    ? clean.match(/\bRef[:\s]+MBVCB\.(\d+)\.([A-Za-z0-9]+)\.([^\n\r]+)/i)
    : null;

  if (vcbNapasMatch) {
    if (!res.reference_code) res.reference_code = vcbNapasMatch[1];
    if (!res.description) res.description = vcbNapasMatch[2].trim();
    if (!res.sender_account) res.sender_account = vcbNapasMatch[5].trim();
    if (!res.sender_name) res.sender_name = vcbNapasMatch[6].trim();
    if (!res.sender_bank && vcbNapasMatch[7]) {
      res.sender_bank = findBank(vcbNapasMatch[7])?.shortName || vcbNapasMatch[7];
    }
  } else if (mbvcbRefMatch) {
    if (!res.reference_code) res.reference_code = mbvcbRefMatch[2];
    if (!res.description) {
      res.description = mbvcbRefMatch[3].replace(/\.?CT\s+tu\b.*$/i, '').replace(/\s*\.\s*$/, '').trim();
    }
  }

  if (!res.description) {
    const dm =
      clean.match(/(?:\|ND|\bND|N[oộ]i dung(?: giao d[iị]ch)?|Noi dung|L[oờ]i nh[aắ]n|Loi nhan|M[oô] t[aả]|L[yý] do)[:\s]+([^\n\r|]+)/i) ||
      clean.match(/\bRef[:\s]+[A-Za-z0-9_-]{4,36}\.([^\n\r]+)/i);
    if (dm) res.description = dm[1].replace(/\s*\.\s*$/, '').trim();
  }

  if (cardPayment && !res.description) {
    const merchant = clean.match(/\b(?:t[aạ]i|at)\s+([^\n\r.|]{2,80}?)(?:\s+(?:v[aà]o|ng[aà]y|HA|on|v[oớ]i\s+s[oố]\s+ti[eề]n)\b|\s*[.,|]|$)/i);
    if (merchant) res.description = merchant[1].trim();
  }

  if (!res.reference_code) {
    const rm =
      clean.match(/\b(FT[0-9A-Za-z]{6,30})\b/i) ||
      clean.match(/\bRef[:\s]+([A-Za-z0-9_-]{4,36})/i) ||
      clean.match(/\b(?:S[oố]\s+GD|SO\s+GD|M[aã]\s+GD|Ma\s+GD|GD)[:\s]+([A-Za-z0-9_-]{5,30})/i) ||
      (res.description ? res.description.match(/^(\d{5,12})-[A-Z]{2,10};/) : null);
    if (rm) res.reference_code = rm[1].replace(/\.$/, '');
  }

  if (!res.transaction_date) {
    res.transaction_date = parseVnDateTimeToIso(clean);
  }

  const parsedAmt = parseNumericVnd(rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;

  const hasCreditCue =
    (hsbcCharge && /\b(?:refund(?:ed)?|reversed|reversal|credited)\b/.test(foldedNoticeProbe)) ||
    /(?:ghi co|\bcredit\b|(?:vua|da)\s+nhan|nhan duoc|nhan tien|cong tien|nap tien|hoan tien|tra lai|vua tang)/i.test(
      strippedNoticeProbe,
    );
  const hasDebitCue =
    /(?:ghi no|\bdebit\b|rut tien|tru tien|(?:vua|da)\s+(?:giam|tru)\b|chuyen tien di|phi dich vu|thanh toan thanh cong|(?:vua|da)\s+thanh toan|(?:ban\s+)?(?:vua|da)\s+chuyen\b|chuyen tien thanh cong)/i.test(
      strippedNoticeProbe,
    );

  if (parsedAmt.direction) {
    res.transaction_type = parsedAmt.direction;
  } else if (!hasCreditCue && (cardPayment || (hasDebitCue && !clean.includes('+')))) {
    res.transaction_type = 'debit';
  } else {
    res.transaction_type = 'credit';
  }

  if (res.amount > 0 && !res.description) {
    const noteLines = clean
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          Boolean(l) &&
          !/^(?:th[oô]ng\s+b[aá]o\b|tin\s+bi[eế]n\s+đ[oộ]ng\b)/i.test(l) &&
          !/^[+-]?\s*[0-9.,]+\s*(?:VND|vnd|đ|Đ|₫|d)?$/i.test(l) &&
          !/^(?:SD\s+TK|S[oố]\s+d[uư]\s+TK|TK|STK|T[aà]i\s+kho[aả]n|Tai\s+khoan|account)\s*:/i.test(l) &&
          !/^(?:SD|S[oố]\s+d[uư]|So\s+du)(?:\s+cu[oố]i|\s+m[oớ]i|\s+hi[eệ]n\s+t[aạ]i)?\s*:/i.test(l) &&
          !/^(?:Th[oờ]i\s+gian|Thoi\s+gian|Ng[aà]y)\s*:/i.test(l),
      );
    res.description = (
      noteLines.length > 0 && noteLines.length <= 2
        ? noteLines.join(' ')
        : clean.replace(/\s+/g, ' ').trim()
    ).slice(0, 300);
  }
  res.order_id = extractOrderId(res.description, customPrefixes) || extractOrderId(clean, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

export function parseBankEmail(input: {
  from: string;
  subject: string;
  text?: string;
  html?: string;
  customPrefixes?: string[];
}): ParsedTransactionResult {
  const from = toNfc(input.from);
  const subject = toNfc(input.subject);
  const html = toNfc(input.html);
  const text = toNfc(input.text);
  const headerProbe = `${from} ${subject}`.toLowerCase();
  const bodyProbe = (text || htmlToCleanText(html)).slice(0, 800).toLowerCase();

  if (headerProbe.includes('cake.vn') || headerProbe.includes('[cake]') || bodyProbe.includes('cake by vpbank')) {
    const cakeRes = parseCakeEmail(html, text, input.customPrefixes);
    if (cakeRes.is_transaction) return cakeRes;
  }
  if (
    headerProbe.includes('acb.com.vn') ||
    /\bacb\b/.test(headerProbe) ||
    bodyProbe.includes('acb trân trọng thông báo') ||
    /(?:^|[\r\n])\s*acb\s*:/.test(bodyProbe) ||
    /\bacb\s*:\s*tk\b/.test(bodyProbe) ||
    /\btk\s+[0-9x*]{6,19}\s*\(\s*vnd\s*\)\s*[+-]/.test(bodyProbe)
  ) {
    const acbRes = parseAcbEmail(html, text, input.customPrefixes);
    if (acbRes.is_transaction) return acbRes;
  }
  if (headerProbe.includes('timo.vn') || /\btimo\b/.test(headerProbe) || bodyProbe.includes('timo digital bank')) {
    const timoRes = parseTimoEmail(html, text, input.customPrefixes);
    if (timoRes.is_transaction) return timoRes;
  }

  return parseGenericBankContent(from, subject, html, text, input.customPrefixes);
}

export function parseBankNotification(input: {
  sender: string;
  subject?: string;
  text: string;
  customPrefixes?: string[];
}): ParsedTransactionResult {
  return parseBankEmail({
    from: input.sender,
    subject: input.subject || '',
    text: input.text,
    html: '',
    customPrefixes: input.customPrefixes,
  });
}

export function extractForwardConfirmation(
  sender: string,
  subject: string | null,
  text: string,
): ForwardConfirmationResult {
  const rawSender = sender || '';
  const addrMatch =
    rawSender.match(/<([^>]+)>/) ||
    rawSender.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  const cleanSender = (addrMatch ? addrMatch[1] : rawSender).trim().toLowerCase();
  const isGoogleSender =
    cleanSender === 'forwarding-noreply@google.com' ||
    cleanSender === 'noreply@google.com' ||
    cleanSender.endsWith('.google.com') ||
    cleanSender.endsWith('@google.com');

  const combined = `${cleanSender} ${subject || ''} ${text}`.toLowerCase();
  const hasConfirmSignal =
    combined.includes('forwarding-noreply@google.com') ||
    combined.includes('xác nhận chuyển tiếp') ||
    combined.includes('gmail forwarding confirmation') ||
    combined.includes('mail.google.com/mail/vf-') ||
    combined.includes('mail-settings.google.com/mail/vf-');

  if (!isGoogleSender || !hasConfirmSignal) {
    return { isConfirmation: false, requestedBy: null, confirmationCode: null, confirmationLink: null };
  }

  // Strictly allow official Google Mail verification links only (blocks phishing URL injection)
  const linkMatch = text.match(/(https:\/\/mail(?:-settings)?\.google\.com\/mail\/vf-[A-Za-z0-9_%+-]+)/i);
  const codeMatch =
    text.match(/(?:mã xác nhận|confirmation code|mã xác minh|verification code)[\s:]+([a-zA-Z0-9]{4,16})/i) ||
    subject?.match(/#([0-9]{3,12})/);
  const emailMatch =
    text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\s+(?:đã yêu cầu|has requested)/i) ||
    subject?.match(/(?:từ|from)\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);

  return {
    isConfirmation: true,
    requestedBy: emailMatch ? emailMatch[1].toLowerCase() : null,
    confirmationCode: codeMatch ? codeMatch[1] : null,
    confirmationLink: linkMatch ? linkMatch[1] : null,
  };
}
