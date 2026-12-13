/** Deliberately not TransactionRecord: these are the only fields in the pilot. */
export interface StaffCredit {
  account_id: number;
  bank_code: string;
  last_four: string;
  amount: number;
  booked_at: string;
}
export interface StaffHistory {
  username: string;
  rows: StaffCredit[];
  next_before: number | null;
}
export interface StaffIdentity {
  username: string;
  must_change: boolean;
}
export interface StaffAdminUser {
  id: number;
  username: string;
  disabled_at: string | null;
  must_change: boolean;
  accounts: { account_id: number; granted_at: string }[];
  sessions: { id: number; created_at: string; expires_at: string }[];
}
