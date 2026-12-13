import type { StaffAdminUser, StaffCredit, StaffHistory, StaffIdentity } from '../shared/staff';
import { generateRandomSecret, hashPasswordPbkdf2, sha256Hex, verifyPasswordPbkdf2 } from './crypto';
import { consumeActionRateLimit } from './db';

export const STAFF_COOKIE = 'pp_staff_sid';
export const STAFF_TTL_SECONDS = 12 * 3600;
const USERS = '/api/admin/staff/users';
const AUTH = '/api/staff/auth/';
const INVALID_LOGIN = 'Tên đăng nhập hoặc mật khẩu không đúng.';
const PASSWORD_HINT = 'Mật khẩu phải có từ 12 đến 128 ký tự và không chỉ gồm khoảng trắng.';
const NO_SESSION = 'Phiên thu ngân đã hết hạn. Hãy đăng nhập lại.';
const VALID_NAME = /^[a-z0-9][a-z0-9_.-]{2,47}$/;
const DUMMY_HASH = 'pbkdf2$100000$' + '0'.repeat(32) + '$' + '0'.repeat(64);

type Body = Record<string, unknown>;
type Result = [status: number, data: unknown, cookieValue?: string];
type Input = { method: string; path: string; body: Body };
const error = (status: number, message: string): Result => [status, { error: message }];
const badPassword = (p: unknown): boolean =>
  typeof p !== 'string' || p.length < 12 || p.length > 128 || !p.trim();
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

function usernameOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// An id alone is not a grant: an edited bank account must not redirect an old grant.
const CURRENT_ACCOUNT = `JOIN bank_accounts b ON b.id=g.account_id
  AND b.bank_code=g.bank_code AND b.account_number=g.account_number`;

async function adminList(db: D1Database): Promise<StaffAdminUser[]> {
  const [users, grants, sessions] = await db.batch<Record<string, unknown>>([
    db.prepare('SELECT id, username, must_change, disabled_at FROM staff_users ORDER BY username'),
    db.prepare(`SELECT g.user_id, g.account_id, g.granted_at FROM staff_account_grants g
      ${CURRENT_ACCOUNT} ORDER BY g.account_id`),
    db.prepare('SELECT user_id,id,created_at,expires_at FROM staff_sessions WHERE expires_at>? ORDER BY id')
      .bind(new Date().toISOString()),
  ]);
  return users.results.map((u) => ({
    id: Number(u.id), username: String(u.username), must_change: Boolean(u.must_change),
    disabled_at: u.disabled_at ? String(u.disabled_at) : null,
    accounts: grants.results.filter(g => g.user_id === u.id)
      .map(g => ({ account_id: Number(g.account_id), granted_at: String(g.granted_at) })),
    sessions: sessions.results.filter(s => s.user_id === u.id)
      .map(s => ({ id: Number(s.id), created_at: String(s.created_at), expires_at: String(s.expires_at) })),
  }));
}

