export const CLOSEOUT_EXPORT_LIMIT = 5000;

export interface CloseoutRow {
  id: number;
  occurred_at: string;
  source: 'email' | 'webhook';
  transaction_type: 'credit' | 'debit';
  amount: number;
  order_id: string | null;
  reference_code: string | null;
  description: string | null;
}

export interface CloseoutReport {
  account: { id: number; bank_code: string; account_number: string };
  from: string;
  to: string;
  received: number;
  spent: number;
  received_count: number;
  spent_count: number;
  total: number;
  page: number;
  limit: number;
  rows: CloseoutRow[];
}

// Inputs are wall-clock values from datetime-local, never browser-local timestamps.
export function vnWallTime(iso: string): string {
  return new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 23);
}

export function parseVnWallTime(value: string | null): string | null {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(value)) return null;
  const time = Date.parse(value + '+07:00');
  if (!Number.isFinite(time)) return null;
  const utc = new Date(time).toISOString();
  // Date.parse also accepts overflowing days (e.g. 30 February) and 24:00.
  return vnWallTime(utc).slice(0, value.length) === value ? utc : null;
}
