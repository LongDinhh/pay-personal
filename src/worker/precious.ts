import { parseBook, type PreciousBook } from '../shared/precious-assets';

// A small separate snapshot. Not in the ledger's transferable settings list.
// The admin route checks auth, origin and the module preference. Repeat the
// preference check inside the write in case another device just disabled it.
const moduleActive = `EXISTS (
  SELECT 1 FROM settings p, json_each(CASE WHEN json_valid(p.value) THEN p.value ELSE '{}' END, '$.enabled_modules') m
  WHERE p.key='ui_preferences' AND m.value='precious'
  AND CASE WHEN json_valid(p.value) THEN json_type(p.value,'$.enabled_modules')='array' END
)`;

export async function preciousRequest(
  db: D1Database, { method, body }: { method: string; body: unknown },
): Promise<[number, PreciousBook | { error: string }]> {
  if (method !== 'GET' && method !== 'PUT') return [405, { error: 'Thao tác không được hỗ trợ.' }];
  const row = await db.prepare(
    `SELECT (SELECT value FROM settings WHERE key='manual_precious_holdings') AS data WHERE ${moduleActive}`,
  ).first<{ data: string | null }>();
  if (!row) return [403, { error: 'Sổ tài sản đang tắt.' }];
  let current: PreciousBook;
  try {
    current = row.data === null ? { revision: '', holdings: [] } : parseBook(JSON.parse(row.data));
    if (row.data !== null && !current.revision) throw Error();
  } catch {
    return [409, { error: 'Không đọc được sổ tài sản. Dữ liệu gốc được giữ nguyên.' }];
  }
  if (method === 'GET') return [200, current];

  let next: PreciousBook;
  try {
    next = parseBook(body);
  } catch (error) {
    return [400, { error: (error as Error).message }];
  }
  const conflict: [number, { error: string }] = [409, { error: 'Sổ hoặc cấu hình đã thay đổi. Tải lại trước khi sửa.' }];
  if (next.revision !== current.revision) return conflict;
  next.revision = crypto.randomUUID();
  // Compare the entire bounded snapshot at write time, including a concurrent
  // first insert. A stale browser cannot undo another edit or deletion.
  const res = await db.prepare(
    `INSERT INTO settings(key,value,updated_at)
     SELECT 'manual_precious_holdings',?,? WHERE ${moduleActive}
       AND (SELECT value FROM settings WHERE key='manual_precious_holdings') IS ?
     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
  ).bind(JSON.stringify(next), new Date().toISOString(), row.data).run();
  return res.meta.changes ? [200, next] : conflict;
}
