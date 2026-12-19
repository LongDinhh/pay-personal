// Card notifications are authorizations/observations, not cash transactions.
// No card number beyond the masked tail is needed.
export type CardNoticeKind = 'purchase' | 'refund' | 'repayment';
export type CardNoticeStatus = 'pending' | 'confirmed' | 'dismissed';
export interface CardNotice {
  kind: CardNoticeKind;
  last4: string;
  original_minor: number;
  currency: string;
  amount_vnd: number | null;
  available_vnd: number | null;
  occurred_at: string;
  merchant: string | null;
}
export interface CardActivity extends Omit<CardNotice, 'last4'> {
  id: number;
  card_id: string;
  status: CardNoticeStatus;
  booked_date: string | null;
  booked_amount_vnd: number | null;
  cash_tx_id: number | null;
}
export interface CardMonth {
  purchases_vnd: number;
  refunds_vnd: number;
  net_spend_vnd: number;
  repayment_vnd: number;
  pending: number;
  unresolved: number;
}
export interface CardFeed {
  app_name: string;
  bank_code: string;
}
export interface CardActivityResponse {
  month: string;
  summary: CardMonth;
  activities: CardActivity[];
  feeds: Record<string, CardFeed>;
  observations: Record<string, { amount_vnd: number; occurred_at: string }>;
  unresolved: Array<{ id: number; last4: string; reason: string; received_at: string }>;
}

const mask = /^[ \t]*(?:Thẻ|Card)[ \t]+(?:[0-9][ \t]+)?(?:[.xX*•]{4}[ \t]+){1,3}([0-9]{4})[ \t]*$/imu;
const unmasked = /^[ \t]*(?:Thẻ|Card)[ \t]+(?:[0-9][ -]?){8,15}([0-9]{4})[ \t]*$/imu;
const headline = /^([+-])[ \t]+([A-Z]{3})[ \t]+([0-9,.]{1,18})(?:\/VND[ \t]+([0-9,]{1,18}))?$/u;
const detail = /^(Chi tiêu|Hoàn tiền|Thanh toán dư nợ):[ \t]*([+-])[ \t]+([A-Z]{3})[ \t]+([0-9,.]{1,18})[ \t]+vào[ \t]+([0-9]{2})\/([0-9]{2})\/(20[0-9]{2})[ \t]+lúc[ \t]+([0-9]{2}:[0-9]{2}:[0-9]{2})(?:[ \t]+tại[ \t]+([^\r\n]{1,120}))?$/u;
const conversion = /^Số tiền quy đổi:[ \t]+VND[ \t]+([0-9,]{1,18})$/u;
const credit = /^Hạn mức khả dụng(?: tạm tính)?:[ \t]+VND[ \t]+([0-9,]{1,18})$/u;
const units: Record<string, number> = { VND: 0, USD: 2, EUR: 2, SGD: 2, GBP: 2, AUD: 2, THB: 2, JPY: 0, KRW: 0 };
const maxMinor = 99_999_999_999;

export function validCardDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^20\d{2}-\d\d-\d\d$/.test(date)) return false;
  const d = new Date(date + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date;
}
function amountMinor(text: string, currency: string): number | null {
  const scale = units[currency];
  if (scale === undefined || !/^(?:[0-9]{1,15}|[0-9]{1,3}(?:,[0-9]{3}){1,4})(?:\.[0-9]{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.');
  if (fraction.length > scale) return null;
  const value = Number(whole + fraction.padEnd(scale, '0'));
  return Number.isSafeInteger(value) && value <= maxMinor ? value : null;
}
export function cardNoticeTail(text: string): string | null {
  const normalized = text.normalize('NFC');
  return mask.exec(normalized)?.[1] ?? unmasked.exec(normalized)?.[1] ?? null;
}

// Each observed shortcut notification begins with its own amount header.
const cardBoundary = /(?=^[ \t]*[+-][ \t]+[A-Z]{3}[ \t]+[0-9,.]{1,18}(?:\/VND[ \t]+[0-9,]{1,18})?[ \t]*\r?\n[ \t]*(?:Thẻ|Card)[ \t]+)/mu;
export function splitCardNotices(text: string): string[] {
  return text.split(cardBoundary).map(s=>s.trim()).filter(Boolean);
}

export function parseCardNotice(text: string): CardNotice | null {
  if (text.length > 4096) return null;
  const last4 = mask.exec(text.normalize('NFC'))?.[1];
  if (!last4) return null;
  const lines = text.normalize('NFC').trim().split(/\r?\n/).map((line) => line.trim());
  const h = headline.exec(lines[0] ?? '');
  const d = detail.exec(lines[2] ?? '');
  if (!h || !d || !mask.test(lines[1] ?? '') || lines.length < 3 || lines.length > 5) return null;
  const [, label, sign, currency, amount, day, month, year, time, merchant] = d;
  const kind = label === 'Chi tiêu' ? 'purchase' : label === 'Hoàn tiền' ? 'refund' : 'repayment';
  if (sign !== (kind === 'purchase' ? '-' : '+') || h[1] !== sign || h[2] !== currency ||
      (kind === 'repayment' && currency !== 'VND') || (kind !== 'repayment' && !merchant?.trim()) ||
      (merchant && (/[\p{C}]/u.test(merchant) || /(?:[0-9][ -]?){12,}/.test(merchant)))) return null;
  const original_minor = amountMinor(amount, currency);
  if (!original_minor || amountMinor(h[3], currency) !== original_minor) return null;
  const date = `${year}-${month}-${day}`;
  if (!validCardDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return null;
  const converted = conversion.exec(lines[3] ?? '');
  const amount_vnd = currency === 'VND' ? original_minor : converted ? amountMinor(converted[1], 'VND') : null;
  if ((converted && (currency === 'VND' || !amount_vnd)) ||
      (h[4] !== undefined && (currency === 'VND' || !amount_vnd || amountMinor(h[4], 'VND') !== amount_vnd))) return null;
  const limitLine = lines[converted ? 4 : 3];
  const limit = credit.exec(limitLine ?? '');
  const available_vnd = limit ? amountMinor(limit[1], 'VND') : null;
  if ((limitLine && (!limit || available_vnd === null)) || lines.length > (converted ? 5 : 4)) return null;
  return {
    kind, last4, original_minor, currency, amount_vnd, available_vnd,
    occurred_at: new Date(`${date}T${time}+07:00`).toISOString(),
    merchant: merchant?.trim() || null,
  };
}
export function formatCardOriginal(amount: number, currency: string): string {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency }).format(amount / 10 ** (units[currency] ?? 0));
}
