import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, requestJson } from '../api';
import { CopyButton, CopyChip, useToast } from '../components/Toast';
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

type IphoneMode = 'webhook' | 'device';
export function IphoneGuide({ mode, onChange }: { mode: IphoneMode; onChange: (mode: IphoneMode) => void }) {
  const [qr, setQr] = useState('');
  // Only the public guide URL goes in the QR. No account, device or API key.
  const guide = typeof window === 'undefined' ? '/iphone-setup/' : window.location.origin + '/iphone-setup/';
  const help = mode === 'device' ? guide + 'device.html' : guide;
  useEffect(() => {
    let active = true;
    setQr('');
    void QRCode.toDataURL(help, { width: 200, margin: 4 }).then(url => { if (active) setQr(url); }).catch(() => {});
    return () => { active = false; };
  }, [help]);
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
      <div style={{ display: 'grid', gap: 10, flex: '1 1 300px', minWidth: 0 }}>
        <h3>Phím tắt trên iPhone</h3>
        <div role="group" aria-label="Cách nhận tin iPhone" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {(['webhook', 'device'] as const).map(id => (
            <button key={id} type="button" className={`filter-chip${mode === id ? ' is-active' : ''}`}
              aria-pressed={mode === id} onClick={() => onChange(id)}>
              {id === 'webhook' ? 'Ghi sổ · Webhook cũ' : 'Chỉ đối chiếu · Khóa riêng'}
            </button>
          ))}
        </div>
        <p className="panel-sub">{mode === 'webhook'
          ? 'Phím tắt cũ vẫn dùng được. Tin hợp lệ có thể ghi sổ và kích hoạt webhook gửi đi. Chỉ đặt khóa chung trên máy bạn quản lý.'
          : 'Mỗi máy dùng một khóa cho một tài khoản. Tin chỉ vào hộp thư đối chiếu, không ghi sổ hay xác nhận đơn.'}</p>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          {mode === 'webhook' && (
            <a className="btn btn-primary" href="https://www.icloud.com/shortcuts/f3495ec4ce6a4e509ebf2fed636c88d7"
              target="_blank" rel="noopener noreferrer" title="Thông báo Bank - ptn1411">
              Mở mẫu trên iCloud ↗
            </a>
          )}
          <a href={help} target="_blank" rel="noreferrer">
            {mode === 'webhook' ? 'Hướng dẫn có ảnh ↗' : 'Hướng dẫn khóa riêng ↗'}
          </a>
        </div>
        {mode === 'webhook' && (
          <p className="panel-sub">Trong Phím tắt mẫu, kiểm tra các tác vụ rồi thay URL và X-Api-Key bằng thông tin ở hai ô bên dưới trước khi chạy.</p>
        )}
      </div>
      {qr && <img src={qr} alt="Quét để mở hướng dẫn iPhone, không chứa khóa" width={132} height={132} />}
    </div>
  );
}

const shots = [
  ['TPBank Mobile', '/anh-thong-bao-iphone.png'],
  ['MoMo', '/hd-cau-hinh-nhan-thong-bao-iphone.png'],
] as const;
const formats = ['Biểu mẫu', 'Tệp · text/plain', 'JSON'] as const;

export function IphoneWebhookGuide() {
  const [format, setFormat] = useState<typeof formats[number]>('Biểu mẫu');
  return (
    <>
      <div className="flat-well iphone-guide-steps">
        <h3>Thiết lập trong Phím tắt</h3>
        <ol className="iphone-step-list">
          <li>Mở <strong>Phím tắt → Tự động hóa → +</strong>. Nếu có mục <strong>Thông báo</strong>, chọn ứng dụng ngân hàng hoặc ví. Chỉ chuyển tiếp tin giao dịch, loại trừ OTP. Nếu máy không có mục này, dùng văn bản được chia sẻ hoặc dán nội dung thủ công.</li>
          <li>Thêm <strong>Lấy nội dung của URL</strong>, dán đường dẫn ở ô 1 và chọn <strong>POST</strong>.</li>
          <li>Trong <strong>Tiêu đề</strong>, thêm <CopyChip value="X-Api-Key" label="tên tiêu đề" /> và dán mã ở ô 2. Chọn kiểu <strong>Yêu cầu nội dung</strong> bên dưới.</li>
        </ol>
        <div role="group" aria-label="Kiểu nội dung Phím tắt" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {formats.map(item => <button key={item} type="button" aria-pressed={format === item}
            className={`filter-chip${format === item ? ' is-active' : ''}`} onClick={() => setFormat(item)}>{item}</button>)}
        </div>
        {format === 'Tệp · text/plain' ? (
          <div className="iphone-guide-steps">
            <p>Thêm tiêu đề <CopyChip value="Content-Type" /> với giá trị <CopyChip value="text/plain; charset=utf-8" />.</p>
            <p>Chọn <strong>Tệp</strong> rồi đưa thẳng biến <strong>Thông báo</strong> vào nội dung.</p>
          </div>
        ) : (
          <div className="iphone-guide-steps">
            <p>Chọn <strong>{format}</strong>, thêm hai trường kiểu <strong>Văn bản</strong>. Để Phím tắt tự đặt Content-Type.</p>
            <div><CopyChip value="title" label="tên trường" /> → nhập <CopyChip value="Iphone" label="giá trị" /></div>
            <div><CopyChip value="message" label="tên trường" /> → chọn biến <strong>Thông báo</strong> màu xanh, đừng gõ chữ “Thông báo”.</div>
            {format === 'JSON' && <pre className="code-block">{JSON.stringify({ title: 'Iphone', message: '[biến Thông báo]' }, null, 2)}</pre>}
          </div>
        )}
        <p className="panel-sub">Kiểm tra trong Nhật ký tin nhận và Lịch sử giao dịch. Không gửi mẫu thử vào sổ thật.</p>
      </div>
      <div className="iphone-guide-gallery">
        {shots.map(([app, src]) => <figure key={src} className="iphone-shot-card">
          <figcaption className="iphone-shot-caption"><strong>{app} · Biểu mẫu</strong>Chạm để xem ảnh lớn. Dùng URL và mã của bạn ở trên.</figcaption>
          <a className="iphone-shot-trigger" href={src} target="_blank" rel="noreferrer">
            <img className="iphone-shot-img" src={src} alt={`Cấu hình Phím tắt nhận tin ${app} qua webhook`} loading="lazy" />
          </a>
        </figure>)}
      </div>
    </>
  );
}

export function IphoneDevices() {
  const { notify } = useToast();
  const [devices, setDevices] = useState<Device[]>([]);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [accounts, setAccounts] = useState<BankAccountRecord[]>([]);
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [issue, setIssue] = useState<Issue | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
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
        <p className="panel-sub">Chọn tài khoản đã lưu và chép khóa ngay khi tạo. Không dùng khóa API chung cho cách này.</p>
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
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <strong>Lấy nội dung của URL · POST · JSON</strong>
          <p>Tiêu đề <CopyChip value="X-PP-Device-Key" /> dùng khóa máy. Thêm hai trường Văn bản.</p>
          <p><CopyChip value="event_id" /> → dùng UUID hoặc biến Ngày đã định dạng (mẫu <code>yyyyMMddHHmmssSSS</code>) cho mỗi tin.</p>
          <p><CopyChip value="message" /> → một tin tiền vào có ngân hàng và số tài khoản đầy đủ. Khi gửi lại, giữ nguyên cả hai trường.</p>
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
