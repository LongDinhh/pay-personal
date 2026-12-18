// Cloudflare typed extraction API: state + fields -> answers[field].value.
export const EXTRACTION_FIELDS = {
  is_transaction: { type: 'boolean', instructions: 'True only for a completed debit or credit balance change; false for ads, OTP, requests, reminders, failed or pending payments. Vietnamese banking notifications.' },
  is_debit: { type: 'boolean', instructions: 'True if money left the account, false if received. Transaction amount minus means debit, plus means credit. Not the balance sign. Null if unknown.' },
  amount: { type: 'number', decimals: 0, instructions: 'Absolute positive transaction amount in VND, not the balance, fee, reward or advertised amount. Null when no completed transaction.' },
  balance_after: { type: 'number', decimals: 0, instructions: 'Explicit displayed account balance (Số dư, So du, SD), including its sign. Copy the displayed balance, never subtract or add the transaction amount. Null when absent.' },
  reference_code: { type: 'text', instructions: 'Exact transaction reference code after Ma tham chieu, SO GD or Ref, excluding label. Null when absent.' },
  account_number: { type: 'text', instructions: 'Exact account identifier after Tài khoản, TK, including masked characters if present. Null when absent.' },
  description: { type: 'text', instructions: 'Exact transfer content or payment description, excluding account, balance and reference labels. Null when absent.' },
} as const;

export function buildExtractionInput(model: string, context: { sender: string; subject: string; text: string }): Record<string, unknown> {
  if (model !== '@cf/cloudflare/clairic' && model !== '@cf/cloudflare/clairic-flash') throw new Error('Unsupported extraction model');
  return { model: model.split('/').pop(), state: [context.sender && 'Sender: ' + context.sender, context.subject && 'Subject: ' + context.subject, 'Message:\n' + context.text.slice(0, 1400)].filter(Boolean).join('\n'), fields: EXTRACTION_FIELDS };
}

type Answer = { value?: unknown; valid?: boolean; complete?: boolean; confidence?: number };
type ExtractionPayload = { is_transaction: boolean; transaction_type?: 'debit' | 'credit'; amount?: number; balance_after?: number | null; reference_code?: string | null; account_number?: string | null; description?: string | null };
const signed = /^[ \t]*(?:PS:[ \t]*)?([+-])[ \t]*(?:VND[ \t]*)?[0-9]/im;
export function normalizeExtraction(raw: unknown, text: string): ExtractionPayload {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid extraction response');
  const response = raw as { answers?: Record<string, Answer>; truncated?: boolean };
  if (response.truncated || !response.answers || typeof response.answers !== 'object') throw new Error('Incomplete extraction response');
  const value = (key: string): unknown => {
    const answer = response.answers?.[key];
    if (!answer || answer.valid === false || answer.complete === false) return undefined;
    return answer.value;
  };
  const transaction = value('is_transaction');
  if (typeof transaction !== 'boolean') throw new Error('Uncertain extraction classification');
  // Confidence is not calibrated for Vietnamese banking. Conservative initial gate;
  // explicit signed amount is corroborating evidence for positive classifications only.
  const sign = text.match(signed)?.[1];
  const confidence = response.answers.is_transaction?.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1 || (confidence < 0.7 && !(transaction && sign))) throw new Error('Low extraction classification confidence');
  if (!transaction) return { is_transaction: false };
  const amount = value('amount');
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid extracted amount');
  const debit = value('is_debit');
  const direction = sign ? (sign === '-' ? 'debit' : 'credit') : typeof debit === 'boolean' ? (debit ? 'debit' : 'credit') : undefined;
  if (!direction) throw new Error('Uncertain extraction direction');
  // Check number against literal source, not model-generated arithmetic.
  const literalNumbers = [...text.matchAll(/[+-]?\s*\d[\d.,]*/g)].map(m => Number(m[0].replace(/[\s.,]/g, '')));
  if (!literalNumbers.some(n => Number.isSafeInteger(n) && Math.abs(n) === amount)) throw new Error('Extracted amount not grounded in notification');
  const balance = value('balance_after');
  const groundedText = (key: string): string | null => {
    const v = value(key);
    return typeof v === 'string' && v.trim() && text.includes(v.trim()) ? v.trim() : null;
  };
  return { is_transaction: true, transaction_type: direction, amount,
    balance_after: typeof balance === 'number' && Number.isSafeInteger(balance) && literalNumbers.includes(balance) ? balance : null,
    reference_code: groundedText('reference_code'), account_number: groundedText('account_number'), description: groundedText('description') };
}
