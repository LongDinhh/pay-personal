import { observeCounterPayment, type CounterPayment } from '../../shared/counter-payment';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Volume2,
  QrCode,
  ShieldCheck,
  Search,
  Radio,
  RefreshCw,
  CheckCircle2,
  Sun,
  Bell,
} from 'lucide-react';
import type { BankAccountRecord, TransactionRecord } from '../../shared/types';
import { findBank, VIETQR_BANKS } from '../../shared/banks';
import { formatVND, generateVietQRPayload } from '../../shared/vietqr';
import { amountToVietnameseWords, buildTransactionTtsPrompt } from '../../shared/vn-speech';
import { api, staffApi } from '../api';
import { playTingTingSound, speakVietnamese, unlockAudioEngine } from '../audio';
import { ReceiptVisionChecker } from '../components/ReceiptVisionChecker';
import { CopyChip, useToast } from '../components/Toast';
import {
  getActivePushSubscription,
  isWebPushSupported,
  subscribeDevicePush,
  unsubscribeDevicePush,
} from '../push';
import { useRealtimeTransactions } from '../realtime';
import { BankBadge, formatShortDateTime } from './DashboardView';

export function StaffPortalView({ staffToken }: { staffToken: string }) {
  const [subTab, setSubTab] = useState<'feed' | 'qr'>('feed');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [appTitle, setAppTitle] = useState('Pay Personal');
  const [accounts, setAccounts] = useState<BankAccountRecord[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [search, setSearch] = useState('');

  // Staff speaker state
  const [speakerActive, setSpeakerActive] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [chimeEnabled, setChimeEnabled] = useState(true);
  const [wakeLockOn, setWakeLockOn] = useState(false);

  // Staff QR generator state
  const [selectedAccId, setSelectedAccId] = useState<number | ''>('');
  const [qrAmount, setQrAmount] = useState(100_000);
  const [qrNote, setQrNote] = useState(() => `DH${Math.floor(1000 + Math.random() * 9000)}`);
  const [qrImage, setQrImage] = useState({ payload: '', url: '' });
  const [counterPayment, setMatchedPaidTx] = useState<CounterPayment>(null);
  const matchedPaidTx = counterPayment === 'review' ? null : counterPayment;
  const [pushSupported] = useState(() => isWebPushSupported());
  const [pushActive, setPushActive] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const { notify } = useToast();

  useEffect(() => {
    if (!pushSupported) return;
    void getActivePushSubscription().then((sub) => setPushActive(Boolean(sub)));
  }, [pushSupported]);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getStaffFeed(staffToken);
      setAppTitle(res.data.app_title);
      setAccounts(res.data.bank_accounts);
      setTransactions(res.data.transactions);
      setError('');
      if (res.data.bank_accounts.length > 0 && selectedAccId === '') {
        const def = res.data.bank_accounts.find((a) => a.is_default) || res.data.bank_accounts[0];
        setSelectedAccId(def.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Liên kết thu ngân không hợp lệ hoặc đã bị tắt');
    } finally {
      setLoading(false);
    }
  }, [staffToken, selectedAccId]);

  useEffect(() => {
    void loadFeed();
  }, [staffToken]);

  useEffect(() => {
    document.title = `Cổng Thu Ngân — ${appTitle}`;
  }, [appTitle]);

  const chosenAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccId) || accounts[0] || null,
    [accounts, selectedAccId],
  );

  useEffect(() => {
    setMatchedPaidTx(null);
  }, [staffToken, chosenAccount?.bank_code, chosenAccount?.account_number, qrAmount, qrNote]);

  const handleStaffRealtimeTx = useCallback(
    (tx: TransactionRecord) => {
      if (tx.transaction_type !== 'credit') return;
      setTransactions((prev) => [tx, ...prev.filter((item) => item.id !== tx.id)].slice(0, 50));
      if (tx.source !== 'email' && tx.source !== 'webhook') return;
      if (subTab === 'qr' && chosenAccount && chosenAccount.id === selectedAccId) {
        setMatchedPaidTx(previous => observeCounterPayment(previous, tx, chosenAccount, qrAmount, qrNote));
      } else if (subTab === 'feed') {
        notify(`${tx.bank_name}: +${formatVND(tx.amount)}${tx.order_id ? ` (${tx.order_id})` : ''}`, 'ok');
      }

      if (!speakerActive) return;
      if (voiceEnabled) {
        speakVietnamese(buildTransactionTtsPrompt(tx, { includeBank: true, includeOrder: false }), {
          playChimeFirst: chimeEnabled,
          staffToken,
        });
      } else if (chimeEnabled) {
        playTingTingSound(0.9);
      }
    },
    [speakerActive, voiceEnabled, chimeEnabled, qrNote, qrAmount, notify, staffToken, subTab, chosenAccount, selectedAccId],
  );

  const { status: realtimeStatus } = useRealtimeTransactions(!error, handleStaffRealtimeTx, staffToken);

  const activateStaffSpeaker = async () => {
    await unlockAudioEngine();
    setSpeakerActive(true);
    const navWithWake = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ addEventListener?: (e: string, cb: () => void) => void }> };
    };
    if (navWithWake.wakeLock?.request) {
      try {
        const s = await navWithWake.wakeLock.request('screen');
        setWakeLockOn(true);
        s.addEventListener?.('release', () => setWakeLockOn(false));
      } catch {
        // ignore
      }
    }
    speakVietnamese('Loa thu ngân đã sẵn sàng', {
      playChimeFirst: true,
      interruptCurrent: true,
      staffToken,
    });
    notify('Đã bật loa báo tiền về cho thu ngân');
  };

  const toggleStaffWebPush = async () => {
    setPushBusy(true);
    try {
      if (pushActive) {
        const endpoint = await unsubscribeDevicePush();
        if (endpoint) {
          await staffApi.unsubscribeWebPush(staffToken, endpoint);
        }
        setPushActive(false);
        notify('Đã tắt thông báo màn hình khoá cho quầy thu ngân');
      } else {
        const keyRes = await staffApi.getVapidPublicKey(staffToken);
        const sub = await subscribeDevicePush(keyRes.data.public_key);
        await staffApi.subscribeWebPush(staffToken, sub);
        setPushActive(true);
        notify('Đã bật Web Push tiền vào theo đúng ngân hàng của quầy', 'ok');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể bật Web Push thu ngân', 'error');
    } finally {
      setPushBusy(false);
    }
  };


  const qrPayload = useMemo(() => {
    if (!chosenAccount) return '';
    const bank = findBank(chosenAccount.bank_code) || VIETQR_BANKS[0];
    try {
      return generateVietQRPayload({
        bin: bank.bin,
        accountNumber: chosenAccount.account_number,
        amount: qrAmount > 0 ? qrAmount : undefined,
        addInfo: qrNote.trim() || undefined,
      });
    } catch {
      return '';
    }
  }, [chosenAccount, qrAmount, qrNote]);

  const qrDataUrl = qrImage.payload === qrPayload ? qrImage.url : '';
  useEffect(() => {
    if (!qrPayload) return;
    let active = true;
    void QRCode.toDataURL(qrPayload, {
      margin: 1, width: 260, color: { dark: '#0b1426', light: '#ffffff' },
    }).then((url) => {
      if (active) setQrImage({ payload: qrPayload, url });
    }).catch(() => {
      if (active) notify('Không tạo được mã QR. Kiểm tra lại thông tin chuyển khoản.', 'error');
    });
    return () => { active = false; };
  }, [qrPayload, notify]);

  const filteredTxs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return transactions;
    return transactions.filter(
      (t) =>
        (t.order_id || '').toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        String(t.amount).includes(q) ||
        (t.sender_name || '').toLowerCase().includes(q),
    );
  }, [transactions, search]);

  if (error) {
    return (
      <main className="public-shell">
        <div className="public-card" style={{ textAlign: 'center', padding: 36 }}>
          <ShieldCheck size={38} style={{ color: 'var(--danger)', marginBottom: 10 }} aria-hidden="true" />
          <h1 style={{ margin: '0 0 8px', fontSize: '19px' }}>Không thể truy cập Cổng Thu Ngân</h1>
          <p style={{ color: 'var(--ink-secondary)', margin: 0 }}>{error}</p>
        </div>
      </main>
    );
  }

  return (
    <main className="staff-shell">
      <header className="staff-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck size={18} />
          </span>
          <div>
            <div style={{ fontWeight: 700, fontSize: '15px' }}>{appTitle} · Cổng Thu Ngân</div>
            <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
              Chỉ hiện tiền vào (+) · Đã ẩn số dư gốc &amp; chi tiêu cá nhân
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className={`rt-badge rt-${realtimeStatus}`}>
            <Radio size={12} aria-hidden="true" />
            <span>{realtimeStatus === 'live' ? 'Đang nhận trực tiếp' : 'Đang kết nối...'}</span>
          </span>
          <div className="segmented">
            <button
              type="button"
              className={subTab === 'feed' ? 'is-active' : ''}
              onClick={() => setSubTab('feed')}
            >
              <Volume2 size={14} aria-hidden="true" />
              <span>Tiền vào &amp; Loa</span>
            </button>
            <button
              type="button"
              className={subTab === 'qr' ? 'is-active' : ''}
              onClick={() => setSubTab('qr')}
            >
              <QrCode size={14} aria-hidden="true" />
              <span>QR Thu Tiền</span>
            </button>
          </div>
        </div>
      </header>

      <div className="staff-body">
        {subTab === 'feed' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section className="panel">
              <div
                className="panel-body"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
              >
                <div>
                  <strong>Loa báo tiền về cho quầy thu ngân</strong>
                  <div style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', marginTop: 2 }}>
                    Bấm 1 lần đầu ca để mở khoá loa — giúp nhân viên xác nhận tiền vào ngay, tránh nhầm hoá đơn giả.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  {wakeLockOn && (
                    <span className="badge badge-success">
                      <Sun size={12} aria-hidden="true" />
                      <span>Giữ sáng màn hình</span>
                    </span>
                  )}
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '12.5px' }}>
                    <input type="checkbox" checked={chimeEnabled} onChange={(e) => setChimeEnabled(e.target.checked)} />
                    <span>Ting Ting</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '12.5px' }}>
                    <input type="checkbox" checked={voiceEnabled} onChange={(e) => setVoiceEnabled(e.target.checked)} />
                    <span>Đọc số tiền</span>
                  </label>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void activateStaffSpeaker()}>
                    <Volume2 size={14} aria-hidden="true" />
                    <span>{speakerActive ? 'Loa đang bật · Thử lại' : 'Bật Loa Thu Ngân'}</span>
                  </button>
                  {pushSupported && (
                    <button
                      type="button"
                      className={pushActive ? 'btn btn-sm' : 'btn btn-sm'}
                      disabled={pushBusy}
                      onClick={() => void toggleStaffWebPush()}
                    >
                      <Bell size={13} aria-hidden="true" />
                      <span>
                        {pushBusy ? 'Đang xử lý...' : pushActive ? 'Push khoá màn hình: Đang bật' : 'Bật báo màn hình khoá'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </section>

            <ReceiptVisionChecker staffToken={staffToken} compact />

            <section className="panel">
              <div className="panel-header" style={{ gap: 10 }}>
                <div className="input-with-action" style={{ flex: '1 1 240px', maxWidth: 400 }}>
                  <Search size={14} className="input-leading-icon" aria-hidden="true" />
                  <input
                    className="input"
                    style={{ paddingLeft: 32 }}
                    placeholder="Tra nhanh số tiền, mã đơn hoặc nội dung bill..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
                <button type="button" className="btn btn-sm" onClick={() => void loadFeed()} disabled={loading}>
                  <RefreshCw size={13} className={loading ? 'spin-icon' : ''} aria-hidden="true" />
                  <span>Làm mới</span>
                </button>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredTxs.length === 0 ? (
                  <div className="empty-state">
                    <h3>Chưa có giao dịch tiền vào khớp tìm kiếm</h3>
                  </div>
                ) : (
                  filteredTxs.map((tx) => {
                    const dt = formatShortDateTime(tx.transaction_date);
                    return (
                      <div key={tx.id} className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <BankBadge code={tx.bank_code} name={tx.bank_name} />
                            <span className="mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                              {dt.time} · {dt.date}
                            </span>
                          </div>
                          <strong className="amount-credit mono" style={{ fontSize: '16px' }}>
                            +{formatVND(tx.amount)}
                          </strong>
                        </div>
                        <div style={{ fontSize: '13px', color: 'var(--ink-secondary)' }}>
                          {tx.description || '—'}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                            {tx.order_id ? `Mã đơn: ${tx.order_id}` : ''}
                            {tx.sender_name ? ` · ${tx.sender_name}` : ''}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              void unlockAudioEngine();
                              speakVietnamese(
                                buildTransactionTtsPrompt(tx, { includeBank: true, includeOrder: false }),
                                { playChimeFirst: true, interruptCurrent: true, staffToken },
                              );
                            }}
                          >
                            <Volume2 size={13} aria-hidden="true" />
                            <span>Đọc lại</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        ) : (
          <div className="vietqr-layout">
            <section className="panel">
              <div className="panel-header">
                <h2>Tạo mã QR thu tiền tại quầy</h2>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {accounts.length === 0 ? (
                  <div className="notice notice-warning">Chủ cửa hàng chưa lưu tài khoản ngân hàng nào.</div>
                ) : (
                  <>
                    <label className="field">
                      <span className="field-label">Tài khoản nhận tiền</span>
                      <select
                        className="select"
                        value={selectedAccId}
                        onChange={(e) => setSelectedAccId(Number(e.target.value))}
                      >
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.bank_name} · {a.account_number} ({a.account_holder})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="field">
                      <span className="field-label">Số tiền cần thu (VND)</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        placeholder="0"
                        className="input mono"
                        value={qrAmount ? qrAmount.toLocaleString('vi-VN') : ''}
                        onChange={(e) => {
                          setMatchedPaidTx(null);
                          setQrAmount(Number(e.target.value.replace(/\D/g, '').slice(0, 11)));
                        }}
                      />
                      {qrAmount > 0 && (
                        <span style={{ fontSize: '12.5px', color: 'var(--emerald-ink)' }}>
                          {amountToVietnameseWords(qrAmount)}
                        </span>
                      )}
                    </label>

                    <label className="field">
                      <span className="field-label">Nội dung chuyển khoản</span>
                      <input
                        className="input mono"
                        value={qrNote}
                        onChange={(e) => {
                          setMatchedPaidTx(null);
                          setQrNote(e.target.value);
                        }}
                      />
                    </label>
                  </>
                )}
              </div>
            </section>

            <section className="panel" style={{ overflow: 'hidden' }}>
              {matchedPaidTx ? (
                <div className="kiosk-paid-banner">
                  <div className="kiosk-paid-icon">
                    <CheckCircle2 size={42} aria-hidden="true" />
                  </div>
                  <div className="kiosk-paid-title">THÔNG BÁO KHỚP VỚI MÃ QR</div>
                  <div className="kiosk-paid-amount mono">+{formatVND(matchedPaidTx.amount)}</div>
                  <div className="kiosk-paid-words">{amountToVietnameseWords(matchedPaidTx.amount)}</div>
                  <div>Kiểm tra ứng dụng ngân hàng trước khi giao hàng.</div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setMatchedPaidTx(null);
                      setQrNote(`DH${Math.floor(1000 + Math.random() * 9000)}`);
                    }}
                  >
                    Tạo mã cho khách tiếp theo
                  </button>
                </div>
              ) : (
                <div className="kiosk-qr-content">
                  {chosenAccount && (
                    <>
                      <div className="kiosk-bank-pill">
                        <span>{chosenAccount.bank_name}</span>
                        <span className="mono">· {chosenAccount.account_number}</span>
                      </div>
                      <div className="kiosk-qr-box">
                        {qrDataUrl && <img src={qrDataUrl} alt="VietQR" width={240} height={240} style={{ display: 'block' }} />}
                      </div>
                      <div className="kiosk-amount-num mono">
                        {qrAmount > 0 ? formatVND(qrAmount) : 'Khách tự nhập tiền'}
                      </div>
                      <div className="kiosk-wait-foot" role="status">
                        {counterPayment === 'review'
                          ? 'Cần đối chiếu từng khoản chuyển trong ứng dụng ngân hàng.'
                          : 'Dùng mã riêng cho từng đơn. Nếu trả nhiều lần, hãy kiểm tra thủ công.'}
                      </div>
                      <div className="kiosk-meta-grid">
                        <div className="kiosk-meta-item">
                          <span>Chủ TK</span>
                          <strong>{chosenAccount.account_holder}</strong>
                        </div>
                        <div className="kiosk-meta-item">
                          <span>Nội dung CK</span>
                          <CopyChip value={qrNote} label="nội dung chuyển khoản" />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
