import { useEffect, useState, type FormEvent } from 'react';
import type { CreditCardRecord } from '../../shared/credit-cards';
import { todayVN } from '../../shared/credit-cards';
import { formatCardOriginal, type CardActivity as Activity, type CardActivityResponse } from '../../shared/credit-card-notices';
import { VIETQR_BANKS } from '../../shared/banks';
import { formatVND } from '../../shared/vietqr';
import { requestJson } from '../api';

const url = '/api/credit-cards/activity';
const kind = { purchase: 'Chi tiêu', refund: 'Hoàn tiền', repayment: 'Trả dư nợ' };
const time = (at:string) => new Date(at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
const amount = {className:'input',type:'number',min:1,max:99_999_999_999,step:1} as const;

export function CardActivityPanel({cards, revision}:{cards:CreditCardRecord[];revision:number}) {
  const [month,setMonth] = useState(todayVN().slice(0,7));
  const [data,setData] = useState<CardActivityResponse>();
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [version,refresh] = useState(0);
  const [selected,select] = useState<number>();
  useEffect(() => {
    const c=new AbortController();
    setLoading(true);
    requestJson<CardActivityResponse>(url+'?month='+encodeURIComponent(month),{signal:c.signal})
      .then(r=>{if(!c.signal.aborted)setData(r)})
      .catch(e=>{if(!c.signal.aborted)setError(e.message)})
      .finally(()=>{if(!c.signal.aborted)setLoading(false)});
    return ()=>c.abort();
  },[month,revision,version]);

  async function change(body:Record<string,unknown>) {
    if (busy) return;
    setBusy(true);setError('');
    try {
      await requestJson(url,{method:'POST',body:JSON.stringify(body)});
      select(undefined);refresh(v=>v+1);
    } catch(e) {setError((e as Error).message)}
    finally {setBusy(false)}
  }

  function confirm(e:FormEvent<HTMLFormElement>,a:Activity) {
    e.preventDefault();
    const f=new FormData(e.currentTarget);
    void change({action:'confirm',id:a.id,booked_date:f.get('booked_date'),
      ...(f.get('amount_vnd') ? {amount_vnd:Number(f.get('amount_vnd'))}:{}),
      ...(f.get('cash_tx_id') ? {cash_tx_id:Number(f.get('cash_tx_id'))}:{})});
  }

  return <section className="panel panel-body ledger-panel">
    <h2>Đối soát giao dịch thẻ</h2>
    <p className="panel-sub">Thông báo chỉ là dữ liệu tạm tính. Chỉ xác nhận sau khi thấy giao dịch đã hạch toán trên sao kê. Cấu hình nguồn không xử lý lại các giao dịch cũ.</p>
    <label>Tháng đã hạch toán <input className="input" type="month" value={month} onChange={e=>{if(e.target.value)setMonth(e.target.value)}} /></label>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">Đang tải đối soát…</p>}
    {data && !loading && <>
      <p><strong>Chi thẻ ròng: {formatVND(data.summary.net_spend_vnd)}</strong> · Hoàn {formatVND(data.summary.refunds_vnd)} · Trả dư nợ {formatVND(data.summary.repayment_vnd)} (không tính vào chi)</p>
      <p className="panel-sub">{data.summary.pending} giao dịch chờ xác nhận · {data.summary.unresolved} thông báo chưa nhận diện. Hiển thị tối đa 150 giao dịch, ưu tiên mục chờ.</p>
      {cards.map(({id,revision,card})=>{
        const feed=data.feeds[id], observation=data.observations[id];
        return <details key={id}>
          <summary>{card.nickname} •••• {card.last4} · {feed ? 'Đang nhận từ '+feed.app_name : 'Chưa bật nhận thông báo'}</summary>
          {observation && <p className="panel-sub">Hạn mức khả dụng được báo: {formatVND(observation.amount_vnd)} lúc {time(observation.occurred_at)}. Không phải số dư tiền hoặc dư nợ sao kê.</p>}
          <form className="ledger-fields" onSubmit={e=>{
            e.preventDefault(); const f=new FormData(e.currentTarget);
            void change({action:'feed',id,revision,bank_code:f.get('bank'),app_name:f.get('app')});
          }}>
            <label>Ngân hàng phát hành<select className="input" name="bank" defaultValue={feed?.bank_code??''} required>
              <option value="">Chọn ngân hàng</option>{VIETQR_BANKS.map(b=><option key={b.code} value={b.code}>{b.shortName}</option>)}
            </select></label>
            <label>Tên app nguồn trong webhook<input className="input" name="app" required maxLength={64} defaultValue={feed?.app_name??''} /></label>
            <div className="ledger-actions"><button className="btn" disabled={busy}>Lưu nguồn</button>
            {feed && <button type="button" className="btn" disabled={busy} onClick={()=>void change({action:'disable_feed',id,revision})}>Tạm dừng</button>}</div>
          </form>
          <p className="panel-sub">Dùng trường appName của webhook iPhone đã xác thực, không dùng tên người gửi hoặc tên thiết bị. Có thể bật lại đúng nguồn cũ.</p>
        </details>;
      })}
      {data.activities.map(a=><article key={a.id} className="ledger-stack">
        <div><strong>{kind[a.kind]} · {formatCardOriginal(a.original_minor,a.currency)}</strong>
          {a.currency!=='VND' && a.amount_vnd!=null ? ' · '+formatVND(a.amount_vnd) : ''}
          {' · '+(cards.find(c=>c.id===a.card_id)?.card.nickname??'Thẻ')+(a.merchant?' · '+a.merchant:'')}
        </div>
        <div className="panel-sub">Thông báo: {time(a.occurred_at)}{a.booked_date?' · Sao kê: '+a.booked_date+' · '+formatVND(a.booked_amount_vnd??0):a.status==='dismissed'?' · Đã bỏ qua':' · Chờ đối soát'}{a.cash_tx_id?' · Dòng tiền #'+a.cash_tx_id:''}</div>
        {a.status==='pending' ? <div className="ledger-actions">
          <button className="btn" disabled={busy} onClick={()=>select(selected===a.id?undefined:a.id)}>Đối soát</button>
          <button className="btn" disabled={busy} onClick={()=>void change({action:'dismiss',id:a.id})}>Bỏ qua</button>
        </div> : <button className="btn" disabled={busy} onClick={()=>void change({action:'reopen',id:a.id})}>{a.status==='dismissed'?'Mở lại':'Hủy xác nhận'}</button>}
        {selected===a.id && <form onSubmit={e=>confirm(e,a)} className="ledger-fields">
          <label>Ngày hạch toán theo sao kê<input className="input" name="booked_date" type="date" max={todayVN()} required /></label>
          {a.currency!=='VND' && <label>VND trên sao kê<input {...amount} name="amount_vnd" required /></label>}
          {a.kind==='repayment' && <label>ID giao dịch trừ tiền đã kiểm tra<input {...amount} name="cash_tx_id" required /></label>}
          <div><button className="btn btn-primary" disabled={busy}>Xác nhận theo sao kê</button></div>
        </form>}
      </article>)}
      {data.unresolved.map(u=><div className="ledger-actions" key={u.id}>
        <span>•••• {u.last4} · {time(u.received_at)} · {u.reason}</span>
        <button className="btn" disabled={busy} onClick={()=>void change({action:'dismiss_unresolved',id:u.id})}>Bỏ qua</button>
      </div>)}
    </>}
  </section>;
}
