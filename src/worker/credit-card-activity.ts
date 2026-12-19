import { findBank } from '../shared/banks';
import { todayVN } from '../shared/credit-cards';
import { cardNoticeTail, parseCardNotice, validCardDate, type CardActivity, type CardActivityResponse, type CardFeed, type CardMonth } from '../shared/credit-card-notices';
import { sha256Hex } from './crypto';
import { ensureDebtSchema } from './debt-schema';

export const cardModuleActive = `EXISTS (
  SELECT 1 FROM settings p, json_each(CASE WHEN json_valid(p.value) THEN p.value ELSE '{}' END, '$.enabled_modules') m
  WHERE p.key='ui_preferences' AND m.value='creditcards'
    AND CASE WHEN json_valid(p.value) THEN json_type(p.value,'$.enabled_modules')='array' END
)`;
const validID = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const keyName = (v: unknown) => typeof v === 'string' ? v.normalize('NFC').trim() : '';
const validApp = (s: string) => s.length <= 64 && /^[\p{L}][\p{L}\p{N} ._ -]{1,63}$/u.test(s) &&
  !/(?:\d[ -]?){8,}/.test(s) && !/^(?:iphone\b|ios\b|shortcuts?\b|webhook\b|phím tắt\b)/iu.test(s);

export async function cardIntakeEnabled(db: D1Database) {
  return Boolean(await db.prepare('SELECT 1 WHERE ' + cardModuleActive +
    ' OR EXISTS (SELECT 1 FROM credit_card_feeds)').first());
}

export async function captureCardNotice(db: D1Database, input: {
  text: string; payload: Record<string,unknown>; authenticated: boolean;
}): Promise<{status:'processed'|'skipped'|'duplicate'; duplicate:boolean; message:string} | null> {
  const tail = cardNoticeTail(input.text);
  if (!tail || !(await cardIntakeEnabled(db))) return null;
  const app = keyName(input.payload.appName || input.payload.app_name);
  const otherApp = keyName(input.payload.app_name);
  const appBank = findBank(app);
  const parsed = parseCardNotice(input.text);
  const active = await db.prepare('SELECT 1 WHERE ' + cardModuleActive).first();
  if (!active) return { status:'skipped', duplicate:false, message:'Sổ thẻ đang tắt; không ghi vào sổ tiền.' };
  const held = async (reason: string) => {
    // Store only a digest and review metadata, never the body or the notification title.
    const key = await sha256Hex(JSON.stringify([app, input.text.normalize('NFC').trim().replace(/\r\n/g,'\n')]));
    const r = await db.prepare(`INSERT INTO credit_card_review(notice_key,last4,reason,received_at)
      SELECT ?,?,?,? WHERE ${cardModuleActive} ON CONFLICT(notice_key) DO NOTHING`)
      .bind(key,tail,reason,new Date().toISOString()).run();
    return {status:'skipped' as const,duplicate:false,message:r.meta.changes ? reason : 'Thông báo chưa ghi vào sổ tiền.'};
  };
  if (!input.authenticated || !validApp(app) || (otherApp && otherApp !== app)) {
    return held('Chưa xác minh nguồn phát hành thẻ.');
  }
  if (!parsed) return held('Mẫu thông báo thẻ chưa được xác minh; cần đối soát.');
  const candidates = await db.prepare(`SELECT c.id, f.bank_code FROM credit_card_feeds f
    JOIN personal_credit_cards c ON c.id=f.card_id
    WHERE f.enabled=1 AND f.app_name=? AND json_extract(c.payload,'$.last4')=? AND ${cardModuleActive}
    LIMIT 2`).bind(app,tail).all<{id:string;bank_code:string}>();
  const card = candidates.results[0];
  if (candidates.results.length !== 1 || (appBank && appBank.code !== card.bank_code)) {
    return held('Nguồn và số cuối không xác định được một thẻ duy nhất.');
  }
  // Dedupe the same observed bank event even if the forwarding layer changes its event ID.
  const key = await sha256Hex(JSON.stringify([card.id,parsed.kind,parsed.occurred_at,parsed.currency,
    parsed.original_minor,parsed.merchant]));
  const r = await db.prepare(`INSERT INTO credit_card_activity(card_id,notice_key,kind,original_minor,currency,amount_vnd,available_vnd,occurred_at,merchant)
    SELECT c.id,?,?,?,?,?,?,?,? FROM personal_credit_cards c JOIN credit_card_feeds f ON f.card_id=c.id
    WHERE c.id=? AND f.enabled=1 AND f.app_name=? AND f.bank_code=? AND json_extract(c.payload,'$.last4')=? AND ${cardModuleActive}
      AND (SELECT COUNT(*) FROM credit_card_feeds ff JOIN personal_credit_cards cc ON cc.id=ff.card_id
        WHERE ff.enabled=1 AND ff.app_name=? AND json_extract(cc.payload,'$.last4')=?)=1
    ON CONFLICT(notice_key) DO NOTHING`)
    .bind(key,parsed.kind,parsed.original_minor,parsed.currency,parsed.amount_vnd,parsed.available_vnd,
      parsed.occurred_at,parsed.merchant,card.id,app,card.bank_code,tail,app,tail).run();
  if (r.meta.changes) return {status:'processed',duplicate:false,message:'Thông báo thẻ đã vào hàng đối soát; chưa tính chi tiêu.'};
  if (await db.prepare('SELECT 1 FROM credit_card_activity WHERE notice_key=?').bind(key).first()) {
    return {status:'duplicate',duplicate:true,message:'Thông báo thẻ đã được nhận.'};
  }
  return held('Cấu hình thẻ vừa thay đổi; cần kiểm tra lại.');
}

