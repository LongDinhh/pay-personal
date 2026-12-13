import { generateRandomSecret, sha256Hex } from './crypto';
import { consumeActionRateLimit } from './db';
import { parseBankNotification, splitNotificationBatch } from './parser';

type Result = [number, Record<string, unknown>];
type Account = { bank_code: string; account_number: string };
type Device = Account & { id: number };
const adminPath = '/api/admin/iphone-devices';
const unauthorized: Result = [401, { error: 'Khóa iPhone không hợp lệ hoặc đã thu hồi.' }];
const binding = `bank_accounts b ON b.id=d.bank_account_id
  AND b.bank_code=d.bank_code AND b.account_number=d.account_number`;
const active = `FROM iphone_devices d JOIN ${binding} WHERE d.key_hash=? AND d.revoked_at IS NULL`;

// Admin cookie and origin are checked by the router. The credential is returned
// exactly once. Never return key hashes, raw messages, event IDs or full accounts.
export async function iphoneAdmin(
  db: D1Database, method: string, path: string, body: Record<string, unknown>,
): Promise<Result> {
  if (method === 'GET' && path === adminPath) {
    const [devices, observations] = await db.batch([
      db.prepare(`SELECT d.id,d.name,b.id AS bank_account_id,d.bank_code,substr(d.account_number,-4) AS account_last4,
        d.created_at,d.last_seen_at,d.revoked_at FROM iphone_devices d LEFT JOIN ${binding}
        ORDER BY d.id DESC`),
      db.prepare(`SELECT o.id,o.device_id,d.bank_code,substr(d.account_number,-4) AS account_last4,
        o.amount,o.reference_tail,o.received_at FROM iphone_observations o JOIN iphone_devices d ON d.id=o.device_id
        WHERE o.duplicate_of IS NULL ORDER BY o.id DESC LIMIT 25`),
    ]);
    return [200, { devices: devices.results, observations: observations.results }];
  }
  if (method === 'POST' && path === adminPath) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const account = body.bank_account_id;
    if (!name || [...name].length > 64 || /[\u0000-\u001f\u007f]/.test(name)
      || typeof account !== 'number' || !Number.isSafeInteger(account) || account <= 0) {
      return [400, { error: 'Nhập tên máy và chọn tài khoản nhận tiền.' }];
    }
    const key = generateRandomSecret('ppi_', 32);
    const result = await db.prepare(`INSERT INTO iphone_devices(name, key_hash, bank_account_id, bank_code, account_number, created_at)
      SELECT ?,?,id,bank_code,account_number,? FROM bank_accounts WHERE id=?
      AND bank_code NOT IN ('','OTHER','CASH') AND length(account_number) BETWEEN 6 AND 19
      AND account_number NOT GLOB '*[^0-9]*'`)
      .bind(name, await sha256Hex(key), new Date().toISOString(), account).run();
    return result.meta.changes === 1
      ? [201, { id: Number(result.meta.last_row_id), key }]
      : [422, { error: 'Chọn đúng ngân hàng và số tài khoản đầy đủ.' }];
  }
  const revoke = path.match(/^\/api\/admin\/iphone-devices\/([1-9]\d*)\/revoke$/);
  if (method === 'POST' && revoke && Number.isSafeInteger(Number(revoke[1]))) {
    const result = await db.prepare('UPDATE iphone_devices SET revoked_at=coalesce(revoked_at,?) WHERE id=?')
      .bind(new Date().toISOString(), Number(revoke[1])).run();
    if (result.meta.changes === 1) return [200, { ok: true }];
  }
  return [404, { error: 'Không tìm thấy thiết bị.' }];
}

