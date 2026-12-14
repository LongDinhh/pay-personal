import { defaults, normalizePreferences, type Preferences } from '../shared/preferences';

export async function readPreferences(db: D1Database): Promise<Preferences> {
  const raw = await db.prepare("SELECT value FROM settings WHERE key='ui_preferences'").first<string>('value');
  if (!raw) return defaults;
  try {
    return normalizePreferences(JSON.parse(raw));
  } catch {
    return defaults;
  }
}

export async function writePreferences(db: D1Database, input: Record<string, unknown>) {
  if (
    typeof input.revision !== 'string' ||
    !Array.isArray(input.enabled_modules) ||
    !Array.isArray(input.mobile_quick_nav) ||
    !input.dashboard_layout
  )
    return null;
  // A tab with the previous client can still save dashboard preferences without
  // silently undoing the menu change. The stale revision check remains atomic.
  const normalizedInput = Object.hasOwn(input, 'nav_menu')
    ? input
    : { ...input, nav_menu: (await readPreferences(db)).nav_menu };
  const next = { ...normalizePreferences(normalizedInput), revision: crypto.randomUUID() };
  const value = JSON.stringify(next);
  // Compare the revision within the write, including the first two concurrent editors.
  const result = await db
    .prepare(
      `INSERT INTO settings(key,value,updated_at)
    SELECT 'ui_preferences', ?, ? WHERE ?='' OR EXISTS(SELECT 1 FROM settings WHERE key='ui_preferences')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
    WHERE (CASE WHEN json_valid(settings.value) THEN coalesce(json_extract(settings.value,'$.revision'),'') ELSE '' END)=?`,
    )
    .bind(value, new Date().toISOString(), input.revision, input.revision)
    .run();
  return result.meta.changes ? next : null;
}
