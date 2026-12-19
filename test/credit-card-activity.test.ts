import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { parseCardNotice } from '../src/shared/credit-card-notices';
import { creditCardsRequest } from '../src/worker/credit-cards-db';
import { cardActivityRequest, readCardMonth } from '../src/worker/credit-card-activity';
import { ensureSchema, getDashboardSummary } from '../src/worker/db';
import worker from '../src/worker/index';
import type { Env } from '../src/worker/env';

const purchase = '- VND 123,000\nThẻ 4 .... .... 1234\nChi tiêu: - VND 123,000 vào 15/12/2026 lúc 08:09:10 tại SAMPLE MARKET\nHạn mức khả dụng tạm tính: VND 9,000,000';
const foreign = '- USD 8.25/VND 215,000\nThẻ 4 .... .... 1234\nChi tiêu: - USD 8.25 vào 15/12/2026 lúc 17:19:20 tại SAMPLE SOFTWARE\nSố tiền quy đổi: VND 215,000\nHạn mức khả dụng tạm tính: VND 8,000,000';
const repay = '+ VND 338,000\nThẻ 4 .... .... 1234\nThanh toán dư nợ: + VND 338,000 vào 16/12/2026 lúc 19:00:00';
const refund = '+ VND 15,000\nThẻ 4 .... .... 1234\nHoàn tiền: + VND 15,000 vào 17/12/2026 lúc 19:00:00 tại SAMPLE MARKET';

