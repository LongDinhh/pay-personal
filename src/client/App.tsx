import { PreferencesContext } from './components/PreferencesPanel';
import { defaults, enabled, menuPages, pages, visibleShortcuts } from '../shared/preferences';
import { requestJson } from './api';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  ListOrdered,
  Inbox,
  Mail,
  HandCoins,
  CreditCard,
  Coins,
  Webhook,
  QrCode,
  Settings,
  Smartphone,
  LogOut,
  Menu,
  X,
  ShieldCheck,
  RefreshCw,
  Database,
  Monitor,
  Volume2,
  VolumeX,
  Printer,
  Radio,
  Link2,
  Bot,
  Download,
  WifiOff,
  Sparkles,
  FlaskConical,
  Bug,
} from 'lucide-react';
import type {
  BugReportInitialContext,
  CounterOrderDraft,
  EdgeCapabilities,
  SystemVersionStatus,
  TransactionRecord,
} from '../shared/types';
import { APP_VERSION } from '../shared/version';
import { formatVND } from '../shared/vietqr';
import { buildTransactionTtsPrompt } from '../shared/vn-speech';
import { useReceivingAccounts } from './receiving-accounts';
import { api, setOnUnauthorized, type AdminAuthMethod, type AdminPasswordSource } from './api';
import { playTingTingSound, speakVietnamese, unlockAudioEngine } from './audio';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastProvider, useToast } from './components/Toast';
import {
  installGlobalErrorListeners,
  OPEN_BUG_REPORT_EVENT,
  openBugReport,
  recordClientError,
} from './error-tracker';
import {
  loadVoicePrefs,
  saveVoicePrefs,
  useRealtimeTransactions,
  VOICE_PREFS_EVENT,
  type VoicePrefs,
} from './realtime';
import { usePwaStatus } from './pwa';
import { ThemePicker } from './theme';
import { LoginView } from './views/LoginView';
import { DashboardView } from './views/DashboardView';
import type { SettingsSection } from './views/SettingsView';

const TransactionDetailDrawer = lazy(() =>
  import('./components/TransactionDetailDrawer').then((m) => ({ default: m.TransactionDetailDrawer })),
);
const UpdateModal = lazy(() =>
  import('./components/UpdateModal').then((m) => ({ default: m.UpdateModal })),
);
const BugReportModal = lazy(() =>
  import('./components/BugReportModal').then((m) => ({ default: m.BugReportModal })),
);

const TransactionsView = lazy(() =>
  import('./views/TransactionsView').then((m) => ({ default: m.TransactionsView })),
);
const VietQrView = lazy(() =>
  import('./views/VietQrView').then((m) => ({ default: m.VietQrView })),
);
const QrDisplayView = lazy(() =>
  import('./views/QrDisplayView').then((m) => ({ default: m.QrDisplayView })),
);
const VoiceAnnouncerView = lazy(() =>
  import('./views/VoiceAnnouncerView').then((m) => ({ default: m.VoiceAnnouncerView })),
);
const PaymentLinksView = lazy(() =>
  import('./views/PaymentLinksView').then((m) => ({ default: m.PaymentLinksView })),
);

const ReceiptPrinterView = lazy(() =>
  import('./views/ReceiptPrinterView').then((m) => ({ default: m.ReceiptPrinterView })),
);
const InboundView = lazy(() =>
  import('./views/InboundView').then((m) => ({ default: m.InboundView })),
);
const UniversalParserView = lazy(() =>
  import('./views/UniversalParserView').then((m) => ({ default: m.UniversalParserView })),
);
const MailboxView = lazy(() =>
  import('./views/MailboxView').then((m) => ({ default: m.MailboxView })),
);
const DebtsView = lazy(() => import('./views/DebtsView'));
const CreditCardsView = lazy(() =>
  import('./views/CreditCardsView').then((m) => ({ default: m.CreditCardsView })),
);
const PreciousAssetsView = lazy(() => import('./views/PreciousAssetsView'));
const WebhooksView = lazy(() =>
  import('./views/WebhooksView').then((m) => ({ default: m.WebhooksView })),
);
const ApiDocsView = lazy(() =>
  import('./views/ApiDocsView').then((m) => ({ default: m.ApiDocsView })),
);
const PublicCheckoutView = lazy(() =>
  import('./views/PublicCheckoutView').then((m) => ({ default: m.PublicCheckoutView })),
);
const PrivacyPolicyView = lazy(() =>
  import('./views/PrivacyPolicyView').then((m) => ({ default: m.PrivacyPolicyView })),
);
const NamedStaffView = lazy(() =>
  import('./views/NamedStaffView').then((m) => ({ default: m.NamedStaffView })),
);
const StaffPortalView = lazy(() =>
  import('./views/StaffPortalView').then((m) => ({ default: m.StaffPortalView })),
);
const McpControlView = lazy(() =>
  import('./views/McpControlView').then((m) => ({ default: m.McpControlView })),
);
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((m) => ({ default: m.SettingsView })),
);

