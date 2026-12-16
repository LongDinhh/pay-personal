import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { findTransferCandidates, internalAccountIdentity, type TransferLeg } from '../src/shared/internal-transfers';
import { ensureSchema, getDashboardSummary } from '../src/worker/db';
import { decideInternalTransfer, listInternalTransfers, reconcileInternalTransfers, runInternalTransferMatching,
  saveAccountGroup, updateReportVisibility } from '../src/worker/internal-transfers';
import { applySnapshot, backup, validateBackup, snapshot } from '../src/worker/ledger-backup';
import { sha256Hex } from '../src/worker/crypto';
import type { Env } from '../src/worker/env';
import worker from '../src/worker/index';
import { createMemoryD1 } from './helpers/d1-sqlite';

const from=new Date(Date.now()-3600_000).toISOString(), to=new Date(Date.now()+60_000).toISOString();
const d:TransferLeg={id:1,amount:500_000,direction:'debit',timestamp:1000,created:1000,identity:'VCB:00123456789',
  description:'Chuyển đến STK 00098765432',reference:null,verified:true};
const c:TransferLeg={id:2,amount:d.amount,direction:'credit',timestamp:2000,created:2000,identity:'ACB:00098765432',
  description:'Nhận từ tài khoản 00123456789',reference:null,verified:true};

describe('internal transfer candidate rules',()=>{
  it('normalizes canonical bank aliases and preserves leading zeros, rejects masks and unknown banks',()=>{
    expect(internalAccountIdentity('Vietcombank','00.1234.56789')).toBe(d.identity);
    expect(internalAccountIdentity('VCB','xxx6789')).toBeNull();
    expect(internalAccountIdentity('OTHER','00123456789')).toBeNull();
  });
  it('matches reversed delivery with directional counterparty proof only once settled',()=>{
    expect(findTransferCandidates([c,d],300_000,new Set(),310_000)).toMatchObject([
      {debit_id:1,credit_id:2,evidence:'counterparty_account',ready:true}]);
    expect(findTransferCandidates([c,d],300_000,new Set(),300_000)[0].ready).toBe(false);
    expect(findTransferCandidates([c,{...d,verified:false}],300_000,new Set(),310_000)[0]).toMatchObject({ready:false,reason:'unverified_account'});
  });
  it('will not auto-match same-account, different amount, out-of-window, weak or ambiguous pairs',()=>{
    expect(findTransferCandidates([d,{...c,identity:d.identity},{...c,amount:12},{...c,timestamp:1_000_000}],300_000,new Set(),2_000_000)).toEqual([]);
    expect(findTransferCandidates([d,{...c,description:null}],300_000,new Set(),2_000_000)[0]).toMatchObject({ready:false,reason:'insufficient_evidence'});
    expect(findTransferCandidates([d,c,{...c,id:3,description:null}],300_000,new Set(),2_000_000)
      .map(x=>x.reason)).toEqual(['ambiguous','ambiguous']);
    expect(findTransferCandidates([d,c],300_000,new Set(['1:2']),310_000)).toEqual([]);
  });
});

