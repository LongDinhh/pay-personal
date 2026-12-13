import { CLOSEOUT_EXPORT_LIMIT, parseVnWallTime, vnWallTime } from '../shared/closeout';
import type { CloseoutReport, CloseoutRow } from '../shared/closeout';

type Account = CloseoutReport['account'];
type Totals = Pick<CloseoutReport, 'received' | 'spent' | 'received_count' | 'spent_count' | 'total'>;
type Result = [number, CloseoutReport | { error: string } | string];

function positiveInt(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const n = Number(value);
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(n) ? n : 0;
}

// Older rows can carry offsets or lack fractional seconds. Normalize before comparing
// or sorting. Never infer an account from the last digits, a memo or a payment link.
const OCCURRED = "strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(NULLIF(transaction_date, ''), created_at))";
const FILTER = `FROM transactions
  WHERE bank_code = ? AND account_number = ?
    AND source IN ('email', 'webhook') AND transaction_type IN ('credit', 'debit')
    AND amount > 0 AND exclude_from_report = 0
    AND ${OCCURRED} >= ? AND ${OCCURRED} < ?`;
const DETAILS = `SELECT id, ${OCCURRED} AS occurred_at, source, transaction_type, amount,
  order_id, reference_code, description ${FILTER}
  ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`;

function csvCell(value: string | number | null): string {
  if (typeof value === 'number') return String(value);
  const text = value ?? '';
  // Untrusted bank memos can be interpreted as formulas by spreadsheets.
  const safe = /^(?:[\s\u0000-\u001f]*[=+@-]|[\t\r\n])/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function csv(account: Account, rows: CloseoutRow[]) {
  const lines = ['ID,Thời gian (UTC+7),Ngân hàng,Số tài khoản,Tiền vào (VND),Tiền ra (VND),Nguồn,Mã đơn,Mã tham chiếu,Nội dung'];
  for (const r of rows) {
    lines.push([
      r.id, vnWallTime(r.occurred_at).replace('T', ' '), account.bank_code, account.account_number,
      r.transaction_type === 'credit' ? r.amount : 0, r.transaction_type === 'debit' ? r.amount : 0,
      r.source, r.order_id, r.reference_code, r.description,
    ].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

// Only called after admin authentication. One report row per bank event, not per order.
// The admin summary includes debits, so this must not be exposed through the staff feed.
export async function closeoutRequest(
  db: D1Database,
  { path, query }: { path: string; query: string },
): Promise<Result> {
  const params = new URLSearchParams(query);
  const accountId = positiveInt(params.get('account_id'), 0);
  const from = parseVnWallTime(params.get('from'));
  const to = parseVnWallTime(params.get('to'));
  const page = positiveInt(params.get('page'), 1);
  const limit = positiveInt(params.get('limit'), 25);
  if (!accountId || !from || !to || from >= to) {
    return [400, { error: 'Chọn tài khoản và giờ kết thúc sau giờ bắt đầu (giờ Việt Nam).' }];
  }
  if (!page || !limit || limit > 100 || !Number.isSafeInteger((page - 1) * limit)) {
    return [400, { error: 'Số trang hoặc số dòng không hợp lệ.' }];
  }
  const account = await db.prepare('SELECT id, bank_code, account_number FROM bank_accounts WHERE id = ?')
    .bind(accountId).first<Account>();
  if (!account) return [404, { error: 'Tài khoản không còn tồn tại. Hãy chọn lại.' }];
  const scope = [account.bank_code, account.account_number, from, to];
  const details = db.prepare(DETAILS);
  if (path === '/api/closeout/export.csv') {
    // Export the complete interval, not the requested UI page. Fetch one extra row to
    // reject oversize exports rather than silently returning an incomplete statement.
    const { results } = await details.bind(...scope, CLOSEOUT_EXPORT_LIMIT + 1, 0).all<CloseoutRow>();
    if (results.length > CLOSEOUT_EXPORT_LIMIT) {
      return [413, { error: 'Ca có hơn 5.000 giao dịch. Hãy thu hẹp khoảng thời gian trước khi xuất CSV.' }];
    }
    return [200, csv(account, results)];
  }

  // A D1 batch reads totals and page in the same transaction. LIMIT applies to rows only.
  const [summary, pageRows] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total,
      COUNT(CASE WHEN transaction_type = 'credit' THEN 1 END) AS received_count,
      COUNT(CASE WHEN transaction_type = 'debit' THEN 1 END) AS spent_count,
      COALESCE(SUM(CASE WHEN transaction_type = 'credit' THEN amount END), 0) AS received,
      COALESCE(SUM(CASE WHEN transaction_type = 'debit' THEN amount END), 0) AS spent
      ${FILTER}`).bind(...scope),
    details.bind(...scope, limit, (page - 1) * limit),
  ]);
  const totals = summary.results[0] as Totals;
  return [200, { account, from, to, ...totals, page, limit, rows: pageRows.results as CloseoutRow[] }];
}