// Called only *after* the existing admin authentication and same-origin gates.
export async function staffAdminRequest(db: D1Database, { path, method, body }: Input): Promise<Result> {
  if (method === 'GET' && path === USERS) return [200, { users: await adminList(db) }];
  if (method !== 'POST') return error(405, 'Phương thức không hợp lệ.');
  const match = path.match(/^\/api\/admin\/staff\/users\/(\d+)\/(disable|grants|reset-password|revoke)$/);
  const action = path === USERS ? 'create' : match?.[2];
  const userId = Number(match?.[1] ?? 0);
  if (!action) return error(404, 'Không tìm thấy thao tác.');
  if (action !== 'create' && (!isId(userId) || !await db.prepare(
    'SELECT 1 FROM staff_users WHERE id=? AND disabled_at IS NULL',
  ).bind(userId).first())) return error(404, 'Tài khoản không còn hoạt động.');
  const now = new Date().toISOString();
  const revoke = db.prepare('DELETE FROM staff_sessions WHERE user_id=?').bind(userId);
  if (action === 'revoke') {
    if (body.session_id === undefined) await revoke.run();
    else if (isId(body.session_id)) {
      await db.prepare('DELETE FROM staff_sessions WHERE id=? AND user_id=?').bind(body.session_id, userId).run();
    } else return error(400, 'Phiên không hợp lệ.');
  } else if (action === 'disable') {
    await db.batch([
      db.prepare('UPDATE staff_users SET disabled_at=? WHERE id=?').bind(now, userId),
      revoke, db.prepare('DELETE FROM staff_account_grants WHERE user_id=?').bind(userId),
    ]);
  } else if (action === 'reset-password') {
    if (badPassword(body.password)) return error(400, PASSWORD_HINT);
    await db.batch([
      db.prepare('UPDATE staff_users SET password_hash=?, must_change=1 WHERE id=? AND disabled_at IS NULL')
        .bind(await hashPasswordPbkdf2(String(body.password)), userId),
      revoke,
    ]);
  } else {
    const ids = body.account_ids;
    if (!Array.isArray(ids) || ids.length > 50 || !ids.every(isId) || new Set(ids).size !== ids.length) {
      return error(400, 'Chọn danh sách tài khoản không trùng lặp, tối đa 50 tài khoản.');
    }
    const selected = JSON.stringify(ids);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM bank_accounts WHERE id IN (SELECT value FROM json_each(?))')
      .bind(selected).first<number>('n');
    if (count !== ids.length) return error(400, 'Có tài khoản ngân hàng không tồn tại.');
    const add = `INSERT INTO staff_account_grants (user_id,account_id,bank_code,account_number,granted_at)
      SELECT u.id,b.id,b.bank_code,b.account_number,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM staff_users u CROSS JOIN bank_accounts b
      WHERE b.id IN (SELECT value FROM json_each(?)) AND u.disabled_at IS NULL AND `;
    if (action === 'create') {
      const username = usernameOf(body.username);
      if (!VALID_NAME.test(username)) return error(400, 'Tên đăng nhập cần 3–48 ký tự: chữ không dấu, số, dấu chấm, gạch ngang hoặc gạch dưới.');
      if (badPassword(body.password)) return error(400, PASSWORD_HINT);
      const hash = await hashPasswordPbkdf2(String(body.password));
      try {
        await db.batch([
          db.prepare('INSERT INTO staff_users (username,password_hash,created_at) VALUES (?,?,?)').bind(username, hash, now),
          db.prepare(add + 'u.username=?').bind(selected, username),
        ]);
      } catch (err) {
        if (String(err).includes('UNIQUE constraint failed: staff_users.username')) return error(409, 'Tên đăng nhập đã có người dùng.');
        throw err;
      }
      return [201, { ok: true }];
    }
    // Retained grants keep their original time; a re-grant starts from now.
    await db.batch([
      db.prepare(`DELETE FROM staff_account_grants WHERE user_id=? AND
        (account_id NOT IN (SELECT value FROM json_each(?)) OR NOT EXISTS
          (SELECT 1 FROM bank_accounts b WHERE b.id=staff_account_grants.account_id
            AND b.bank_code=staff_account_grants.bank_code AND b.account_number=staff_account_grants.account_number))`)
        .bind(userId, selected),
      db.prepare(add + 'u.id=? ON CONFLICT(user_id,account_id) DO NOTHING').bind(selected, userId),
      revoke,
    ]);
  }
  return [200, { ok: true }];
}

const LIVE_SESSION = `FROM staff_sessions s JOIN staff_users u ON u.id=s.user_id
  WHERE s.token_hash=? AND s.expires_at>? AND u.disabled_at IS NULL`;

async function history(db: D1Database, tokenHash: string, before: string | null, username: string): Promise<Result> {
  const cursor = before === null ? Number.MAX_SAFE_INTEGER : Number(before);
  if (!isId(cursor)) return error(400, 'Mốc lịch sử không hợp lệ.');
  // Re-check the actual session and grants in the query. No staff-controlled
  // account filter, bank allow-list, latest-N global feed or client-side scoping.
  const items = await db.prepare(`SELECT p.transaction_id, p.account_id, p.bank_code,
      substr(p.account_number,-4) AS last_four, p.amount, p.booked_at
    FROM staff_account_grants g ${CURRENT_ACCOUNT}
    JOIN staff_credit_proofs p ON p.account_id=g.account_id
      AND p.bank_code=g.bank_code AND p.account_number=g.account_number
    JOIN transactions t ON t.id=p.transaction_id AND t.account_number=p.account_number
      AND t.bank_code=p.bank_code AND t.transaction_date=p.booked_at AND t.amount=p.amount
    JOIN inbound_events e ON e.id=p.event_id AND e.transaction_id=t.id AND e.channel=t.source
    WHERE g.user_id=(SELECT u.id ${LIVE_SESSION} AND u.must_change=0)
      AND p.transaction_id<? AND p.booked_at>=g.granted_at AND p.received_at>=g.granted_at
      AND t.transaction_type='credit' AND t.source IN ('email','webhook') AND e.status='processed'
      AND NOT EXISTS (SELECT 1 FROM bank_accounts other WHERE other.bank_code=b.bank_code
        AND other.account_number=b.account_number AND other.id<>b.id)
    ORDER BY p.transaction_id DESC LIMIT 51`)
    .bind(tokenHash, new Date().toISOString(), cursor).all<StaffCredit & { transaction_id: number }>();
  const data: StaffHistory = {
    username,
    next_before: items.results.length > 50 ? items.results[49].transaction_id : null,
    rows: items.results.slice(0, 50).map(({ transaction_id: _, ...row }) => row),
  };
  return [200, data];
}