// Keep a dialog mounted after first use: native close() restores focus and the
// transaction drawer can reuse its short-lived account options on reopen.
function DeferredDialog({ open, children }: { open: boolean; children: React.ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  if (!mounted && !open) return null;
  return (
    <ErrorBoundary>
      <Suspense fallback={<span className="sr-only" role="status">Đang mở hộp thoại…</span>}>
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}

function RouteFallback() {
  return (
    <div className="panel" aria-busy="true" aria-label="Đang tải màn hình">
      <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="skeleton" style={{ width: '42%', height: 22 }} />
        <div className="skeleton" style={{ width: '100%', height: 76 }} />
        <div className="skeleton" style={{ width: '78%', height: 18 }} />
      </div>
    </div>
  );
}

export type ActiveTab =
  | 'dashboard'
  | 'transactions'
  | 'orders'
  | 'vietqr'
  | 'qrdisplay'
  | 'voice'
  | 'billing'
  | 'inbound'
  | 'parser'
  | 'mailbox'
  | 'debts'
  | 'creditcards'
  | 'precious'
  | 'webhooks'
  | 'mcp'
  | 'settings';

const VALID_TABS: readonly ActiveTab[] = [
  'dashboard',
  'transactions',
  'orders',
  'vietqr',
  'qrdisplay',
  'voice',
  'billing',
  'inbound',
  'parser',
  'mailbox',
  'debts',
  'creditcards',
  'precious',
  'webhooks',
  'mcp',
  'settings',
];

const TAB_META: Record<ActiveTab, { label: string; shortDesc: string }> = {
  dashboard: { label: 'Tổng quan', shortDesc: 'Thu chi hôm nay & tình hình cửa hàng' },
  transactions: { label: 'Lịch sử giao dịch', shortDesc: 'Tra cứu tiền vào, tiền ra & tải bảng kê Excel' },
  orders: { label: 'Link thu tiền', shortDesc: 'Gửi link cho khách & tự kiểm tra đủ, thiếu, dư tiền' },
  vietqr: { label: 'Tạo mã QR nhận tiền', shortDesc: 'Tạo ảnh mã QR kèm số tiền và mã đơn hàng' },
  qrdisplay: { label: 'Màn hình QR tại quầy', shortDesc: 'Hiện mã QR cỡ lớn cho khách quét & báo tiền về ngay' },
  voice: { label: 'Loa đọc tiền về', shortDesc: 'Chuông báo & giọng đọc số tiền tiếng Việt tức thì' },
  billing: { label: 'In hoá đơn', shortDesc: 'In phiếu thu K58, K80, A5 & hoá đơn kèm mã QR' },
  inbound: { label: 'Kết nối nhận tin', shortDesc: 'Nhận tin báo tiền từ iPhone, Android hoặc Email ngân hàng' },
  parser: { label: 'Quy tắc tách tin', shortDesc: 'Tạo và kiểm tra quy tắc nhận biết giao dịch trong thông báo ngân hàng' },
  mailbox: { label: 'Hộp thư đến', shortDesc: 'Đọc lại email ngân hàng và thư xác nhận vừa gửi vào' },
  debts: { label: 'Sổ vay nợ', shortDesc: 'Theo dõi khoản cho vay, đi vay và lịch trả nợ' },
  creditcards: { label: 'Thẻ tín dụng', shortDesc: 'Theo dõi hạn mức, kỳ sao kê và trả góp' },
  precious: { label: 'Sổ tài sản', shortDesc: 'Ghi sổ vàng, bạc và ngoại tệ bằng tay' },
  webhooks: { label: 'Báo đơn tự động', shortDesc: 'Gửi báo đơn tự động và kết nối phần mềm bán hàng' },
  mcp: { label: 'Trợ lý AI quản lý', shortDesc: 'Cho phép trợ lý AI xem sổ thu chi, kiểm tra đơn & tạo mã QR' },
  settings: {
    label: 'Cài đặt cửa hàng',
    shortDesc: 'Tài khoản ngân hàng, thông tin quán, loa đọc tiền & bảo mật',
  },
};

function readLocationHash(): { tab: ActiveTab; mailId: number | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const tab = VALID_TABS.includes(path as ActiveTab) ? (path as ActiveTab) : 'dashboard';
  const id = Number(new URLSearchParams(query).get('id'));
  const mailId = tab === 'mailbox' && Number.isInteger(id) && id > 0 ? id : null;
  return { tab, mailId };
}

function normalizeDisplayTitle(raw?: string): string {
  return raw?.trim() || 'Pay Personal';
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function LiveClock() {
  const [clock, setClock] = useState(() => formatClock(new Date()));
  useEffect(() => {
    const update = () => {
      if (!document.hidden) setClock(formatClock(new Date()));
    };
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return <span className="runtime-clock mono">{clock}</span>;
}

function WorkspaceShell() {
  const [prefs, setPrefs] = useState(defaults);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authCheckError, setAuthCheckError] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const verifyingUnauthorizedRef = useRef(false);
  const [accessEmail, setAccessEmail] = useState<string | null>(null);
  const [authMethod, setAuthMethod] = useState<AdminAuthMethod | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [passwordSource, setPasswordSource] = useState<AdminPasswordSource | undefined>(undefined);
  const [googleAuthEnabled, setGoogleAuthEnabled] = useState(false);
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [edgeCapabilities, setEdgeCapabilities] = useState<EdgeCapabilities | undefined>(undefined);
  const [appTitle, setAppTitle] = useState('Pay Personal');
  const [passwordConfigured, setPasswordConfigured] = useState(true);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);
  const [runtimeOnline, setRuntimeOnline] = useState(true);

  const [tab, setTab] = useState<ActiveTab>(() => readLocationHash().tab);
  const [openMailId, setOpenMailId] = useState<number | null>(() => readLocationHash().mailId);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('accounts');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectTxId, setInspectTxId] = useState<number | null>(null);
  const [printTx, setPrintTx] = useState<TransactionRecord | null>(null);
  const [counterDraft, setCounterDraft] = useState<CounterOrderDraft | null>(null);
  const [lastRealtimeTx, setLastRealtimeTx] = useState<TransactionRecord | null>(null);
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>(() => loadVoicePrefs());
  const [refreshTick, setRefreshTick] = useState(0);
  const receivingAccounts = useReceivingAccounts(authenticated, ['orders', 'vietqr', 'qrdisplay'].includes(tab), refreshTick);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncClock, setLastSyncClock] = useState<string>(() => formatClock(new Date()));
  const [showIosInstallHint, setShowIosInstallHint] = useState(false);
  const [versionStatus, setVersionStatus] = useState<SystemVersionStatus | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [bugModalOpen, setBugModalOpen] = useState(false);
  const [bugInitialContext, setBugInitialContext] = useState<BugReportInitialContext | null>(null);
  const [checkingVersion, setCheckingVersion] = useState(false);
  const [dismissedUpdateVer, setDismissedUpdateVer] = useState<string>(() => {
    try {
      return window.localStorage.getItem('pp_dismissed_update_version') || '';
    } catch {
      return '';
    }
  });

  const pwa = usePwaStatus();
  const { notify } = useToast();

  useEffect(() => {
    const onPrefs = (e: Event) => {
      const custom = e as CustomEvent<VoicePrefs>;
      if (custom.detail) setVoicePrefs(custom.detail);
    };
    window.addEventListener(VOICE_PREFS_EVENT, onPrefs);
    return () => window.removeEventListener(VOICE_PREFS_EVENT, onPrefs);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    let active = true;
    const refresh = () => {
      if (document.hidden) return;
      void requestJson<typeof defaults>('/api/preferences').then(next => {
        if (active && next.revision !== prefs.revision) setPrefs(next);
      }).catch(() => {});
    };
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => { active = false; window.removeEventListener('focus', refresh); window.clearInterval(timer); };
  }, [authenticated, prefs.revision]);

  useEffect(() => {
    if (!authenticated || enabled(prefs, tab)) return;
    setTab('dashboard');
    window.location.hash = 'dashboard';
    notify('Tính năng này đang tắt. Bạn có thể bật lại trong Cài đặt.', 'info');
  }, [prefs, authenticated, tab, notify]);

  const toggleQuickSound = async () => {
    await unlockAudioEngine();
    const currentlyActive = voicePrefs.chimeEnabled || voicePrefs.voiceEnabled;
    const next: VoicePrefs = currentlyActive
      ? { ...voicePrefs, chimeEnabled: false, voiceEnabled: false }
      : { ...voicePrefs, chimeEnabled: true, voiceEnabled: true };
    setVoicePrefs(next);
    saveVoicePrefs(next);
    if (!currentlyActive) {
      playTingTingSound(next.volume);
      notify('Đã bật chuông & loa đọc tiền về');
    } else {
      notify('Đã tắt âm báo tiền về trên trình duyệt', 'info');
    }
  };

  const checkSession = useCallback(async (silent = false) => {
    if (!silent) setCheckingAuth(true);
    try {
      const res = await api.authMe();
      setAuthCheckError(null);
      setPrefs(res.preferences ?? defaults);
      setAuthenticated(res.authenticated);
      setAccessEmail(res.access_email || null);
      setAuthMethod(res.auth_method ?? null);
      setUserEmail(res.user_email ?? res.access_email ?? null);
      setPasswordSource(res.password_source);
      setGoogleAuthEnabled(Boolean(res.google_auth_enabled));
      setGoogleClientId(res.google_client_id || null);
      setTurnstileSiteKey(res.turnstile_site_key || null);
      setEdgeCapabilities(res.edge_capabilities);
      setAppTitle(normalizeDisplayTitle(res.app_title));
      setPasswordConfigured(res.password_configured);
      setGeneratedPassword((prev) =>
        res.authenticated ? null : (res.generated_admin_password || prev),
      );
      setRuntimeOnline(true);
      setLastSyncClock(formatClock(new Date()));
    } catch (err) {
      setRuntimeOnline(false);
      setAuthCheckError(
        err instanceof Error && err.message ? err.message : 'Không kết nối được máy chủ',
      );
    } finally {
      if (!silent) setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    setOnUnauthorized((failedPath) => {
      recordClientError(
        {
          kind: 'runtime',
          status: 401,
          source: failedPath,
          message: 'HTTP 401 Unauthorized',
        },
        false,
      );
      if (verifyingUnauthorizedRef.current) return;
      verifyingUnauthorizedRef.current = true;
      void api
        .authMe()
        .then((me) => {
          if (!active) return;
          setRuntimeOnline(true);
          if (!me.authenticated) {
            setAuthenticated(false);
            setAuthMethod(null);
            setUserEmail(null);
            setAuthCheckError(null);
          }
        })
        .catch(() => {
          if (!active) return;
          setRuntimeOnline(false);
        })
        .finally(() => {
          verifyingUnauthorizedRef.current = false;
        });
    });
    void checkSession();
    return () => {
      active = false;
      setOnUnauthorized(null);
    };
  }, [checkSession]);

  useEffect(() => {
    const cleanupListeners = installGlobalErrorListeners();
    const onOpenBugReport = (e: Event) => {
      const detail = (e as CustomEvent<BugReportInitialContext>).detail || null;
      setBugInitialContext(detail);
      setBugModalOpen(true);
    };
    window.addEventListener(OPEN_BUG_REPORT_EVENT, onOpenBugReport);
    return () => {
      cleanupListeners();
      window.removeEventListener(OPEN_BUG_REPORT_EVENT, onOpenBugReport);
    };
  }, []);

  const checkForUpdates = useCallback(
    async (force = false) => {
      if (force) setCheckingVersion(true);
      try {
        const res = await api.getSystemVersion(force);
        setVersionStatus(res.data);
        if (force) {
          if (res.data.update_available) {
            setDismissedUpdateVer('');
            try {
              window.localStorage.removeItem('pp_dismissed_update_version');
            } catch {
              // ignore
            }
            notify(`Có bản cập nhật mới v${res.data.latest_version}`, 'ok');
          } else if (res.data.check_error) {
            notify(`Chưa kiểm tra được GitHub: ${res.data.check_error}`, 'info');
          } else {
            notify(`Đang ở phiên bản mới nhất v${res.data.current_version}`);
          }
        }
      } catch (err) {
        if (force) {
          notify(err instanceof Error ? err.message : 'Không thể kiểm tra phiên bản mới', 'error');
        }
      } finally {
        if (force) setCheckingVersion(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!authenticated) return;
    void checkForUpdates(false);
  }, [authenticated, checkForUpdates]);

  const handleDismissUpdateVersion = (ver: string) => {
    setDismissedUpdateVer(ver);
    try {
      window.localStorage.setItem('pp_dismissed_update_version', ver);
    } catch {
      // ignore
    }
    setUpdateModalOpen(false);
  };

  const handleRealtimeTx = useCallback(
    (tx: TransactionRecord) => {
      setLastRealtimeTx(tx);
      setRefreshTick((n) => n + 1);
      setLastSyncClock(formatClock(new Date()));

      const sign = tx.transaction_type === 'debit' ? '-' : '+';
      notify(`${tx.bank_name}: ${sign}${formatVND(tx.amount)}${tx.order_id ? ` (${tx.order_id})` : ''}`, 'ok');

      if (!enabled(prefs, 'voice')) return;
      const sound = loadVoicePrefs();
      const shouldAnnounce = !sound.creditOnly || tx.transaction_type === 'credit';
      if (!shouldAnnounce) return;

      if (sound.voiceEnabled) {
        const ttsPrompt = buildTransactionTtsPrompt(tx, {
          includeBank: sound.includeBank,
          includeOrder: sound.includeOrder,
        });
        speakVietnamese(ttsPrompt, {
          rate: sound.rate,
          pitch: sound.pitch,
          volume: sound.volume,
          voicePreset: sound.voicePreset,
          engineMode: sound.engineMode,
          nativeVoiceURI: sound.nativeVoiceURI,
          playChimeFirst: sound.chimeEnabled,
        });
      } else if (sound.chimeEnabled) {
        playTingTingSound(sound.volume);
      }
    },
    [notify, prefs],
  );

  const handleRealtimeTxUpdated = useCallback((_tx: TransactionRecord) => {
    setRefreshTick((n) => n + 1);
    setLastSyncClock(formatClock(new Date()));
  }, []);

  const { status: realtimeStatus } = useRealtimeTransactions(
    authenticated,
    handleRealtimeTx,
    undefined,
    handleRealtimeTxUpdated,
  );

  useEffect(() => {
    const onHash = () => {
      const next = readLocationHash();
      setTab(next.tab);
      setOpenMailId(next.mailId);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  useEffect(() => {
    const meta = TAB_META[tab];
    document.title = authenticated ? `${meta.label} — ${appTitle}` : `Đăng nhập — ${appTitle}`;
  }, [tab, appTitle, authenticated]);

  const openMailbox = (id?: number | null) => {
    const mailId = id && id > 0 ? id : null;
    window.location.hash = mailId ? `mailbox?id=${mailId}` : 'mailbox';
    setTab('mailbox');
    setOpenMailId(mailId);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const navigate = (next: string) => {
    if (next === 'mailbox') {
      openMailbox(null);
      return;
    }
    const safe = VALID_TABS.includes(next as ActiveTab) ? (next as ActiveTab) : 'dashboard';
    window.location.hash = safe;
    setTab(safe);
    setOpenMailId(null);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const openSettings = (section: SettingsSection = 'accounts') => {
    setSettingsSection(section);
    navigate('settings');
  };

  const openPrintForTransaction = (tx: TransactionRecord) => {
    setPrintTx(tx);
    navigate('billing');
  };

  const triggerManualRefresh = async () => {
    setSyncing(true);
    try {
      const me = await api.authMe();
      setRuntimeOnline(true);
      if (!me.authenticated) {
        setAuthenticated(false);
        return;
      }
      if (me.preferences) setPrefs(me.preferences);
      setRefreshTick((n) => n + 1);
      setLastSyncClock(formatClock(new Date()));
      notify('Đã cập nhật dữ liệu mới nhất', 'info');
    } catch {
      setRuntimeOnline(false);
      notify('Chưa kết nối được máy chủ. Vui lòng kiểm tra mạng và thử lại.', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setAuthenticated(false);
    setAuthMethod(null);
    setUserEmail(null);
    setGeneratedPassword(null);
    notify('Đã đăng xuất tài khoản quản trị');
  };

  const handleInstallApp = async () => {
    if (pwa.canInstallNative) {
      const outcome = await pwa.triggerInstall();
      if (outcome === 'accepted') {
        notify('Đã cài Pay Personal thành ứng dụng trên thiết bị của bạn');
      }
      return;
    }
    if (pwa.isIosInstallable) {
      setShowIosInstallHint((v) => !v);
    }
  };

  if (checkingAuth) {
    return (
      <main className="login-screen" aria-busy="true" aria-label="Đang kiểm tra phiên đăng nhập">
        <div className="auth-loading-card">
          <div className="skeleton" style={{ width: 180, height: 22 }} />
          <div className="skeleton" style={{ width: '100%', height: 42, marginTop: 18 }} />
          <div className="skeleton" style={{ width: '76%', height: 16, marginTop: 12 }} />
        </div>
      </main>
    );
  }

  if (!authenticated && authCheckError) {
    return (
      <main className="login-screen" aria-label="Lỗi kết nối máy chủ">
        <div className="auth-loading-card" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <strong>Không thể kiểm tra phiên đăng nhập</strong>
          <p className="panel-sub" style={{ margin: 0 }}>{authCheckError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void checkSession(false)}>
            Thử lại
          </button>
        </div>
      </main>
    );
  }

  if (!authenticated) {
    return (
        <LoginView
          appTitle={appTitle}
          passwordConfigured={passwordConfigured}
          turnstileSiteKey={turnstileSiteKey}
          generatedPassword={generatedPassword}
          googleAuthEnabled={googleAuthEnabled}
          googleClientId={googleClientId}
          onDismissGeneratedPassword={() => setGeneratedPassword(null)}
          onSuccess={() => void checkSession(true)}
        />
    );
  }

  const navGroups: Array<{
    label: string;
    items: Array<{ key: ActiveTab; label: string; icon: React.ReactNode }>;
  }> = [
    {
      label: 'Bán hàng & Thu tiền',
      items: [
        { key: 'dashboard', label: 'Tổng quan', icon: <LayoutDashboard size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'orders', label: 'Link thu tiền', icon: <Link2 size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'vietqr', label: 'Tạo mã QR', icon: <QrCode size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'qrdisplay', label: 'QR tại quầy', icon: <Monitor size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'billing', label: 'In hoá đơn', icon: <Printer size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'voice', label: 'Loa đọc tiền về', icon: <Volume2 size={16} strokeWidth={1.85} aria-hidden="true" /> },
      ],
    },
    {
      label: 'Sổ giao dịch & Tự động',
      items: [
        { key: 'transactions', label: 'Lịch sử giao dịch', icon: <ListOrdered size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'inbound', label: 'Kết nối nhận tin', icon: <Inbox size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'mailbox', label: 'Hộp thư đến', icon: <Mail size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'debts', label: 'Sổ vay nợ', icon: <HandCoins size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'webhooks', label: 'Báo đơn tự động', icon: <Webhook size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'creditcards', label: 'Thẻ tín dụng', icon: <CreditCard size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'precious', label: 'Sổ tài sản', icon: <Coins size={16} strokeWidth={1.85} aria-hidden="true" /> },
      ],
    },
    {
      label: 'Hệ thống',
      items: [
        { key: 'settings', label: 'Cài đặt cửa hàng', icon: <Settings size={16} strokeWidth={1.85} aria-hidden="true" /> },
      ],
    },
    {
      label: 'Tích hợp nâng cao',
      items: [
        { key: 'parser', label: 'Quy tắc tách tin', icon: <FlaskConical size={16} strokeWidth={1.85} aria-hidden="true" /> },
        { key: 'mcp', label: 'Trợ lý AI (MCP)', icon: <Bot size={16} strokeWidth={1.85} aria-hidden="true" /> },
      ],
    },
  ];

  const visible = menuPages(prefs);
  const grouped = navGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => visible.includes(item.key)),
  })).filter((group) => group.items.length);
  // Keep the familiar sections unless they would override the user's chosen order.
  const items = grouped.flatMap((group) => group.items);
  const menu = items.every((item, index) => item.key === visible[index])
    ? grouped
    : [{ label: 'Menu của bạn', items: items.sort((a, b) => visible.indexOf(a.key) - visible.indexOf(b.key)) }];
  const labels = { ...pages };
  for (const group of navGroups) {
    for (const item of group.items) labels[item.key] = item.label;
  }
  const quick = visibleShortcuts(prefs);
  const icons = new Map(navGroups.flatMap(group => group.items.map(item => [item.key, item.icon] as const)));
  const activeMeta = TAB_META[tab];
  const soundActive = voicePrefs.chimeEnabled || voicePrefs.voiceEnabled;

  return (
    <PreferencesContext.Provider value={{ prefs, update: setPrefs, labels }}>
    <div className="app-shell">
      <a href="#main-workspace" className="skip-link">
        Chuyển tới nội dung chính
      </a>

      <div
        className={`sidebar-backdrop${sidebarOpen ? ' is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside
        id="primary-sidebar"
        className={`sidebar no-print${sidebarOpen ? ' is-open' : ''}`}
        aria-label="Điều hướng chính"
      >
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck size={18} strokeWidth={2.1} />
          </span>
          <div className="brand-copy">
            <div className="brand-title">{appTitle}</div>
            <div className="brand-sub">Sổ thu chi &amp; Báo đơn tự động</div>
          </div>
          <button
            type="button"
            className="sidebar-mobile-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="Đóng menu điều hướng"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Danh mục chức năng">
          <button type="button" className="nav-btn edit-mobile-shortcuts" onClick={() => openSettings('shortcuts')}>
            <Smartphone size={16} aria-hidden="true" />
            <span>Chỉnh lối tắt</span>
          </button>
          {menu.map((group) => (
            <div key={group.label} className="nav-group" role="group" aria-label={group.label}>
              <div className="nav-group-label">{group.label}</div>
              {group.items.map((item) => {
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-btn${active ? ' is-active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => navigate(item.key)}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          {!pwa.isStandalone && (pwa.canInstallNative || pwa.isIosInstallable) && (
            <>
              <button
                type="button"
                className="nav-btn pwa-install-btn"
                onClick={() => void handleInstallApp()}
              >
                <Download size={16} strokeWidth={1.85} aria-hidden="true" />
                <span>Cài ứng dụng về máy</span>
              </button>
              {showIosInstallHint && pwa.isIosInstallable && (
                <div className="pwa-install-hint" role="note">
                  Trên Safari iPhone/iPad: bấm nút <strong>Chia sẻ</strong> bên dưới rồi chọn{' '}
                  <strong>Thêm vào Màn hình chính</strong>.
                </div>
              )}
            </>
          )}
          {(userEmail || accessEmail) && (
            <div className="rail-email-pill" title={userEmail || accessEmail || ''}>
              <Database size={13} aria-hidden="true" />
              <span>{userEmail || accessEmail}</span>
            </div>
          )}
          <button
            type="button"
            className="nav-btn"
            onClick={() => openBugReport({ activeTab: tab })}
            title="Báo lỗi phần mềm, lỗi tách tin ngân hàng hoặc góp ý tính năng"
          >
            <Bug size={15} strokeWidth={1.85} aria-hidden="true" />
            <span>Báo lỗi / Góp ý</span>
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => setUpdateModalOpen(true)}
            title="Kiểm tra cập nhật phiên bản mới từ GitHub"
            style={{ justifyContent: 'space-between' }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={15} strokeWidth={1.85} aria-hidden="true" />
              <span className="mono" style={{ fontSize: '12.5px' }}>Phiên bản v{APP_VERSION}</span>
            </span>
            {versionStatus?.update_available && (
              <span className="badge badge-brand" style={{ fontSize: '10.5px', padding: '1px 6px' }}>
                Mới
              </span>
            )}
          </button>
          <button type="button" className="nav-btn nav-btn-logout" onClick={() => void handleLogout()}>
            <LogOut size={16} strokeWidth={1.85} aria-hidden="true" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="workspace-topbar no-print">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-sm mobile-menu-trigger"
              onClick={() => setSidebarOpen(true)}
              aria-expanded={sidebarOpen}
              aria-controls="primary-sidebar"
              aria-label="Mở menu điều hướng"
            >
              <Menu size={16} aria-hidden="true" />
              <span>Menu</span>
            </button>
            <div className="topbar-context">
              <span className="topbar-section-name">{activeMeta.label}</span>
              <span className="topbar-sep" aria-hidden="true">/</span>
              <span className="topbar-section-desc">{activeMeta.shortDesc}</span>
            </div>
          </div>

          <div className="topbar-right">
            {versionStatus?.update_available && dismissedUpdateVer !== versionStatus.latest_version && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setUpdateModalOpen(true)}
                title={`Có bản mới v${versionStatus.latest_version} trên GitHub — bấm để xem thay đổi & cập nhật`}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>Có bản mới v{versionStatus.latest_version}</span>
              </button>
            )}
            <div
              className={`runtime-pill${runtimeOnline ? ' is-online' : ' is-offline'}`}
              title={
                `${
                  realtimeStatus === 'live'
                    ? 'Đang nhận thông báo tiền về trực tiếp'
                    : 'Trạng thái kết nối máy chủ'
                } · Đồng bộ gần nhất: ${lastSyncClock}`
              }
            >
              <span className="status-dot" aria-hidden="true" />
              <span>
                {!runtimeOnline ? 'Mất kết nối' : realtimeStatus === 'live' ? 'Trực tiếp' : 'Đang hoạt động'}
              </span>
              {realtimeStatus === 'live' && <Radio size={12} aria-hidden="true" />}
              <LiveClock />
            </div>

            {enabled(prefs, 'voice') && <button
              type="button"
              className="btn btn-sm"
              onClick={() => void toggleQuickSound()}
              aria-label={soundActive ? 'Tắt loa báo tiền về' : 'Bật loa báo tiền về'}
              title={soundActive ? 'Đang bật chuông/loa tiền về (bấm để tắt)' : 'Bấm để bật loa đọc tiền về'}
            >
              {soundActive ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
            </button>}

            <ThemePicker />

            <button
              type="button"
              className="btn btn-sm topbar-refresh-btn"
              onClick={() => void triggerManualRefresh()}
              disabled={syncing}
              aria-label={syncing ? 'Đang tải lại dữ liệu' : 'Làm mới dữ liệu'}
              title="Tải lại dữ liệu giao dịch mới nhất"
            >
              <RefreshCw size={14} className={syncing ? 'spin-icon' : ''} aria-hidden="true" />
              <span>{syncing ? 'Đang tải...' : 'Làm mới'}</span>
            </button>
          </div>
        </header>

        {!pwa.isOnline && (
          <div className="offline-banner no-print" role="status">
            <WifiOff size={15} aria-hidden="true" />
            <span>
              Đang ngoại tuyến — giao diện vẫn mở bình thường, dữ liệu mới sẽ đồng bộ ngay khi có mạng.
            </span>
          </div>
        )}

        <main id="main-workspace" className="page-container" tabIndex={-1}>
          <ErrorBoundary activeTab={tab}>
            <Suspense fallback={<RouteFallback />}>
            {tab === 'dashboard' && (
              <DashboardView
                refreshTrigger={refreshTick}
                onNavigate={navigate}
                onInspectTransaction={(id) => setInspectTxId(id)}
              />
            )}
            {tab === 'transactions' && (
              <TransactionsView
                onChanged={() => setRefreshTick(n => n + 1)}
                refreshTrigger={refreshTick}
                onInspectTransaction={(id) => setInspectTxId(id)}
              />
            )}
            {tab === 'orders' && (
              <PaymentLinksView
                receivingAccounts={receivingAccounts}
                refreshTrigger={refreshTick}
                onOpenSettings={openSettings}
              />
            )}
            {tab === 'vietqr' && (
              <VietQrView
                receivingAccounts={receivingAccounts}
                appTitle={appTitle}
                refreshTrigger={refreshTick}
                onNavigate={enabled(prefs, 'qrdisplay') ? navigate : undefined}
                onOpenSettings={openSettings}
              />
            )}
            {tab === 'qrdisplay' && enabled(prefs,tab) && (
              <QrDisplayView
                receivingAccounts={receivingAccounts}
                appTitle={appTitle}
                refreshTrigger={refreshTick}
                realtimeStatus={realtimeStatus}
                lastRealtimeTx={lastRealtimeTx}
                initialOrder={counterDraft}
                onConsumeInitialOrder={() => setCounterDraft(null)}
                onPrintTransaction={enabled(prefs, 'billing') ? openPrintForTransaction : undefined}
                onOpenSettings={openSettings}
              />
            )}
            {tab === 'voice' && enabled(prefs,tab) && (
              <VoiceAnnouncerView
                refreshTrigger={refreshTick}
                realtimeStatus={realtimeStatus}
                lastRealtimeTx={lastRealtimeTx}
                googleTtsConfigured={edgeCapabilities?.google_tts_configured}
                onPrintTransaction={enabled(prefs, 'billing') ? openPrintForTransaction : undefined}
                onOpenSettings={openSettings}
              />
            )}
            {tab === 'billing' && enabled(prefs,tab) && (
              <ReceiptPrinterView
                appTitle={appTitle}
                refreshTrigger={refreshTick}
                initialTransaction={printTx}
                lastRealtimeTx={lastRealtimeTx}
                onClearInitialTransaction={() => setPrintTx(null)}
                onPushToCounterQr={!enabled(prefs, 'qrdisplay') ? undefined : (draft) => {
                  setCounterDraft(draft);
                  navigate('qrdisplay');
                }}
                onNavigateToOrders={() => navigate('orders')}
                onOpenSettings={openSettings}
              />
            )}
            {tab === 'inbound' && (
              <InboundView
                refreshTrigger={refreshTick}
                onNavigate={navigate}
                onOpenMail={(id) => openMailbox(id)}
                onTransactionCreated={() => {
                  setRefreshTick((n) => n + 1);
                  setLastSyncClock(formatClock(new Date()));
                }}
              />
            )}
            {tab === 'parser' && (
              <UniversalParserView
                refreshTrigger={refreshTick}
                onTransactionCreated={() => {
                  setRefreshTick((n) => n + 1);
                  setLastSyncClock(formatClock(new Date()));
                }}
              />
            )}
            {tab === 'mailbox' && (
              <MailboxView
                refreshTrigger={refreshTick}
                selectedId={openMailId}
                onSelectMail={(id) => openMailbox(id)}
                onInspectTransaction={(id) => setInspectTxId(id)}
                onNavigate={navigate}
              />
            )}
            {tab === 'debts' && enabled(prefs,tab) && (
              <DebtsView
                refreshTrigger={refreshTick}
                onTransactionCreated={() => {
                  setRefreshTick((n) => n + 1);
                  setLastSyncClock(formatClock(new Date()));
                }}
                onOpenSettings={(section) => openSettings(section)}
              />
            )}
            {tab === 'creditcards' && enabled(prefs, tab) && <CreditCardsView />}
            {tab === 'precious' && enabled(prefs, tab) && <PreciousAssetsView />}
            {tab === 'webhooks' && <WebhooksView refreshTrigger={refreshTick} />}
            {tab === 'mcp' && (
              <McpControlView
                refreshTrigger={refreshTick}
                onMutated={() => setRefreshTick((n) => n + 1)}
              />
            )}
            {tab === 'settings' && (
              <SettingsView
                refreshTrigger={refreshTick}
                edgeCapabilities={edgeCapabilities}
                accessEmail={accessEmail}
                authMethod={authMethod}
                userEmail={userEmail}
                passwordSource={passwordSource}
                subTab={settingsSection}
                setSubTab={setSettingsSection}
                onSettingsSaved={() => {
                  setRefreshTick((n) => n + 1);
                  void checkSession(true);
                }}
                onNavigate={navigate}
              />
            )}
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Thumb-friendly Bottom Tab Bar on Mobile / iPhone */}
      <nav className="mobile-bottom-nav no-print" aria-label="Điều hướng nhanh trên điện thoại"
        style={{gridTemplateColumns: `repeat(${quick.length + 1}, minmax(0, 1fr))`}}>
        {quick.map(({id,alias}) => <button type="button" key={id}
          className={`mobile-tab-btn${tab === id ? ' is-active' : ''}`}
          aria-current={tab === id ? 'page' : undefined} onClick={() => navigate(id)}>
          {icons.get(id)}<span>{alias || pages[id]}</span>
        </button>)}
        <button
          type="button"
          className={`mobile-tab-btn${
            sidebarOpen || !quick.some(item => item.id === tab)
              ? ' is-active'
              : ''
          }`}
          aria-expanded={sidebarOpen}
          aria-controls="primary-sidebar"
          onClick={() => setSidebarOpen(true)}
        >
          <Menu size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Menu</span>
        </button>
      </nav>

      <DeferredDialog open={inspectTxId !== null}>
        <TransactionDetailDrawer
          voiceAllowed={enabled(prefs, 'voice')}
          transactionId={inspectTxId}
          refreshTrigger={refreshTick}
          onClose={() => setInspectTxId(null)}
          onNavigate={navigate}
          onPrintTransaction={enabled(prefs, 'billing') ? openPrintForTransaction : undefined}
          onChanged={() => {
            setRefreshTick((n) => n + 1);
            setLastSyncClock(formatClock(new Date()));
          }}
        />
      </DeferredDialog>
      <DeferredDialog open={updateModalOpen}>
        <UpdateModal
          open={updateModalOpen}
          status={versionStatus}
          checking={checkingVersion}
          onClose={() => setUpdateModalOpen(false)}
          onCheckNow={() => void checkForUpdates(true)}
          onDismissVersion={handleDismissUpdateVersion}
        />
      </DeferredDialog>
      <DeferredDialog open={bugModalOpen}>
        <BugReportModal
          open={bugModalOpen}
          initialContext={bugInitialContext}
          activeTab={tab}
          upstreamRepo={versionStatus?.upstream_repo}
          realtimeStatus={realtimeStatus}
          isOnline={pwa.isOnline}
          onClose={() => setBugModalOpen(false)}
        />
      </DeferredDialog>
    </div>
    </PreferencesContext.Provider>
  );
}

export default function App() {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const publicPayMatch = pathname.match(/^\/pay\/([a-zA-Z0-9_-]{4,32})\/?$/);
  const staffMatch = pathname.match(/^\/staff\/([a-zA-Z0-9_-]{8,128})\/?$/);
  const docsMatch = pathname.match(/^\/docs\/?$/);
  const privacyMatch = pathname.match(/^\/(?:chinh-sach-bao-mat|privacy)\/?$/);

  if (privacyMatch) {
    return (
      <ToastProvider>
        <Suspense fallback={<RouteFallback />}>
          <PrivacyPolicyView />
        </Suspense>
      </ToastProvider>
    );
  }

  if (docsMatch) {
    return (
      <ToastProvider>
        <Suspense fallback={<RouteFallback />}>
          <ApiDocsView />
        </Suspense>
      </ToastProvider>
    );
  }

  if (publicPayMatch) {
    return (
      <ToastProvider>
        <Suspense fallback={<RouteFallback />}>
          <PublicCheckoutView slug={publicPayMatch[1]} />
        </Suspense>
      </ToastProvider>
    );
  }

  if (pathname === '/staff' || pathname === '/staff/') {
    return <Suspense fallback={<RouteFallback />}><NamedStaffView /></Suspense>;
  }

  if (staffMatch) {
    return (
      <ToastProvider>
        <Suspense fallback={<RouteFallback />}>
          <StaffPortalView staffToken={staffMatch[1]} />
        </Suspense>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <WorkspaceShell />
    </ToastProvider>
  );
}
