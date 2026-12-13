import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { StaffIdentity, StaffHistory } from '../../shared/staff';
import { formatVND } from '../../shared/vietqr';

class StaffError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

// Dedicated API, not requestJson: a staff 401 must not log an admin out.
async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch('/api/staff/' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new StaffError(response.status, data.error || 'Không thực hiện được yêu cầu.');
  return data as T;
}

export function StaffCredentials({ changing, busy, onSubmit }: {
  changing: boolean; busy: boolean; onSubmit: (form: FormData) => void;
}) {
  return <form style={{ display: 'grid', gap: 14 }} onSubmit={e => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    e.currentTarget.reset();
    onSubmit(data);
  }}>
    {changing
      ? <p className="panel-sub">Nhập mật khẩu hiện tại hoặc mật khẩu tạm. Sau khi đổi, hãy đăng nhập lại trên từng thiết bị.</p>
      : <label className="field">
          <span className="field-label">Tên đăng nhập</span>
          <input className="input" name="username" autoComplete="username" autoCapitalize="none" required minLength={3} maxLength={48} />
        </label>}
    <label className="field">
      <span className="field-label">{changing ? 'Mật khẩu hiện tại' : 'Mật khẩu'}</span>
      <input className="input" type="password" name="current" required autoComplete="current-password" maxLength={128} />
    </label>
    {changing && <label className="field">
      <span className="field-label">Mật khẩu mới (12–128 ký tự)</span>
      <input className="input" type="password" name="next" required autoComplete="new-password" minLength={12} maxLength={128} />
    </label>}
    <button className="btn btn-primary" disabled={busy} type="submit">{changing ? 'Đổi mật khẩu' : 'Đăng nhập thu ngân'}</button>
  </form>;
}

export function StaffRows({ history }: { history: StaffHistory }) {
  return <>
    <p className="panel-sub">Chỉ hiện khoản ghi có khớp tài khoản từ lúc được cấp quyền. Giờ Việt Nam, theo thứ tự nhận tin mới nhất.</p>
    {!history.rows.length && <p role="status">Chưa có khoản tiền vào trong phạm vi được giao.</p>}
    {history.rows.map((t, i) => (
      <div key={i} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingBlock: 12, justifyContent: 'space-between', borderBottom: '1px solid var(--border-subtle)' }}>
        <div>
          <strong>{t.bank_code} · ••••{t.last_four} · #{t.account_id}</strong>
          <div className="panel-sub">{new Date(t.booked_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</div>
        </div>
        <strong className="amount-credit">+{formatVND(t.amount)}</strong>
      </div>
    ))}
  </>;
}

export function NamedStaffView() {
  const [identity, setIdentity] = useState<StaffIdentity | null>(null);
  const [history, setHistory] = useState<StaffHistory | null>(null);
  const [message, setMessage] = useState('');
  const [changing, setChanging] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const generation = useRef(0);
  const cursor = useRef<number | null>(null);

  const clear = useCallback(() => {
    generation.current++;
    cursor.current = null;
    setIdentity(null); setHistory(null); setChanging(false); setBusy(false);
  }, []);

  const refresh = useCallback(async (before: number | null = null, quiet = false) => {
    const id = ++generation.current;
    if (!quiet) { setBusy(true); setHistory(null); }
    try {
      const me = await request<StaffIdentity>('auth/me');
      if (id !== generation.current) return;
      const data = me.must_change ? null : await request<StaffHistory>('history' + (before ? '?before=' + before : ''));
      if (id !== generation.current) return;
      if (data && data.username !== me.username) { clear(); setMessage('Phiên đã thay đổi. Hãy tải lại trang.'); return; }
      cursor.current = before;
      setIdentity(me); setHistory(data); setChanging(me.must_change); setMessage(''); setDisabled(false);
    } catch (err) {
      if (id !== generation.current) return;
      clear();
      if (err instanceof StaffError) {
        setDisabled(err.status === 404);
        setMessage(err.status === 401 && !quiet ? '' : err.message);
      } else setMessage('Không kết nối được. Hãy kiểm tra mạng và tải lại.');
    } finally { if (id === generation.current) setBusy(false); }
  }, [clear]);

  useEffect(() => {
    document.title = 'Thu ngân cá nhân · Pay Personal';
    const resume = () => {
      if (document.hidden || !navigator.onLine) {
        clear();
        if (!navigator.onLine) setMessage('Đang ngoại tuyến. Dữ liệu đã được ẩn.');
      } else void refresh();
    };
    resume();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('offline', resume);
    window.addEventListener('online', resume);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', resume);
    return () => {
      generation.current++;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('offline', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', resume);
    };
  }, [clear, refresh]);

  useEffect(() => {
    if (!identity || changing || busy) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(cursor.current, true);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [identity, busy, changing, refresh]);

  async function submit(form?: FormData) {
    const id = ++generation.current;
    setBusy(true); setMessage(''); setHistory(null);
    try {
      if (!form || changing) {
        await request(form ? 'auth/password' : 'auth/logout', form ? {
          current_password: form.get('current'), password: form.get('next'),
        } : {});
        if (id !== generation.current) return;
        clear();
        setMessage(form ? 'Đã đổi mật khẩu. Hãy đăng nhập bằng mật khẩu mới.' : 'Đã đăng xuất.');
      } else {
        await request('auth/login', { username: form.get('username'), password: form.get('current') });
        if (id === generation.current) await refresh();
      }
    } catch (err) {
      if (id !== generation.current) return;
      if (err instanceof StaffError && err.status === 401) clear();
      setMessage(err instanceof StaffError ? err.message : 'Không kết nối được. Vui lòng thử lại.');
    } finally { if (id === generation.current) setBusy(false); }
  }

  return (
    <main style={{ maxWidth: 640, margin: 'clamp(16px,8vh,72px) auto', paddingInline: 12 }}>
      <section className="panel">
        <div className="panel-header">
          <div><h1 style={{ fontSize: 21 }}>{changing ? 'Đổi mật khẩu' : identity ? 'Tiền vào' : 'Thu ngân cá nhân'}</h1>
            <p className="panel-sub">{identity ? identity.username : 'Pay Personal'} · Chỉ xem</p>
          </div>
          {identity && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void submit()}>Đăng xuất</button>}
        </div>
        <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
          {message && <div role="status" className="notice">{message}</div>}
          {!disabled && (!identity || changing) && <StaffCredentials key={String(changing)} changing={changing} busy={busy} onSubmit={submit} />}
          {busy && <p role="status">Đang kiểm tra phiên…</p>}
          {identity && !changing && <>
            {history && <StaffRows history={history} />}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn" type="button" disabled={busy} onClick={() => void refresh()}>Mới nhất</button>
              {history?.next_before && <button className="btn" type="button" disabled={busy}
                onClick={() => void refresh(history.next_before)}>Cũ hơn</button>}
              <button className="btn btn-ghost" type="button" disabled={busy}
                onClick={() => { generation.current++; setHistory(null); setChanging(true); }}>Đổi mật khẩu</button>
            </div>
          </>}
          {changing && !identity?.must_change && <button className="btn" type="button" disabled={busy} onClick={() => void refresh()}>Quay lại</button>}
        </div>
      </section>
    </main>
  );
}
