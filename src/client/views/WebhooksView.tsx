import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  BookOpen,
  Zap,
  Edit3,
  Trash2,
  RotateCw,
  X,
  RefreshCw,
  Webhook,
  Check,
  ChevronDown,
  KeyRound,
} from 'lucide-react';
import type { WebhookDeliveryRecord, WebhookRule } from '../../shared/types';
import { VIETQR_BANKS } from '../../shared/banks';
import { formatVND } from '../../shared/vietqr';
import { api } from '../api';
import { CopyButton, CopyChip, useToast } from '../components/Toast';
import { formatShortDateTime, StatusBadge } from './DashboardView';
import { WooCommerceGuide } from './WooCommerceGuide';

const OpenApiPanel = React.lazy(() => import('./OpenApiPanel').then(m => ({ default: m.OpenApiPanel })));
const IntegrationGuides = React.lazy(() => import('./IntegrationGuides').then(m => ({ default: m.IntegrationGuides })));

function guideFromHash() {
  if (typeof window === 'undefined') return null;
  const [tab, query] = window.location.hash.replace(/^#\/?/, '').split('?');
  return tab === 'webhooks' ? new URLSearchParams(query).get('guide') : null;
}

interface LiveTestOutcome {
  ok: boolean;
  status: number | null;
  response_time_ms: number;
  response_body: string;
  request_headers: Record<string, string>;
  payload: unknown;
  error?: string;
}

function randomHex(bytes = 16): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

const DISCORD_TEMPLATE = JSON.stringify(
  {
    content:
      'Biến động {{transfer_type}}: {{amount}} VND ({{bank_name}}) | Mã đơn: {{order_id}} | ND: {{description}}',
  },
  null,
  2,
);

type Preset = 'sepay' | 'standard' | 'discord' | 'sheets' | 'lark' | 'ladipage';
const isDirect = (value: string) => value === 'lark' || value === 'ladipage';

function FormatPill({ format, requireAck }: { format: WebhookRule['payload_format']; requireAck?: boolean }) {
  if (isDirect(format)) return <span className="badge badge-brand">{format === 'lark' ? 'Lark Bot' : 'LadiPage'}</span>;
  if (format === 'sepay') {
    return (
      <>
        <span className="badge badge-brand">Web bán hàng (SePay)</span>
        {requireAck && <span className="badge badge-success">Đợi xác nhận</span>}
      </>
    );
  }
  if (format === 'custom') {
    return <span className="badge badge-warning">Mẫu tin nhắn riêng</span>;
  }
  return <span className="badge badge-neutral">Dữ liệu gọn</span>;
}

function AuthPill({ auth }: { auth: WebhookRule['auth_type'] }) {
  switch (auth) {
    case 'hmac':
      return <span className="badge badge-neutral">Chữ ký bảo mật</span>;
    case 'api_key':
      return <span className="badge badge-neutral">Mã khoá API</span>;
    case 'bearer':
      return <span className="badge badge-neutral">Mã truy cập</span>;
    default:
      return <span className="badge badge-neutral">Không cần khoá</span>;
  }
}

export function WebhooksView({ refreshTrigger = 0 }: { refreshTrigger?: number }) {
  const [guide, setGuide] = useState(guideFromHash);
  useEffect(() => {
    const onHash = () => setGuide(guideFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const [subTab, setSubTab] = useState<'endpoints' | 'openapi' | 'deliveries'>('endpoints');
  const [rules, setRules] = useState<WebhookRule[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryRecord[]>([]);
  const [deliveryStatusFilter, setDeliveryStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [retryingDeliveryId, setRetryingDeliveryId] = useState<number | null>(null);

  // Form Drawer State
  const formDialogRef = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<WebhookRule | null>(null);
  const [saving, setSaving] = useState(false);
  const [quickPreset, setQuickPreset] = useState<Preset>('sepay');
  const [showAdvancedRule, setShowAdvancedRule] = useState(false);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [payloadFormat, setPayloadFormat] = useState<WebhookRule['payload_format']>('sepay');
  const direct = isDirect(payloadFormat);
  const [showBalance, setShowBalance] = useState(false);
  const [authType, setAuthType] = useState<'hmac' | 'api_key' | 'bearer' | 'none'>('hmac');
  const [secretKey, setSecretKey] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [filterType, setFilterType] = useState<'credit' | 'debit' | 'both'>('credit');
  const [filterBanksInput, setFilterBanksInput] = useState<string[]>([]);
  const [filterAccount, setFilterAccount] = useState('');
  const [prefixesInput, setPrefixesInput] = useState('');
  const [onlyWithCode, setOnlyWithCode] = useState(false);
  const [minAmount, setMinAmount] = useState(0);
  const [requireSepayAck, setRequireSepayAck] = useState(false);
  const [extraHeaders, setExtraHeaders] = useState('');
  const [customTemplate, setCustomTemplate] = useState(DISCORD_TEMPLATE);

  // Live Test Modal State
  const testDialogRef = useRef<HTMLDialogElement>(null);
  const [testingRule, setTestingRule] = useState<WebhookRule | null>(null);
  const [testAmount, setTestAmount] = useState(150000);
  const [testOrder, setTestOrder] = useState('DH1024');
  const [testDirection, setTestDirection] = useState<'credit' | 'debit'>('credit');
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<LiveTestOutcome | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'response' | 'payload' | 'headers'>('response');

  const { notify } = useToast();

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listWebhooks();
      setRules(res.data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi tải danh sách địa chỉ đích', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadDeliveries = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listDeliveries(deliveryStatusFilter || undefined);
      setDeliveries(res.data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi tải lịch sử bắn đơn', 'error');
    } finally {
      setLoading(false);
    }
  }, [deliveryStatusFilter, notify]);

  useEffect(() => {
    if (guide) return;
    if (subTab === 'endpoints') void loadRules();
    else if (subTab === 'deliveries') void loadDeliveries();
  }, [guide, subTab, loadRules, loadDeliveries, refreshTrigger]);

  const parsedPrefixesPreview = useMemo(
    () =>
      prefixesInput
        .split(/[\s,]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    [prefixesInput],
  );

  const toggleBankSelection = (code: string) => {
    setFilterBanksInput((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const applyQuickPreset = (preset: Preset) => {
    if (preset === quickPreset && direct) return;
    if (isDirect(preset) || direct) {
      setName(preset === 'sepay' ? 'Web bán hàng WordPress / SePay' : preset === 'standard' ? 'n8n / Backend tự động' : preset === 'discord' ? 'Kênh thông báo Discord / Slack' : '');
      setUrl('');
      setSecretKey('');
      setExtraHeaders('');
      setShowBalance(false);
      setRequireSepayAck(false);
      setOnlyWithCode(preset === 'ladipage');
      setShowAdvancedRule(isDirect(preset));
    }
    setQuickPreset(preset);
    if (preset === 'sepay') {
      if (!name) setName('Web bán hàng WordPress / SePay');
      setPayloadFormat('sepay');
      setAuthType('api_key');
      setFilterType('credit');
    } else if (preset === 'standard') {
      if (!name || name === 'Web bán hàng WordPress / SePay') setName('n8n / Backend tự động');
      setPayloadFormat('standard');
      setAuthType('bearer');
      setFilterType('both');
    } else if (preset === 'sheets') {
      setName('Đồng bộ sổ Google Sheets');
      setPayloadFormat('sepay');
      setAuthType('none');
      setFilterType('both');
      setRequireSepayAck(true);
    } else if (preset === 'lark' || preset === 'ladipage') {
      setName(preset === 'lark' ? 'Nhóm thông báo Lark' : 'LadiPage Ecom Store');
      setPayloadFormat(preset);
      setAuthType('none');
      setFilterType('credit');
    } else {
      if (!name || name === 'Web bán hàng WordPress / SePay' || name === 'n8n / Backend tự động') {
        setName('Kênh thông báo Discord / Slack');
      }
      setPayloadFormat('custom');
      setAuthType('none');
      setFilterType('both');
      setCustomTemplate(DISCORD_TEMPLATE);
    }
  };

  const openCreate = () => {
    setEditing(null);
    setShowBalance(false);
    setQuickPreset('sepay');
    setShowAdvancedRule(false);
    setName('');
    setUrl('');
    setPayloadFormat('sepay');
    setAuthType('api_key');
    setSecretKey(randomHex(16));
    setApiKey(`sp_live_${randomHex(12)}`);
    setFilterType('credit');
    setFilterBanksInput([]);
    setFilterAccount('');
    setPrefixesInput('');
    setOnlyWithCode(false);
    setMinAmount(0);
    setRequireSepayAck(false);
    setExtraHeaders('');
    setCustomTemplate(DISCORD_TEMPLATE);
    formDialogRef.current?.showModal();
  };

  const openEdit = (r: WebhookRule) => {
    setEditing(r);
    setQuickPreset(r.payload_format === 'custom' ? 'discord' : r.payload_format);
    setShowAdvancedRule(
      Boolean(
        r.filter_banks.length > 0 ||
          r.filter_account ||
          r.code_prefixes.length > 0 ||
          r.only_with_code ||
          r.min_amount > 0 ||
          r.extra_headers,
      ),
    );
    setName(r.name);
    setUrl(isDirect(r.payload_format) ? '' : r.url);
    setShowBalance(r.payload_format === 'lark' && r.custom_template === 'summary_balance');
    setPayloadFormat(r.payload_format);
    setAuthType(r.auth_type);
    setSecretKey(isDirect(r.payload_format) ? '' : r.secret_key || randomHex(16));
    setApiKey(r.api_key || `sp_live_${randomHex(12)}`);
    setFilterType(r.filter_type);
    setFilterBanksInput(r.filter_banks);
    setFilterAccount(r.filter_account || '');
    setPrefixesInput(r.code_prefixes.join(', '));
    setOnlyWithCode(r.only_with_code);
    setMinAmount(r.min_amount);
    setRequireSepayAck(r.require_sepay_ack);
    setExtraHeaders(r.extra_headers || '');
    setCustomTemplate(r.custom_template || DISCORD_TEMPLATE);
    formDialogRef.current?.showModal();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Partial<WebhookRule> = {
        name: name.trim(),
        url: payloadFormat === 'ladipage' || (direct && editing && !url.trim()) ? undefined : url.trim(),
        payload_format: payloadFormat,
        auth_type: authType,
        secret_key: authType !== 'hmac' ? null : direct && editing && !secretKey.trim() ? undefined : secretKey.trim(),
        api_key: authType === 'api_key' || authType === 'bearer' ? apiKey.trim() : null,
        filter_type: filterType,
        filter_banks: filterBanksInput,
        filter_account: filterAccount.trim() || null,
        code_prefixes: parsedPrefixesPreview,
        only_with_code: onlyWithCode,
        min_amount: Number(minAmount) || 0,
        require_sepay_ack: requireSepayAck,
        extra_headers: extraHeaders.trim() || null,
        custom_template: payloadFormat === 'custom' ? customTemplate : payloadFormat === 'lark' && showBalance ? 'summary_balance' : null,
      };

      if (editing) {
        await api.updateWebhook(editing.id, payload);
        notify('Đã lưu thay đổi địa chỉ đích');
      } else {
        await api.createWebhook(payload);
        notify(direct ? 'Đã lưu kết nối ở trạng thái tắt. Kiểm tra lại trước khi bật.' : 'Đã thêm địa chỉ bắn đơn mới');
      }
      formDialogRef.current?.close();
      void loadRules();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lưu thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (r: WebhookRule) => {
    try {
      await api.updateWebhook(r.id, { is_active: !r.is_active });
      notify(r.is_active ? `Đã tạm tắt "${r.name}"` : `Đã bật "${r.name}"`);
      void loadRules();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi đổi trạng thái', 'error');
    }
  };

  const handleDelete = async (r: WebhookRule) => {
    try {
      await api.deleteWebhook(r.id);
      setConfirmDeleteId(null);
      notify(`Đã xoá "${r.name}"`);
      void loadRules();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Xoá thất bại', 'error');
    }
  };

  const openTest = (r: WebhookRule) => {
    setTestingRule(r);
    setTestOrder(`${r.code_prefixes[0] || 'DH'}1024`);
    setTestAmount(Math.max(100000, r.min_amount || 0));
    setTestDirection(r.filter_type === 'debit' ? 'debit' : 'credit');
    setTestResult(null);
    setInspectorTab('response');
    testDialogRef.current?.showModal();
  };

  const runLiveTest = async () => {
    if (!testingRule) return;
    setTestRunning(true);
    try {
      const res = await api.testWebhook(testingRule.id, {
        amount: testAmount,
        order_id: testOrder,
        transaction_type: testDirection,
        description: `${testOrder} kiem tra ket noi webhook`,
      });
      setTestResult(res.data);
      notify(
        res.data.ok
          ? `Gửi thử thành công — máy chủ trả về mã ${res.data.status} (${res.data.response_time_ms}ms)`
          : 'Máy chủ đích báo lỗi hoặc chưa kết nối được',
        res.data.ok ? 'ok' : 'error',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi gửi thử', 'error');
    } finally {
      setTestRunning(false);
    }
  };

  const handleRetrySingleDelivery = async (id: number) => {
    setRetryingDeliveryId(id);
    try {
      await api.retryDelivery(id);
      notify('Đã gửi lại gói tin');
      void loadDeliveries();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Gửi lại thất bại', 'error');
    } finally {
      setRetryingDeliveryId(null);
    }
  };

  if (guide) return <React.Suspense fallback={<p role="status">Đang mở hướng dẫn…</p>}>
    <IntegrationGuides slug={guide} />
  </React.Suspense>;

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Báo đơn tự động sang Web &amp; Nhóm chat</h1>
          <p>
            Báo giao dịch cho WooCommerce, LadiPage Ecom Store, Google Sheets hoặc nhóm chat Discord / Lark.
          </p>
        </div>
        <div className="header-actions">
          <div className="segmented" role="tablist" aria-label="Chế độ xem">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'endpoints'}
              className={subTab === 'endpoints' ? 'is-active' : ''}
              onClick={() => setSubTab('endpoints')}
            >
              Nơi nhận báo đơn ({rules.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'openapi'}
              className={subTab === 'openapi' ? 'is-active' : ''}
              onClick={() => setSubTab('openapi')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>API Mở &amp; Realtime</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'deliveries'}
              className={subTab === 'deliveries' ? 'is-active' : ''}
              onClick={() => setSubTab('deliveries')}
            >
              Lịch sử gửi đi
            </button>
          </div>
          <a className="btn" href="#webhooks?guide=all">
            <BookOpen size={15} aria-hidden="true" />
            Hướng dẫn tích hợp
          </a>
          {subTab !== 'openapi' && (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={15} aria-hidden="true" />
              <span>Thêm địa chỉ nhận đơn</span>
            </button>
          )}
        </div>
      </header>

      {subTab === 'endpoints' && <WooCommerceGuide />}
      {subTab === 'openapi' ? (
        <React.Suspense fallback={<p role="status">Đang mở API &amp; Realtime…</p>}>
          <OpenApiPanel refreshTrigger={refreshTrigger} />
        </React.Suspense>
      ) : subTab === 'endpoints' ? (
        <section className="panel">
          {loading && !rules.length ? (
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span role="status">Đang tải danh sách nơi nhận báo đơn…</span>
              <div className="skeleton" style={{ height: 44 }} />
              <div className="skeleton" style={{ height: 44 }} />
            </div>
          ) : !rules.length ? (
            <div className="empty-state">
              <div className="empty-state-icon" aria-hidden="true">
                <Webhook size={20} />
              </div>
              <h3>Chưa gắn địa chỉ nhận đơn nào</h3>
              <p>
                Thêm địa chỉ nhận để Pay Personal gửi thông báo giao dịch tới website, n8n hoặc nhóm chat.
              </p>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={15} aria-hidden="true" />
                <span>Tạo kết nối đầu tiên</span>
              </button>
            </div>
          ) : (
            <>
              {/* Mobile Cards */}
              <div className="mobile-tx-list">
                {rules.map((r) => (
                  <div
                    key={r.id}
                    className="mobile-tx-item"
                    style={{ cursor: 'default', opacity: r.is_active ? 1 : 0.65, flexDirection: 'column', gap: 10 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                      <strong style={{ fontSize: '14px' }}>{r.name}</strong>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={r.is_active}
                          onChange={() => void handleToggleActive(r)}
                        />
                        <span style={{ fontSize: '12px', fontWeight: 600 }}>
                          {r.is_active ? 'Đang bật' : 'Tạm tắt'}
                        </span>
                      </label>
                    </div>

                    {isDirect(r.payload_format) ? <span className="mono">{r.url}</span> : <CopyChip
                      value={r.url}
                      displayValue={r.url.replace(/^https?:\/\//, '').slice(0, 36) + (r.url.length > 44 ? '…' : '')}
                      label="URL đích"
                      className="code-chip-neutral"
                    />}

                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      <FormatPill format={r.payload_format} requireAck={r.require_sepay_ack} />
                      <AuthPill auth={r.auth_type} />
                    </div>

                    <div style={{ display: 'flex', gap: 6, width: '100%', justifyContent: 'flex-end' }}>
                      <button type="button" className="btn btn-sm" disabled={r.payload_format === 'ladipage' || (r.payload_format === 'lark' && !r.is_active)} onClick={() => openTest(r)}>
                        <Zap size={13} aria-hidden="true" />
                        <span>{r.payload_format === 'ladipage' ? 'Không gửi mẫu' : 'Gửi thử'}</span>
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => openEdit(r)}>
                        <Edit3 size={13} aria-hidden="true" />
                        <span>Sửa</span>
                      </button>
                      {confirmDeleteId !== r.id ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setConfirmDeleteId(r.id)}
                          aria-label={`Xoá ${r.name}`}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDelete(r)}
                          >
                            Xoá?
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Huỷ
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Tên kết nối</th>
                      <th>Đường dẫn URL nhận</th>
                      <th>Chuẩn dữ liệu</th>
                      <th>Điều kiện lọc</th>
                      <th>Trạng thái</th>
                      <th className="align-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.map((r) => (
                      <tr key={r.id} style={{ opacity: r.is_active ? 1 : 0.65 }}>
                        <td>
                          <strong style={{ fontSize: '13.5px' }}>{r.name}</strong>
                        </td>
                        <td style={{ maxWidth: 280 }}>
                          {isDirect(r.payload_format) ? <span className="mono">{r.url}</span> : <CopyChip
                            value={r.url}
                            displayValue={r.url.replace(/^https?:\/\//, '').slice(0, 34) + (r.url.length > 42 ? '…' : '')}
                            label="URL đích"
                            className="code-chip-neutral"
                          />}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            <FormatPill format={r.payload_format} requireAck={r.require_sepay_ack} />
                            <AuthPill auth={r.auth_type} />
                          </div>
                        </td>
                        <td style={{ maxWidth: 320 }}>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            <span
                              className={
                                r.filter_type === 'credit'
                                  ? 'badge badge-success'
                                  : r.filter_type === 'debit'
                                    ? 'badge badge-danger'
                                    : 'badge badge-neutral'
                              }
                            >
                              {r.filter_type === 'credit'
                                ? 'Tiền vào (+)'
                                : r.filter_type === 'debit'
                                  ? 'Tiền ra (-)'
                                  : 'Vào & Ra'}
                            </span>

                            {r.filter_banks.length > 0 ? (
                              r.filter_banks.map((b) => (
                                <span key={b} className="badge badge-neutral mono">
                                  {b}
                                </span>
                              ))
                            ) : (
                              <span className="badge badge-neutral">Mọi ngân hàng</span>
                            )}

                            {r.code_prefixes.map((p) => (
                              <span key={p} className="badge badge-brand mono">
                                {p}*
                              </span>
                            ))}

                            {r.filter_account && (
                              <span className="badge badge-neutral mono">STK {r.filter_account}</span>
                            )}

                            {r.min_amount > 0 && (
                              <span className="badge badge-neutral mono">≥ {formatVND(r.min_amount)}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={r.is_active}
                              onChange={() => void handleToggleActive(r)}
                            />
                            <span style={{ fontSize: '12.5px', fontWeight: 600 }}>
                              {r.is_active ? 'Đang bật' : 'Tạm tắt'}
                            </span>
                          </label>
                        </td>
                        <td className="align-right">
                          <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={r.payload_format === 'ladipage' || (r.payload_format === 'lark' && !r.is_active)} onClick={() => openTest(r)}
                              title={r.payload_format === 'ladipage' ? 'Không gửi thử để tránh thay đổi đơn thật' : 'Gửi thử một giao dịch mẫu tới URL này'}
                            >
                              <Zap size={13} aria-hidden="true" />
                              <span>{r.payload_format === 'ladipage' ? 'Không gửi mẫu' : 'Gửi thử'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openEdit(r)}
                              aria-label={`Sửa ${r.name}`}
                              title="Sửa cấu hình"
                            >
                              <Edit3 size={13} aria-hidden="true" />
                            </button>

                            {confirmDeleteId !== r.id ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                onClick={() => setConfirmDeleteId(r.id)}
                                aria-label={`Xoá ${r.name}`}
                                title="Xoá"
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  onClick={() => void handleDelete(r)}
                                >
                                  Xoá?
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  Huỷ
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      ) : (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Lịch sử gửi thông báo tới Web / Bot</h2>
              <p className="panel-sub">LadiPage chỉ gửi một lần. Hãy đối chiếu đơn tại cửa hàng nếu chưa rõ kết quả. Các kết nối khác thử lại theo lịch.</p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="chip-group" role="group" aria-label="Lọc trạng thái gửi">
                {(
                  [
                    ['', 'Tất cả'],
                    ['success', 'Thành công'],
                    ['pending', 'Đang chờ gửi'],
                    ['failed', 'Lỗi'],
                    ['dead', 'Đã dừng'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val || 'all'}
                    type="button"
                    className={`filter-chip${deliveryStatusFilter === val ? ' is-active' : ''}`}
                    onClick={() => setDeliveryStatusFilter(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" className="btn btn-sm" onClick={() => void loadDeliveries()}>
                <RefreshCw size={13} className={loading ? 'spin-icon' : ''} aria-hidden="true" />
                <span>Làm mới</span>
              </button>
            </div>
          </div>

          <div className="table-wrap">
            {!deliveries.length ? (
              <div className="empty-state">
                <div className="empty-state-icon" aria-hidden="true">
                  <Webhook size={20} />
                </div>
                <h3>Chưa có lượt gửi nào</h3>
                <p>Lịch sử các lần bắn dữ liệu sang Website / Bot của bạn sẽ hiển thị tại đây.</p>
              </div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Địa chỉ đích</th>
                    <th>Giao dịch</th>
                    <th>Phản hồi &amp; Tốc độ</th>
                    <th>Lần thử</th>
                    <th>Trạng thái</th>
                    <th className="align-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => {
                    const dt = formatShortDateTime(d.created_at);
                    const is2xx = !d.error_code && d.response_code !== null && d.response_code >= 200 && d.response_code < 300;
                    const isErr = Boolean(d.error_code) || d.status === 'failed' || d.status === 'dead' || (d.response_code !== null && d.response_code >= 400);
                    const isPendingInit =
                      d.response_code === null && !d.error_code && d.status === 'pending' && d.attempt_number === 0;
                    const isInFlight =
                      d.status === 'pending' && d.attempt_number === 0 && Date.now() - Date.parse(d.created_at) < 30_000;
                    const isRetrying = retryingDeliveryId === d.id;

                    return (
                      <tr key={d.id}>
                        <td className="mono" style={{ fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                          <div>{dt.date}</div>
                          <div style={{ color: 'var(--ink-muted)' }}>{dt.time}</div>
                        </td>
                        <td style={{ maxWidth: 300 }}>
                          <strong style={{ fontSize: '13.5px' }}>{d.webhook_name}</strong>
                          <div
                            className="mono"
                            style={{
                              fontSize: '12px',
                              color: 'var(--ink-muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {d.url.startsWith('ladipage:') ? 'LadiPage Ecom Store' : d.url.startsWith('lark:') ? 'Lark Bot' : d.url}
                          </div>
                        </td>
                        <td className="mono">{d.transaction_id ? `#${d.transaction_id}` : '—'}</td>
                        <td>
                          <div style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap' }}>
                            <span className={`http-pill${is2xx ? ' is-2xx' : isErr ? ' is-err' : ''}`}>
                              {d.response_code !== null
                                ? `HTTP ${d.response_code}`
                                : d.error_code || (isPendingInit ? 'Đang gửi...' : 'LỖI')}
                            </span>
                            <span className="http-pill">{d.response_time_ms ?? 0} ms</span>
                            {d.error_code === 'INVALID_LARK_ACK' && <span>{d.error_message}</span>}
                          </div>
                        </td>
                        <td className="mono">#{d.attempt_number}</td>
                        <td>
                          <StatusBadge status={d.status} attemptNumber={d.attempt_number} />
                        </td>
                        <td className="align-right">
                          {d.status !== 'success' && !isInFlight && !d.url.startsWith('ladipage:') && d.error_code !== 'SUPERSEDED' && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={isRetrying}
                              onClick={() => void handleRetrySingleDelivery(d.id)}
                            >
                              <RotateCw size={13} className={isRetrying ? 'spin-icon' : ''} aria-hidden="true" />
                              <span>{isRetrying ? 'Đang gửi...' : 'Gửi lại'}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {/* Simplified Create / Edit Rule Drawer with Quick Presets */}
      <dialog
        ref={formDialogRef}
        className="drawer"
        aria-label={editing ? `Chỉnh sửa ${editing.name}` : 'Thêm địa chỉ nhận đơn mới'}
        onClick={(e) => {
          if (e.target === formDialogRef.current) formDialogRef.current.close();
        }}
      >
        <form onSubmit={handleSave} className="dialog-inner">
          <div className="dialog-head">
            <h3>{editing ? `Chỉnh sửa: ${editing.name}` : 'Thêm địa chỉ nhận đơn tự động'}</h3>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => formDialogRef.current?.close()}
              aria-label="Đóng biểu mẫu"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
            {!editing && (
              <div className="field">
                <span className="field-label">1. Bạn muốn gửi thông báo giao dịch sang đâu?</span>
                <div className="preset-grid-3" role="group" aria-label="Chọn mẫu tích hợp nhanh">
                  <button
                    type="button"
                    className={`preset-option${quickPreset === 'sepay' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('sepay')}
                  >
                    <strong>Web WordPress / SePay</strong>
                    <span>Gửi 12 trường tới website tương thích SePay</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-option${quickPreset === 'standard' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('standard')}
                  >
                    <strong>n8n / Make / Hệ thống tự động</strong>
                    <span>Gửi dữ liệu gọn nhẹ, dễ nối với các phần mềm khác</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-option${quickPreset === 'discord' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('discord')}
                  >
                    <strong>Discord / Slack</strong>
                    <span>Bắn tin nhắn thông báo thẳng vào kênh chat</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-option${quickPreset === 'sheets' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('sheets')}
                  >
                    <strong>Google Sheets</strong>
                    <span>Mẫu thử Apps Script, chỉ dùng dữ liệu giả</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-option${quickPreset === 'lark' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('lark')}
                  >
                    <strong>Lark Custom Bot</strong>
                    <span>Báo tiền vào hoặc ra cho nhóm, mặc định ẩn số dư</span>
                  </button>
                  <button type="button" className={`preset-option${quickPreset === 'ladipage' ? ' is-active' : ''}`}
                    onClick={() => applyQuickPreset('ladipage')}>
                    <strong>LadiPage Ecom Store</strong>
                    <span>Gửi khoản thu có mã đơn tới webhook của cửa hàng</span>
                  </button>
                </div>
                {quickPreset !== 'sheets' && (
                  <a className="link-btn" style={{ marginTop: 10, display: 'inline-block' }}
                    href={'#webhooks?guide=' + (quickPreset === 'sepay' ? 'woocommerce' : direct ? payloadFormat : 'webhook')}
                    target="_blank" rel="noopener noreferrer">
                    {quickPreset === 'sepay' ? 'Hướng dẫn Pay Personal cho WooCommerce' : direct ? 'Xem các bước cài đặt và kiểm tra' : 'Xem hướng dẫn webhook gửi ra'} ↗
                  </a>
                )}
                {quickPreset === 'sepay' && <WooCommerceGuide />}
                {quickPreset === 'sheets' && (
                  <div className="notice notice-warning" style={{ display: 'block', marginTop: 10 }}>
                    <strong>Chỉ thử với dữ liệu giả và bảng tính riêng.</strong>
                    <p>Mẫu này không xác thực nơi nhận. Không gửi thông tin ngân hàng thật tới một Web App công khai.</p>
                    <a href="#webhooks?guide=google-sheets" target="_blank" rel="noopener noreferrer">
                      Xem hướng dẫn Google Sheets và các bước kiểm tra
                    </a>
                  </div>
                )}
              </div>
            )}

            <div className="form-grid">
              <label className="field">
                <span className="field-label">Tên gọi dễ nhớ</span>
                <input
                  className="input"
                  placeholder="VD: Shop Mỹ Phẩm / Kênh Discord"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </label>

              <label className="field">
                <span className="field-label">Khi nào thì gửi đi?</span>
                <select
                  className="select"
                  value={filterType}
                  disabled={payloadFormat === 'ladipage'}
                  onChange={(e) => setFilterType(e.target.value as 'credit' | 'debit' | 'both')}
                >
                  <option value="credit">Chỉ khi có Tiền vào (+)</option>
                  <option value="both">Cả Tiền vào (+) và Tiền ra (-)</option>
                  <option value="debit">Chỉ khi có Tiền ra (-)</option>
                </select>
              </label>
            </div>

            {direct && (
              <div className="notice notice-info" style={{ display: 'block' }}>
                {payloadFormat === 'lark' ? <>
                  <strong>Trong nhóm Lark trên máy tính</strong>
                  <p>Settings → Bots → Add Bot → Custom Bot. Chép URL Webhook. Nếu bật xác minh chữ ký, nhập cả khóa của bot.</p>
                  <p>Mặc định nhóm chỉ thấy ngân hàng, chiều giao dịch, số tiền và giờ Việt Nam. Nút Gửi thử sẽ gửi một tin có nhãn [THỬ] vào nhóm.</p>
                  <a href="https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/bot-v3/use-custom-bots-in-a-group" target="_blank" rel="noopener noreferrer">Hướng dẫn Lark ↗</a>
                </> : <>
                  <strong>Trong LadiPage Ecom Store</strong>
                  <p>Cài đặt → Thanh toán → Chuyển khoản qua ngân hàng → Tự động xác nhận thanh toán. Sao chép URL ở mục Xác nhận qua Webhook.</p>
                  <p>Lưu URL đó vào biến bí mật <code>LADIPAGE_WEBHOOK_URL</code> của Worker. Chỉ dùng một cửa hàng cho mỗi Worker. Nếu đổi URL, tắt và bật lại kết nối.</p>
                  <p>Chỉ nhận webhook ngân hàng gốc bằng VND, có mã tham chiếu, thời gian và một mã đơn trong nội dung (VD: LDP1301). Không gửi mẫu vì có thể làm thay đổi đơn thật.</p>
                  <p>Gửi thành công chỉ cho biết máy chủ đã nhận thông báo. Hãy kiểm tra số tiền và trạng thái đơn trong Ecom Store.</p>
                  <a href="https://help.ladipage.vn/ecom/tu-dong-xac-nhan-thanh-toan-qua-webhook" target="_blank" rel="noopener noreferrer">Mục 1: Hệ thống tự triển khai ↗</a>
                </>}
                {!editing && <p><strong>Kết nối mới mặc định tắt.</strong> Kiểm tra đúng tài khoản trước khi bật ở danh sách nơi nhận.</p>}
              </div>
            )}
            {payloadFormat !== 'ladipage' && <label className="field">
              <span className="field-label">{direct ? 'URL Webhook bí mật (HTTPS)' : 'Đường dẫn nhận báo đơn (bắt đầu bằng https://)'}</span>
              <input
                type={direct ? 'password' : 'url'}
                autoComplete="off"
                className="input mono"
                placeholder={direct ? editing ? 'Để trống để giữ URL đã lưu' : 'Dán URL do dịch vụ cung cấp' : 'https://myshop.vn/wp-json/sepay/v1/webhook'}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required={!direct || !editing}
              />
            </label>}
            {payloadFormat === 'lark' && <>
              <label><input type="checkbox" checked={showBalance} onChange={e => setShowBalance(e.target.checked)} /> Chia sẻ cả số dư sau giao dịch nếu có</label>
              <label><input type="checkbox" checked={authType === 'hmac'} onChange={e => setAuthType(e.target.checked ? 'hmac' : 'none')} /> Xác minh chữ ký Lark (HMAC-SHA256)</label>
              {authType === 'hmac' && <label className="field">
                <span className="field-label">Khóa xác minh của bot</span>
                <input className="input mono" type="password" autoComplete="new-password" value={secretKey}
                  placeholder={editing?.secret_key && !url ? 'Để trống để giữ khóa cũ' : 'Dán khóa từ Lark'}
                  required={!editing?.secret_key || Boolean(url)} onChange={e => setSecretKey(e.target.value)} />
              </label>}
            </>}
            {!direct && <>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">Kiểu tin nhắn gửi đi</span>
                <select
                  className="select"
                  value={payloadFormat}
                  onChange={(e) => setPayloadFormat(e.target.value as 'sepay' | 'standard' | 'custom')}
                >
                  <option value="sepay">Website bán hàng WordPress / SePay</option>
                  <option value="standard">Dữ liệu gọn cho hệ thống tự động</option>
                  <option value="custom">Mẫu tin nhắn tự viết (Discord / Slack)</option>
                </select>
              </label>

              <label className="field">
                <span className="field-label">Khoá bảo mật đính kèm</span>
                <select
                  className="select"
                  value={authType}
                  onChange={(e) => setAuthType(e.target.value as 'hmac' | 'api_key' | 'bearer' | 'none')}
                >
                  <option value="api_key">Mã khoá API (khuyên dùng cho SePay / WordPress)</option>
                  <option value="hmac">Chữ ký bảo mật (tự kiểm tra toàn vẹn)</option>
                  <option value="bearer">Mã khóa truy cập (Bearer)</option>
                  <option value="none">Không cần khoá (kênh chat Discord / Slack)</option>
                </select>
              </label>
            </div>

            {authType === 'hmac' && (
              <div className="field" style={{ gap: 8 }}>
                <span className="field-label">Mã chữ ký bảo mật (dán cùng mã này vào website nhận của bạn)</span>
                <div className="copy-row">
                  <input
                    className="input mono"
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                  />
                  <button type="button" className="btn" onClick={() => setSecretKey(randomHex(16))}>
                    Đổi mã
                  </button>
                  <CopyButton value={secretKey} label="mã bảo mật" text="Chép" />
                </div>
                <details className="raw-details">
                  <summary>
                    <span>Cách kiểm tra chữ ký HMAC-SHA256 (dành cho lập trình viên)</span>
                  </summary>
                  <div className="raw-details-body">
                    <p>Trước khi đọc JSON, kiểm tra <code>X-SePay-Timestamp</code> (giây Unix, ví dụ chỉ chấp nhận sai lệch tối đa 5 phút).
                      Tính HMAC-SHA256 bằng khóa riêng trên chuỗi thời gian, dấu chấm và đúng các byte gốc của yêu cầu.</p>
                    <pre className="code-block">{`X-SePay-Signature: sha256=<hex HMAC(timestamp + "." + rawBody)>`}</pre>
                    <p>So sánh chữ ký theo thời gian hằng. Từ chối nếu sai, không chuyển sang chữ ký cũ.
                      <code> X-Signature</code> là biến thể tương thích riêng chỉ ký phần thân gốc, không chứa thời gian.</p>
                  </div>
                </details>
              </div>
            )}

            {(authType === 'api_key' || authType === 'bearer') && (
              <div className="field">
                <span className="field-label">Mã kết nối (dán cùng mã này vào plugin SePay hoặc website nhận)</span>
                <div className="copy-row">
                  <input
                    className="input mono"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                  <CopyButton value={apiKey} label="mã kết nối" text="Chép" />
                </div>
              </div>
            )}

            {payloadFormat === 'custom' && (
              <div className="field" style={{ gap: 8 }}>
                <span className="field-label">Mẫu tin nhắn gửi đi</span>
                <textarea
                  className="textarea mono"
                  rows={4}
                  value={customTemplate}
                  onChange={(e) => setCustomTemplate(e.target.value)}
                />
                <details className="raw-details">
                  <summary>
                    <span>Biến tự thay thế &amp; mẫu JSON Discord / Larksuite</span>
                  </summary>
                  <div className="raw-details-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span className="field-hint">
                      Các biến tự thay thế:{' '}
                      <code className="mono">
                        {'{{order_id}} {{amount}} {{transfer_type}} {{bank_name}} {{account_number}} {{description}}'}
                      </code>
                    </span>
                    <pre className="code-block">{DISCORD_TEMPLATE}</pre>
                  </div>
                </details>
              </div>
            )}

            </>}
            {/* Progressive Disclosure: Optional Filters */}
            {!direct && <div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-expanded={showAdvancedRule}
                onClick={() => setShowAdvancedRule((v) => !v)}
              >
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  style={{
                    transform: showAdvancedRule ? 'rotate(180deg)' : 'none',
                    transition: 'transform 140ms ease',
                  }}
                />
                <span>Tuỳ chọn lọc nâng cao (theo ngân hàng, số tài khoản, mã đơn...)</span>
              </button>
            </div>}

            {(direct || showAdvancedRule) && (
              <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="webhook-prefixes-input" className="field-label">
                      Chỉ nhận mã đơn bắt đầu bằng
                    </label>
                    <input
                      id="webhook-prefixes-input"
                      className="input mono"
                      placeholder={payloadFormat === 'ladipage' ? 'Một tiền tố, VD: LDP' : 'Trống = mọi GD (VD: DH, ORD)'}
                      required={payloadFormat === 'ladipage'}
                      value={prefixesInput}
                      onChange={(e) => setPrefixesInput(e.target.value)}
                    />
                    {parsedPrefixesPreview.length > 0 && (
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 3 }}>
                        {parsedPrefixesPreview.map((p) => (
                          <span key={p} className="badge badge-brand mono">
                            {p}*
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <label className="field">
                    <span className="field-label">Chỉ nhận từ Số tài khoản này</span>
                    <input
                      className="input mono"
                      placeholder={direct ? 'Đủ 6–19 chữ số, giữ số 0 đầu' : 'Trống = mọi số tài khoản'}
                      required={direct}
                      pattern={direct ? '[0-9]{6,19}' : undefined}
                      value={filterAccount}
                      onChange={(e) => setFilterAccount(e.target.value)}
                    />
                  </label>
                </div>

                <label className="field">
                  <span className="field-label">Số tiền tối thiểu mới bắn (VND)</span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    className="input mono"
                    value={minAmount}
                    onChange={(e) => setMinAmount(Number(e.target.value))}
                  />
                </label>

                {direct ? <label className="field">
                  <span className="field-label">Ngân hàng của tài khoản trên (khớp chính xác)</span>
                  <select className="select" required value={filterBanksInput.length === 1 ? filterBanksInput[0] : ''}
                    onChange={e => setFilterBanksInput([e.target.value])}>
                    <option value="">Chọn ngân hàng</option>
                    {VIETQR_BANKS.map(bank => <option key={bank.code} value={bank.code}>{bank.shortName}</option>)}
                  </select>
                </label> : <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="field-label">
                      Giới hạn ngân hàng ({filterBanksInput.length > 0 ? `Đã chọn ${filterBanksInput.length}` : 'Tất cả ngân hàng'})
                    </span>
                    {filterBanksInput.length > 0 && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => setFilterBanksInput([])}
                      >
                        Bỏ chọn hết
                      </button>
                    )}
                  </div>
                  <div className="bank-chip-selector" role="group" aria-label="Chọn ngân hàng áp dụng">
                    {VIETQR_BANKS.slice(0, 16).map((b) => {
                      const selected = filterBanksInput.includes(b.code);
                      return (
                        <button
                          key={b.code}
                          type="button"
                          className={`selectable-chip${selected ? ' is-selected' : ''}`}
                          aria-pressed={selected}
                          onClick={() => toggleBankSelection(b.code)}
                        >
                          {selected && <Check size={12} aria-hidden="true" />}
                          <span>{b.shortName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>}

                <label className="switch-row" style={{ cursor: 'pointer', background: 'var(--bg-surface)' }}>
                  <div className="switch-copy">
                    <strong>Bỏ qua các khoản chuyển tiền không ghi mã đơn hàng</strong>
                    <span>Chỉ bắn sang Web khi trong nội dung chuyển khoản tìm thấy mã đơn hợp lệ.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={onlyWithCode}
                    disabled={payloadFormat === 'ladipage'}
                    onChange={(e) => setOnlyWithCode(e.target.checked)}
                  />
                </label>

                {payloadFormat === 'sepay' && (
                  <label className="switch-row" style={{ cursor: 'pointer', background: 'var(--bg-surface)' }}>
                    <div className="switch-copy">
                      <strong>
                        Bắt buộc máy chủ đích trả về <code className="mono">{'{"success": true}'}</code>
                      </strong>
                      <span>Nếu web nhận không trả đúng chuỗi này, hệ thống sẽ lên lịch gửi lại.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={requireSepayAck}
                      onChange={(e) => setRequireSepayAck(e.target.checked)}
                    />
                  </label>
                )}

                {!direct && <label className="field">
                  <span className="field-label">Thông tin gửi kèm nâng cao (tuỳ chọn)</span>
                  <input
                    className="input mono"
                    placeholder='{"X-Shop-Id": "cua-hang-1"}'
                    value={extraHeaders}
                    onChange={(e) => setExtraHeaders(e.target.value)}
                  />
                </label>}
              </div>
            )}
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formDialogRef.current?.close()}>
              Huỷ
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : direct ? 'Lưu ở trạng thái tắt' : 'Tạo kết nối'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Live Test Inspector Modal */}
      <dialog
        ref={testDialogRef}
        className="modal-box"
        aria-label={testingRule ? `Gửi thử tới ${testingRule.name}` : 'Gửi thử báo đơn'}
        onClick={(e) => {
          if (e.target === testDialogRef.current) testDialogRef.current.close();
        }}
      >
        <div className="dialog-inner">
          <div className="dialog-head">
            <div>
              <h3>Gửi thử gói tin tới: {testingRule?.name}</h3>
              {testingRule && (
                <div className="mono" style={{ fontSize: '12px', color: 'var(--ink-muted)', marginTop: 2 }}>
                  {testingRule.url}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => testDialogRef.current?.close()}
              aria-label="Đóng cửa sổ gửi thử"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="form-grid-3">
              <label className="field">
                <span className="field-label">Loại giao dịch</span>
                <select
                  className="select"
                  value={testDirection}
                  onChange={(e) => setTestDirection(e.target.value as 'credit' | 'debit')}
                >
                  <option value="credit">Tiền vào (+)</option>
                  <option value="debit">Tiền ra (-)</option>
                </select>
              </label>

              <label className="field">
                <span className="field-label">Số tiền thử (VND)</span>
                <input
                  type="number"
                  className="input mono"
                  value={testAmount}
                  onChange={(e) => setTestAmount(Number(e.target.value))}
                />
              </label>

              {testingRule?.payload_format !== 'lark' && <label className="field">
                <span className="field-label">Mã đơn thử</span>
                <input
                  className="input mono"
                  value={testOrder}
                  onChange={(e) => setTestOrder(e.target.value)}
                />
              </label>}
            </div>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void runLiveTest()}
              disabled={testRunning}
            >
              <Zap size={14} aria-hidden="true" />
              <span>{testRunning ? 'Đang gửi thử...' : 'Bắn gói tin thử ngay'}</span>
            </button>

            {testResult && (
              <div className="parser-result-box">
                <div className="parser-result-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className={testResult.ok ? 'badge badge-success' : 'badge badge-danger'}>
                      {testResult.ok ? 'Kết nối thành công' : 'Báo lỗi'}
                    </span>
                    <span className={`http-pill ${testResult.ok ? 'is-2xx' : 'is-err'}`}>
                      {testResult.status !== null ? `Mã ${testResult.status}` : 'Lỗi mạng'}
                    </span>
                    <span className="http-pill">{testResult.response_time_ms} ms</span>
                  </div>

                  <div className="segmented" role="tablist" aria-label="Chi tiết kết quả">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inspectorTab === 'response'}
                      className={inspectorTab === 'response' ? 'is-active' : ''}
                      onClick={() => setInspectorTab('response')}
                    >
                      Phản hồi từ đích
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inspectorTab === 'payload'}
                      className={inspectorTab === 'payload' ? 'is-active' : ''}
                      onClick={() => setInspectorTab('payload')}
                    >
                      Dữ liệu gửi đi
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inspectorTab === 'headers'}
                      className={inspectorTab === 'headers' ? 'is-active' : ''}
                      onClick={() => setInspectorTab('headers')}
                    >
                      Thông tin kèm theo
                    </button>
                  </div>
                </div>

                <div style={{ padding: 12 }}>
                  {inspectorTab === 'response' && (
                    <pre className="code-block" style={{ maxHeight: 240 }}>
                      {testResult.error ? `[LỖI] ${testResult.error}\n` : ''}
                      {testResult.response_body || '(Máy chủ đích phản hồi trống)'}
                    </pre>
                  )}
                  {inspectorTab === 'payload' && (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
                        <CopyButton
                          value={JSON.stringify(testResult.payload, null, 2)}
                          label="dữ liệu gửi thử"
                          text="Chép dữ liệu"
                          size="sm"
                        />
                      </div>
                      <pre className="code-block" style={{ maxHeight: 240 }}>
                        {JSON.stringify(testResult.payload, null, 2)}
                      </pre>
                    </div>
                  )}
                  {inspectorTab === 'headers' && (
                    <pre className="code-block" style={{ maxHeight: 240 }}>
                      {JSON.stringify(testResult.request_headers, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </dialog>
    </div>
  );
}