export async function staffRequest(
  db: D1Database,
  { method, path, body, token, ip, before }: Input & { token: string | null; ip: string; before: string | null },
): Promise<Result> {
  const tokenHash = token && /^[a-f0-9]{64}$/.test(token) ? await sha256Hex(token) : '';
  const now = new Date().toISOString();
  if (method === 'POST' && path === AUTH + 'logout') {
    if (tokenHash) await db.prepare('DELETE FROM staff_sessions WHERE token_hash=?').bind(tokenHash).run();
    return [200, { ok: true }, ''];
  }
  if (method === 'POST' && path === AUTH + 'login') {
    const limit = await consumeActionRateLimit(db, 'staff-login:' + ip, 15, 300);
    if (!limit.allowed) return error(429, 'Đã thử quá nhiều lần. Vui lòng chờ ít phút.');
    const username = usernameOf(body.username);
    if (!VALID_NAME.test(username) || badPassword(body.password)) return error(401, INVALID_LOGIN);
    const user = await db.prepare('SELECT id,password_hash,must_change FROM staff_users WHERE username=? AND disabled_at IS NULL')
      .bind(username).first<{ id: number; password_hash: string; must_change: number }>();
    const valid = await verifyPasswordPbkdf2(String(body.password), user?.password_hash || DUMMY_HASH);
    if (!valid || !user) return error(401, INVALID_LOGIN);
    const secret = generateRandomSecret('', 32);
    const expires = new Date(Date.now() + (user.must_change ? 900 : STAFF_TTL_SECONDS) * 1000).toISOString();
    const [, created] = await db.batch([
      db.prepare('DELETE FROM staff_sessions WHERE token_hash=? OR (user_id=? AND expires_at<=?)')
        .bind(tokenHash, user.id, now),
      db.prepare(`INSERT INTO staff_sessions (user_id,token_hash,created_at,expires_at)
        SELECT id,?,?,? FROM staff_users WHERE id=? AND password_hash=? AND disabled_at IS NULL`)
        .bind(await sha256Hex(secret), now, expires, user.id, user.password_hash),
    ]);
    if (!created.meta.changes) return error(401, INVALID_LOGIN);
    return [200, { username, must_change: !!user.must_change } satisfies StaffIdentity, secret];
  }
  if (!tokenHash) return error(401, NO_SESSION);
  const session = await db.prepare('SELECT u.id,u.username,u.must_change ' + LIVE_SESSION)
    .bind(tokenHash, now).first<{ id: number; username: string; must_change: number }>();
  if (!session) return error(401, NO_SESSION);
  if (method === 'GET' && path === AUTH + 'me') {
    return [200, { username: session.username, must_change: !!session.must_change } satisfies StaffIdentity];
  }
  if (method === 'POST' && path === AUTH + 'password') {
    const limit = await consumeActionRateLimit(db, 'staff-change:' + session.id, 8, 300);
    if (!limit.allowed) return error(429, 'Đã thử quá nhiều lần. Vui lòng chờ ít phút.');
    if (badPassword(body.password) || body.password === body.current_password) return error(400, PASSWORD_HINT + ' Hãy chọn mật khẩu khác.');
    const hash = await db.prepare('SELECT password_hash FROM staff_users WHERE id=?').bind(session.id).first<string>('password_hash');
    if (!hash || badPassword(body.current_password) || !await verifyPasswordPbkdf2(String(body.current_password), hash)) {
      return error(400, 'Mật khẩu hiện tại không đúng.');
    }
    const newHash = await hashPasswordPbkdf2(String(body.password));
    const [changed] = await db.batch([
      db.prepare(`UPDATE staff_users SET password_hash=?,must_change=0 WHERE id=? AND password_hash=?
        AND id=(SELECT u.id ${LIVE_SESSION})`).bind(newHash, session.id, hash, tokenHash, new Date().toISOString()),
      db.prepare(`DELETE FROM staff_sessions WHERE user_id=? AND EXISTS
        (SELECT 1 FROM staff_users WHERE id=? AND password_hash=?)`).bind(session.id, session.id, newHash),
    ]);
    return changed.meta.changes ? [200, { ok: true }, ''] : error(401, NO_SESSION);
  }
  if (session.must_change) return error(403, 'Hãy đổi mật khẩu tạm trước khi xem dữ liệu.');
  if (method === 'GET' && path === '/api/staff/history') return history(db, tokenHash, before, session.username);
  return error(404, 'Không tìm thấy thao tác.');
}
