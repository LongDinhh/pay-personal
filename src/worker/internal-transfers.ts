import { sha256Hex } from './crypto';
import { findTransferCandidates, internalAccountIdentity, type InternalTransferStatus } from '../shared/internal-transfers';
import { ensureSchema, invalidateDashboardCache, updateTransaction } from './db';

export class TransferInputError extends Error {}
type Group = { id: string; name: string; window_minutes: number; auto_match: number; auto_since:string|null; created_at:string };
type Account = { id: number; bank_code: string; account_number: string; account_holder: string };
type Member = { account_id: number; group_id: string; identity: string };
type Pair = { id: number; group_id: string; debit_id:number; credit_id:number; status:InternalTransferStatus; evidence:string; reason:string; updated_at:string; amount?:number; debit_date?:string; credit_date?:string; debit_bank?:string; credit_bank?:string; debit_last4?:string; credit_last4?:string };
type Tx = { id:number; amount:number; transaction_type:'credit'|'debit'; transaction_date:string; created_at:string; bank_code:string; account_number:string|null; description:string|null; reference_code:string|null; proof:string|null };
const maxRows = 1200, maxSuggestions = 60, day = 86_400_000;
const txSource = "source IN ('email','webhook','import','manual','api','telegram')";
const scopeSQL = `SELECT t.id,t.amount,t.transaction_type,t.transaction_date,t.created_at,t.bank_code,t.account_number,
  t.description,t.reference_code,p.identity proof FROM transactions t
  LEFT JOIN internal_transfer_attested p ON p.transaction_id=t.id
  WHERE transaction_date BETWEEN ? AND ? AND amount>0 AND ${txSource}
    AND NOT EXISTS(SELECT 1 FROM credit_card_activity WHERE cash_tx_id=t.id)
  ORDER BY transaction_date,id LIMIT ${maxRows+1}`;
function must(value: unknown, message: string): asserts value {
  if (!value) throw new TransferInputError(message);
}
const rows = async <T>(db: D1Database, sql: string) => (await db.prepare(sql).all<T>()).results;
const date = (v: unknown) => typeof v === 'string' && v.length <= 35 ? Date.parse(v) : NaN;

export async function getAccountGroups(db: D1Database) {
  await ensureSchema(db);
  const [groups, accounts, members] = await Promise.all([
    rows<Group>(db,'SELECT * FROM internal_transfer_groups ORDER BY name,id'),
    rows<Account>(db,"SELECT id,bank_code,account_number,account_holder FROM bank_accounts WHERE bank_code<>'CASH' ORDER BY id"),
    rows<Member>(db,'SELECT * FROM internal_transfer_members ORDER BY account_id'),
  ]);
  return {
    groups: groups.map(g=>({...g,auto_match:!!g.auto_match,account_ids:members.filter(m=>m.group_id===g.id).map(m=>m.account_id)})),
    accounts: accounts.map(a=>({id:a.id,bank:a.bank_code,last4:a.account_number.slice(-4), holder:a.account_holder,
      eligible:!!internalAccountIdentity(a.bank_code,a.account_number),
      needs_review: members.some(m=>m.account_id===a.id && m.identity!==internalAccountIdentity(a.bank_code,a.account_number))})),
  };
}