async function bank(db:D1Database,id:number,code:string,number:string) {
  await db.prepare('INSERT INTO bank_accounts(id,bank_code,bank_bin,bank_name,account_number,account_holder,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(id,code,'970000',code,number,'Test',new Date().toISOString()).run();
}
async function setup(auto=false){
  const db=createMemoryD1();await ensureSchema(db);
  await bank(db,1,'VCB','00123456789');
  await bank(db,2,'ACB','00098765432');
  await bank(db,3,'TCB','00000012345');
  const g=await saveAccountGroup(db,{name:'Gia đình',account_ids:[1,2],auto_match:auto});
  return {db,id:g.group_id};
}
async function insert(db:D1Database, leg:TransferLeg, hidden=0, when=new Date(Date.now()-60_000).toISOString(), proof=true) {
  const [code,num]=leg.identity.split(':');
  const rs=await db.prepare(`INSERT INTO transactions
    (bank_code,bank_name,account_number,amount,transaction_type,transaction_date,description,balance_after,source,reference_code,created_at,exclude_from_report)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(code,code,num,leg.amount,leg.direction,when,leg.description,
      leg.direction==='debit'?100_000:800_000,'webhook',leg.reference,when,hidden).run();
  const id=Number(rs.meta.last_row_id);
  if(proof) await db.prepare('INSERT INTO internal_transfer_attested VALUES(?,?)').bind(id,leg.identity).run();
  return id;
}
const flags=(db:D1Database)=>db.prepare('SELECT id,exclude_from_report FROM transactions ORDER BY id').all<{id:number;exclude_from_report:number}>()
  .then(x=>x.results.map(v=>v.exclude_from_report));
async function proposals(db:D1Database,id:string){
  const input={group_id:id,from,to};
  const dry=await reconcileInternalTransfers(db,input);
  await reconcileInternalTransfers(db,{...input,dry_run:false,preview_revision:dry.preview_revision,preview_fingerprint:dry.preview_fingerprint});
  return (await listInternalTransfers(db)).transfers;
}

describe('D1 matching and report integration',()=>{
  it('dry-run writes nothing, revalidates revision, and only confirmation excludes both from reporting',async()=>{
    const {db,id}=await setup();
    await insert(db,c,1); await insert(db,d);
    const before=await getDashboardSummary(db);
    const preview=await reconcileInternalTransfers(db,{group_id:id,from,to});
    expect(preview.candidate_count).toBe(1);
    expect((await listInternalTransfers(db)).transfers).toEqual([]);
    await insert(db,{...c,identity:'TCB:00000012345',amount:12345});
    await expect(reconcileInternalTransfers(db,{group_id:id,from,to,dry_run:false,preview_revision:preview.preview_revision,preview_fingerprint:preview.preview_fingerprint})).rejects.toThrow(/cũ/);
    const [pair]=await proposals(db,id);
    expect(await flags(db)).toEqual([1,0,0]);
    await decideInternalTransfer(db,{id:pair.id},'matched');
    await decideInternalTransfer(db,{id:pair.id},'matched');
    expect(await flags(db)).toEqual([1,1,0]);
    const after=await getDashboardSummary(db);
    expect(after.today_debit).toBe(0);
    expect(before.account_summaries.filter(a=>a.latest_balance!==null)).toHaveLength(2);
    for (const a of before.account_summaries) {
      if(a.bank_code!=='TCB') expect(after.account_summaries.find(b=>b.bank_code===a.bank_code)?.latest_balance).toBe(a.latest_balance);
    }
    await expect(updateReportVisibility(db,{transaction_id:pair.debit_id,exclude_from_report:false})).rejects.toThrow(/hủy ghép/);
    await decideInternalTransfer(db,{id:pair.id},'rejected');
    expect(await flags(db)).toEqual([1,0,0]);
    expect((await listInternalTransfers(db,{status:'rejected'})).transfers[0].reason).toBe('manual_unmatched');
    expect((await reconcileInternalTransfers(db,{group_id:id,from,to})).candidate_count).toBe(0);
  });
  it('does not turn on automation historically; new legs arriving credit-first match once after settling',async()=>{
    const {db,id}=await setup(true);
    await insert(db,c); await insert(db,d);
    const time=new Date(Date.now()+1000).toISOString();
    const liveC=await insert(db,{...c,amount:1111},0,time);
    await runInternalTransferMatching(db,Date.now()+360_000);
    expect((await listInternalTransfers(db,{status:'matched'})).transfers).toEqual([]);
    const liveD=await insert(db,{...d,amount:1111},0,time);
    await runInternalTransferMatching(db,Date.now()+360_000);
    await runInternalTransferMatching(db,Date.now()+360_000);
    expect((await listInternalTransfers(db,{status:'matched'})).transfers).toMatchObject([{debit_id:liveD,credit_id:liveC}]);
    expect(await flags(db)).toEqual([0,0,1,1]);
  });
  it('cannot claim a debit twice; DB guard keeps the losing credit visible',async()=>{
    const {db,id}=await setup();
    await insert(db,d); await insert(db,c); await insert(db,{...c,description:null});
    const pairs=await proposals(db,id);
    expect(pairs.map(p=>p.reason)).toEqual(['ambiguous','ambiguous']);
    await decideInternalTransfer(db,{id:pairs[0].id},'matched');
    await expect(decideInternalTransfer(db,{id:pairs[1].id},'matched')).rejects.toThrow();
    await expect(db.prepare("UPDATE internal_transfer_pairs SET status='matched',prior_debit=0,prior_credit=0 WHERE id=?")
      .bind(pairs[1].id).run()).rejects.toThrow(/internal_transfer_conflict/);
    expect((await flags(db)).filter(x=>x===1)).toHaveLength(2);
  });
  it('allows only one concurrent claim on disposable Workers D1',async()=>{
    const req=createRequire(import.meta.url);
    const {Miniflare}=createRequire(req.resolve('wrangler/package.json'))('miniflare');
    const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',
      d1Databases:['DB'],compatibilityDate:'2026-04-01'});
    try {
      const db:D1Database=await mf.getD1Database('DB');
      await ensureSchema(db);
      await bank(db,1,'VCB','00123456789');await bank(db,2,'ACB','00098765432');
      const {group_id}=await saveAccountGroup(db,{name:'Gia đình',account_ids:[1,2]});
      await insert(db,d);await insert(db,c);await insert(db,{...c,description:null});
      const pairs=await proposals(db,group_id);
      const results=await Promise.allSettled(pairs.map(p=>decideInternalTransfer(db,{id:p.id},'matched')));
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
      expect((await flags(db)).filter(x=>x===1)).toHaveLength(2);
    } finally {await mf.dispose();}
  },20_000);
  it('round-trips confirmed pairs and the original flag through backup restore',async()=>{
    const {db,id}=await setup();
    await insert(db,d,1);await insert(db,c);
    const [pair]=await proposals(db,id);
    await decideInternalTransfer(db,{id:pair.id},'matched');
    const data=await validateBackup(await backup(db));
    const restored=createMemoryD1();
    await applySnapshot(restored,await snapshot(restored),data);
    expect(await flags(restored)).toEqual([1,1]);
    await decideInternalTransfer(restored,{id:pair.id},'rejected');
    expect(await flags(restored)).toEqual([1,0]);
  });
  it('keeps old backup checksums valid and removes pair when explicitly deleting an original ledger entry',async()=>{
    const {db,id}=await setup();
    await insert(db,d);await insert(db,c);
    const [pair]=await proposals(db,id);
    await decideInternalTransfer(db,{id:pair.id},'matched');
    await db.prepare('DELETE FROM transactions WHERE id=?').bind(pair.debit_id).run();
    expect(await flags(db)).toEqual([0]);
    const f=await backup(db);
    const old=Object.fromEntries(Object.entries(f.tables).filter(([key])=>!key.startsWith('internal_transfer')));
    await expect(validateBackup({...f,tables:old as typeof f.tables,checksum:await sha256Hex(JSON.stringify(old))}))
      .resolves.toMatchObject({internal_transfer_groups:[],internal_transfer_pairs:[]});
  });
});

describe('authenticated entry points',()=>{
  it('enforces admin cookies, same-origin writes, and review before a report change',async()=>{
    const {db,id}=await setup();
    await insert(db,d);await insert(db,c);
    const env:Env={DB:db,ADMIN_PASSWORD:'local-test-admin',SESSION_SECRET:'local-test-session'};
    const base='https://shop.example';
    const login=await worker.fetch(new Request(base+'/api/auth/login',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({password:env.ADMIN_PASSWORD})}),env);
    const cookie=login.headers.get('Set-Cookie')?.split(';')[0]??'';
    expect(cookie).toContain('pp_session=');
    const post=(body:object,origin=base)=>worker.fetch(new Request(base+'/api/admin/internal-transfers',
      {method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
    expect((await post({action:'reconcile'},'https://other.example')).status).toBeOneOf([401,403]);
    const input={action:'reconcile',group_id:id,from,to};
    const response=await post(input);
    expect(response.status).toBe(200);
    const preview=await response.json() as {data:{preview_revision:number;preview_fingerprint:string;candidate_count:number}};
    expect(preview.data.candidate_count).toBe(1);
    expect((await post({...input,dry_run:false,preview_revision:preview.data.preview_revision,preview_fingerprint:preview.data.preview_fingerprint})).status).toBe(200);
    expect(await flags(db)).toEqual([0,0]);
    const pair=(await listInternalTransfers(db)).transfers[0];
    expect((await post({action:'confirm',id:pair.id})).status).toBe(200);
    expect(await flags(db)).toEqual([1,1]);
  });
  it('attests the full bank account in a real shortcut webhook without changing parsing',async()=>{
    const {db}=await setup();
    const env:Env={DB:db,ADMIN_PASSWORD:'internal-test-admin',SESSION_SECRET:'internal-test-session',INGEST_SECRET:'internal-test-webhook'};
    const res=await worker.fetch(new Request('https://shop.example/api/ingest/webhook',{method:'POST',
      headers:{'X-Api-Key':env.INGEST_SECRET!,'Content-Type':'application/json'},
      body:JSON.stringify({title:'iPhone',message:'Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +21,000VND. Nội dung giao dịch: DH1021 chuyển tiền. Số dư cuối: 76,056VND'})}),env);
    expect(await res.json()).toMatchObject({status:'processed'});
    expect(await db.prepare('SELECT identity FROM internal_transfer_attested').first('identity')).toMatch(/:1900123456789$/);
    expect(await flags(db)).toEqual([0]);
    const denied=await worker.fetch(new Request('https://shop.example/api/admin/internal-transfers'),env);
    expect(denied.status).toBe(401);
  });
});
