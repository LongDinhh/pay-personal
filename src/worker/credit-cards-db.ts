import { parseCreditCard, type CreditCard, type CreditCardRecord } from '../shared/credit-cards';

import { cardModuleActive as moduleActive } from './credit-card-activity';
import { CREDIT_CARD_DDL } from './credit-card-schema';

const uuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);

type Result = [number, { cards: CreditCardRecord[] } | { card: CreditCardRecord } | { deleted: string } | { error: string }];

export async function creditCardsRequest(
  db: D1Database, method: string, body: Record<string, unknown>,
): Promise<Result> {
  if (method !== 'GET' && method !== 'POST') return [405, { error: 'Phương thức không hỗ trợ.' }];
  if (!(await db.prepare(`SELECT 1 WHERE ${moduleActive}`).first())) {
    return [403, { error: 'Sổ thẻ đang tắt.' }];
  }
  await db.prepare(CREDIT_CARD_DDL[0]).run();
  if (method === 'GET') {
    const { results } = await db.prepare(
      `SELECT id, revision, payload FROM personal_credit_cards WHERE ${moduleActive} ORDER BY updated_at DESC, id`,
    ).all<{ id: string; revision: string; payload: string }>();
    try {
      return [200, { cards: results.map(({ id, revision, payload }) => {
        if (!uuid(id) || !uuid(revision)) throw Error();
        return { id, revision, card: parseCreditCard(JSON.parse(payload)) };
      }) }];
    } catch {
      return [409, { error: 'Không đọc được dữ liệu thẻ. Chưa có thay đổi nào được ghi.' }];
    }
  }
  const { action, id, revision } = body;
  if (!uuid(id) || (revision !== '' && !uuid(revision)) ||
      (action !== 'save' && action !== 'delete') ||
      Object.keys(body).some((key) => !['id', 'revision', 'action', 'card'].includes(key))) {
    return [400, { error: 'Yêu cầu thẻ không hợp lệ.' }];
  }
  const stale: Result = [409, { error: 'Dữ liệu thẻ đã thay đổi. Hãy tải lại trước khi sửa.' }];
  if (action === 'delete') {
    if (!revision || 'card' in body) return [400, { error: 'Yêu cầu xóa không hợp lệ.' }];
    if (await db.prepare('SELECT 1 FROM credit_card_feeds WHERE card_id=? UNION ALL SELECT 1 FROM credit_card_activity WHERE card_id=? LIMIT 1').bind(id,id).first()) {
      return [409, {error:'Thẻ có nguồn thông báo hoặc lịch sử; hãy giữ thẻ để đối soát.'}];
    }
    const result = await db.prepare(`DELETE FROM personal_credit_cards WHERE id = ? AND revision = ? AND ${moduleActive}
      AND NOT EXISTS(SELECT 1 FROM credit_card_feeds WHERE card_id=personal_credit_cards.id)
      AND NOT EXISTS(SELECT 1 FROM credit_card_activity WHERE card_id=personal_credit_cards.id)`)
      .bind(id, revision).run();
    return result.meta.changes ? [200, { deleted: id }] : stale;
  }
  let card: CreditCard;
  try {
    card = parseCreditCard(body.card);
  } catch (err) {
    return [400, { error: err instanceof Error ? err.message : 'Dữ liệu thẻ không hợp lệ.' }];
  }
  // One row per card: schedule and balances are committed together. Reusing
  // the same creation ID after a lost response cannot duplicate the card.
  const next = crypto.randomUUID();
  const at = new Date().toISOString();
  const result = revision
    ? await db.prepare(`UPDATE personal_credit_cards SET revision=?, payload=?, updated_at=? WHERE id=? AND revision=? AND ${moduleActive}
        AND ((json_extract(payload,'$.last4')=? AND json_extract(payload,'$.issuer')=?) OR
          (NOT EXISTS(SELECT 1 FROM credit_card_feeds WHERE card_id=personal_credit_cards.id)
          AND NOT EXISTS(SELECT 1 FROM credit_card_activity WHERE card_id=personal_credit_cards.id)))`)
      .bind(next, JSON.stringify(card), at, id, revision, card.last4, card.issuer).run()
    : await db.prepare(`INSERT INTO personal_credit_cards (id, revision, payload, updated_at)
        SELECT ?, ?, ?, ? WHERE ${moduleActive} AND (SELECT COUNT(*) FROM personal_credit_cards) < 50
        ON CONFLICT(id) DO NOTHING`).bind(id, next, JSON.stringify(card), at).run();
  if (!result.meta.changes) {
    return revision ? stale : [409, { error: 'Thẻ đã tồn tại hoặc đã đạt giới hạn 50 thẻ. Hãy tải lại.' }];
  }
  return [revision ? 200 : 201, { card: { id, revision: next, card } }];
}