export async function saveAccountGroup(db: D1Database, input: Record<string,unknown>) {
  await ensureSchema(db);
  const name = typeof input.name==='string' ? input.name.trim() : '';
  const ids = input.account_ids;
  const minutes = input.window_minutes ?? 5;
  must(name.length > 0 && name.length<=80,'Tên nhóm cần từ 1 đến 80 ký tự.');
  must(Number.isInteger(minutes) && Number(minutes)>=1 && Number(minutes)<=60,'Cửa sổ phải từ 1 đến 60 phút.');
  must(Array.isArray(ids) && ids.length<=20 && ids.every(x=>Number.isSafeInteger(x)&&x>0) && new Set(ids).size===ids.length,
    'Chọn tối đa 20 tài khoản phân biệt.');
  must(input.auto_match === undefined || typeof input.auto_match === 'boolean','auto_match không hợp lệ.');
  must(!input.auto_match || ids.length>=2,'Cần hai tài khoản trở lên để bật tự động.');
  const revision = await db.prepare('SELECT revision FROM internal_transfer_revision WHERE id=1').first<number>('revision');
  const groupId = input.group_id === undefined ? crypto.randomUUID() : input.group_id;
  must(typeof groupId==='string' && /^[a-f0-9-]{36}$/.test(groupId),'ID nhóm không hợp lệ.');
  const accounts = await rows<Account>(db,'SELECT id,bank_code,account_number,account_holder FROM bank_accounts');
  const indexed = new Map(accounts.map(a=>[a.id,internalAccountIdentity(a.bank_code,a.account_number)]));
  const members = ids.map(account_id=>{
    const identity=indexed.get(account_id);
    must(identity && [...indexed.values()].filter(v=>v===identity).length===1,'Cần số tài khoản đầy đủ và không trùng.');
    return {account_id,identity};
  });
  const exists = await db.prepare('SELECT id FROM internal_transfer_groups WHERE id=?').bind(groupId).first();
  must(input.group_id===undefined || exists,'Không tìm thấy nhóm.');
  const now=new Date().toISOString();
  // SQLite rolls the whole batch back on the guard or a unique-membership conflict.
  try {
    await db.batch([
      db.prepare("SELECT CASE WHEN revision=? THEN 1 ELSE json('stale_internal_transfer_group') END FROM internal_transfer_revision WHERE id=1").bind(revision),
      db.prepare(`INSERT INTO internal_transfer_groups(id,name,window_minutes,auto_match,auto_since,created_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,window_minutes=excluded.window_minutes,auto_match=excluded.auto_match,
        auto_since=CASE WHEN excluded.auto_match=0 THEN NULL
          WHEN internal_transfer_groups.auto_match=1 AND internal_transfer_groups.window_minutes=excluded.window_minutes
            AND NOT EXISTS(SELECT account_id,identity FROM internal_transfer_members WHERE group_id=excluded.id
              EXCEPT SELECT value->>'account_id',value->>'identity' FROM json_each(?))
            AND (SELECT count(*) FROM internal_transfer_members WHERE group_id=excluded.id)=?
          THEN internal_transfer_groups.auto_since ELSE excluded.auto_since END`)
        .bind(groupId,name,minutes,Number(input.auto_match===true),input.auto_match===true?now:null,now,JSON.stringify(members),members.length),
      db.prepare('DELETE FROM internal_transfer_members WHERE group_id=?').bind(groupId),
      db.prepare(`INSERT INTO internal_transfer_members(account_id,group_id,identity)
        SELECT value->>'account_id',?,value->>'identity' FROM json_each(?)`).bind(groupId,JSON.stringify(members)),
    ]);
  } catch { throw new TransferInputError('Tài khoản đã thuộc nhóm khác hoặc dữ liệu vừa thay đổi. Tải lại trước khi lưu.'); }
  return { group_id:groupId, ...(await getAccountGroups(db)) };
}

export async function listInternalTransfers(db: D1Database, input: Record<string,unknown> = {}) {
  await ensureSchema(db);
  const status=input.status ?? 'pending', limit=input.limit ?? 30, before=input.before_id ?? Number.MAX_SAFE_INTEGER;
  must(['pending','matched','rejected'].includes(String(status)),'Trạng thái không hợp lệ.');
  must(Number.isSafeInteger(limit) && Number(limit)>=1 && Number(limit)<=100,'Giới hạn không hợp lệ.');
  must(Number.isSafeInteger(before) && Number(before)>0,'Con trỏ không hợp lệ.');
  const result=await db.prepare(`SELECT p.id,p.group_id,p.debit_id,p.credit_id,p.status,p.evidence,p.reason,p.updated_at,
      d.amount,d.transaction_date debit_date,c.transaction_date credit_date,d.bank_code debit_bank,c.bank_code credit_bank,
      substr(d.account_number,-4) debit_last4,substr(c.account_number,-4) credit_last4
    FROM internal_transfer_pairs p
    JOIN transactions d ON d.id=p.debit_id JOIN transactions c ON c.id=p.credit_id
    WHERE p.status=? AND p.id<? AND (p.status<>'pending' OR NOT EXISTS (SELECT 1 FROM credit_card_activity WHERE cash_tx_id IN(p.debit_id,p.credit_id)))
    AND (p.status<>'pending' OR NOT EXISTS (
      SELECT 1 FROM internal_transfer_pairs taken WHERE taken.status='matched'
        AND (taken.debit_id=p.debit_id OR taken.credit_id=p.credit_id)))
    ORDER BY p.id DESC LIMIT ?`).bind(status,before,Number(limit)+1).all<Pair>();
  const page=result.results.slice(0,Number(limit));
  return { transfers:page,next_before_id:result.results.length>Number(limit) ? page.at(-1)?.id : null };
}

