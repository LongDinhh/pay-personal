import { useEffect, useState } from 'react';
import { requestJson } from '../api';
import type { InternalTransferStatus } from '../../shared/internal-transfers';

type Group = {id:string;name:string;window_minutes:number;auto_match:boolean;account_ids:number[]};
type Account = {id:number;bank:string;last4:string;holder:string;eligible:boolean;needs_review:boolean};
type Pair = {id:number;group_id:string;debit_id:number;credit_id:number;amount:number;status:InternalTransferStatus;
  reason:string;debit_bank:string;credit_bank:string;debit_last4:string;credit_last4:string;debit_date:string;credit_date:string};
type View = {groups:Group[];accounts:Account[];transfers:Pair[];next_before_id:number|null};
type Preview = {preview_revision:number;preview_fingerprint:string;candidate_count:number;truncated:boolean;candidates:{debit_id:number;credit_id:number;amount:number;reason:string}[]};
const URL='/api/admin/internal-transfers';
const money = (n:number) => new Intl.NumberFormat('vi-VN',{style:'currency',currency:'VND'}).format(n);
const vnDay=(date:Date)=>new Date(date.getTime()+7*3600000).toISOString().slice(0,10);
const empty=()=>({id:'',name:'',window_minutes:5,auto_match:false,account_ids:[] as number[]});
const statusLabels={pending:'Chờ xác nhận',matched:'Đã ghép',rejected:'Đã từ chối / hủy'};
const reasons: Record<string,string>={unique_evidence:'Có bằng chứng đối ứng',ambiguous:'Nhiều ứng viên',
  insufficient_evidence:'Thiếu bằng chứng',unverified_account:'Chưa xác minh tài khoản từ thông báo',
  auto_confirmed:'Hệ thống xác nhận',manual_confirmed:'Xác nhận thủ công',manual_unmatched:'Đã hủy ghép',manual_rejected:'Đã từ chối'};
const api = <T,>(payload:Record<string,unknown>) => requestJson<{data:T}>(URL,{method:'POST',body:JSON.stringify(payload)});