const card = {
  issuer:'Demo Bank', nickname:'Demo card', last4:'1234',credit_limit:10_000_000,statement_day:25,payment_due_day:5,
  statement_month:'2025-12',billed_amount:0,unbilled_amount:0,installments:[],
};
async function setup(db=createMemoryD1()) {
  await ensureSchema(db);
  const env:Env={DB:db,ADMIN_PASSWORD:'local-card-admin',SESSION_SECRET:'local-card-session',INGEST_SECRET:'local-card-hook'};
  const origin='https://tests.example';
  const request=(path:string,method='GET',body?:object,headers:Record<string,string>={})=>worker.fetch(new Request(origin+path,
    {method,headers:{'content-type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})}),env);
  await db.prepare("INSERT INTO settings(key,value,updated_at) VALUES('ui_preferences',?,CURRENT_TIMESTAMP)").bind('{"enabled_modules":["creditcards"]}').run();
  const id=crypto.randomUUID();
  const [status,rec]=await creditCardsRequest(db,'POST',{action:'save',id,card,revision:''});
  expect(status).toBe(201);
  if (!('card'in rec)) throw Error('No card');
  const feed=await cardActivityRequest(db,'POST',{action:'feed',id,revision:rec.card.revision,bank_code:'ACB',app_name:'Demo Bank'});
  expect(feed[0]).toBe(200);
  const ingest=(message:string,app='Demo Bank',extras:object={},authorized=true)=>request('/api/ingest/webhook','POST',
    {appName:app,sender:'Phone demo',message,...extras},authorized?{'X-Api-Key':env.INGEST_SECRET!}:{});
  const act=(body:object)=>cardActivityRequest(db,'POST',body);
  const ledger=()=>db.prepare('SELECT id,amount,exclude_from_report,balance_after FROM transactions ORDER BY id').all();
  const review=()=>db.prepare('SELECT * FROM credit_card_activity ORDER BY id').all<{id:number}>();
  return {db,request,ingest,act,review,ledger,cardId:id};
}

describe('card parser fixtures',()=>{
  it('extracts actual notification time, VND, decimal foreign original, conversion and limits separately',()=>{
    expect(parseCardNotice(purchase)).toMatchObject({kind:'purchase',original_minor:123000,currency:'VND',
      occurred_at:'2026-12-15T01:09:10.000Z',amount_vnd:123000,available_vnd:9000000,merchant:'SAMPLE MARKET'});
    expect(parseCardNotice(foreign)).toMatchObject({original_minor:825,currency:'USD',amount_vnd:215000,available_vnd:8000000});
    expect(parseCardNotice(repay)?.kind).toBe('repayment');
    expect(parseCardNotice(refund)?.kind).toBe('refund');
  });
  it('rejects invalid dates, numbers, full card numbers, inconsistent quotes and lookalike messages',()=>{
    for (const sample of [purchase.replace('15/12/2026','31/11/2026'),purchase.replace('08:09:10','24:01:00'),
      purchase.replace('123,000','123,01'),foreign.replace('215,000','211,000'),purchase.replace('Thẻ 4 .... .... 1234','Thẻ 4111 2222 3333 1234'),
      purchase.replace('Chi tiêu','Ưu đãi'),purchase+'\nUnexpected']) expect(parseCardNotice(sample)).toBeNull();
  });
});

describe('card intake and reconciliation',()=>{
  it('checks HTTP auth, separates uncertain cards from ordinary cash, and deduplicates webhook retries',async()=>{
    const {db,request,ingest,review,ledger}=await setup();
    expect((await request('/api/credit-cards/activity')).status).toBe(401);
    expect((await ingest(purchase,'Demo Bank',{},false)).status).toBe(401);
    expect(await (await ingest(purchase,'Unknown app')).json()).toMatchObject({status:'skipped'});
    expect(await (await ingest(purchase,'Demo Bank',{app_name:'Conflicting app'})).json()).toMatchObject({status:'skipped'});
    expect(await (await ingest(purchase)).json()).toMatchObject({status:'processed'});
    expect(await (await ingest(purchase,'Demo Bank',{event_id:'different retry id'})).json()).toMatchObject({status:'duplicate'});
    expect(await (await ingest(purchase.replace('Chi tiêu','Phiên bản chưa hỗ trợ'))).json()).toMatchObject({status:'skipped'});
    expect((await review()).results).toHaveLength(1);
    expect((await ledger()).results).toHaveLength(0);
    expect(await readCardMonth(db,'2026-12')).toMatchObject({pending:1,net_spend_vnd:0,unresolved:3});
    const bank='Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +21,000VND. Nội dung giao dịch: DH1021 chuyển tiền. Số dư cuối: 76,056VND';
    expect(await (await ingest(bank,'Agribank')).json()).toMatchObject({status:'processed'});
    expect((await ledger()).results).toHaveLength(1);
  });

  it('handles two card notices in one webhook without creating bank rows',async()=>{
    const {ingest,review,ledger}=await setup();
    const result=await (await ingest(purchase+'\n\n'+foreign)).json();
    expect(result).toMatchObject({status:'processed',batch_count:2,processed_count:2});
    expect((await review()).results).toHaveLength(2);
    expect((await ledger()).results).toHaveLength(0);
  });

  it('books card spending and refunds once, preserving original and converted amounts',async()=>{
    const {db,ingest,act,review,ledger}=await setup();
    for (const notice of [purchase, foreign, refund]) expect(await (await ingest(notice)).json()).toMatchObject({status:'processed'});
    expect(await readCardMonth(db,'2026-12')).toMatchObject({net_spend_vnd:0,pending:3});
    const [domestic,usd,back]=(await review()).results;
    const confirm=(id:number,booked_date:string,amount_vnd?:number)=>act({action:'confirm',id,booked_date,amount_vnd});
    expect((await confirm(usd.id,'2026-12-14',217000))[0]).toBe(409);
    expect((await confirm(domestic.id,'2026-12-15'))[0]).toBe(200);
    expect((await confirm(usd.id,'2026-12-16',217000))[0]).toBe(200);
    expect((await confirm(usd.id,'2026-12-16',217000))[0]).toBe(409);
    expect((await confirm(back.id,'2026-12-18'))[0]).toBe(200);
    expect(await readCardMonth(db,'2026-12')).toMatchObject({purchases_vnd:340000,refunds_vnd:15000,net_spend_vnd:325000,pending:0});
    expect(await db.prepare('SELECT original_minor,amount_vnd,booked_amount_vnd,currency FROM credit_card_activity WHERE id=?').bind(usd.id).first())
      .toEqual({original_minor:825,amount_vnd:215000,booked_amount_vnd:217000,currency:'USD'});
    expect((await ledger()).results).toHaveLength(0);
    expect((await getDashboardSummary(db)).credit_card_month).toBeDefined();
  });

  it('serializes concurrent claims and preserves the originating cash row on disposable D1',async()=>{
    const req=createRequire(import.meta.url);
    const {Miniflare}=createRequire(req.resolve('wrangler/package.json'))('miniflare');
    const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',
      d1Databases:['DB'],compatibilityDate:'2026-04-01'});
    try {
      const {db,act,ingest,review,ledger}=await setup(await mf.getD1Database('DB'));
      await db.prepare(`INSERT INTO bank_accounts(id,bank_code,bank_bin,bank_name,account_number,account_holder,created_at)
        VALUES(1,'ACB','970416','ACB','9876543210','Demo','2026-01-01')`).run();
      await db.prepare(`INSERT INTO transactions(id,bank_code,bank_name,account_number,transaction_date,amount,transaction_type,balance_after,source,created_at)
        VALUES(51,'ACB','ACB','9876543210','2026-12-16T12:00:00.000Z',338000,'debit',1234567,'webhook','2026-12-16T12:00:00.000Z')`).run();
      const replies = await Promise.all([ingest(repay),ingest(repay.replace('19:00:00','19:00:01'))]);
      for (const resp of replies) expect(await resp.json()).toMatchObject({status:'processed'});
      const rows=(await review()).results;
      expect(rows).toHaveLength(2);
      const results=await Promise.all(rows.map(r=>act({action:'confirm',id:r.id,booked_date:'2026-12-17',cash_tx_id:51})));
      expect(results.map(r=>r[0]).sort()).toEqual([200,409]);
      expect((await ledger()).results).toEqual([{id:51,amount:338000,balance_after:1234567,exclude_from_report:1}]);
      expect(await readCardMonth(db,'2026-12')).toMatchObject({repayment_vnd:338000,net_spend_vnd:0});
    } finally {await mf.dispose();}
  },20_000);

  it('links only one verified cash debit to repayment and undo restores visibility without changing cash',async()=>{
    const {db,ingest,act,review,ledger}=await setup();
    expect(await (await ingest(repay)).json()).toMatchObject({status:'processed'});
    const row=(await review()).results[0];
    const confirm=(cash_tx_id?:number)=>act({action:'confirm',id:row.id,booked_date:'2026-12-17',cash_tx_id});
    expect((await confirm())[0]).toBe(409);
    const insert=(id:number,type:string,value:number,hidden=0)=>db.prepare(
      `INSERT INTO transactions(id,bank_code,bank_name,account_number,transaction_date,amount,transaction_type,balance_after,exclude_from_report,source)
      VALUES (?,'ACB','ACB','9876543210','2026-12-16T12:00:00.000Z',?,?,1234567,?,'webhook')`
    ).bind(id,value,type,hidden).run();
    await db.prepare(`INSERT INTO bank_accounts(id,bank_code,bank_bin,bank_name,account_number,account_holder,created_at)
      VALUES(1,'ACB','970416','ACB','9876543210','Demo','2026-01-01')`).run();
    await insert(51,'credit',338000);
    await insert(52,'debit',338001);
    await insert(53,'debit',338000);
    await insert(54,'debit',338000,1);
    expect((await confirm(51))[0]).toBe(409);
    expect((await confirm(52))[0]).toBe(409);
    expect((await confirm(53))[0]).toBe(200);
    expect((await confirm(53))[0]).toBe(409);
    expect((await ledger()).results[2]).toMatchObject({id:53,amount:338000,balance_after:1234567,exclude_from_report:1});
    expect(await readCardMonth(db,'2026-12')).toMatchObject({net_spend_vnd:0,repayment_vnd:338000});
    await expect(db.prepare('DELETE FROM transactions WHERE id=53').run()).rejects.toThrow();
    await expect(db.prepare('UPDATE transactions SET amount=10 WHERE id=53').run()).rejects.toThrow();
    expect((await act({action:'reopen',id:row.id}))[0]).toBe(200);
    expect((await ledger()).results[2]).toMatchObject({id:53,exclude_from_report:0});
    expect((await confirm(54))[0]).toBe(200);
    expect((await act({action:'reopen',id:row.id}))[0]).toBe(200);
    expect((await ledger()).results[3]).toMatchObject({id:54,exclude_from_report:1});
  });
});