async function snapshot(db:D1Database, groupId:string, start:number, end:number) {
  const group=await db.prepare('SELECT * FROM internal_transfer_groups WHERE id=?').bind(groupId).first<Group>();
  must(group,'Không tìm thấy nhóm.');
  const ms=group.window_minutes*60_000;
  const min=new Date(start-2*ms).toISOString(), max=new Date(end+2*ms).toISOString();
  const result = await db.batch([
    db.prepare('SELECT revision FROM internal_transfer_revision WHERE id=1'),
    db.prepare('SELECT * FROM internal_transfer_groups WHERE id=?').bind(groupId),
    db.prepare('SELECT b.id,b.bank_code,b.account_number,m.identity,m.group_id FROM bank_accounts b LEFT JOIN internal_transfer_members m ON m.account_id=b.id'),
    db.prepare(scopeSQL).bind(min,max),
    db.prepare(`SELECT p.debit_id,p.credit_id,p.status FROM internal_transfer_pairs p
      JOIN transactions d ON d.id=p.debit_id JOIN transactions c ON c.id=p.credit_id
      WHERE p.status IN('matched','rejected') AND
      (d.transaction_date BETWEEN ? AND ? OR c.transaction_date BETWEEN ? AND ?)
      LIMIT ${maxRows*3+1}`).bind(min,max,min,max),
  ]);
  const rev = Number((result[0].results[0] as {revision:number}).revision);
  const current=result[1].results[0] as Group|undefined;
  must(current && current.window_minutes===group.window_minutes,'Nhóm vừa thay đổi. Hãy thử lại.');
  const accounts=result[2].results as (Account&Member)[];
  const allIdentities=accounts.map(a=>internalAccountIdentity(a.bank_code,a.account_number));
  const memberSet=new Set(accounts.filter((a,i)=>a.group_id===groupId && a.identity===allIdentities[i] &&
    allIdentities.filter(x=>x===a.identity).length===1).map(a=>a.identity));
  const transactions=result[3].results as Tx[];
  const decided=result[4].results as Pick<Pair,'debit_id'|'credit_id'|'status'>[];
  must(transactions.length<=maxRows && decided.length<=maxRows*3,'Quá nhiều giao dịch; hãy thu hẹp phạm vi.');
  const used=new Set(decided.filter(p=>p.status==='matched').flatMap(p=>[p.debit_id,p.credit_id]));
  const rejected=new Set(decided.filter(p=>p.status==='rejected').map(p=>`${p.debit_id}:${p.credit_id}`));
  const legs=transactions.flatMap(t=>{
    const id=internalAccountIdentity(t.bank_code,t.account_number), timestamp=date(t.transaction_date), created=date(t.created_at);
    return !id || !memberSet.has(id) || used.has(t.id) || !Number.isSafeInteger(t.amount) || !Number.isFinite(timestamp) ? [] :
      [{id:t.id, amount:t.amount, direction:t.transaction_type, timestamp, created:Number.isFinite(created)?created:Infinity,
        identity:id,description:t.description,reference:t.reference_code,verified:t.proof===id}];
  });
  return {rev,group:current,legs,rejected};
}

async function reviewRange(db:D1Database, groupId:string, start:number,end:number, now:number) {
  const state=await snapshot(db,groupId,start,end);
  const inRange=new Set(state.legs.filter(l=>l.timestamp>=start && l.timestamp<=end).map(l=>l.id));
  const candidates=findTransferCandidates(state.legs,state.group.window_minutes*60_000,state.rejected,now)
    .filter(p=>inRange.has(p.debit_id)||inRange.has(p.credit_id));
  return {...state,candidates};
}
async function saveSuggestions(db:D1Database,groupId:string,rev:number,candidates:ReturnType<typeof findTransferCandidates>, now:number) {
  if(!candidates.length) return;
  const iso=new Date(now).toISOString();
  await db.prepare(`INSERT INTO internal_transfer_pairs(group_id,debit_id,credit_id,evidence,reason,created_at,updated_at)
    SELECT ?,value->>'debit_id',value->>'credit_id',value->>'evidence',value->>'reason',?,? FROM json_each(?)
    WHERE (SELECT revision FROM internal_transfer_revision WHERE id=1)=?
    ON CONFLICT(debit_id,credit_id) DO UPDATE SET
      group_id=excluded.group_id,evidence=excluded.evidence,reason=excluded.reason,updated_at=excluded.updated_at
      WHERE internal_transfer_pairs.status='pending' AND
        (internal_transfer_pairs.group_id<>excluded.group_id OR internal_transfer_pairs.evidence<>excluded.evidence OR internal_transfer_pairs.reason<>excluded.reason)`)
    .bind(groupId,iso,iso,JSON.stringify(candidates),rev).run();
}