// A phone can submit unverified observations, never a signed bank transaction.
// Do not call the ledger, general ingest, AI parser, link matcher or dispatcher.
export async function iphoneIngress(
  db: D1Database, key: string, readBody: () => Promise<Record<string, unknown>>,
): Promise<Result> {
  if (!/^ppi_[0-9a-f]{64}$/.test(key)) return unauthorized;
  const keyHash = await sha256Hex(key);
  const device = await db.prepare(`SELECT d.id,d.bank_code,d.account_number ${active}`).bind(keyHash).first<Device>();
  if (!device) return unauthorized;
  if (!(await consumeActionRateLimit(db, 'iphone:' + device.id, 120, 60)).allowed) {
    return [429, { error: 'Quá nhiều thông báo. Thử lại sau.' }];
  }
  const body = await readBody();
  const eventId = body.event_id, raw = body.message;
  if (typeof eventId !== 'string' || !/^[A-Za-z0-9._:-]{8,100}$/.test(eventId)
    || typeof raw !== 'string' || !raw.trim() || [...raw].length > 4096
    || Object.keys(body).some(k => k !== 'event_id' && k !== 'message')) {
    return [400, { error: 'Cần event_id và message cho đúng một thông báo.' }];
  }
  const message = raw.trim();
  const parsed = parseBankNotification({ sender: '', subject: '', text: message });
  const amount = parsed.amount, account = device.account_number;
  if (splitNotificationBatch(message).length !== 1 || !parsed.is_transaction
    || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000_000
    || parsed.transaction_type !== 'credit' || parsed.bank_code !== device.bank_code
    || parsed.account_number !== account || !/^[0-9]{6,19}$/.test(account)
    || !new RegExp('(?:^|[^0-9xX*])' + account + '(?:$|[^0-9xX*])').test(message)) {
    return [422, { error: 'Không đọc được một tin tiền vào đúng tài khoản đầy đủ.' }];
  }

  // A parser hint alone is not a reference. Require a literal candidate in the
  // message, never a generated ID, order code, account, time or amount match.
  const ref = parsed.reference_code?.trim().toUpperCase() || '';
  const usable = /^[A-Z0-9][A-Z0-9._:/-]{5,127}$/.test(ref) && /[0-9]/.test(ref)
    && !/^(?:PP[0-9]+|0+)$/.test(ref) && ref !== account && ref !== String(amount)
    && ref !== parsed.order_id?.toUpperCase() && message.toUpperCase().includes(ref);
  // An ACB push without a bank reference can still be an exact replay.
  // Keep this key private to the inbox. Never expose it as bank evidence.
  let receiptKey = usable ? device.bank_code + ':' + account + ':' + ref : null;
  if (!ref && device.bank_code === 'ACB' && parsed.transaction_date && parsed.balance_after && parsed.description) {
    const normalized = message.normalize('NFC').replace(/\s+/g, ' ');
    const push = /\bTK [0-9]{6,19} *\( *VND *\) *\+ *[0-9.,]+ *(?:VND|đ|₫)? l[uú]c (\d{1,2}:\d{2}(?::\d{2})?[, ]+\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4})\.? S[oố] d[uư] *:? *[0-9.,]+ GD *: *(.+)$/i.exec(normalized);
    if (push) {
      receiptKey = ['acb-push-v1', account, amount, push[1], parsed.balance_after, push[2]].join('|');
    }
  }
  const [eventHash, payloadHash, receiptHash] = await Promise.all([
    sha256Hex(eventId), sha256Hex(message), receiptKey ? sha256Hex(receiptKey) : null,
  ]);
  const now = new Date().toISOString();
  // Conditional INSERTs re-check revocation and the original account inside
  // the same D1 batch. The second insert reserves an event ID for another
  // device's duplicate without creating a second visible observation.
  const insert = `INSERT INTO iphone_observations
    (device_id,event_hash,payload_hash,receipt_hash,duplicate_of,amount,reference_tail,received_at)`;
  const [created, , seen] = await db.batch([
    db.prepare(`${insert} SELECT d.id,?,?,?,NULL,?,?,? ${active} ON CONFLICT DO NOTHING`)
      .bind(eventHash, payloadHash, receiptHash, amount, usable ? ref.slice(-4) : '', now, keyHash),
    db.prepare(`${insert} SELECT d.id,?,?,NULL,r.id,r.amount,'',?
      FROM iphone_devices d JOIN ${binding} JOIN iphone_observations r ON r.receipt_hash=? AND r.amount=?
      WHERE d.key_hash=? AND d.revoked_at IS NULL AND r.duplicate_of IS NULL ON CONFLICT DO NOTHING`)
      .bind(eventHash, payloadHash, now, receiptHash, amount, keyHash),
    db.prepare(`SELECT (SELECT payload_hash FROM iphone_observations WHERE device_id=d.id AND event_hash=?) AS prior
      ${active}`).bind(eventHash, keyHash),
    db.prepare(`UPDATE iphone_devices SET last_seen_at=? WHERE id=? AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM iphone_observations WHERE device_id=? AND event_hash=? AND payload_hash=?)`)
      .bind(now, device.id, device.id, eventHash, payloadHash),
  ]);
  const row = seen.results[0] as { prior: string | null } | undefined;
  if (!row) return unauthorized;
  if (row.prior !== payloadHash) return [409, { error: 'Mã sự kiện hoặc tham chiếu có dữ liệu mâu thuẫn.' }];
  return [202, { status: created.meta.changes === 1 ? 'review' : 'duplicate' }];
}
