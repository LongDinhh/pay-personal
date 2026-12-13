import { VIETQR_BANKS } from './banks';
import type { BankAccountRecord, TransactionRecord } from './types';

export type CounterPayment = TransactionRecord | 'review' | null;
type Receiver = Pick<BankAccountRecord, 'bank_code' | 'account_number'>;

// A matching notification is a hint for the cashier, never a bank confirmation.
// Do not combine instalments in the browser: the server owns link settlement.
export function observeCounterPayment(
  previous: CounterPayment,
  tx: TransactionRecord,
  receiver: Receiver | null,
  amount: number,
  content: string,
): CounterPayment {
  if (previous === 'review' || previous?.id === tx.id) return previous;
  if (!receiver || !Number.isSafeInteger(tx.id) || tx.id <= 0 ||
      tx.transaction_type !== 'credit' || (tx.source !== 'email' && tx.source !== 'webhook') ||
      !Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(tx.amount) || tx.amount <= 0 ||
      !VIETQR_BANKS.some((b) => b.code === receiver.bank_code) || tx.bank_code !== receiver.bank_code ||
      !/^\d{7,}$/.test(receiver.account_number) || tx.account_number !== receiver.account_number) {
    return previous;
  }

  // Compare whole codes, including separators and leading zeros. Generic notes,
  // substrings, competing codes and amount-only bank notifications are not proof.
  const code = content.trim().toUpperCase();
  if (!/^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9][A-Z0-9_-]{2,49}$/.test(code)) return previous;
  const order = tx.order_id?.trim().toUpperCase() || '';
  const memo = tx.description?.trim().toUpperCase() || '';
  if (order !== code && memo !== code) return previous;
  if ((order && order !== code) || (memo && memo !== code)) return 'review';
  if (previous || tx.amount !== amount) return 'review';
  return tx;
}