async function matchPair(db:D1Database,id:number,rev:number,reason:string) {
  const result=await db.prepare(`UPDATE internal_transfer_pairs SET status='matched',reason=?,updated_at=?,
    prior_debit=(SELECT exclude_from_report FROM transactions WHERE id=debit_id),
    prior_credit=(SELECT exclude_from_report FROM transactions WHERE id=credit_id)
    WHERE id=? AND status='pending'
    AND NOT EXISTS(SELECT 1 FROM credit_card_activity WHERE cash_tx_id IN(debit_id,credit_id))
    AND (SELECT revision FROM internal_transfer_revision WHERE id=1)=?`)
    .bind(reason,new Date().toISOString(),id,rev).run();
  if(result.meta.changes) invalidateDashboardCache(db);
  return !!result.meta.changes;
}

/** A historical apply creates reviewable proposals only. It never posts or hides ledger rows. */
export async function reconcileInternalTransfers(db:D1Database, input:Record<string,unknown>) {
  await ensureSchema(db);
  const id=input.group_id, start=date(input.from), end=date(input.to), now=Date.now();
  must(typeof id==='string' && id.length===36,'Chọn một nhóm tài khoản.');
  must(Number.isFinite(start) && Number.isFinite(end) && start>=Date.UTC(2000,0,1) &&
    end<Date.UTC(2100,0,1) && start<=end && end-start<=31*day,
    'Chọn khoảng thời gian hợp lệ, tối đa 31 ngày.');
  must(input.dry_run===undefined || typeof input.dry_run==='boolean','dry_run không hợp lệ.');
  const state=await reviewRange(db,id,start,end,now);
  const proposed=state.candidates.slice(0,maxSuggestions);
  const dry=input.dry_run!==false;
  const fingerprint=await sha256Hex(JSON.stringify([id,start,end,state.rev,
    proposed.map(p=>[p.debit_id,p.credit_id,p.evidence,p.reason])]));
  // Bind the apply to the exact group, date range and candidates that were previewed.
  if(!dry) {
    must(state.candidates.length<=maxSuggestions,'Thu hẹp khoảng thời gian trước khi áp dụng.');
    must(input.preview_revision===state.rev && input.preview_fingerprint===fingerprint,'Bản xem trước đã cũ hoặc chưa có. Hãy xem trước lại.');
    await saveSuggestions(db,id,state.rev,proposed,now);
    const current=await db.prepare('SELECT revision FROM internal_transfer_revision WHERE id=1').first<number>('revision');
    must(current===state.rev,'Dữ liệu vừa thay đổi. Hãy xem trước lại.');
  }
  return { dry_run:dry, preview_revision:state.rev, preview_fingerprint:fingerprint, candidate_count:state.candidates.length,
    truncated:state.candidates.length>proposed.length, candidates:proposed };
}