export async function readCardMonth(db:D1Database, month=todayVN().slice(0,7)): Promise<CardMonth|null> {
  const row = await db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN kind='purchase' THEN booked_amount_vnd END),0) purchases_vnd,
    COALESCE(SUM(CASE WHEN kind='refund' THEN booked_amount_vnd END),0) refunds_vnd,
    COALESCE(SUM(CASE WHEN kind='repayment' THEN booked_amount_vnd END),0) repayment_vnd,
    (SELECT COUNT(*) FROM credit_card_activity WHERE status='pending') pending,
    (SELECT COUNT(*) FROM credit_card_review WHERE dismissed=0) unresolved
    FROM credit_card_activity WHERE status='confirmed' AND booked_date>=? AND booked_date<? HAVING ${cardModuleActive}`)
    .bind(month+'-01',month+'-32').first<Omit<CardMonth,'net_spend_vnd'>>();
  return row ? {...row, net_spend_vnd:row.purchases_vnd-row.refunds_vnd}:null;
}
type Result = [number, CardActivityResponse | { ok: true } | { error: string }];
const error = (message: string, status=400): Result => [status,{error:message}];

export async function cardActivityRequest(db:D1Database, method:string, body:Record<string,unknown>, month?:string):Promise<Result> {
  if (!(await db.prepare('SELECT 1 WHERE '+cardModuleActive).first())) return error('Sổ thẻ đang tắt.',403);
  if (method==='GET') {
    const period=month || todayVN().slice(0,7);
    if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(period)) return error('Tháng không hợp lệ.');
    const summary=await readCardMonth(db,period);
    if (!summary) return error('Sổ thẻ đang tắt.',403);
    const [a,f,o,u]=await db.batch([
      db.prepare(`SELECT id,card_id,kind,original_minor,currency,amount_vnd,available_vnd,occurred_at,merchant,status,booked_date,booked_amount_vnd,cash_tx_id
        FROM credit_card_activity WHERE ${cardModuleActive} AND (status='pending' OR COALESCE(booked_date,substr(datetime(occurred_at,'+7 hours'),1,10)) BETWEEN ? AND ?)
        ORDER BY (status='pending') DESC, occurred_at DESC,id DESC LIMIT 150`).bind(period+'-01',period+'-31'),
      db.prepare('SELECT card_id,app_name,bank_code FROM credit_card_feeds WHERE enabled=1 AND '+cardModuleActive),
      db.prepare(`SELECT card_id,available_vnd amount_vnd,occurred_at FROM credit_card_activity a
        WHERE ${cardModuleActive} AND status<>'dismissed' AND available_vnd IS NOT NULL AND id=(SELECT id
          FROM credit_card_activity WHERE card_id=a.card_id AND status<>'dismissed' AND available_vnd IS NOT NULL
          ORDER BY occurred_at DESC,id DESC LIMIT 1)`),
      db.prepare(`SELECT id,last4,reason,received_at FROM credit_card_review WHERE dismissed=0 AND ${cardModuleActive} ORDER BY id DESC LIMIT 50`),
    ]);
    return [200,{month:period,summary,activities:a.results as CardActivity[],
      feeds:Object.fromEntries((f.results as (CardFeed & {card_id:string})[]).map(({card_id,...feed})=>[card_id,feed])),
      observations:Object.fromEntries((o.results as Array<{card_id:string; amount_vnd:number; occurred_at:string}>)
        .map(({card_id,...observation})=>[card_id,observation])),
      unresolved:u.results as CardActivityResponse['unresolved'],
    }];
  }
  if (method!=='POST') return error('Phương thức không hỗ trợ.',405);
  const {action,id}=body;
  if (action==='feed' || action==='disable_feed') {
    if (typeof id !== 'string' || id.length!==36 || typeof body.revision !== 'string') return error('Thẻ không hợp lệ.');
    const app=keyName(body.app_name), bank=findBank(keyName(body.bank_code)), asBank=findBank(app);
    if (action==='feed' && (!validApp(app)||!bank||(asBank && asBank.code!==bank.code))) return error('Chọn mã ngân hàng và tên app nguồn chính xác.');
    const statement=action==='disable_feed'
      ? db.prepare(`UPDATE credit_card_feeds SET enabled=0 WHERE card_id=? AND ${cardModuleActive}
          AND EXISTS(SELECT 1 FROM personal_credit_cards WHERE id=? AND revision=?)`).bind(id,id,body.revision)
      : db.prepare(`INSERT INTO credit_card_feeds(card_id,bank_code,app_name) SELECT c.id,?,? FROM personal_credit_cards c
          WHERE c.id=? AND c.revision=? AND ${cardModuleActive} AND NOT EXISTS (
            SELECT 1 FROM credit_card_feeds f JOIN personal_credit_cards other ON other.id=f.card_id
              WHERE f.enabled=1 AND f.app_name=? AND other.id<>c.id AND json_extract(other.payload,'$.last4')=json_extract(c.payload,'$.last4'))
          ON CONFLICT(card_id) DO UPDATE SET bank_code=excluded.bank_code,app_name=excluded.app_name,enabled=1
          WHERE NOT EXISTS(SELECT 1 FROM credit_card_activity WHERE card_id=excluded.card_id)
             OR (credit_card_feeds.bank_code=excluded.bank_code AND credit_card_feeds.app_name=excluded.app_name)`)
        .bind(bank!.code,app,id,body.revision,app);
    const result=await statement.run();
    return result.meta.changes ? [200,{ok:true}] : error('Nguồn trùng, thẻ đã có lịch sử, hoặc dữ liệu vừa thay đổi.',409);
  }
  if (!validID(id)) return error('Mã thông báo không hợp lệ.');
  let statement:D1PreparedStatement;
  if (action==='dismiss_unresolved') {
    statement=db.prepare(`UPDATE credit_card_review SET dismissed=1 WHERE id=? AND dismissed=0 AND ${cardModuleActive}`).bind(id);
  } else if (action==='dismiss' || action==='reopen') {
    statement=action==='dismiss'
      ? db.prepare(`UPDATE credit_card_activity SET status='dismissed' WHERE id=? AND status='pending' AND ${cardModuleActive}`).bind(id)
      : db.prepare(`UPDATE credit_card_activity SET status='pending',booked_date=NULL,booked_amount_vnd=NULL,cash_tx_id=NULL,prior_visibility=NULL
          WHERE id=? AND status IN ('confirmed','dismissed') AND ${cardModuleActive}`).bind(id);
  } else if (action==='confirm') {
    const {booked_date,cash_tx_id,amount_vnd}=body;
    if (!validCardDate(booked_date) || booked_date>todayVN() ||
        (cash_tx_id!=null && !validID(cash_tx_id)) ||
        (amount_vnd!=null && (!validID(amount_vnd) || amount_vnd>99_999_999_999))) return error('Ngày sao kê hoặc số tiền không hợp lệ.');
    const cash=cash_tx_id??null;
    // Debts historically bootstrap lazily, even if that optional module is off.
    await ensureDebtSchema(db);
    statement=db.prepare(`UPDATE credit_card_activity AS a
      SET status='confirmed',booked_date=?,booked_amount_vnd=COALESCE(?,a.amount_vnd),cash_tx_id=?,
        prior_visibility=(SELECT exclude_from_report FROM transactions WHERE id=?)
      WHERE a.id=? AND a.status='pending' AND ${cardModuleActive}
        AND ? >= substr(datetime(a.occurred_at, '+7 hours'),1,10)
        AND COALESCE(?,a.amount_vnd) IS NOT NULL
        AND (a.currency<>'VND' OR ? IS NULL OR ?=a.original_minor)
        AND ((a.kind<>'repayment' AND ? IS NULL) OR (a.kind='repayment' AND EXISTS(
          SELECT 1 FROM transactions t WHERE t.id=? AND t.transaction_type='debit'
          AND t.amount=a.amount_vnd AND t.bank_code NOT IN ('','OTHER') AND length(t.account_number)>4
          AND t.account_number NOT GLOB '*[^0-9]*'
          AND EXISTS(SELECT 1 FROM bank_accounts b WHERE b.bank_code=t.bank_code AND b.account_number=t.account_number)
          AND ABS(julianday(t.transaction_date)-julianday(a.occurred_at))<=7
          AND NOT EXISTS(SELECT 1 FROM credit_card_activity b WHERE b.cash_tx_id=t.id)
          AND NOT EXISTS(SELECT 1 FROM internal_transfer_pairs p WHERE p.status='matched' AND t.id IN(p.debit_id,p.credit_id))
          AND NOT EXISTS(SELECT 1 FROM debts WHERE linked_transaction_id=t.id)
          AND NOT EXISTS(SELECT 1 FROM debt_payments WHERE linked_transaction_id=t.id)
          AND NOT EXISTS(SELECT 1 FROM payment_allocations WHERE transaction_id=t.id)
        )))`).bind(booked_date,amount_vnd??null,cash,cash,id,booked_date,amount_vnd??null,amount_vnd??null,amount_vnd??null,cash,cash);
  } else return error('Thao tác không hợp lệ.');
  const result=await statement.run();
  return result.meta.changes ? [200,{ok:true}] : error('Không thể đối soát; kiểm tra trạng thái, số tiền và giao dịch liên kết.',409);
}