export default function InternalTransfers() {
  const [view,setView]=useState<View|null>(null);
  const [group,setGroup]=useState<Group>(empty);
  const [status,setStatus]=useState<InternalTransferStatus>('pending');
  const [start,setStart]=useState(()=>vnDay(new Date()));
  const [end,setEnd]=useState(()=>vnDay(new Date()));
  const [preview,setPreview]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const read=async (tab:InternalTransferStatus,before?:number)=>{
    const {data}=await requestJson<{data:View}>(`${URL}?status=${tab}${before ? `&before_id=${before}` : ''}`);
    setView(data);
  };
  useEffect(()=>{
    let active=true;
    requestJson<{data:View}>(`${URL}?status=${status}`).then(({data})=>{if(active)setView(data);},
      (error:Error)=>{if(active)setNotice(error.message);});
    return ()=>{active=false};
  },[status]);
  const action=async(fn:()=>Promise<void>)=>{
    setBusy(true);setNotice('');
    try{await fn();}catch(error){setNotice(error instanceof Error?error.message:'Không thực hiện được thao tác.');}
    finally{setBusy(false);}
  };
  const save=()=>action(async()=>{
    const {data}=await api<{group_id:string;groups:Group[]}>({action:'save_group',
      ...(group.id?{group_id:group.id}:{}),name:group.name,window_minutes:group.window_minutes,
      auto_match:group.auto_match,account_ids:group.account_ids});
    setGroup(data.groups.find(g=>g.id===data.group_id) ?? group);setPreview(null);
    await read(status);setNotice('Đã lưu nhóm.');
  });
  const reconcile=(apply:boolean)=>action(async()=>{
    const {data}=await api<Preview>({action:'reconcile',group_id:group.id,from:new Date(start+'T00:00:00+07:00').toISOString(),
      to:new Date(end+'T23:59:59.999+07:00').toISOString(),dry_run:!apply,
      ...(apply?{preview_revision:preview?.preview_revision,preview_fingerprint:preview?.preview_fingerprint}:{})});
    setPreview(data);
    if(apply){setStatus('pending');await read('pending');setNotice('Đã tạo đề xuất; chưa ẩn giao dịch.');}
  });
  const decide=(row:Pair,confirm:boolean)=>action(async()=>{
    const message=confirm ? 'Xác nhận và ẩn cả hai giao dịch khỏi báo cáo?'
      : row.status==='matched' ? 'Hủy ghép và khôi phục trạng thái báo cáo ban đầu?' : 'Từ chối cặp này?';
    if(!window.confirm(message))return;
    await api({action:confirm?'confirm':'reject',id:row.id});
    setPreview(null);await read(status);setNotice(confirm?'Đã xác nhận chuyển nội bộ.':'Đã cập nhật đối soát.');
  });
  return <section className="panel">
    <div className="panel-header"><div><h2>Chuyển tiền nội bộ</h2>
      <p className="panel-sub">Loại khỏi thu và chi khi xác nhận. Lịch sử giao dịch và số dư vẫn được giữ.</p></div></div>
    <div className="panel-body" style={{display:'grid',gap:12}}>
      <label className="field">Nhóm tài khoản
        <select value={group.id} onChange={e=>{setGroup(view?.groups.find(g=>g.id===e.target.value)??empty());setPreview(null);}}>
          <option value="">Tạo nhóm mới</option>{view?.groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </label>
      <label className="field">Tên nhóm
        <input value={group.name} maxLength={80} onChange={e=>setGroup({...group,name:e.target.value})} />
      </label>
      <fieldset><legend>Tài khoản đã đăng ký</legend>
        {view?.accounts.length===0 && <p>Thêm tài khoản ngân hàng trước khi tạo nhóm.</p>}
        {view?.accounts.map(a=>{
          const elsewhere=view.groups.some(g=>g.id!==group.id && g.account_ids.includes(a.id));
          return <label key={a.id} style={{display:'block'}}><input type="checkbox" checked={group.account_ids.includes(a.id)}
            disabled={(!a.eligible&&!group.account_ids.includes(a.id))||elsewhere}
            onChange={e=>{setGroup({...group,account_ids:e.target.checked?[...group.account_ids,a.id]:group.account_ids.filter(id=>id!==a.id)});setPreview(null);}} />
            {' '}{a.bank} · ••••{a.last4} · {a.holder}{elsewhere?' (đã thuộc nhóm khác)':a.needs_review?' (số tài khoản đã thay đổi)':!a.eligible?' (thiếu số đầy đủ)':''}</label>
        })}
      </fieldset>
      <label className="field">Cửa sổ ghép (phút)
        <input type="number" min={1} max={60} value={group.window_minutes}
          onChange={e=>{setGroup({...group,window_minutes:Number(e.target.value)});setPreview(null);}}/>
      </label>
      <label><input type="checkbox" checked={group.auto_match}
        onChange={e=>setGroup({...group,auto_match:e.target.checked})}/> Tự xác nhận cặp có bằng chứng duy nhất</label>
      <div><button className="btn" type="button" disabled={busy||!view||!group.name.trim()} onClick={()=>void save()}>Lưu nhóm</button></div>
      <fieldset><legend>Đối soát lịch sử (GMT+7)</legend>
        <label>Từ ngày <input type="date" value={start} onChange={e=>{setStart(e.target.value);setPreview(null);}}/></label>{' '}
        <label>Đến ngày <input type="date" value={end} onChange={e=>{setEnd(e.target.value);setPreview(null);}}/></label>{' '}
        <button className="btn btn-sm" type="button" disabled={busy||!group.id||!start||!end} onClick={()=>void reconcile(false)}>Xem trước</button>{' '}
        <button className="btn btn-sm" type="button" disabled={busy||!preview?.candidate_count||preview.truncated} onClick={()=>void reconcile(true)}>Tạo đề xuất</button>
        {preview && <div>
          <p>{preview.candidate_count} cặp ứng viên. {preview.truncated?'Thu hẹp khoảng ngày để áp dụng.':'Chưa thay đổi hiển thị giao dịch.'}</p>
          <ul>{preview.candidates.map(p=><li key={`${p.debit_id}:${p.credit_id}`}>#{p.debit_id} → #{p.credit_id} · {money(p.amount)} · {reasons[p.reason]??p.reason}</li>)}</ul>
        </div>}
      </fieldset>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <label>Trạng thái <select value={status} disabled={busy} onChange={e=>{setView(v=>v?{...v,transfers:[],next_before_id:null}:v);setStatus(e.target.value as InternalTransferStatus);}}>
          {Object.entries(statusLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <button className="btn btn-sm" type="button" disabled={busy} onClick={()=>void action(()=>read(status))}>Tải lại</button>
      </div>
      {view?.transfers.length===0 && <p>Chưa có cặp giao dịch ở trạng thái này.</p>}
      {view?.transfers.map(p=><article key={p.id}>
        <p><strong>{money(p.amount)}</strong> · {p.debit_bank} ••••{p.debit_last4} → {p.credit_bank} ••••{p.credit_last4}</p>
        <p>#{p.debit_id} → #{p.credit_id} · {new Date(p.debit_date).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})} · {reasons[p.reason]??p.reason}</p>
        {p.status==='pending' && <button type="button" className="btn btn-sm" disabled={busy} onClick={()=>void decide(p,true)}>Xác nhận</button>}{' '}
        {p.status!=='rejected' && <button type="button" className="btn btn-sm" disabled={busy} onClick={()=>void decide(p,false)}>{p.status==='matched'?'Hủy ghép':'Từ chối'}</button>}
      </article>)}
      {!!view?.next_before_id && <div><button className="btn btn-sm" type="button" disabled={busy} onClick={()=>void action(()=>read(status,view.next_before_id!))}>Trang sau</button></div>}
      {notice && <p role="status">{notice}</p>}
    </div>
  </section>;
}