export async function decideInternalTransfer(db:D1Database,input:Record<string,unknown>,decision:'matched'|'rejected') {
  await ensureSchema(db);
  const id=input.id;
  must(typeof id==='number' && Number.isSafeInteger(id) && id>0,'ID đối soát không hợp lệ.');
  const pair=await db.prepare(`SELECT p.*, d.transaction_date debit_date,c.transaction_date credit_date
    FROM internal_transfer_pairs p JOIN transactions d ON d.id=p.debit_id JOIN transactions c ON c.id=p.credit_id
    WHERE p.id=?`).bind(id).first<Pair>();
  must(pair,'Không thấy cặp giao dịch.');
  if(pair.status===decision) return {id,status:decision};
  if(decision==='rejected') {
    await db.prepare(`UPDATE internal_transfer_pairs SET status='rejected',
      reason=CASE WHEN status='matched' THEN 'manual_unmatched' ELSE 'manual_rejected' END,updated_at=?
      WHERE id=? AND status IN('pending','matched')`).bind(new Date().toISOString(),id).run();
    invalidateDashboardCache(db);
    return {id,status:decision};
  }
  must(pair.status==='pending','Cặp đã bị từ chối; không thể xác nhận lại.');
  const a=date(pair.debit_date), b=date(pair.credit_date);
  const state=await reviewRange(db,pair.group_id,Math.min(a,b),Math.max(a,b),Date.now());
  if(!state.candidates.some(p=>p.debit_id===pair.debit_id && p.credit_id===pair.credit_id)) {
    const after=await db.prepare('SELECT status FROM internal_transfer_pairs WHERE id=?').bind(id).first<string>('status');
    if(after==='matched') return {id,status:decision};
    throw new TransferInputError('Cặp không còn hợp lệ hoặc một giao dịch đã được ghép.');
  }
  try {
    if (!await matchPair(db,id,state.rev,'manual_confirmed')) {
      const after=await db.prepare('SELECT status FROM internal_transfer_pairs WHERE id=?').bind(id).first<string>('status');
      must(after==='matched','Dữ liệu vừa thay đổi. Hãy tải lại trước khi xác nhận.');
      invalidateDashboardCache(db);
    }
  } catch (error) {
    if(error instanceof TransferInputError) throw error;
    if(String(error).includes('internal_transfer_conflict') || String(error).includes('UNIQUE')) {
      throw new TransferInputError('Một giao dịch đã thuộc cặp khác. Hãy tải lại.');
    }
    throw error;
  }
  return {id,status:decision};
}

export async function updateReportVisibility(db:D1Database, input:Record<string,unknown>) {
  must(typeof input.transaction_id==='number' && Number.isSafeInteger(input.transaction_id) &&
    input.transaction_id>0 && typeof input.exclude_from_report==='boolean','ID hoặc trạng thái ẩn không hợp lệ.');
  try {
    const result=await updateTransaction(db,input.transaction_id,{exclude_from_report:input.exclude_from_report});
    must(result,'Không tìm thấy giao dịch.');
    return { transaction_id:input.transaction_id,exclude_from_report:input.exclude_from_report };
  } catch(error) {
    if(String(error).includes('internal_transfer_conflict')) {
      throw new TransferInputError('Hãy hủy ghép chuyển nội bộ trước khi hiện một giao dịch.');
    }
    throw error;
  }
}

export async function runInternalTransferMatching(db:D1Database,now=Date.now()) {
  await ensureSchema(db);
  const groups=await rows<{id:string}>(db,`SELECT id FROM internal_transfer_groups WHERE (SELECT count(*) FROM internal_transfer_members WHERE group_id=internal_transfer_groups.id)>=2 ORDER BY id`);
  for(const {id} of groups) {
    // Wait until both legs are old enough. Late deliveries outside the live sweep remain
    // eligible through explicit reconciliation; do not guess at a missing leg.
    try {
      for(let attempt=0;attempt<8;attempt++) {
        const state=await reviewRange(db,id,now-2*60*60_000,now,now);
        const since=date(state.group.auto_since);
        const live = new Set(state.legs.filter(l=>l.created>=since && l.timestamp>=since).map(l=>l.id));
        const ready=state.group.auto_match ? state.candidates.find(p=>p.ready && live.has(p.debit_id) && live.has(p.credit_id)) : undefined;
        const registered=date(state.group.created_at);
        const newLegs=new Set(state.legs.filter(l=>l.created>=registered && l.timestamp>=registered).map(l=>l.id));
        const proposed=state.candidates.filter(p=>newLegs.has(p.debit_id)&&newLegs.has(p.credit_id)).slice(0,maxSuggestions);
        if(ready && !proposed.includes(ready)) proposed.push(ready);
        await saveSuggestions(db,id,state.rev,proposed,now);
        if(!ready) break;
        const pair=await db.prepare(`SELECT id FROM internal_transfer_pairs
          WHERE group_id=? AND debit_id=? AND credit_id=? AND status='pending'`)
          .bind(id,ready.debit_id,ready.credit_id).first<number>('id');
        if(pair) await matchPair(db,pair,state.rev,'auto_confirmed');
      }
    } catch(error) {
      // A bounded sweep must not break the existing outbound retry cron.
      console.warn('[internal-transfer] reconciliation deferred',error instanceof TransferInputError?'scope':'database');
    }
  }
}
