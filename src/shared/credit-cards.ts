// Cycle calculations adapted from trunghieuth10, Pay Personal PR #5 (961ebfa,
// src/shared/credit-cards.ts). Only the manual snapshots below are supported:
// card suffixes must never be used to match or mutate a bank transaction.
export interface Installment {
  title: string;
  total_amount: number;
  total_months: number;
  paid_months: number;
  start_date: string;
}

export interface CreditCard {
  issuer: string;
  nickname: string;
  last4: string;
  credit_limit: number;
  statement_day: number;
  payment_due_day: number;
  statement_month: string;
  billed_amount: number;
  unbilled_amount: number;
  installments: Installment[];
}

export interface CreditCardRecord {
  id: string;
  revision: string;
  card: CreditCard;
}

export const MAX_PLANS = 16;
export const MAX_AMOUNT = 99_999_999_999;
const dayMs = 86_400_000;

export function todayVN(now = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

function clampDayOfMonth(year: number, monthIndex0: number, day: number): string {
  const lastDay = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex0, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function latestStatementMonth(statementDay: number, now = new Date()) {
  const today = todayVN(now);
  const [y, m] = today.split('-').map(Number);
  const month = today < clampDayOfMonth(y, m - 1, statementDay) ? m - 2 : m - 1;
  return clampDayOfMonth(y, month, statementDay).slice(0, 7);
}

// Anchor to the manually entered statement. A past due date must not roll
// forward, or an overdue balance would look as if it belonged to a new cycle.
export function statementCycle(card: CreditCard, now = new Date()) {
  const [y, m] = card.statement_month.split('-').map(Number);
  const statementDate = clampDayOfMonth(y, m - 1, card.statement_day);
  const sameMonthDue = clampDayOfMonth(y, m - 1, card.payment_due_day);
  const dueDate = sameMonthDue > statementDate ? sameMonthDue : clampDayOfMonth(y, m, card.payment_due_day);
  return {
    statementDate, dueDate,
    daysUntilDue: (Date.parse(dueDate) - Date.parse(todayVN(now))) / dayMs,
    nextStatementDate: clampDayOfMonth(y, m, card.statement_day),
  };
}

// Preserve the original day across short months, and the exact VND total.
// Any remainder is distributed one đồng at a time to the first installments.
export function installmentSchedule(plan: Installment) {
  const [y, m, d] = plan.start_date.split('-').map(Number);
  const base = Math.floor(plan.total_amount / plan.total_months);
  const remainder = plan.total_amount % plan.total_months;
  return Array.from({ length: plan.total_months }, (_, i) => ({
    date: clampDayOfMonth(y, m - 1 + i, d),
    amount: base + Number(i < remainder),
    paid: i < plan.paid_months,
  }));
}

function fields(raw: unknown, allowed: string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).some((key) => !allowed.includes(key))) {
    throw Error('Chỉ nhập các trường được yêu cầu. Không nhập số thẻ đầy đủ hoặc mã bảo mật.');
  }
  return raw as Record<string, unknown>;
}

function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 60 ||
      !/\p{L}/u.test(value) || /[\p{C}]/u.test(value) || (value.match(/\p{N}/gu) || []).length > 2) {
    throw Error('Tên cần có chữ, tối đa 60 ký tự và không quá 2 chữ số. Không nhập số thẻ hoặc mã bảo mật.');
  }
  return value.trim();
}

function integer(value: unknown, name: string, min: number, max = MAX_AMOUNT) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw Error(name + ' phải là số nguyên từ ' + min + ' đến ' + max.toLocaleString('vi-VN') + '.');
  }
  return value;
}

function parsePlan(input: unknown): Installment {
  const plan = fields(input, ['title', 'total_amount', 'total_months', 'paid_months', 'start_date']);
  const start = plan.start_date;
  if (typeof start !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(start) ||
      !Number.isFinite(Date.parse(start)) || new Date(start).toISOString().slice(0, 10) !== start) {
    throw Error('Ngày đến hạn kỳ đầu không hợp lệ.');
  }
  const months = integer(plan.total_months, 'Số kỳ', 1, 120);
  return {
    title: label(plan.title), start_date: start, total_months: months,
    paid_months: integer(plan.paid_months, 'Số kỳ đã trả', 0, months),
    total_amount: integer(plan.total_amount, 'Tổng trả góp', months),
  };
}

// Shared by the form (validate before sending) and the admin-only Worker.
export function parseCreditCard(input: unknown, now = new Date()): CreditCard {
  const card = fields(input, [
    'issuer', 'nickname', 'last4', 'credit_limit', 'statement_day', 'payment_due_day',
    'statement_month', 'billed_amount', 'unbilled_amount', 'installments',
  ]);
  if (typeof card.last4 !== 'string' || !/^[0-9]{4}$/.test(card.last4)) {
    throw Error('Chỉ nhập đúng 4 số cuối của thẻ.');
  }
  const statementDay = integer(card.statement_day, 'Ngày chốt sao kê', 1, 31);
  if (typeof card.statement_month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(card.statement_month) ||
      card.statement_month > latestStatementMonth(statementDay, now)) {
    throw Error('Hãy chọn tháng đã chốt sao kê.');
  }
  if (!Array.isArray(card.installments) || card.installments.length > MAX_PLANS) {
    throw Error('Mỗi thẻ có tối đa ' + MAX_PLANS + ' khoản trả góp.');
  }
  return {
    issuer: label(card.issuer), nickname: label(card.nickname), last4: card.last4,
    credit_limit: integer(card.credit_limit, 'Hạn mức', 1),
    statement_day: statementDay, payment_due_day: integer(card.payment_due_day, 'Ngày đến hạn', 1, 31),
    statement_month: card.statement_month,
    billed_amount: integer(card.billed_amount, 'Dư nợ đã chốt', 0),
    unbilled_amount: integer(card.unbilled_amount, 'Dư nợ chưa chốt', 0),
    installments: card.installments.map(parsePlan),
  };
}
