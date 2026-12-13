import { vi } from 'vitest';

// Link creation uses JS Date, but the payment_allocations trigger stamps paid_at
// in SQLite. On Windows those clocks can differ by a few ms. Use the ledger's
// clock for issuance only; the real trigger and receipt checks stay untouched.
export async function issueOnLedgerClock<T>(db: D1Database, issue: () => Promise<T>): Promise<T> {
  const now = await db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS issued").first<string>('issued');
  if (!now) throw new Error('Missing fixture ledger timestamp');
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(now) });
  try {
    return await issue();
  } finally {
    vi.useRealTimers();
  }
}
