import { observeCounterPayment, type CounterPayment } from '../../shared/counter-payment';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Maximize2,
  Minimize2,
  Sparkles,
  CheckCircle2,
  Printer,
  RotateCcw,
  Settings,
  Volume2,
  QrCode,
  Radio,
} from 'lucide-react';
import type { CounterOrderDraft, TransactionRecord } from '../../shared/types';
import { findBank, VIETQR_BANKS } from '../../shared/banks';
import { formatVND, generateVietQRPayload } from '../../shared/vietqr';
import { amountToVietnameseWords } from '../../shared/vn-speech';
import { AccountLoadNotice, type ReceivingAccounts } from '../receiving-accounts';
import { api } from '../api';
import { CopyChip, useToast } from '../components/Toast';
import type { RealtimeStatus } from '../realtime';
import type { SettingsSection } from './SettingsView';

const DEFAULT_TAGS = ['THANH TOAN', 'BAN 01', 'BAN 02', 'MANG VE'];
const QUICK_AMOUNTS = [0, 20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000];

export function QrDisplayView({
  receivingAccounts,
  appTitle = 'Pay Personal',
  refreshTrigger = 0,
  realtimeStatus,
  lastRealtimeTx,
  initialOrder,
  onConsumeInitialOrder,
  onPrintTransaction,
  onOpenSettings,
}: {
  receivingAccounts: ReceivingAccounts;
  appTitle?: string;
  refreshTrigger?: number;
  realtimeStatus: RealtimeStatus;
  lastRealtimeTx: TransactionRecord | null;
  initialOrder?: CounterOrderDraft | null;
  onConsumeInitialOrder?: () => void;
  onPrintTransaction?: (tx: TransactionRecord) => void;
  onOpenSettings?: (section?: SettingsSection) => void;
}) {
  const { accounts, error: accountError } = receivingAccounts;
  const [selectedBankCode, setSelectedBankCode] = useState('TPB');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [prefix, setPrefix] = useState('DH');
  const [amount, setAmount] = useState<number>(100_000);
  const [customContent, setCustomContent] = useState('DH1024');
  const [shopTitle, setShopTitle] = useState('');
  const [noteTitle, setNoteTitle] = useState('Quét mã VietQR để thanh toán');
  const [presetTags, setPresetTags] = useState<string[]>(DEFAULT_TAGS);
  const [qrImage, setQrImage] = useState({ payload: '', url: '' });
  const [isKioskOpen, setIsKioskOpen] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [counterPayment, setMatchedTx] = useState<CounterPayment>(null);
  const matchedTx = counterPayment === 'review' ? null : counterPayment;
  const seenTxId = useRef(lastRealtimeTx?.id);
  const [dismissedTxId, setDismissedTxId] = useState<number | null>(null);
  const kioskRef = useRef<HTMLDivElement>(null);
  const { notify } = useToast();

  useEffect(() => {
    if (!accounts) return;
    if (!accounts.length && !initialOrder) {
      setAccountNumber('');
      setAccountHolder('');
    }
    if (accounts.length > 0 && !initialOrder && (!accountNumber || !accounts.some((a) => a.bank_code === selectedBankCode && a.account_number === accountNumber))) {
      const def = accounts.find((a) => a.is_default) || accounts[0];
      const pfx = def.default_prefix || 'DH';
      setSelectedBankCode(def.bank_code);
      setAccountNumber(def.account_number);
      setAccountHolder(def.account_holder);
      setPrefix(pfx);
      setCustomContent(`${pfx}${Math.floor(1000 + Math.random() * 9000)}`);
    }
  }, [accounts, accountNumber, selectedBankCode, initialOrder]);

  useEffect(() => {
    let active = true;
    api.getSettings().then((setRes) => {
      if (!active) return;
      const cfg = setRes?.data;
      if (cfg) {
        setShopTitle(cfg.shop_name?.trim() || '');
        setNoteTitle(cfg.qr_subtitle?.trim() || 'Quét mã VietQR để thanh toán');
        setPresetTags(cfg.qr_preset_tags?.length ? cfg.qr_preset_tags : DEFAULT_TAGS);
      }
    }).catch(() => { /* Local defaults are available before shop settings load. */ });
    return () => { active = false; };
  }, [refreshTrigger]);


  useEffect(() => {
    if (!initialOrder) return;
    if (initialOrder.bank_code) setSelectedBankCode(initialOrder.bank_code);
    if (initialOrder.account_number) setAccountNumber(initialOrder.account_number);
    if (initialOrder.account_holder) setAccountHolder(initialOrder.account_holder);
    setAmount(Math.max(0, Math.round(initialOrder.amount || 0)));
    if (initialOrder.order_code) setCustomContent(initialOrder.order_code);
    setMatchedTx(null);
    notify(`Đã đẩy đơn ${initialOrder.order_code} (${formatVND(initialOrder.amount)}) ra màn hình QR tại quầy`);
    onConsumeInitialOrder?.();
  }, [initialOrder, notify, onConsumeInitialOrder]);


  // Keep counter screen awake automatically while displaying VietQR (important in standalone PWA)
  useEffect(() => {
    const navWithWakeLock = navigator as Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<{
          release: () => Promise<void>;
          addEventListener?: (e: string, cb: () => void) => void;
        }>;
      };
    };
    if (!navWithWakeLock.wakeLock?.request) return;
    let active = true;
    let sentinel: { release: () => Promise<void>; addEventListener?: (e: string, cb: () => void) => void } | null = null;

    const acquire = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      try {
        sentinel = await navWithWakeLock.wakeLock!.request('screen');
        if (!active) {
          void sentinel.release().catch(() => undefined);
          return;
        }
        setWakeLockActive(true);
        sentinel.addEventListener?.('release', () => setWakeLockActive(false));
      } catch {
        setWakeLockActive(false);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      setWakeLockActive(false);
      if (sentinel) {
        void sentinel.release().catch(() => undefined);
      }
    };
  }, []);

  const activeBank = useMemo(
    () => findBank(selectedBankCode) || VIETQR_BANKS[0],
    [selectedBankCode],
  );

  const emvPayload = useMemo(() => {
    if (!accountNumber.trim()) return '';
    try {
      return generateVietQRPayload({
        bin: activeBank.bin,
        accountNumber: accountNumber.trim(),
        amount: amount > 0 ? amount : undefined,
        addInfo: customContent.trim() || undefined,
      });
    } catch {
      return '';
    }
  }, [activeBank, accountNumber, amount, customContent]);

  const qrDataUrl = qrImage.payload === emvPayload ? qrImage.url : '';

  useEffect(() => {
    if (!emvPayload) return;
    let cancelled = false;
    void QRCode.toDataURL(emvPayload, {
      margin: 1,
      width: 360,
      color: { dark: '#0b1426', light: '#ffffff' },
    }).then((url) => {
      if (!cancelled) setQrImage({ payload: emvPayload, url });
    }).catch(() => { if (!cancelled) setQrImage({ payload: emvPayload, url: '' }); });
    return () => {
      cancelled = true;
    };
  }, [emvPayload]);

  // A retained event must not match a newly opened QR or a later form edit.
  useEffect(() => {
    setMatchedTx(null);
  }, [selectedBankCode, accountNumber, customContent, amount]);

  useEffect(() => {
    if (!lastRealtimeTx || seenTxId.current === lastRealtimeTx.id) return;
    seenTxId.current = lastRealtimeTx.id;
    if (lastRealtimeTx.id === dismissedTxId || !emvPayload || initialOrder) return;
    const receiver = accounts?.find(a => a.bank_code === selectedBankCode && a.account_number === accountNumber);
    setMatchedTx(previous => observeCounterPayment(previous, lastRealtimeTx, receiver ?? null, amount, customContent));
  }, [lastRealtimeTx, dismissedTxId, accounts, selectedBankCode, accountNumber, amount, customContent, emvPayload, initialOrder]);

  useEffect(() => {
    if (!isKioskOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsKioskOpen(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isKioskOpen]);

  const openKioskFullscreen = () => {
    setIsKioskOpen(true);
    window.setTimeout(() => {
      const el = kioskRef.current;
      if (el && el.requestFullscreen) {
        void el.requestFullscreen().catch(() => {});
      }
    }, 30);
  };

  const closeKioskFullscreen = () => {
    setIsKioskOpen(false);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const generateNextOrder = () => {
    setMatchedTx(null);
    if (lastRealtimeTx) setDismissedTxId(lastRealtimeTx.id);
    setCustomContent(`${prefix}${Math.floor(10000 + Math.random() * 90000)}`);
  };

  const displayShopTitle = shopTitle || appTitle;

  const renderDisplayStage = (fullscreen: boolean) => (
    <div className={`kiosk-stage${fullscreen ? ' is-fullscreen' : ''}`}>
      <div className="kiosk-stage-head">
        <div>
          <div className="kiosk-shop-title">{displayShopTitle}</div>
          <div className="kiosk-shop-sub">{noteTitle || 'Quét mã VietQR để thanh toán'}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className={`rt-badge rt-${realtimeStatus}`}>
            <Radio size={12} aria-hidden="true" />
            <span>
              {realtimeStatus === 'live'
                ? 'Chờ tiền về trực tiếp'
                : realtimeStatus === 'connecting'
                  ? 'Đang kết nối...'
                  : 'Ngoại tuyến'}
            </span>
          </span>
          {fullscreen && (
            <button type="button" className="btn btn-sm" onClick={closeKioskFullscreen}>
              <Minimize2 size={14} aria-hidden="true" />
              <span>Thu nhỏ</span>
            </button>
          )}
        </div>
      </div>

      {!accounts ? <AccountLoadNotice error={accountError} /> : accounts.length && !accountNumber ? <AccountLoadNotice error={false} /> : !emvPayload ? (
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">
            <QrCode size={22} />
          </div>
          <h3>Chưa có số tài khoản nhận</h3>
          <p>Vui lòng thêm tài khoản ngân hàng nhận tiền trong Cài đặt cửa hàng để hiển thị mã QR tại quầy.</p>
          {onOpenSettings && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onOpenSettings('accounts')}
            >
              <Settings size={14} aria-hidden="true" />
              <span>Cấu hình tài khoản nhận tiền</span>
            </button>
          )}
        </div>
      ) : matchedTx ? (
        <div className="kiosk-paid-banner" role="status" aria-live="polite">
          <div className="kiosk-paid-icon">
            <CheckCircle2 size={44} aria-hidden="true" />
          </div>
          <div className="kiosk-paid-title">THÔNG BÁO KHỚP VỚI MÃ QR</div>
          <div className="kiosk-paid-amount mono">+{formatVND(matchedTx.amount)}</div>
          <div className="kiosk-paid-words">{amountToVietnameseWords(matchedTx.amount)}</div>
          <div className="kiosk-paid-meta">
            <span>Hãy kiểm tra ứng dụng ngân hàng trước khi giao hàng.</span>
            <span>{matchedTx.bank_name}</span>
            {matchedTx.order_id && <span className="mono">Mã: {matchedTx.order_id}</span>}
            {matchedTx.sender_name && <span>Người gửi: {matchedTx.sender_name}</span>}
          </div>
          {matchedTx.description && (
            <div className="kiosk-paid-desc mono">{matchedTx.description}</div>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 }}>
            {onPrintTransaction && <button type="button" className="btn btn-primary" onClick={() => onPrintTransaction(matchedTx)}>
              <Printer size={15} aria-hidden="true" />
              <span>In hoá đơn ngay</span>
            </button>}
            <button type="button" className="btn" onClick={generateNextOrder}>
              <RotateCcw size={15} aria-hidden="true" />
              <span>Tạo đơn mới cho khách tiếp theo</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="kiosk-qr-content">
          <div className="kiosk-bank-pill">
            {activeBank.logo && (
              <img
                src={activeBank.logo}
                alt=""
                aria-hidden="true"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            )}
            <span>{activeBank.shortName}</span>
            <span className="mono" style={{ opacity: 0.72 }}>
              · {accountNumber.trim()}
            </span>
          </div>

          <div className="kiosk-qr-box">
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt={`Mã VietQR ${activeBank.shortName}`}
                className="kiosk-qr-img"
              />
            )}
          </div>

          <div className="kiosk-amount-wrap">
            <div className="kiosk-amount-num mono">
              {amount > 0 ? formatVND(amount) : 'Khách tự nhập số tiền'}
            </div>
            {amount > 0 && (
              <div className="kiosk-amount-words">({amountToVietnameseWords(amount)})</div>
            )}
          </div>

          <div className="kiosk-meta-grid">
            {accountHolder.trim() && (
              <div className="kiosk-meta-item">
                <span>Chủ tài khoản</span>
                <strong>{accountHolder.trim()}</strong>
              </div>
            )}
            <div className="kiosk-meta-item">
              <span>Nội dung chuyển khoản</span>
              <CopyChip value={customContent.trim() || '—'} label="nội dung chuyển khoản" />
            </div>
          </div>

          <div className="kiosk-wait-foot">
            <span className="pulse-dot" aria-hidden="true" />
            <span>{counterPayment === 'review'
              ? 'Cần đối chiếu các khoản chuyển trong ứng dụng ngân hàng.'
              : 'Chỉ đối chiếu một khoản đúng tài khoản, mã đơn và số tiền. Nếu trả nhiều lần, hãy kiểm tra thủ công.'}</span>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Màn hình QR tại quầy</h1>
          <p>
            Dùng mã riêng cho mỗi đơn, ví dụ DH1024. Thông báo khớp không thay thế xác nhận của ngân hàng.
          </p>
        </div>
        <div className="header-actions">
          {wakeLockActive && (
            <span className="badge badge-success" title="Màn hình tự giữ sáng khi hiển thị mã QR tại quầy">
              Giữ sáng màn hình
            </span>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!emvPayload}
            onClick={openKioskFullscreen}
          >
            <Maximize2 size={15} aria-hidden="true" />
            <span>Mở toàn màn hình cho khách</span>
          </button>
        </div>
      </header>

      <div className="vietqr-layout">
        {/* Left: Custom QR Controls */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Tuỳ chỉnh màn hình thu tiền</h2>
              <p className="panel-sub">Thay đổi số tiền hoặc nội dung chuyển khoản theo từng khách hàng.</p>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
            {!accounts ? <AccountLoadNotice error={accountError} /> : accounts.length > 0 ? (
              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="field-label">Tài khoản nhận tiền (đã cấu hình sẵn)</span>
                  {onOpenSettings && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => onOpenSettings('accounts')}
                    >
                      <Settings size={12} aria-hidden="true" />
                      <span>Quản lý tài khoản &amp; mẫu nội dung</span>
                    </button>
                  )}
                </div>
                <div className="chip-group">
                  {accounts.map((acc) => {
                    const active = acc.bank_code === selectedBankCode && acc.account_number === accountNumber;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        className={`filter-chip${active ? ' is-active' : ''}`}
                        onClick={() => {
                          setMatchedTx(null);
                          setSelectedBankCode(acc.bank_code);
                          setAccountNumber(acc.account_number);
                          setAccountHolder(acc.account_holder);
                          setPrefix(acc.default_prefix || 'DH');
                        }}
                      >
                        {acc.bank_name} · <span className="mono">{acc.account_number}</span>
                        {acc.is_default && ' ★'}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="flat-well" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', color: 'var(--ink-secondary)' }}>
                  Chưa có tài khoản nhận cố định — cấu hình 1 lần để dùng cho tất cả màn hình.
                </span>
                {onOpenSettings && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => onOpenSettings('accounts')}
                  >
                    <Settings size={13} aria-hidden="true" />
                    <span>Cấu hình tài khoản ngay →</span>
                  </button>
                )}
              </div>
            )}

            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="field-label">Nội dung chuyển khoản tuỳ chỉnh (tối đa 50 ký tự)</span>
                <button type="button" className="link-btn" onClick={generateNextOrder}>
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Sinh mã đơn mới</span>
                </button>
              </div>
              <input
                className="input mono"
                maxLength={50}
                placeholder="VD: BAN 05, DH202688, COC DON HANG..."
                value={customContent}
                onChange={(e) => {
                  setMatchedTx(null);
                  setCustomContent(e.target.value);
                }}
              />
              <div className="chip-group" style={{ marginTop: 4 }}>
                {presetTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`filter-chip${customContent === tag ? ' is-active' : ''}`}
                    onClick={() => {
                      setMatchedTx(null);
                      setCustomContent(tag);
                    }}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="field-label">Số tiền thanh toán (VND)</span>
                <strong className="amount-credit mono" style={{ fontSize: '14px' }}>
                  {amount > 0 ? formatVND(amount) : 'Khách tự nhập'}
                </strong>
              </div>
              <input
                type="text"
                inputMode="numeric"
                aria-label="Số tiền thanh toán"
                placeholder="0"
                className="input mono"
                value={amount ? amount.toLocaleString('vi-VN') : ''}
                onChange={(e) => {
                  setMatchedTx(null);
                  setAmount(Number(e.target.value.replace(/\D/g, '').slice(0, 11)));
                }}
              />
              {amount > 0 && (
                <div style={{ fontSize: '12.5px', color: 'var(--emerald-ink)', fontWeight: 600 }}>
                  <Volume2 size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} aria-hidden="true" />
                  Bằng chữ: {amountToVietnameseWords(amount)}
                </div>
              )}
              <div className="chip-group" style={{ marginTop: 4 }}>
                {QUICK_AMOUNTS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`filter-chip${amount === v ? ' is-active' : ''}`}
                    onClick={() => {
                      setMatchedTx(null);
                      setAmount(v);
                    }}
                  >
                    {v === 0 ? 'Khách tự nhập' : v >= 1_000_000 ? `${v / 1_000_000}tr` : `${v / 1000}k`}
                  </button>
                ))}
              </div>
              {matchedTx && (
                <div style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setDismissedTxId(matchedTx.id);
                      setMatchedTx(null);
                      notify('Đã đặt lại trạng thái chờ thanh toán');
                    }}
                  >
                    Đặt lại trạng thái chờ
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Right: Live Counter Display Preview */}
        <section className="panel" style={{ overflow: 'hidden' }}>
          {renderDisplayStage(false)}
        </section>
      </div>

      {/* Fullscreen Kiosk Overlay */}
      {isKioskOpen && (
        <div ref={kioskRef} className="kiosk-fullscreen-overlay" role="dialog" aria-modal="true" aria-label="Màn hình QR cho khách quét">
          {renderDisplayStage(true)}
        </div>
      )}
    </div>
  );
}
