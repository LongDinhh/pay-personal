import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, requestJson } from '../api';
import { CopyButton, useToast } from '../components/Toast';
import { formatVND } from '../../shared/vietqr';
import type { BankAccountRecord } from '../../shared/types';

type Device = {
  id: number; name: string; bank_account_id: number | null; bank_code: string;
  account_last4: string; created_at: string; last_seen_at: string | null; revoked_at: string | null;
};
type Observation = {
  id: number; device_id: number; bank_code: string; account_last4: string;
  amount: number; reference_tail: string; received_at: string;
};
type Inbox = { devices: Device[]; observations: Observation[] };
type Issue = { id: number; key: string };

const devicePath = '/api/admin/iphone-devices';
const time = (iso: string) => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

export function IphoneDevices() {
  const { notify } = useToast();
  const [devices, setDevices] = useState<Device[]>([]);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [accounts, setAccounts] = useState<BankAccountRecord[]>([]);
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [issue, setIssue] = useState<Issue | null>(null);
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  // No secret, account or device identifier ever goes in a link or QR.
  const help = typeof window === 'undefined' ? '/iphone-setup/' : window.location.origin + '/iphone-setup/';
  const endpoint = typeof window === 'undefined' ? '/api/ingest/iphone' : window.location.origin + '/api/ingest/iphone';

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const [inbox, bank] = await Promise.all([
        requestJson<Inbox>(devicePath, { cache: 'no-store' }), api.listBankAccounts(),
      ]);
      setDevices(inbox.devices);
      setObservations(inbox.observations);
      setAccounts(bank.data.filter(b => /^[0-9]{6,19}$/.test(b.account_number)
        && b.bank_code && !['OTHER', 'CASH'].includes(b.bank_code)));
      setError('');
    } catch {
      setError('Chưa tải được danh sách mới. Kiểm tra bản cập nhật Worker và thử lại.');
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    void QRCode.toDataURL(help, { width: 200, margin: 4 }).then(setQr).catch(() => setQr(''));
  }, [help]);
  useEffect(() => {
    if (!issue) return;
    const discard = () => setIssue(null);
    const hide = () => { if (document.hidden) discard(); };
    const timer = window.setTimeout(discard, 120_000);
    window.addEventListener('pagehide', discard);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', discard);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [issue]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy || issue || !name.trim() || !account) return;
    setBusy(true);
    try {
      const result = await requestJson<Issue>(devicePath, {
        method: 'POST', cache: 'no-store', body: JSON.stringify({ name: name.trim(), bank_account_id: Number(account) }),
      });
      if (!/^ppi_[0-9a-f]{64}$/.test(result.key)) throw new Error();
      setIssue(result);
      setName('');
    } catch {
      notify('Chưa nhận được khóa. Nếu tên máy đã xuất hiện, thu hồi trước khi tạo lại.', 'error');
    } finally {
      await refresh();
    }
  }

  async function revoke(device: Device) {
    if (busy || !window.confirm('Thu hồi khóa của ' + device.name + ' (#' + device.id + ')? Máy này sẽ không gửi được tin mới.')) return;
    if (issue?.id === device.id) setIssue(null);
    setBusy(true);
    try {
      await requestJson(devicePath + '/' + device.id + '/revoke', { method: 'POST', body: '{}' });
      notify('Đã thu hồi khóa của máy #' + device.id);
    } catch {
      notify('Chưa xác nhận được việc thu hồi. Kiểm tra lại danh sách.', 'error');
    } finally {
      await refresh();
    }
  }

  return (
    <section aria-label="iPhone" style={{ display: 'grid', gap: 16, minWidth: 0 }}>
      <div>
        <h3>iPhone · Mỗi máy một khóa</h3>
        <p className="panel-sub">Tin từ iPhone chỉ để đối chiếu. Không ghi sổ, xác nhận đơn hoặc gửi webhook. Không dùng khóa API chung.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <form className="flat-well" onSubmit={create} style={{ display: 'grid', gap: 12 }}>
        <div className="form-grid">
          <label className="field"><span className="field-label">Tên máy</span>
            <input className="input" placeholder="iPhone quầy 1" maxLength={64} required
              value={name} onChange={e => setName(e.target.value)} />
          </label>
          <label className="field"><span className="field-label">Tài khoản nhận tiền</span>
            <select className="select" value={account} onChange={e => setAccount(e.target.value)} required>
              <option value="">Chọn ngân hàng và tài khoản</option>
              {accounts.map(b => <option key={b.id} value={b.id}>{b.bank_code} · {b.account_number}</option>)}
            </select>
          </label>
        </div>
        {!busy && !error && !accounts.length && <p>Thêm tài khoản ngân hàng có đầy đủ số trước khi cấp khóa.</p>}
        <button type="submit" className="btn btn-primary" style={{ justifySelf: 'start' }}
          disabled={busy || !!issue || !!error || !name.trim() || !accounts.some(b => String(b.id) === account)}>Tạo khóa riêng</button>
      </form>
      {issue && <div className="flat-well" style={{ display: 'grid', gap: 10 }}>
        <strong>Khóa máy #{issue.id} · Chỉ hiện lần này</strong>
        <p>Chép ngay, sau đó dán riêng vào tiêu đề X-PP-Device-Key. Khóa sẽ ẩn sau 2 phút hoặc khi rời trang. Nếu mất, thu hồi rồi tạo lại.</p>
        <input readOnly aria-label="Khóa riêng một lần" autoComplete="off" spellCheck={false} className="input mono"
          onFocus={e => e.currentTarget.select()} value={issue.key} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={async () => {
            try { await navigator.clipboard.writeText(issue.key); notify('Đã chép khóa máy. Không chia sẻ bản Phím tắt có khóa.'); }
            catch { notify('Hãy chọn ô khóa và chép thủ công.', 'error'); }
          }}>Chép khóa máy</button>
          <button type="button" className="btn" onClick={() => setIssue(null)}>Đã lưu, ẩn khóa</button>
        </div>
      </div>}
      <div className="flat-well" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
        {qr && <img src={qr} alt="Mã QR chỉ mở hướng dẫn iPhone" width={160} height={160} />}
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <strong>Quét để mở hướng dẫn, không chứa khóa</strong>
          <p><a href={help} target="_blank" rel="noreferrer">Hướng dẫn Phím tắt trên iPhone</a></p>
          <p>POST · JSON gồm <code>event_id</code> và <code>message</code> cho từng tin tiền vào. Gửi lại phải giữ nguyên cả hai trường.</p>
          <div className="copy-row">
            <input readOnly className="input mono" value={endpoint} aria-label="URL nhận tin iPhone" />
            <CopyButton value={endpoint} label="URL nhận tin iPhone" text="Chép URL" />
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>Thiết bị ({devices.length})</strong>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void refresh()}>Làm mới</button>
      </div>
      {devices.map(d => <div key={d.id} className="flat-well" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ overflowWrap: 'anywhere', minWidth: 0 }}>
          <strong>#{d.id} {d.name} · {d.bank_code} ••••{d.account_last4}</strong>
          <p className="panel-sub">{d.revoked_at ? 'Đã thu hồi ' + time(d.revoked_at) : !d.bank_account_id ? 'Tài khoản đã thay đổi' :
            d.last_seen_at ? 'Nhận gần nhất ' + time(d.last_seen_at) : 'Chưa nhận tin'}</p>
        </div>
        {!d.revoked_at && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void revoke(d)}>Thu hồi</button>}
      </div>)}
      <strong>Tin gần nhất · Chưa xác minh (giờ Việt Nam)</strong>
      {!busy && !error && !observations.length && <p className="panel-sub">Chưa có tin. Sau khi gửi từ điện thoại, bấm Làm mới.</p>}
      {!!observations.length && <div className="table-wrap">
        <table className="data-table"><thead><tr><th>Giờ nhận</th><th>Máy</th><th>Tài khoản</th><th>Số tiền báo</th><th>Tham chiếu</th></tr></thead>
          <tbody>{observations.map(row => <tr key={row.id}>
            <td>{time(row.received_at)}</td><td>#{row.device_id}</td>
            <td>{row.bank_code} ••••{row.account_last4}</td><td>{formatVND(row.amount)}</td>
            <td>{row.reference_tail ? '••••' + row.reference_tail : 'Không có'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  );
}
