import React, { useCallback, useEffect, useState } from 'react';
import type { BankAccountRecord } from '../../shared/types';
import type { StaffAdminUser } from '../../shared/staff';
import { requestJson } from '../api';

const usersPath = '/api/admin/staff/users';
type Accounts = { accounts: BankAccountRecord[] };

function AccountChoices({ accounts, selected = [] }: Accounts & { selected?: number[] }) {
  return (
    <fieldset style={{ display: 'grid', gap: 8, minWidth: 0, border: '1px solid var(--border-subtle)', borderRadius: 10 }}>
      <legend>Tài khoản được xem</legend>
      {!accounts.length && <span>Chưa có tài khoản. Thêm trong mục Tài khoản NH &amp; Cửa hàng.</span>}
      {accounts.map(a => (
        <label key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="checkbox" name="account" value={a.id} defaultChecked={selected.includes(a.id)} />
          <span>#{a.id} · {a.bank_code} · {a.account_number}</span>
        </label>
      ))}
      <small>Bỏ trống nghĩa là không xem được giao dịch nào.</small>
    </fieldset>
  );
}

function TempPassword() {
  return <label className="field">
    <span className="field-label">Mật khẩu tạm (12–128 ký tự)</span>
    <input name="password" type="password" autoComplete="new-password" required className="input" minLength={12} maxLength={128} />
  </label>;
}

export function NamedStaffPanel({ accounts }: Accounts) {
  const [users, setUsers] = useState<StaffAdminUser[] | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    // Unconfigured installations don't advertise a second staff portal.
    const response = await fetch(usersPath, { credentials: 'same-origin', cache: 'no-store', signal });
    if (response.status === 404) { setUsers(null); return; }
    if (!response.ok) throw Error('Không tải được danh sách thu ngân.');
    const data = await response.json() as { users: StaffAdminUser[] };
    if (!signal?.aborted) { setUsers(data.users); setRevision(n => n + 1); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(err => {
      if (!controller.signal.aborted) setMessage(err.message);
    });
    return () => controller.abort();
  }, [load]);

  async function save(suffix: string, body: object, success: string, form?: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await requestJson(usersPath + suffix, { method: 'POST', body: JSON.stringify(body) });
      form?.reset();
      setMessage(success);
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Không thực hiện được thao tác.');
    } finally { setBusy(false); }
  }
  if (!users && !message) return null;
  return (
    <section className="panel" aria-label="Tài khoản thu ngân cá nhân" style={{ marginBottom: 18 }}>
      <header className="panel-header">
        <div>
          <h2>Tài khoản thu ngân cá nhân · Thử nghiệm</h2>
          <p className="panel-sub">Chỉ xem tiền vào từ lúc được giao tài khoản. Không có quyền quản trị, loa hay thông báo.</p>
        </div>
        <a className="btn btn-sm" href="/staff" target="_blank" rel="noopener noreferrer">Mở trang /staff</a>
      </header>
      <div className="panel-body" style={{ display: 'grid', gap: 16 }}>
        <p className="notice notice-warning">Quyền này không giới hạn đường dẫn thu ngân dùng chung bên dưới. Đừng gửi đường dẫn chung cho nhân viên chỉ được xem một số tài khoản.</p>
        {message && <div role="status" className="notice">{message}</div>}
        {users && <>
          <form style={{ display: 'grid', gap: 12 }} onSubmit={e => {
            e.preventDefault();
            const form = e.currentTarget;
            const data = new FormData(form);
            void save('', { username: data.get('username'), password: data.get('password'), account_ids: data.getAll('account').map(Number) },
              'Đã tạo tài khoản. Gửi riêng mật khẩu tạm cho nhân viên và yêu cầu đổi khi đăng nhập.', form);
          }}>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Tên đăng nhập</span>
                <input name="username" className="input" autoComplete="off" required minLength={3} maxLength={48} placeholder="Ví dụ: lan.quay1" />
              </label>
              <TempPassword />
            </div>
            <AccountChoices accounts={accounts} />
            <button disabled={busy} className="btn btn-primary" type="submit">Tạo tài khoản thu ngân</button>
          </form>
          <strong>Nhân viên ({users.length})</strong>
          {users.map(user => (
            <details key={user.id} style={{ paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
              <summary style={{ cursor: 'pointer' }}>
                <strong>{user.username}</strong> · {user.disabled_at ? 'Đã khóa' : user.must_change ? 'Chờ đổi mật khẩu' : 'Đang hoạt động'}
                {' · '}{user.accounts.length} tài khoản · {user.sessions.length} phiên
              </summary>
              {!user.disabled_at && <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
                <form key={revision} style={{ display: 'grid', gap: 8 }} onSubmit={e => {
                  e.preventDefault();
                  const data = new FormData(e.currentTarget);
                  if (window.confirm('Lưu quyền và đăng xuất nhân viên trên mọi thiết bị?')) {
                    void save('/' + user.id + '/grants', { account_ids: data.getAll('account').map(Number) }, 'Đã lưu quyền và thu hồi các phiên.');
                  }
                }}>
                  <AccountChoices accounts={accounts} selected={user.accounts.map(a => a.account_id)} />
                  {user.accounts.map(g => <small key={g.account_id}>#{g.account_id} từ {new Date(g.granted_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} (giờ Việt Nam)</small>)}
                  <button type="submit" className="btn" disabled={busy}>Lưu quyền xem</button>
                </form>
                {user.sessions.map(s => (
                  <div key={s.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span>Phiên #{s.id} · {new Date(s.created_at).toLocaleString('vi-VN')}</span>
                    <button className="btn btn-sm" disabled={busy} type="button" onClick={() =>
                      void save('/' + user.id + '/revoke', { session_id: s.id }, 'Đã thu hồi phiên.')}>Thu hồi phiên</button>
                  </div>
                ))}
                {user.sessions.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() =>
                  void save('/' + user.id + '/revoke', {}, 'Đã đăng xuất mọi thiết bị.')}>Đăng xuất mọi thiết bị</button>}
                <details>
                  <summary>Đặt lại mật khẩu</summary>
                  <form onSubmit={e => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    void save('/' + user.id + '/reset-password', { password: new FormData(form).get('password') },
                      'Đã đặt lại mật khẩu và đăng xuất mọi thiết bị.', form);
                  }}>
                    <TempPassword />
                    <button className="btn" disabled={busy} type="submit">Đặt lại và đăng xuất mọi thiết bị</button>
                  </form>
                </details>
                <button type="button" className="btn btn-danger" disabled={busy} onClick={() => {
                  if (window.confirm('Khóa vĩnh viễn ' + user.username + ', xóa quyền và thu hồi mọi phiên?')) {
                    void save('/' + user.id + '/disable', {}, 'Đã khóa tài khoản.');
                  }
                }}>Khóa tài khoản</button>
              </div>}
            </details>
          ))}
        </>}
        <button className="btn btn-sm" type="button" disabled={busy} onClick={() => {
          setMessage('');
          void load().catch(err => setMessage(err.message));
        }}>Làm mới danh sách</button>
      </div>
    </section>
  );
}
