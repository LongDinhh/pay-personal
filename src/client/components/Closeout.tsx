import { useEffect, useRef, useState } from 'react';
import { Calculator, Download, X } from 'lucide-react';
import { CLOSEOUT_EXPORT_LIMIT, parseVnWallTime, vnWallTime, type CloseoutReport } from '../../shared/closeout';
import type { BankAccountRecord } from '../../shared/types';
import { formatVND } from '../../shared/vietqr';
import { api, requestJson } from '../api';
import './closeout.css';

function dayAtMidnight(offset: number) {
  return vnWallTime(new Date(Date.now() + offset * 86400000).toISOString()).slice(0, 10) + 'T00:00';
}

export function CloseoutButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Calculator size={15} aria-hidden="true" /> Chốt ca
      </button>
      {open && <CloseoutDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function CloseoutDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [accounts, setAccounts] = useState<BankAccountRecord[] | null>(null);
  const [account, setAccount] = useState('');
  const [from, setFrom] = useState(() => dayAtMidnight(0));
  const [to, setTo] = useState(() => dayAtMidnight(1));
  const [report, setReport] = useState<CloseoutReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signal = useRef<AbortController | null>(null);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let active = true;
    void api.listBankAccounts().then(({ data }) => {
      if (!active) return;
      setAccounts(data);
      if (data.length === 1) setAccount(String(data[0].id));
    }).catch(() => {
      if (active) setError('Không tải được tài khoản. Đóng và mở lại báo cáo để thử lại.');
    });
    return () => {
      active = false;
      signal.current?.abort();
      modal.close();
    };
  }, []);

  function clear() {
    setReport(null);
    setError('');
  }

  const query = new URLSearchParams({ account_id: account, from, to });
  async function run(page: number, exportCsv = false) {
    if (!parseVnWallTime(from) || !parseVnWallTime(to) || from >= to) {
      setError('Giờ kết thúc phải sau giờ bắt đầu.');
      return;
    }
    const controller = new AbortController();
    signal.current?.abort();
    signal.current = controller;
    setBusy(true);
    setError('');
    try {
      if (!exportCsv) {
        const result = await requestJson<CloseoutReport>(`/api/closeout?${query}&page=${page}`, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setReport(result);
        return;
      }
      const response = await fetch(`/api/closeout/export.csv?${query}`, {
        credentials: 'same-origin', signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Không thể xuất tệp CSV.');
      }
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `chot-ca-${from.slice(0, 10)}-${account}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (e) {
      if (!controller.signal.aborted) {
        if (!exportCsv) setReport(null);
        setError(e instanceof Error ? e.message : 'Không thể tải báo cáo chốt ca.');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const pages = report ? Math.ceil(report.total / report.limit) : 0;
  return (
    <dialog ref={dialog} className="modal-box closeout" aria-labelledby="closeout-heading"
      onCancel={e => { e.preventDefault(); onClose(); }}>
      <div className="dialog-inner">
        <div className="dialog-head">
          <h3 id="closeout-heading">Chốt ca theo tài khoản</h3>
          <button className="btn btn-sm" type="button" aria-label="Đóng chốt ca" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">
          <form onSubmit={e => { e.preventDefault(); void run(1); }}>
            <fieldset disabled={busy} className="closeout-filters">
              <label className="field">
                <span className="field-label">Tài khoản ngân hàng</span>
                <select className="select" required value={account} onChange={e => { clear(); setAccount(e.target.value); }}>
                  <option value="">{accounts ? 'Chọn tài khoản' : 'Đang tải…'}</option>
                  {accounts?.map(a => <option key={a.id} value={a.id}>{a.bank_code} · {a.account_number}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Bắt đầu (giờ VN)</span>
                <input className="input" type="datetime-local" required value={from} onChange={e => { clear(); setFrom(e.target.value); }} />
              </label>
              <label className="field">
                <span className="field-label">Kết thúc (không tính mốc này)</span>
                <input className="input" type="datetime-local" required value={to} onChange={e => { clear(); setTo(e.target.value); }} />
              </label>
              <button className="btn btn-primary" disabled={!account} type="submit">{busy ? 'Đang tải…' : 'Xem ca'}</button>
            </fieldset>
          </form>
          {accounts?.length === 0 && <p role="status">Thêm tài khoản trong Cài đặt cửa hàng để xem báo cáo.</p>}
          <p className="closeout-note">
            Chỉ tính bản ghi email và webhook. Bỏ qua ghi tay, công nợ, sao kê nhập, mô phỏng có nhãn và dòng đã ẩn.
            Mỗi lần chuyển là một dòng, kể cả khi cùng mã đơn. Đây là báo cáo từ sổ, không phải xác nhận của ngân hàng.
          </p>
          {error && <p className="notice notice-warning" role="alert">{error}</p>}
          {report && (
            <>
              <div className="closeout-totals" aria-live="polite">
                <div>Tiền vào · {report.received_count} lượt<strong className="amount-credit">{formatVND(report.received)}</strong></div>
                <div>Tiền ra · {report.spent_count} lượt<strong className="amount-debit">{formatVND(report.spent)}</strong></div>
                <div>Chênh lệch<strong>{formatVND(report.received - report.spent)}</strong></div>
              </div>
              <div className="closeout-row">
                <b>{report.total.toLocaleString('vi-VN')} giao dịch trong sổ</b>
                <button type="button" className="btn btn-sm" onClick={() => void run(1, true)}
                  disabled={busy || !report.total || report.total > CLOSEOUT_EXPORT_LIMIT}>
                  <Download size={15} aria-hidden="true" /> Xuất toàn bộ ca (CSV)
                </button>
              </div>
              {report.total > CLOSEOUT_EXPORT_LIMIT && (
                <p role="status" className="notice notice-warning">Ca có hơn 5.000 giao dịch. Hãy thu hẹp khoảng thời gian để xuất CSV.</p>
              )}
              {!report.total ? <p>Không có giao dịch phù hợp trong ca này.</p> : (
                <div className="table-wrap">
                  <table className="data-table" aria-label="Giao dịch trong ca">
                    <thead><tr><th>Giờ Việt Nam</th><th>Số tiền</th><th>Mã đơn / Tham chiếu</th><th>Nguồn</th><th>Nội dung</th></tr></thead>
                    <tbody>
                      {report.rows.map(r => <tr key={r.id}>
                        <td>{vnWallTime(r.occurred_at).slice(0, 19).replace('T', ' ')}</td>
                        <td className={r.transaction_type === 'credit' ? 'amount-credit' : 'amount-debit'}>
                          {r.transaction_type === 'credit' ? '+' : '−'}{formatVND(r.amount)}
                        </td>
                        <td>{r.order_id || '—'} / {r.reference_code || '—'}</td>
                        <td>{r.source === 'email' ? 'Email' : 'Webhook'} · #{r.id}</td>
                        <td>{r.description || '—'}</td>
                      </tr>)}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
        {report && pages > 1 && <div className="dialog-foot">
          <button className="btn btn-sm" type="button" disabled={busy || report.page <= 1} onClick={() => void run(report.page - 1)}>Trước</button>
          <span>Trang {report.page} / {pages}</span>
          <button className="btn btn-sm" type="button" disabled={busy || report.page >= pages} onClick={() => void run(report.page + 1)}>Sau</button>
        </div>}
      </div>
    </dialog>
  );
}
