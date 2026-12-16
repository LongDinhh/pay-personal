import { findBank } from './banks';
import { normalizeAccountNumber } from './vietqr';

export type InternalTransferStatus = 'pending' | 'matched' | 'rejected';
export type TransferEvidence = 'counterparty_account' | 'shared_reference' | 'insufficient';

export function internalAccountIdentity(bank: string, raw: string | null): string | null {
  const code = findBank(bank)?.code;
  const account = normalizeAccountNumber(raw);
  // No aliases, masked suffixes, default accounts, or numeric coercion.
  return code && code !== 'CASH' && code !== 'OTHER' && /^\d{7,30}$/.test(account)
    ? `${code}:${account}` : null;
}

export interface TransferLeg {
  id: number;
  amount: number;
  direction: 'credit' | 'debit';
  timestamp: number;
  created: number;
  identity: string;
  description: string | null;
  reference: string | null;
  verified: boolean;
}
export interface TransferCandidate {
  debit_id: number;
  credit_id: number;
  amount: number;
  evidence: TransferEvidence;
  reason: 'unique_evidence' | 'ambiguous' | 'insufficient_evidence' | 'unverified_account';
  ready: boolean;
}

function partyMention(text: string | null, identity: string, role: 'recipient' | 'sender'): boolean {
  const folded = (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();
  const value = identity.split(':')[1];
  // Count only a complete number after a directional counterparty label.
  const pattern = role === 'recipient'
    ? /(?:^|[^a-z0-9])(?:den|toi|nguoi nhan|ben nhan|beneficiary|recipient|to)(?:\s+(?:stk|tai khoan|tk|account))?[\s:=-]+(\d{7,30})(?!\d)/g
    : /(?:^|[^a-z0-9])(?:tu|nguoi gui|ben gui|remitter|sender|from)(?:\s+(?:stk|tai khoan|tk|account))?[\s:=-]+(\d{7,30})(?!\d)/g;
  const parties = [...folded.matchAll(pattern)].map(m => m[1]);
  return parties.length > 0 && parties.every(n => n === value);
}
function sharedReference(d: TransferLeg, c: TransferLeg): boolean {
  const a = d.reference?.trim().toUpperCase(), b = c.reference?.trim().toUpperCase();
  return Boolean(a && a === b && /^[A-Z0-9-]{8,80}$/.test(a)
    && !/^0+$/.test(a) && a !== String(d.amount)
    && a !== d.identity.split(':')[1] && a !== c.identity.split(':')[1]);
}

/** Degree is computed before selecting pairs; a weaker plausible alternative still blocks automation. */
export function findTransferCandidates(
  legs: TransferLeg[], windowMs: number, rejected: ReadonlySet<string>, now: number,
): TransferCandidate[] {
  const credits = new Map<number, TransferLeg[]>();
  for (const leg of legs) if (leg.direction === 'credit') {
    const list = credits.get(leg.amount) ?? [];
    list.push(leg);
    credits.set(leg.amount, list);
  }
  const degrees = new Map<number, number>();
  const edges: {d: TransferLeg; c: TransferLeg; evidence: TransferEvidence}[] = [];
  for (const d of legs) if (d.direction === 'debit') {
    for (const c of credits.get(d.amount) ?? []) {
      if (d.identity === c.identity || Math.abs(d.timestamp-c.timestamp) > windowMs
        || rejected.has(`${d.id}:${c.id}`)) continue;
      const pairedAccount = partyMention(d.description, c.identity, 'recipient') && partyMention(c.description, d.identity, 'sender');
      const evidence = pairedAccount ? 'counterparty_account' : sharedReference(d,c) ? 'shared_reference' : 'insufficient';
      edges.push({d,c,evidence});
      if (edges.length > 2500) throw new Error('Quá nhiều cặp ứng viên; hãy thu hẹp phạm vi.');
      degrees.set(d.id,(degrees.get(d.id) ?? 0)+1);
      degrees.set(c.id,(degrees.get(c.id) ?? 0)+1);
    }
  }
  return edges.map(({d,c,evidence}) => {
    const reason = degrees.get(d.id) !== 1 || degrees.get(c.id) !== 1 ? 'ambiguous'
      : evidence === 'insufficient' ? 'insufficient_evidence'
      : !d.verified || !c.verified ? 'unverified_account' : 'unique_evidence';
    return {
      debit_id:d.id, credit_id:c.id, amount:d.amount, evidence, reason,
      ready: reason === 'unique_evidence' && Math.max(d.timestamp,c.timestamp,d.created,c.created) <= now-windowMs,
    };
  });
}
