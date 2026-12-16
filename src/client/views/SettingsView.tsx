import InternalTransfers from '../components/InternalTransfers';
import { resolveAiTuning } from '../../shared/ai-config';
import { NamedStaffPanel } from '../components/NamedStaffPanel';
import { PreferencesContext, PreferencesPanel } from '../components/PreferencesPanel';
import { enabled, pageIds } from '../../shared/preferences';
import { DataPanel, DomainPanel } from '../components/DataPanel';
import { DEFAULT_AI_MODEL } from '../../shared/ai-model';
import { ReportRules } from '../components/ReportRules';
import { PasskeySettings } from '../components/PasskeySettings';
import type { ReportExcludeRule } from '../../shared/types';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  Image as ImageIcon,
  KeyRound,
  Landmark,
  Laptop,
  Lock,
  LogOut,
  Palette,
  Play,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Send,
  Shield,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  Trash2,
  Upload,
  Users,
  Volume2,
  Camera,
  X,
} from 'lucide-react';
import type {
  AiProviderMode,
  BankAccountRecord,
  BillSeqMode,
  CatalogFieldMapping,
  CatalogItem,
  CatalogMappingPreset,
  EdgeCapabilities,
  ParsedTransactionResult,
  ReceiptDividerStyle,
  ReceiptFontStyle,
  ReceiptLogoShape,
  ReceiptStyleConfig,
} from '../../shared/types';
import { DEFAULT_AUTHORIZED_EMAIL_SENDERS, VIETQR_BANKS } from '../../shared/banks';
import { normalizeAccountNumber } from '../../shared/vietqr';
import {
  buildCatalogAiPrompts,
  CATALOG_MAPPING_PRESETS,
  DEFAULT_CATALOG_MAPPING,
  DEFAULT_RECEIPT_STYLE,
  formatBillCode,
  parseQuickMenuLines,
  sanitizeBillPrefix,
  sanitizeCatalogMapping,
} from '../../shared/catalog';
import {
  downscaleImageToLogoDataUrl,
  generatePresetLogoPngDataUrl,
  getReceiptTemplateMeta,
  PRESET_LOGO_EMBLEMS,
  RECEIPT_ACCENT_SWATCHES,
  RECEIPT_TEMPLATES,
  resolveEffectiveStyle,
  type ReceiptTemplateMeta,
} from '../receipt-templates';
import { formatVND } from '../../shared/vietqr';
import { amountToVietnameseWords, buildTransactionTtsPrompt } from '../../shared/vn-speech';
import {
  api,
  type AdminAuthMethod,
  type AdminPasswordSource,
  type AdminSessionRecord,
  type AppSettingsWithOtter,
} from '../api';
import {
  getVietnameseVoices,
  playTingTingSound,
  speakVietnamese,
  subscribeVietnameseVoices,
  unlockAudioEngine,
  type NativeVoiceOption,
} from '../audio';
import { CopyButton, useToast } from '../components/Toast';
import { fileToBoundedDataUrl } from '../push';
import {
  VOICE_PREFS_EVENT,
  loadVoicePrefs,
  saveVoicePrefs,
  type SpeechEngineMode,
  type VoicePrefs,
} from '../realtime';

export type SettingsSection = 'accounts' | 'receipt' | 'alerts' | 'parser' | 'security' | 'data' | 'personalize' | 'shortcuts' | 'advanced';

const AI_MODEL_OPTIONS = [
  { value: DEFAULT_AI_MODEL, label: 'Mặc định' },
  { value: '@cf/google/gemma-3-12b-it', label: 'Hiểu tiếng Việt chi tiết' },
  { value: '@cf/qwen/qwen3.8-27b', label: 'Qwen 3.8 27B' },
  { value: '@cf/google/gemma-4-26b-a4b-it', label: 'Gemma 4 26B' },
] as const;

interface OpenAiProviderPreset {
  id: 'gemini' | 'openai' | 'openrouter' | 'groq' | 'deepseek' | 'custom';
  label: string;
  badge?: string;
  baseUrl: string;
  textModel: string;
  visionModel: string;
  models: string[];
  keyHint: string;
}

const OPENAI_PROVIDER_PRESETS: readonly OpenAiProviderPreset[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    badge: 'Có Free',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    textModel: 'gemini-2.5-flash',
    visionModel: '',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
    keyHint: 'Dùng API Key từ Google AI Studio (aistudio.google.com) — đọc tiếng Việt và soi ảnh bill rất chuẩn.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    textModel: 'gpt-4o-mini',
    visionModel: '',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o'],
    keyHint: 'Dùng API Key dạng sk-proj-... từ platform.openai.com (gpt-4o-mini đọc được cả chữ lẫn ảnh bill).',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    textModel: 'google/gemini-2.5-flash',
    visionModel: '',
    models: ['google/gemini-2.5-flash', 'openai/gpt-4o-mini', 'meta-llama/llama-3.3-70b-instruct:free'],
    keyHint: 'Dùng API Key dạng sk-or-v1-... từ openrouter.ai để gọi nhiều hãng AI qua 1 khoá.',
  },
  {
    id: 'groq',
    label: 'Groq',
    badge: 'Siêu nhanh',
    baseUrl: 'https://api.groq.com/openai/v1',
    textModel: 'llama-3.3-70b-versatile',
    visionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
    models: ['llama-3.3-70b-versatile', 'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.1-8b-instant'],
    keyHint: 'Dùng API Key dạng gsk_... từ console.groq.com (tốc độ phản hồi cực nhanh).',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    textModel: 'deepseek-chat',
    visionModel: '',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyHint: 'Chuyên phân tích văn bản chi phí thấp (ảnh bill tự chuyển qua Workers AI nếu bật dự phòng).',
  },
  {
    id: 'custom',
    label: 'Proxy riêng / Tự nhập',
    baseUrl: '',
    textModel: '',
    visionModel: '',
    models: [],
    keyHint: 'Hỗ trợ CLIProxyAPI, NewAPI/OneAPI, LiteLLM, Cloudflare AI Gateway, vLLM... chuẩn /v1/chat/completions.',
  },
];

const AI_SAMPLE_MESSAGES = [
  {
    label: 'Quảng cáo TPBank',
    sender: 'TPBank',
    text: 'HOÀN 10% siêu thị, ẩm thực Xài thẻ TPBank Visa Debit mỗi ngày để được hoàn 10% - TỐI ĐA 130.000đ/ tháng! Khám phá ngay!',
  },
  {
    label: 'Nhắc hoá đơn điện',
    sender: 'MoMo',
    text: 'Hóa đơn đã đến kỳ thanh toán Hóa đơn CTĐL Lâm Đồng (PC13EE0307424) tháng này của bạn là 284.416đ. Nếu chưa thanh toán, chạm để thanh toán ngay nhé!',
  },
  {
    label: 'Ví mới nhận tiền',
    sender: 'ShopeePay',
    text: 'Ví đối tác báo hoàn tất thu hộ 185.000đ cho đơn DH2026 vào lúc 11:30 hôm nay.',
  },
] as const;

function previewChatCompletionsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    let path = url.pathname.replace(/\/+$/, '');
    if (path.toLowerCase().endsWith('/chat/completions')) {
      path = path.slice(0, -'/chat/completions'.length);
    } else if (path.toLowerCase().endsWith('/models')) {
      path = path.slice(0, -'/models'.length);
    }
    if (!path) path = '/v1';
    return `${url.origin}${path}/chat/completions`;
  } catch {
    return null;
  }
}

function sameOriginLoose(a: string, b: string): boolean {
  try {
    return new URL(a.trim()).origin === new URL(b.trim()).origin;
  } catch {
    return false;
  }
}

function aiProviderLabel(provider?: string): string {
  if (provider === 'openai_compatible') return 'API AI riêng (OpenAI-compatible)';
  if (provider === 'workers_ai_fallback') return 'Workers AI (Dự phòng tự động)';
  if (provider === 'workers_ai') return 'Cloudflare Workers AI';
  return 'Bộ lọc tiêu chuẩn';
}

const DEFAULT_QR_TAGS = ['THANH TOAN', 'BAN 01', 'BAN 02', 'MANG VE'];

function maskSessionIp(ip: string | null | undefined): string {
  if (!ip) return '—';
  if (ip.includes(':')) return `${ip.split(':')[0] || '0'}:…`;
  return ip.replace(/\.[^.]+$/, '.•••');
}

function summarizeUserAgent(ua: string | null): string {
  if (!ua || !ua.trim()) return 'Trình duyệt không rõ';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\//i.test(ua) || /Opera/i.test(ua)
      ? 'Opera'
      : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
        ? 'Chrome'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Safari\//i.test(ua) && !/Chrome/i.test(ua)
            ? 'Safari'
            : /curl\//i.test(ua)
              ? 'cURL'
              : 'Trình duyệt khác';
  const os = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Thiết bị khác';
  return `${browser} · ${os}`;
}

function formatSessionTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function authMethodLabel(method: AdminAuthMethod | null | undefined): string {
  if (method === 'passkey') return 'Passkey';
  if (method === 'google') return 'Google';
  if (method === 'cf_access') return 'Cloudflare Access';
  return 'Mật khẩu quản trị';
}

export function SettingsView({
  refreshTrigger = 0,
  edgeCapabilities,
  accessEmail,
  authMethod = null,
  userEmail = null,
  passwordSource,
  subTab,
  setSubTab,
  onSettingsSaved,
  onNavigate,
}: {
  refreshTrigger?: number;
  edgeCapabilities?: EdgeCapabilities;
  accessEmail?: string | null;
  authMethod?: AdminAuthMethod | null;
  userEmail?: string | null;
  passwordSource?: AdminPasswordSource;
  subTab: SettingsSection;
  setSubTab: (section: SettingsSection) => void;
  onSettingsSaved?: () => void;
  onNavigate?: (tab: string) => void;
}) {
  const { prefs, labels } = React.useContext(PreferencesContext);
  const hidden = prefs.nav_menu?.hidden ?? [];
  const advanced = pageIds.filter((id) => enabled(prefs, id) && (
    hidden.includes(id) || ['inbound', 'parser', 'mailbox', 'webhooks', 'mcp'].includes(id)
  ));
  const personalizing = subTab === 'personalize' || subTab === 'shortcuts';

  // D1 Settings state
  const [loadError, setLoadError] = useState(false);
  const [settings, setSettings] = useState<AppSettingsWithOtter | null>(null);
  const [shopName, setShopName] = useState('');
  const [shopPhone, setShopPhone] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [shopEmail, setShopEmail] = useState('');
  const [shopTaxId, setShopTaxId] = useState('');
  const [shopRefundPolicy, setShopRefundPolicy] = useState('');
  const [checkoutTaxNote, setCheckoutTaxNote] = useState('');
  const [publicMaskCustomerName, setPublicMaskCustomerName] = useState(true);
  const [receiptFooter, setReceiptFooter] = useState('Cảm ơn Quý khách và hẹn gặp lại!');
  const [qrSubtitle, setQrSubtitle] = useState('Quét mã VietQR để thanh toán');
  const [reportRules, setReportRules] = useState<ReportExcludeRule[]>([]);
  const [qrPresetTags, setQrPresetTags] = useState<string[]>(DEFAULT_QR_TAGS);
  const [newQrTagInput, setNewQrTagInput] = useState('');

  // Bill Numbering & Product Catalog
  const [billPrefix, setBillPrefix] = useState('HD');
  const [billSeqMode, setBillSeqMode] = useState<BillSeqMode>('date_random');
  const [billNextSeq, setBillNextSeq] = useState(1);
  const [catalogApiUrl, setCatalogApiUrl] = useState('');
  const [catalogApiKey, setCatalogApiKey] = useState('');
  const [catalogMapping, setCatalogMapping] = useState<CatalogFieldMapping>(DEFAULT_CATALOG_MAPPING);
  const [showCatalogKey, setShowCatalogKey] = useState(false);
  const [catalogSourceMode, setCatalogSourceMode] = useState<'url' | 'paste_json'>('url');
  const [pastedAiJson, setPastedAiJson] = useState('');
  const [showMapperFields, setShowMapperFields] = useState(false);
  const [activeAiPromptTab, setActiveAiPromptTab] = useState<'api_endpoint' | 'google_sheets' | 'extract_or_mcp'>('api_endpoint');
  const [catalogPresetItems, setCatalogPresetItems] = useState<CatalogItem[]>([]);
  const [newMenuItemName, setNewMenuItemName] = useState('');
  const [newMenuItemPrice, setNewMenuItemPrice] = useState('');
  const [bulkMenuText, setBulkMenuText] = useState('');
  const [scanningMenuImage, setScanningMenuImage] = useState(false);
  const menuScanInputRef = useRef<HTMLInputElement>(null);
  const [testingCatalog, setTestingCatalog] = useState(false);
  const [catalogTestResult, setCatalogTestResult] = useState<{
    count: number;
    sample: CatalogItem[];
    allItems: CatalogItem[];
    detectedArrayPaths: string[];
    sampleKeys: string[];
    rawSample: Record<string, unknown>[];
  } | null>(null);

  const [prefixes, setPrefixes] = useState<string[]>(['DH', 'ORD', 'PAY']);
  const [newPrefixInput, setNewPrefixInput] = useState('');
  const [strictWhitelist, setStrictWhitelist] = useState(true);
  const [allowedSendersText, setAllowedSendersText] = useState('');
  const [teleEnabled, setTeleEnabled] = useState(false);
  const [teleToken, setTeleToken] = useState('');
  const [teleChatId, setTeleChatId] = useState('');
  const [aiFallbackEnabled, setAiFallbackEnabled] = useState(true);
  const [aiModel, setAiModel] = useState<string>(DEFAULT_AI_MODEL);
  const [aiTuning, setAiTuning] = useState(() => resolveAiTuning());
  const [aiProvider, setAiProvider] = useState<AiProviderMode>('workers_ai');
  const [aiCustomBaseUrl, setAiCustomBaseUrl] = useState('');
  const [aiCustomApiKey, setAiCustomApiKey] = useState('');
  const [aiCustomTextModel, setAiCustomTextModel] = useState('');
  const [aiCustomVisionModel, setAiCustomVisionModel] = useState('');
  const [aiFallbackTelegramNotify, setAiFallbackTelegramNotify] = useState(false);
  const [aiWorkersFallback, setAiWorkersFallback] = useState(true);
  const [showCustomAiKey, setShowCustomAiKey] = useState(false);
  const [fetchedAiModels, setFetchedAiModels] = useState<string[]>([]);
  const [loadingAiModels, setLoadingAiModels] = useState(false);
  const [savingAiConfig, setSavingAiConfig] = useState(false);
  const [staffViewerEnabled, setStaffViewerEnabled] = useState(false);
  const [staffAllowedBanks, setStaffAllowedBanks] = useState<string[]>([]);

  // Receipt Template, Logo & Custom Style
  const [receiptStyle, setReceiptStyle] = useState<ReceiptStyleConfig>(DEFAULT_RECEIPT_STYLE);
  const [receiptLogo, setReceiptLogo] = useState('');
  const [activePresetEmblem, setActivePresetEmblem] = useState<string | null>(null);
  const [logoUrlInput, setLogoUrlInput] = useState('');
  const [fetchingLogo, setFetchingLogo] = useState(false);
  const logoFileInputRef = useRef<HTMLInputElement>(null);

  // Bank Accounts CRUD state
  const [accounts, setAccounts] = useState<BankAccountRecord[]>([]);
  const [newBankCode, setNewBankCode] = useState('VCB');
  const [newAccNum, setNewAccNum] = useState('');
  const [newHolder, setNewHolder] = useState('');
  const [newAccAliases, setNewAccAliases] = useState('');
  const [editingAliasAccId, setEditingAliasAccId] = useState<number | null>(null);
  const [editingAliasInput, setEditingAliasInput] = useState('');
  const [savingAliasId, setSavingAliasId] = useState<number | null>(null);
  const [newAccPrefix, setNewAccPrefix] = useState('DH');
  const [newMakeDefault, setNewMakeDefault] = useState(true);
  const [savingAcc, setSavingAcc] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);

  // Voice Announcer (device-local preferences synced across tabs via VOICE_PREFS_EVENT)
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>(() => loadVoicePrefs());
  const [nativeVoices, setNativeVoices] = useState<NativeVoiceOption[]>(() => getVietnameseVoices());
  const [testingVoice, setTestingVoice] = useState(false);

  // Workers AI / Custom OpenAI Test state
  const [aiTestSender, setAiTestSender] = useState('');
  const [aiTestText, setAiTestText] = useState('');
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{
    ok: boolean;
    ai_bound: boolean;
    provider?: 'openai_compatible' | 'workers_ai' | 'workers_ai_fallback' | 'none';
    model: string;
    used_ai: boolean;
    ai_reason?: string;
    ai_error?: string;
    latency_ms?: number;
    endpoint_used?: string;
    parsed: ParsedTransactionResult;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [testingTele, setTestingTele] = useState(false);

  const [showApiKey, setShowApiKey] = useState(false);
  const [showHmac, setShowHmac] = useState(false);
  const [showTeleToken, setShowTeleToken] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState<'api_key' | 'hmac' | 'staff_token' | null>(null);
  const [rotating, setRotating] = useState(false);

  // Admin auth, Google Sign-In & Active Sessions state
  const [googleAuthEnabled, setGoogleAuthEnabled] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [adminAllowedEmailsText, setAdminAllowedEmailsText] = useState('');
  const [currentPasswordInput, setCurrentPasswordInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showAdminPwFields, setShowAdminPwFields] = useState(false);
  const [showForgotCurrentPwHelp, setShowForgotCurrentPwHelp] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [adminSessions, setAdminSessions] = useState<AdminSessionRecord[]>([]);
  const [loadingAdminSessions, setLoadingAdminSessions] = useState(false);
  const [revokingAdminSessionId, setRevokingAdminSessionId] = useState<number | null>(null);
  const [revokingOtherSessions, setRevokingOtherSessions] = useState(false);

  const { notify } = useToast();

  const applyLoaded = (s: AppSettingsWithOtter) => {
    setSettings(s);
    setShopName(s.shop_name || '');
    setShopPhone(s.shop_phone || '');
    setShopAddress(s.shop_address || '');
    setShopEmail(s.shop_email || '');
    setShopTaxId(s.shop_tax_id || '');
    setShopRefundPolicy(s.shop_refund_policy || '');
    setCheckoutTaxNote(s.checkout_tax_note || '');
    setPublicMaskCustomerName(s.public_mask_customer_name !== false);
    setReceiptFooter(s.receipt_footer || 'Cảm ơn Quý khách và hẹn gặp lại!');
    setQrSubtitle(s.qr_subtitle || 'Quét mã VietQR để thanh toán');
    setReportRules(s.report_exclude_rules || []);
    setQrPresetTags(s.qr_preset_tags?.length ? s.qr_preset_tags : DEFAULT_QR_TAGS);
    setBillPrefix(s.bill_prefix || 'HD');
    setBillSeqMode(s.bill_seq_mode || 'date_random');
    setBillNextSeq(s.bill_next_seq || 1);
    setCatalogApiUrl(s.catalog_api_url || '');
    setCatalogApiKey(s.catalog_api_key || '');
    const loadedMap = s.catalog_mapping ? sanitizeCatalogMapping(s.catalog_mapping) : DEFAULT_CATALOG_MAPPING;
    setCatalogMapping(loadedMap);
    setCatalogPresetItems(Array.isArray(s.catalog_preset_items) ? s.catalog_preset_items : []);
    setPrefixes(s.order_prefixes);
    setStrictWhitelist(s.strict_email_whitelist);
    setAllowedSendersText(s.allowed_email_senders.join('\n'));
    setTeleEnabled(s.telegram_enabled);
    setTeleToken(s.telegram_bot_token);
    setTeleChatId(s.telegram_chat_id);
    setAiFallbackEnabled(s.ai_fallback_enabled);
    setAiModel(s.ai_model || DEFAULT_AI_MODEL);
    setAiTuning(resolveAiTuning(s));
    setAiProvider(s.ai_provider === 'openai_compatible' ? 'openai_compatible' : 'workers_ai');
    setAiCustomBaseUrl(s.ai_custom_base_url || '');
    setAiCustomApiKey(s.ai_custom_api_key || '');
    setAiCustomTextModel(s.ai_custom_text_model || '');
    setAiCustomVisionModel(s.ai_custom_vision_model || '');
    setAiFallbackTelegramNotify(Boolean(s.ai_fallback_telegram_notify));
    setAiWorkersFallback(s.ai_workers_fallback !== false);
    setShowCustomAiKey(false);
    setStaffViewerEnabled(s.staff_viewer_enabled);
    setStaffAllowedBanks(s.staff_allowed_banks || []);
    setReceiptStyle(s.receipt_style || DEFAULT_RECEIPT_STYLE);
    setReceiptLogo(s.receipt_logo || '');
    setActivePresetEmblem(null);
    setGoogleAuthEnabled(Boolean(s.google_auth_enabled));
    setGoogleClientId(s.google_client_id || '');
    setAdminAllowedEmailsText(Array.isArray(s.admin_allowed_emails) ? s.admin_allowed_emails.join('\n') : '');
  };

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const [settingsRes, accountsRes] = await Promise.all([
        api.getSettings(),
        api.listBankAccounts(),
      ]);
      applyLoaded(settingsRes.data);
      setAccounts(accountsRes.data);
      if (accountsRes.data.length > 0) {
        setNewMakeDefault(false);
      }
    } catch (err) {
      setLoadError(true);
      notify(err instanceof Error ? err.message : 'Không thể tải trang cài đặt', 'error');
    }
  }, [notify]);

  const loadAdminSessions = useCallback(async () => {
    setLoadingAdminSessions(true);
    try {
      const res = await api.listAdminSessions();
      setAdminSessions(Array.isArray(res.data) ? res.data : []);
    } catch {
      setAdminSessions([]);
    } finally {
      setLoadingAdminSessions(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshTrigger]);

  useEffect(() => {
    if (subTab === 'security') {
      void loadAdminSessions();
    }
  }, [subTab, loadAdminSessions, refreshTrigger]);

  useEffect(() => {
    const syncVoice = (e: Event) => {
      const custom = e as CustomEvent<VoicePrefs>;
      setVoicePrefs(custom.detail ?? loadVoicePrefs());
    };
    window.addEventListener(VOICE_PREFS_EVENT, syncVoice);
    const unsubVoices = subscribeVietnameseVoices(setNativeVoices);
    return () => {
      window.removeEventListener(VOICE_PREFS_EVENT, syncVoice);
      unsubVoices();
    };
  }, []);

  const updateVoicePrefs = (patch: Partial<VoicePrefs>) => {
    setVoicePrefs((prev) => {
      const next = { ...prev, ...patch };
      saveVoicePrefs(next);
      return next;
    });
  };

  const parsedSenders = useMemo(
    () =>
      allowedSendersText
        .split(/\r?\n|,/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    [allowedSendersText],
  );

  const parsedAdminAllowedEmails = useMemo(
    () =>
      adminAllowedEmailsText
        .split(/\r?\n|,/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    [adminAllowedEmailsText],
  );

  const isDirty = useMemo(() => {
    if (!settings) return false;
    return (
      shopName.trim() !== (settings.shop_name || '') ||
      shopPhone.trim() !== (settings.shop_phone || '') ||
      shopAddress.trim() !== (settings.shop_address || '') ||
      shopEmail.trim() !== (settings.shop_email || '') ||
      shopTaxId.trim() !== (settings.shop_tax_id || '') ||
      shopRefundPolicy.trim() !== (settings.shop_refund_policy || '') ||
      checkoutTaxNote.trim() !== (settings.checkout_tax_note || '') ||
      publicMaskCustomerName !== (settings.public_mask_customer_name !== false) ||
      receiptFooter.trim() !== (settings.receipt_footer || '') ||
      qrSubtitle.trim() !== (settings.qr_subtitle || '') ||
      JSON.stringify(reportRules) !== JSON.stringify(settings.report_exclude_rules || []) ||
      qrPresetTags.join(',') !== (settings.qr_preset_tags || []).join(',') ||
      sanitizeBillPrefix(billPrefix, 'HD') !== (settings.bill_prefix || 'HD') ||
      billSeqMode !== (settings.bill_seq_mode || 'date_random') ||
      billNextSeq !== (settings.bill_next_seq || 1) ||
      catalogApiUrl.trim() !== (settings.catalog_api_url || '') ||
      catalogApiKey.trim() !== (settings.catalog_api_key || '') ||
      JSON.stringify(sanitizeCatalogMapping(catalogMapping)) !==
        JSON.stringify(sanitizeCatalogMapping(settings.catalog_mapping || DEFAULT_CATALOG_MAPPING)) ||
      JSON.stringify(catalogPresetItems) !== JSON.stringify(settings.catalog_preset_items || []) ||
      prefixes.join(',') !== settings.order_prefixes.join(',') ||
      strictWhitelist !== settings.strict_email_whitelist ||
      parsedSenders.join('\n') !== settings.allowed_email_senders.join('\n') ||
      teleEnabled !== settings.telegram_enabled ||
      teleToken.trim() !== settings.telegram_bot_token ||
      teleChatId.trim() !== settings.telegram_chat_id ||
      aiFallbackEnabled !== settings.ai_fallback_enabled ||
      aiModel.trim() !== settings.ai_model ||
      JSON.stringify(aiTuning) !== JSON.stringify(resolveAiTuning(settings)) ||
      aiProvider !== (settings.ai_provider || 'workers_ai') ||
      aiCustomBaseUrl.trim() !== (settings.ai_custom_base_url || '') ||
      aiCustomApiKey.trim() !== (settings.ai_custom_api_key || '') ||
      aiCustomTextModel.trim() !== (settings.ai_custom_text_model || '') ||
      aiCustomVisionModel.trim() !== (settings.ai_custom_vision_model || '') ||
      aiFallbackTelegramNotify !== Boolean(settings.ai_fallback_telegram_notify) ||
      aiWorkersFallback !== (settings.ai_workers_fallback !== false) ||
      staffViewerEnabled !== settings.staff_viewer_enabled ||
      staffAllowedBanks.join(',') !== (settings.staff_allowed_banks || []).join(',') ||
      receiptLogo !== (settings.receipt_logo || '') ||
      JSON.stringify(receiptStyle) !== JSON.stringify(settings.receipt_style || DEFAULT_RECEIPT_STYLE) ||
      googleAuthEnabled !== Boolean(settings.google_auth_enabled) ||
      googleClientId.trim() !== (settings.google_client_id || '') ||
      parsedAdminAllowedEmails.join('\n') !== (settings.admin_allowed_emails || []).join('\n')
    );
  }, [
    settings,
    shopName,
    shopPhone,
    shopAddress,
    receiptFooter,
    qrSubtitle,
    reportRules,
    qrPresetTags,
    billPrefix,
    billSeqMode,
    billNextSeq,
    catalogApiUrl,
    catalogApiKey,
    catalogMapping,
    catalogPresetItems,
    prefixes,
    strictWhitelist,
    parsedSenders,
    teleEnabled,
    teleToken,
    teleChatId,
    aiFallbackEnabled,
    aiModel,
    aiProvider,
    aiCustomBaseUrl,
    aiCustomApiKey,
    aiCustomTextModel,
    aiCustomVisionModel,
    aiWorkersFallback,
    aiFallbackTelegramNotify,
    staffViewerEnabled,
    staffAllowedBanks,
    receiptLogo,
    receiptStyle,
    googleAuthEnabled,
    googleClientId,
    parsedAdminAllowedEmails,
  ]);

  const addQrTag = () => {
    const cleaned = newQrTagInput.trim().toUpperCase().slice(0, 32);
    if (!cleaned) return;
    if (!qrPresetTags.includes(cleaned)) {
      setQrPresetTags((prev) => [...prev, cleaned].slice(0, 20));
    }
    setNewQrTagInput('');
  };

  const addPrefixTag = () => {
    const cleaned = newPrefixInput.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase().trim();
    if (!cleaned) return;
    if (!prefixes.includes(cleaned)) {
      setPrefixes((prev) => [...prev, cleaned]);
    }
    setNewPrefixInput('');
  };

  const removePrefixTag = (target: string) => {
    setPrefixes((prev) => prev.filter((p) => p !== target));
  };

  const addMenuItem = () => {
    const cleanName = newMenuItemName.trim().slice(0, 120);
    if (!cleanName) return;
    const price = Math.max(0, Math.round(Number(newMenuItemPrice.replace(/\D/g, '')) || 0));
    setCatalogPresetItems((prev) => [
      ...prev.filter((it) => !(it.name.toLowerCase() === cleanName.toLowerCase() && it.price === price)),
      { id: `preset-${Date.now()}`, name: cleanName, price },
    ].slice(0, 300));
    setNewMenuItemName('');
    setNewMenuItemPrice('');
  };

  const importBulkMenu = () => {
    const parsed = parseQuickMenuLines(bulkMenuText);
    if (parsed.length === 0) {
      notify('Chưa nhận diện được dòng món nào (VD: Cà phê sữa - 29k)', 'error');
      return;
    }
    setCatalogPresetItems((prev) => {
      const merged = [...prev];
      const seen = new Set(prev.map((it) => `${it.name.toLowerCase()}::${it.price}`));
      for (const item of parsed) {
        const key = `${item.name.toLowerCase()}::${item.price}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
      return merged.slice(0, 300);
    });
    setBulkMenuText('');
    notify(`Đã thêm ${parsed.length} món / dịch vụ vào danh sách`);
  };

  const handleScanMenuImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setScanningMenuImage(true);
    try {
      const dataUrl = await fileToBoundedDataUrl(file);
      const res = await api.scanMenuImage(dataUrl);
      if (!res.data.lines_text) {
        notify(res.data.warnings[0] || 'Không đọc được món nào từ ảnh menu', 'error');
        return;
      }
      setBulkMenuText((prev) => (prev.trim() ? `${prev.trim()}\n${res.data.lines_text}` : res.data.lines_text));
      notify(`Đã quét ${res.data.items.length} món từ ảnh — kiểm tra lại rồi bấm Nạp danh sách`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể quét ảnh menu bằng Workers AI', 'error');
    } finally {
      setScanningMenuImage(false);
    }
  };

  const selectCatalogPreset = (preset: CatalogMappingPreset) => {
    if (preset === 'custom') {
      setCatalogMapping((prev) => ({ ...prev, preset: 'custom' }));
      setShowMapperFields(true);
      return;
    }
    setCatalogMapping({ ...CATALOG_MAPPING_PRESETS[preset] });
    setShowMapperFields(preset !== 'auto');
  };

  const updateMappingField = <K extends keyof CatalogFieldMapping>(key: K, value: CatalogFieldMapping[K]) => {
    setCatalogMapping((prev) => ({
      ...prev,
      preset: prev.preset === 'auto' ? 'custom' : prev.preset,
      [key]: value,
    }));
  };

  const handleTestCatalogApi = async () => {
    const isPasteMode = catalogSourceMode === 'paste_json';
    if (isPasteMode) {
      if (!pastedAiJson.trim()) {
        notify('Hãy dán đoạn dữ liệu JSON do AI xuất vào ô bên trên trước', 'error');
        return;
      }
    } else if (!catalogApiUrl.trim()) {
      notify('Hãy nhập đường dẫn lấy danh sách sản phẩm trước khi kiểm tra', 'error');
      return;
    }
    setTestingCatalog(true);
    setCatalogTestResult(null);
    try {
      const res = await api.testCatalogApi(
        isPasteMode
          ? { raw_json: pastedAiJson.trim(), mapping: catalogMapping }
          : {
              url: catalogApiUrl.trim(),
              api_key: catalogApiKey.trim() || undefined,
              mapping: catalogMapping,
            },
      );
      const data = res.data;
      setCatalogTestResult({
        count: data.count,
        sample: data.items.slice(0, 6),
        allItems: data.items,
        detectedArrayPaths: data.detected_array_paths,
        sampleKeys: data.sample_keys,
        rawSample: data.raw_sample,
      });
      if (data.count === 0 && (data.sample_keys.length > 0 || data.detected_array_paths.length > 0)) {
        setShowMapperFields(true);
        notify('Đã đọc được dữ liệu nhưng chưa khớp cột Tên món / Giá. Hãy chọn lại tên cột ở khung Ghép cột bên dưới!', 'info');
      } else {
        notify(`Đọc thành công: nhận diện được ${data.count} món / sản phẩm`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không kết nối được nguồn sản phẩm', 'error');
    } finally {
      setTestingCatalog(false);
    }
  };

  const importTestedItemsToPreset = () => {
    if (!catalogTestResult || catalogTestResult.allItems.length === 0) return;
    setCatalogPresetItems((prev) => {
      const merged = [...prev];
      const seen = new Set(prev.map((it) => `${it.name.toLowerCase()}::${it.price}`));
      for (const item of catalogTestResult.allItems) {
        const key = `${item.name.toLowerCase()}::${item.price}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
      return merged.slice(0, 300);
    });
    notify(`Đã nạp ${catalogTestResult.allItems.length} món vào Danh sách lưu sẵn. Nhớ bấm "Lưu toàn bộ Cài đặt" bên dưới!`);
  };

  const aiPrompts = useMemo(
    () => buildCatalogAiPrompts(typeof window !== 'undefined' ? window.location.origin : ''),
    [],
  );
  const selectedAiPrompt = useMemo(
    () => aiPrompts.find((p) => p.id === activeAiPromptTab) || aiPrompts[0],
    [aiPrompts, activeAiPromptTab],
  );

  const { meta: tplMeta, align: effectiveAlign, divider: effectiveDivider } = useMemo(
    () => resolveEffectiveStyle(receiptStyle),
    [receiptStyle],
  );

  const applyTemplatePreset = (tpl: ReceiptTemplateMeta) => {
    setReceiptStyle((prev) => ({
      ...prev,
      template: tpl.id,
      accent_color: tpl.defaultAccent,
      font_style: tpl.defaultFont,
      header_align: 'auto',
      divider_style: 'auto',
    }));
    if (activePresetEmblem) {
      setReceiptLogo(generatePresetLogoPngDataUrl(activePresetEmblem, tpl.defaultAccent, shopName.trim() || 'Pay Personal'));
    }
  };

  const updateAccentColor = (hex: string) => {
    setReceiptStyle((prev) => ({ ...prev, accent_color: hex }));
    if (activePresetEmblem) {
      setReceiptLogo(generatePresetLogoPngDataUrl(activePresetEmblem, hex, shopName.trim() || 'Pay Personal'));
    }
  };

  const handleSelectPresetEmblem = (key: string) => {
    const png = generatePresetLogoPngDataUrl(key, receiptStyle.accent_color, shopName.trim() || 'Pay Personal');
    setActivePresetEmblem(key);
    setReceiptLogo(png);
    setReceiptStyle((prev) => ({ ...prev, show_logo: true }));
  };

  const handleUploadLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compactUrl = await downscaleImageToLogoDataUrl(file);
      setActivePresetEmblem(null);
      setReceiptLogo(compactUrl);
      setReceiptStyle((prev) => ({ ...prev, show_logo: true }));
      notify('Đã nạp ảnh logo vào bản xem trước (nhớ bấm Lưu cài đặt để áp dụng)');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không xử lý được ảnh logo', 'error');
    }
  };

  const handleFetchLogoUrl = async () => {
    const cleanUrl = logoUrlInput.trim();
    if (!cleanUrl) return;
    setFetchingLogo(true);
    try {
      const res = await api.fetchLogoAsDataUrl(cleanUrl);
      const compactUrl = await downscaleImageToLogoDataUrl(res.data.data_url);
      setActivePresetEmblem(null);
      setReceiptLogo(compactUrl);
      setReceiptStyle((prev) => ({ ...prev, show_logo: true }));
      setLogoUrlInput('');
      notify('Đã tải logo từ đường dẫn (nhớ bấm Lưu cài đặt để áp dụng)');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không tải được ảnh logo từ đường dẫn', 'error');
    } finally {
      setFetchingLogo(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateSettings({
        shop_name: shopName.trim(),
        shop_phone: shopPhone.trim(),
        shop_address: shopAddress.trim(),
        shop_email: shopEmail.trim(),
        shop_tax_id: shopTaxId.trim(),
        shop_refund_policy: shopRefundPolicy.trim(),
        checkout_tax_note: checkoutTaxNote.trim(),
        public_mask_customer_name: publicMaskCustomerName,
        receipt_footer: receiptFooter.trim(),
        receipt_logo: receiptLogo,
        receipt_style: receiptStyle,
        qr_subtitle: qrSubtitle.trim(),
        report_exclude_rules: reportRules,
        qr_preset_tags: qrPresetTags,
        bill_prefix: sanitizeBillPrefix(billPrefix, 'HD'),
        bill_seq_mode: billSeqMode,
        bill_next_seq: Math.max(1, Math.floor(Number(billNextSeq) || 1)),
        catalog_api_url: catalogApiUrl.trim(),
        catalog_api_key: catalogApiKey.trim(),
        catalog_mapping: sanitizeCatalogMapping(catalogMapping),
        catalog_preset_items: catalogPresetItems,
        order_prefixes: prefixes,
        strict_email_whitelist: strictWhitelist,
        allowed_email_senders: parsedSenders,
        telegram_enabled: teleEnabled,
        telegram_bot_token: teleToken.trim(),
        telegram_chat_id: teleChatId.trim(),
        ai_fallback_enabled: aiFallbackEnabled,
        ai_model: aiModel.trim(),
        ...aiTuning,
        ai_provider: aiProvider,
        ai_custom_base_url: aiCustomBaseUrl.trim(),
        ai_custom_api_key: aiCustomApiKey.trim(),
        ai_custom_text_model: aiCustomTextModel.trim(),
        ai_custom_vision_model: aiCustomVisionModel.trim(),
        ai_workers_fallback: aiWorkersFallback,
        ai_fallback_telegram_notify: aiFallbackTelegramNotify,
        staff_viewer_enabled: staffViewerEnabled,
        staff_allowed_banks: staffAllowedBanks,
        google_auth_enabled: googleAuthEnabled,
        google_client_id: googleClientId.trim(),
        admin_allowed_emails: parsedAdminAllowedEmails,
      });
      applyLoaded(res.data);
      onSettingsSaved?.();
      notify('Đã lưu cài đặt đồng bộ cho toàn bộ quầy thu ngân');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lưu cài đặt thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanAccNum = normalizeAccountNumber(newAccNum);
    if (!cleanAccNum || !newHolder.trim()) return;
    setSavingAcc(true);
    try {
      const cleanPrefix = newAccPrefix.trim().toUpperCase() || 'DH';
      const res = await api.createBankAccount({
        bank_code: newBankCode,
        account_number: cleanAccNum,
        account_holder: newHolder.trim().toUpperCase(),
        default_prefix: cleanPrefix,
        aliases: newAccAliases,
        is_default: accounts.length === 0 || newMakeDefault,
      });
      setAccounts(res.data);
      setNewAccNum('');
      setNewAccAliases('');
      setNewHolder('');
      setNewMakeDefault(false);
      onSettingsSaved?.();
      notify('Đã lưu tài khoản ngân hàng — toàn bộ màn hình QR & Thu tiền sẽ tự dùng ngay');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể lưu tài khoản ngân hàng', 'error');
    } finally {
      setSavingAcc(false);
    }
  };

  const handleSaveAliases = async (id: number) => {
    setSavingAliasId(id);
    try {
      const res = await api.updateBankAccount(id, { aliases: editingAliasInput });
      setAccounts(res.data);
      setEditingAliasAccId(null);
      onSettingsSaved?.();
      notify('Đã cập nhật bí danh cho tài khoản ngân hàng');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cập nhật bí danh thất bại', 'error');
    } finally {
      setSavingAliasId(null);
    }
  };

  const handleSetDefaultAcc = async (id: number) => {
    try {
      const res = await api.setDefaultBankAccount(id);
      setAccounts(res.data);
      onSettingsSaved?.();
      notify('Đã đặt làm tài khoản nhận tiền mặc định');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể đổi tài khoản mặc định', 'error');
    }
  };

  const handleDeleteAcc = async (id: number) => {
    try {
      await api.deleteBankAccount(id);
      setConfirmDelId(null);
      const refreshed = await api.listBankAccounts();
      setAccounts(refreshed.data);
      onSettingsSaved?.();
      notify('Đã xoá tài khoản khỏi danh bạ');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Xoá tài khoản thất bại', 'error');
    }
  };

  const handleTestVoice = async () => {
    setTestingVoice(true);
    try {
      await unlockAudioEngine();
      if (voicePrefs.voiceEnabled) {
        const ttsPrompt = buildTransactionTtsPrompt(
          {
            amount: 250000,
            transaction_type: 'credit',
            bank_name: 'Vietcombank',
            order_id: 'DH1024',
          },
          {
            includeBank: voicePrefs.includeBank,
            includeOrder: voicePrefs.includeOrder,
          },
        );
        speakVietnamese(ttsPrompt, {
          rate: voicePrefs.rate,
          pitch: voicePrefs.pitch,
          volume: voicePrefs.volume,
          voicePreset: voicePrefs.voicePreset,
          engineMode: voicePrefs.engineMode,
          nativeVoiceURI: voicePrefs.nativeVoiceURI,
          playChimeFirst: voicePrefs.chimeEnabled,
          interruptCurrent: true,
        });
      } else if (voicePrefs.chimeEnabled) {
        playTingTingSound(voicePrefs.volume);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể phát âm thanh thử', 'error');
    } finally {
      setTestingVoice(false);
    }
  };

  const handleRotate = async (target: 'api_key' | 'hmac' | 'staff_token') => {
    setRotating(true);
    try {
      const res = await api.rotateKeys(target);
      applyLoaded(res.data);
      setConfirmRotate(null);
      notify(
        target === 'api_key'
          ? 'Đã tạo mã kết nối điện thoại mới (nhớ dán lại vào iPhone / Android)'
          : target === 'staff_token'
            ? 'Đã đổi đường dẫn chia sẻ cho Thu ngân (link cũ không còn hiệu lực)'
            : 'Đã tạo mã chữ ký bảo mật mới',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Đổi khoá thất bại', 'error');
    } finally {
      setRotating(false);
    }
  };

  const activeAiPreset = useMemo(
    () =>
      OPENAI_PROVIDER_PRESETS.find((p) => p.baseUrl && sameOriginLoose(p.baseUrl, aiCustomBaseUrl)) ||
      OPENAI_PROVIDER_PRESETS[OPENAI_PROVIDER_PRESETS.length - 1],
    [aiCustomBaseUrl],
  );

  const resolvedPreviewEndpoint = useMemo(
    () => previewChatCompletionsUrl(aiCustomBaseUrl),
    [aiCustomBaseUrl],
  );

  const modelSuggestions = useMemo(() => {
    const merged = [...fetchedAiModels, ...(activeAiPreset?.models || [])];
    return Array.from(new Set(merged.map((m) => m.trim()).filter(Boolean)));
  }, [fetchedAiModels, activeAiPreset]);

  const handleApplyAiPreset = (preset: OpenAiProviderPreset) => {
    setAiProvider('openai_compatible');
    setFetchedAiModels([]);
    setAiTestResult(null);

    if (preset.id === 'custom') {
      const wasKnownPreset = OPENAI_PROVIDER_PRESETS.some(
        (p) => p.baseUrl && sameOriginLoose(p.baseUrl, aiCustomBaseUrl),
      );
      if (wasKnownPreset) {
        setAiCustomBaseUrl('');
        setAiCustomTextModel('');
        setAiCustomVisionModel('');
        if (aiCustomApiKey.includes('••••')) setAiCustomApiKey('');
      }
      return;
    }

    if (aiCustomBaseUrl.trim() && !sameOriginLoose(aiCustomBaseUrl, preset.baseUrl) && aiCustomApiKey.includes('••••')) {
      setAiCustomApiKey('');
    }
    setAiCustomBaseUrl(preset.baseUrl);
    setAiCustomTextModel(preset.textModel);
    setAiCustomVisionModel(preset.visionModel);
  };

  const handleFetchAiModels = async () => {
    const cleanUrl = aiCustomBaseUrl.trim();
    if (!cleanUrl) {
      notify('Vui lòng chọn nhà cung cấp hoặc nhập Base URL trước', 'error');
      return;
    }
    setLoadingAiModels(true);
    try {
      const res = await api.fetchAiModels({
        base_url: cleanUrl,
        api_key: aiCustomApiKey.trim(),
      });
      setFetchedAiModels(res.data.models);
      if (res.data.models.length > 0 && !aiCustomTextModel.trim()) {
        setAiCustomTextModel(res.data.models[0]);
      }
      notify(`Đã tải ${res.data.models.length} model từ máy chủ AI`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không lấy được danh sách model', 'error');
    } finally {
      setLoadingAiModels(false);
    }
  };

  const handleSaveAiConfig = async () => {
    setSavingAiConfig(true);
    try {
      const res = await api.updateSettings({
        ai_fallback_enabled: aiFallbackEnabled,
        ai_model: aiModel.trim(),
        ...aiTuning,
        ai_provider: aiProvider,
        ai_custom_base_url: aiCustomBaseUrl.trim(),
        ai_custom_api_key: aiCustomApiKey.trim(),
        ai_custom_text_model: aiCustomTextModel.trim(),
        ai_custom_vision_model: aiCustomVisionModel.trim(),
        ai_workers_fallback: aiWorkersFallback,
        ai_fallback_telegram_notify: aiFallbackTelegramNotify,
      });
      applyLoaded(res.data);
      onSettingsSaved?.();
      notify(
        res.data.ai_provider === 'openai_compatible'
          ? 'Đã lưu cấu hình API AI riêng (OpenAI-compatible)'
          : 'Đã lưu cấu hình Cloudflare Workers AI',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lưu cấu hình AI thất bại', 'error');
    } finally {
      setSavingAiConfig(false);
    }
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    setAiTestResult(null);
    try {
      const res = await api.testAi({
        text: aiTestText,
        sender: aiTestSender.trim() || 'MoMo',
        draft_ai: {
          ai_provider: aiProvider,
          ai_model: aiModel.trim(),
        ...aiTuning,
          ai_custom_base_url: aiCustomBaseUrl.trim(),
          ai_custom_api_key: aiCustomApiKey.trim(),
          ai_custom_text_model: aiCustomTextModel.trim(),
          ai_custom_vision_model: aiCustomVisionModel.trim(),
          ai_workers_fallback: aiWorkersFallback,
          ai_fallback_telegram_notify: aiFallbackTelegramNotify,
        },
      });
      setAiTestResult(res.data);
      if (res.data.used_ai) {
        notify(`Đã chạy thử thành công qua ${aiProviderLabel(res.data.provider)} (${res.data.model})`);
      } else if (res.data.ai_error) {
        notify(`API AI gặp lỗi: ${res.data.ai_error}`, 'error');
      } else {
        notify(
          res.data.ai_bound
            ? 'Đã chạy kiểm tra bằng bộ lọc thông minh AI'
            : 'Bộ lọc thông minh AI chưa sẵn sàng',
          'info',
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi kiểm tra phân loại tin nhắn', 'error');
    } finally {
      setTestingAi(false);
    }
  };

  const [telegramUsers, setTelegramUsers] = useState('');
  const [botStatus, setBotStatus] = useState('');
  const manageBot = async (action: 'setup' | 'info' | 'remove') => {
    setTestingTele(true);
    setBotStatus('');
    try {
      const { data } = await api.telegramWebhook(action, telegramUsers);
      if (data.users) setTelegramUsers(data.users.join(', '));
      setBotStatus(data.active
        ? `Bot đang hoạt động. Gửi /menu trong Telegram.${data.pending == null ? '' : ` Còn ${data.pending} tin chờ.`}`
        : 'Webhook chưa hoạt động tại địa chỉ này.');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Lỗi kết nối Telegram', 'error');
    } finally {
      setTestingTele(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTele(true);
    try {
      const saved = await api.updateSettings({
        telegram_enabled: true,
        telegram_bot_token: teleToken.trim(),
        telegram_chat_id: teleChatId.trim(),
      });
      applyLoaded(saved.data);
      const res = await api.testTelegram();
      if (res.data.ok) notify('Đã gửi tin nhắn mẫu tới Telegram của bạn!');
      else notify(res.data.description || 'Gửi Telegram thất bại — hãy kiểm tra lại mã bot và Chat ID', 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi kết nối Telegram', 'error');
    } finally {
      setTestingTele(false);
    }
  };

  const handleChangePassword = async () => {
    setPasswordError('');
    if (!currentPasswordInput) {
      setPasswordError('Vui lòng nhập mật khẩu hiện tại.');
      return;
    }
    if (newPasswordInput.length < 8 || newPasswordInput.length > 128) {
      setPasswordError('Mật khẩu mới cần dài từ 8 đến 128 ký tự.');
      return;
    }
    if (newPasswordInput !== confirmPasswordInput) {
      setPasswordError('Mật khẩu xác nhận không khớp với mật khẩu mới.');
      return;
    }
    setChangingPassword(true);
    try {
      await api.changePassword(currentPasswordInput, newPasswordInput);
      setCurrentPasswordInput('');
      setNewPasswordInput('');
      setConfirmPasswordInput('');
      notify('Đã đổi mật khẩu quản trị và làm mới phiên hiện tại');
      onSettingsSaved?.();
      void loadAdminSessions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể đổi mật khẩu quản trị';
      setPasswordError(msg);
      notify(msg, 'error');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleRevokeAdminSession = async (id: number) => {
    setRevokingAdminSessionId(id);
    try {
      await api.revokeAdminSession(id);
      notify('Đã thu hồi phiên đăng nhập thiết bị');
      await loadAdminSessions();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể thu hồi phiên đăng nhập', 'error');
    } finally {
      setRevokingAdminSessionId(null);
    }
  };

  const handleRevokeOtherAdminSessions = async () => {
    setRevokingOtherSessions(true);
    try {
      await api.revokeOtherAdminSessions();
      notify('Đã đăng xuất toàn bộ các thiết bị khác');
      await loadAdminSessions();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể đăng xuất các thiết bị khác', 'error');
    } finally {
      setRevokingOtherSessions(false);
    }
  };

  const displayApiKey = settings?.ingest_api_key
    ? showApiKey
      ? settings.ingest_api_key
      : `${settings.ingest_api_key.slice(0, 8)}••••••••••••••••••••`
    : '';

  const displayHmac = settings?.ingest_hmac_secret
    ? showHmac
      ? settings.ingest_hmac_secret
      : `${settings.ingest_hmac_secret.slice(0, 8)}••••••••••••••••••••`
    : '';

  const defaultAcc = accounts.find((a) => a.is_default) ?? accounts[0] ?? null;

  if (!settings) {
    return <section className="panel panel-body">
      <h1>Cài đặt cửa hàng</h1>
      {loadError ? <button type="button" className="btn" onClick={() => void load()}>Tải lại cài đặt</button>
        : <div className="skeleton load-placeholder" role="status" aria-label="Đang tải cài đặt" />}
    </section>;
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Cài đặt cửa hàng</h1>
          <p>
            Thiết lập 1 lần duy nhất tài khoản ngân hàng, thông tin quán, loa đọc tiền và bảo mật — tự động áp dụng cho mọi màn hình thu tiền.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {defaultAcc && (
            <span className="badge badge-success mono">
              TK mặc định: {defaultAcc.bank_code} · {defaultAcc.account_number}
            </span>
          )}
          <span className={teleEnabled ? 'badge badge-brand' : 'badge badge-neutral'}>
            {teleEnabled ? 'Telegram Bật' : 'Telegram Tắt'}
          </span>
          <button
            type="button"
            className={aiFallbackEnabled ? 'badge badge-success' : 'badge badge-neutral'}
            style={{ cursor: 'pointer', border: 'none' }}
            onClick={() => setSubTab('parser')}
            title="Mở nhanh cài đặt AI"
          >
            {!aiFallbackEnabled
              ? 'AI: Đang tắt'
              : aiProvider === 'openai_compatible'
                ? 'AI: API riêng'
                : 'AI: Cloudflare Free'}
          </button>
        </div>
      </header>

      {!hidden.includes('mcp') && !personalizing && subTab !== 'advanced' && <div className="notice notice-info settings-ai-tip">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Bot size={17} style={{ flexShrink: 0, color: 'var(--brand-ink)' }} aria-hidden="true" />
          <span style={{ fontSize: '13px', lineHeight: 1.45 }}>
            <strong>Mẹo nhanh:</strong> Bạn có thể nhờ Trợ lý AI (MCP) tự động cấu hình cửa hàng, mẫu hoá đơn &amp; danh mục món
          </span>
        </div>
        {onNavigate && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onNavigate('mcp')}
          >
            <Bot size={13} aria-hidden="true" />
            <span>Mở Trợ lý AI (MCP)</span>
          </button>
        )}
      </div>}

      {/* Sub-tabs navigation */}
      <div style={{ marginBottom: 18 }}>
        <div className="segmented" role="tablist" aria-label="Nhóm cấu hình">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'accounts'}
            className={subTab === 'accounts' ? 'is-active' : ''}
            onClick={() => setSubTab('accounts')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Landmark size={14} aria-hidden="true" />
            <span>Tài khoản NH &amp; Cửa hàng ({accounts.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'receipt'}
            className={subTab === 'receipt' ? 'is-active' : ''}
            onClick={() => setSubTab('receipt')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Palette size={14} aria-hidden="true" />
            <span>Mẫu hoá đơn &amp; Logo</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'alerts'}
            className={subTab === 'alerts' ? 'is-active' : ''}
            onClick={() => setSubTab('alerts')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Volume2 size={14} aria-hidden="true" />
            <span>{enabled(prefs, 'voice') ? 'Telegram & Loa đọc tiền' : 'Telegram'}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'parser'}
            className={subTab === 'parser' ? 'is-active' : ''}
            onClick={() => setSubTab('parser')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>Mã đơn, Email &amp; AI</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'security'}
            className={subTab === 'security' ? 'is-active' : ''}
            onClick={() => setSubTab('security')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Shield size={14} aria-hidden="true" />
            <span>Thu ngân &amp; Bảo mật</span>
          </button>
          {(['data', 'personalize', 'advanced'] as const).map(key => (
            <button key={key} type="button" role="tab" aria-selected={key === 'personalize' ? personalizing : subTab === key}
              className={(key === 'personalize' ? personalizing : subTab === key) ? 'is-active' : ''} onClick={() => setSubTab(key)}>
              {key === 'data' ? 'Dữ liệu' : key === 'advanced' ? 'Nâng cao' : 'Giao diện & tính năng'}
            </button>
          ))}
        </div>
      </div>

      {personalizing && <PreferencesPanel focusShortcuts={subTab === 'shortcuts'} />}
      {subTab === 'advanced' && (
        <section className="panel panel-body ledger-panel">
          <h2>Kết nối và các mục đã ẩn</h2>
          <p className="panel-sub">Mở một công cụ tại đây mà không cần đưa trở lại menu.</p>
          <div className="ledger-actions">
            {advanced.map((id) => (
              <button type="button" className="btn" key={id} onClick={() => onNavigate?.(id)}>
                {labels[id]}
              </button>
            ))}
          </div>
          <button type="button" className="link-btn" onClick={() => setSubTab('personalize')}>
            Chỉnh menu và bật lại tính năng
          </button>
        </section>
      )}
      {subTab === 'data' && <DataPanel />}
      {subTab === 'security' && <DomainPanel />}

      {/* Sub-tab 1 (outside settings form to avoid nested <form>): Bank Accounts CRUD */}
      {subTab === 'accounts' && (
        <section className="panel" style={{ marginBottom: 18 }}>
          <div className="panel-header">
            <div>
              <h2>Tài khoản ngân hàng nhận tiền (Dùng chung toàn hệ thống)</h2>
              <p className="panel-sub">
                Thiết lập 1 lần tại đây. Màn hình QR Quầy, Link thanh toán, Tạo mã VietQR và In hoá đơn sẽ tự chọn tài khoản mặc định mà không cần nhập lại.
              </p>
            </div>
            <span className="badge badge-neutral mono">{accounts.length} tài khoản</span>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {accounts.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {accounts.map((a) => {
                  const isDefault = Boolean(a.is_default) || (accounts.every((x) => !x.is_default) && accounts[0]?.id === a.id);
                  return (
                    <div
                      key={a.id}
                      className="flat-well"
                      style={{
                        padding: '11px 14px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        flexWrap: 'wrap',
                        border: isDefault ? '1px solid var(--brand)' : undefined,
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                          <strong>{a.bank_name}</strong>
                          <span className="mono" style={{ fontSize: '13.5px', fontWeight: 600 }}>
                            {a.account_number}
                          </span>
                          {/[a-z]/i.test(a.account_number) && <span className="badge badge-neutral">Bí danh tài khoản</span>}
                          <span className="badge badge-brand mono">{a.default_prefix}*</span>
                          {isDefault && (
                            <span className="badge badge-success">
                              <CheckCircle2 size={11} aria-hidden="true" />
                              <span>Mặc định</span>
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '12.5px', color: 'var(--ink-muted)', marginTop: 3 }}>
                          Chủ TK: <strong>{a.account_holder}</strong>
                        </div>
                        {editingAliasAccId === a.id ? (
                          <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <input
                              className="input"
                              style={{ minWidth: 130, flex: 1, fontSize: '12.5px', padding: '5px 9px' }}
                              aria-label="Bí danh tài khoản, cách nhau bằng dấu phẩy"
                              disabled={savingAliasId !== null}
                              placeholder="Ví chính, Quỹ chung"
                              value={editingAliasInput}
                              onChange={(e) => setEditingAliasInput(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              disabled={savingAliasId === a.id}
                              onClick={() => void handleSaveAliases(a.id)}
                            >
                              {savingAliasId === a.id ? 'Đang lưu...' : 'Lưu bí danh'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={savingAliasId !== null}
                              onClick={() => setEditingAliasAccId(null)}
                            >
                              Huỷ
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5, flexWrap: 'wrap' }}>
                            {a.aliases && a.aliases.length > 0 ? (
                              a.aliases.map((al) => (
                                <span key={al} className="badge badge-neutral" style={{ fontSize: '11.5px', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                                  {al}
                                </span>
                              ))
                            ) : (
                              <span style={{ fontSize: '11.5px', color: 'var(--ink-muted)' }}>Chưa có bí danh</span>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ padding: '2px 7px', fontSize: '11.5px' }}
                              disabled={savingAliasId !== null}
                              onClick={() => {
                                setEditingAliasAccId(a.id);
                                setEditingAliasInput((a.aliases || []).join(', '));
                              }}
                            >
                              Sửa bí danh
                            </button>
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        {!isDefault && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void handleSetDefaultAcc(a.id)}
                          >
                            <Star size={13} aria-hidden="true" />
                            <span>Đặt mặc định</span>
                          </button>
                        )}
                        {confirmDelId !== a.id ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setConfirmDelId(a.id)}
                            aria-label={`Xoá tài khoản ${a.account_number}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => void handleDeleteAcc(a.id)}
                            >
                              {isDefault ? 'Xoá tài khoản mặc định?' : 'Xác nhận xoá'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setConfirmDelId(null)}
                            >
                              Huỷ
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flat-well" style={{ fontSize: '13px', color: 'var(--ink-secondary)' }}>
                Chưa có tài khoản nào được lưu. Thêm tài khoản đầu tiên bên dưới để dùng ngay ở các màn hình thu tiền.
              </div>
            )}

            <hr className="section-divider" />

            <form onSubmit={handleAddAccount} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: '13.5px', fontWeight: 600 }}>Thêm tài khoản ngân hàng mới</div>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Ngân hàng</span>
                  <select
                    className="select"
                    value={newBankCode}
                    onChange={(e) => setNewBankCode(e.target.value)}
                  >
                    {VIETQR_BANKS.map((b) => (
                      <option key={b.code} value={b.code}>
                        {b.shortName} ({b.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Số tài khoản</span>
                  <input
                    className="input mono"
                    placeholder="Số tài khoản hoặc bí danh"
                    value={newAccNum}
                    onChange={(e) => setNewAccNum(e.target.value)}
                    required
                  />
                  {/[a-z]/i.test(newAccNum) && <small>Kiểm tra bí danh này trong ứng dụng ngân hàng trước khi lưu.</small>}
                </label>
              </div>

              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Chủ tài khoản (viết hoa không dấu)</span>
                  <input
                    className="input"
                    placeholder="PHAM THANH NAM"
                    value={newHolder}
                    onChange={(e) => setNewHolder(e.target.value.toUpperCase())}
                    required
                  />
                </label>
                <label className="field">
                  <span className="field-label">Tiền tố mã đơn mặc định</span>
                  <input
                    className="input mono"
                    placeholder="DH"
                    value={newAccPrefix}
                    onChange={(e) => setNewAccPrefix(e.target.value.toUpperCase())}
                  />
                </label>
              </div>

              <label className="field">
                <span className="field-label">Bí danh để nhận diện giao dịch (tuỳ chọn)</span>
                <input
                  className="input"
                  placeholder="Ví chính, Quỹ chung"
                  value={newAccAliases}
                  onChange={(e) => setNewAccAliases(e.target.value)}
                />
                <small style={{ color: 'var(--ink-muted)' }}>
                  Ngăn cách bằng dấu phẩy. Mỗi bí danh chỉ dùng cho một tài khoản trong cùng ngân hàng và không thay đổi số tài khoản trên mã QR.
                </small>
              </label>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '13px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={accounts.length === 0 || newMakeDefault}
                    onChange={(e) => setNewMakeDefault(e.target.checked)}
                  />
                  <span>Đặt làm tài khoản mặc định ngay khi thêm</span>
                </label>
                <button type="submit" className="btn btn-primary" disabled={savingAcc}>
                  <Plus size={14} aria-hidden="true" />
                  <span>{savingAcc ? 'Đang lưu...' : 'Thêm tài khoản ngân hàng'}</span>
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {subTab === 'security' && <NamedStaffPanel accounts={accounts} />}

      {/* Centralized D1 Settings Form */}
      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {subTab === 'accounts' && (
          <>
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Store size={17} aria-hidden="true" />
                  <span>Thông tin cửa hàng, Hoá đơn &amp; Màn hình QR Quầy</span>
                </h2>
                <p className="panel-sub">
                  Hiển thị tự động trên đầu bill in K58/K80/A5, trang Link thanh toán công khai (<code className="mono">/pay/...</code>) và Màn hình QR đặt tại quầy.
                </p>
              </div>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Tên cửa hàng / Shop</span>
                  <input
                    className="input"
                    placeholder="VD: Cà phê Mộc / Shop Thành Nam"
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Số điện thoại / Hotline (in trên bill)</span>
                  <input
                    className="input mono"
                    placeholder="VD: 0909 123 456"
                    value={shopPhone}
                    onChange={(e) => setShopPhone(e.target.value)}
                  />
                </label>
              </div>

              <label className="field">
                <span className="field-label">Địa chỉ cửa hàng (in trên đầu bill)</span>
                <input
                  className="input"
                  placeholder="VD: 123 Nguyễn Trãi, Q.1, TP.HCM"
                  value={shopAddress}
                  onChange={(e) => setShopAddress(e.target.value)}
                />
              </label>

              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Email tiếp nhận khiếu nại &amp; yêu cầu dữ liệu</span>
                  <input
                    type="email"
                    className="input"
                    placeholder="VD: hotro@shopcuaban.vn"
                    value={shopEmail}
                    onChange={(e) => setShopEmail(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Mã số thuế / Mã số hộ kinh doanh (tùy chọn)</span>
                  <input
                    className="input mono"
                    placeholder="VD: 0123456789"
                    value={shopTaxId}
                    onChange={(e) => setShopTaxId(e.target.value)}
                  />
                </label>
              </div>

              <label className="field">
                <span className="field-label">Ghi chú thuế &amp; phí vận chuyển trên trang /pay/:slug</span>
                <input
                  className="input"
                  placeholder="VD: Giá đã bao gồm VAT, chưa gồm phí ship (nếu có)"
                  value={checkoutTaxNote}
                  onChange={(e) => setCheckoutTaxNote(e.target.value)}
                />
              </label>

              <label className="field">
                <span className="field-label">Chính sách đổi trả / hoàn tiền &amp; xử lý chuyển dư (tùy chọn)</span>
                <textarea
                  className="input"
                  rows={2}
                  placeholder="VD: Hỗ trợ đổi trả trong 7 ngày nếu sản phẩm lỗi; hoàn lại tiền chuyển dư trong 24h qua tài khoản ngân hàng."
                  value={shopRefundPolicy}
                  onChange={(e) => setShopRefundPolicy(e.target.value)}
                />
              </label>

              <label className="checkbox-row" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={publicMaskCustomerName}
                  onChange={(e) => setPublicMaskCustomerName(e.target.checked)}
                />
                <span>Che bớt tên khách hàng trên link thanh toán công khai <code>/pay/:slug</code></span>
              </label>

              <div className="flat-well" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
                Các thông tin pháp lý trên sẽ tự động điền vào trang{' '}
                <a
                  href="/chinh-sach-bao-mat"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--accent)', fontWeight: 600 }}
                >
                  Xem trang Chính sách bảo mật công khai (/chinh-sach-bao-mat)
                </a>{' '}
                và chân trang thanh toán <code>/pay/:slug</code> để hỗ trợ tuân thủ quy định bảo vệ dữ liệu &amp; TMĐT tại Việt Nam.
              </div>

              <div className="form-grid">
                <label className="field">
                  <span className="field-label">Câu ghi chú cuối hoá đơn</span>
                  <input
                    className="input"
                    value={receiptFooter}
                    onChange={(e) => setReceiptFooter(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Lời nhắc dưới mã QR tại quầy</span>
                  <input
                    className="input"
                    value={qrSubtitle}
                    onChange={(e) => setQrSubtitle(e.target.value)}
                  />
                </label>
              </div>

              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="field-label">Mẫu nội dung chuyển khoản nhanh trên Màn hình QR Quầy</span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setQrPresetTags(DEFAULT_QR_TAGS)}
                  >
                    Đặt lại mặc định
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {qrPresetTags.map((tag) => (
                    <span
                      key={tag}
                      className="badge badge-neutral mono"
                      style={{ padding: '4px 8px 4px 10px', gap: 6, fontSize: '12.5px' }}
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        onClick={() => setQrPresetTags((prev) => prev.filter((t) => t !== tag))}
                        aria-label={`Xoá mẫu ${tag}`}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: 'inherit',
                          padding: 0,
                          display: 'inline-flex',
                          cursor: 'pointer',
                        }}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>

                <div className="copy-row" style={{ maxWidth: 460, marginTop: 4 }}>
                  <input
                    className="input mono"
                    placeholder="Thêm mẫu nhanh (VD: BAN 03, SHIP COD)..."
                    value={newQrTagInput}
                    onChange={(e) => setNewQrTagInput(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addQrTag();
                      }
                    }}
                  />
                  <button type="button" className="btn" onClick={addQrTag}>
                    <Plus size={14} aria-hidden="true" />
                    <span>Thêm</span>
                  </button>
                </div>
              </div>

              {settings && (
                <div className="flat-well" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {receiptLogo && (
                      <img
                        src={receiptLogo}
                        alt="Logo hoá đơn hiện tại"
                        width={38}
                        height={38}
                        className={`r-logo-img is-${receiptStyle.logo_shape}`}
                        style={{ border: '1px solid var(--border-subtle)' }}
                      />
                    )}
                    <div style={{ fontSize: '13px', lineHeight: 1.45 }}>
                      <div>
                        <strong>Mẫu hoá đơn mặc định:</strong> {getReceiptTemplateMeta(receiptStyle.template).name}
                      </div>
                      <span style={{ color: 'var(--ink-muted)', fontSize: '12px' }}>
                        {receiptLogo ? 'Đã gắn logo riêng cho hoá đơn.' : 'Chưa gắn logo riêng — có thể tự tải lên hoặc chọn từ 10 biểu tượng sẵn.'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setSubTab('receipt')}
                  >
                    <Palette size={13} aria-hidden="true" />
                    <span>Tuỳ chỉnh 10 mẫu &amp; Logo →</span>
                  </button>
                </div>
              )}
            </div>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-header">
              <div>
                <h2>Số hoá đơn / Mã đơn mặc định</h2>
                <p className="panel-sub">
                  Cấu hình cách hệ thống tự tạo Số hoá đơn mới trong mục In hoá đơn. Chữ đầu này cũng tự động được nhận diện khi khách chuyển khoản kèm mã đơn.
                </p>
              </div>
              <span className="badge badge-brand mono">
                Mẫu: {formatBillCode(billPrefix, billSeqMode, billNextSeq)}
              </span>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid-3">
                <label className="field">
                  <span className="field-label">Chữ đầu mã hoá đơn</span>
                  <input
                    className="input mono"
                    placeholder="VD: HD, BILL, CAFE"
                    value={billPrefix}
                    onChange={(e) => setBillPrefix(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10))}
                  />
                </label>

                <label className="field">
                  <span className="field-label">Kiểu tạo số hoá đơn</span>
                  <select
                    className="select"
                    value={billSeqMode}
                    onChange={(e) => setBillSeqMode(e.target.value as BillSeqMode)}
                  >
                    <option value="date_random">Theo ngày + 3 số (VD: HD0412839)</option>
                    <option value="counter">Số thứ tự tăng dần (VD: HD0001, HD0002)</option>
                    <option value="random">5 chữ số ngẫu nhiên (VD: HD48291)</option>
                  </select>
                </label>

                {billSeqMode === 'counter' ? (
                  <label className="field">
                    <span className="field-label">Số thứ tự kế tiếp</span>
                    <input
                      type="number"
                      min={1}
                      max={9999999}
                      className="input mono"
                      value={billNextSeq}
                      onChange={(e) => setBillNextSeq(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                    />
                  </label>
                ) : (
                  <div className="field">
                    <span className="field-label">Ví dụ mã sẽ tạo</span>
                    <div className="flat-well mono" style={{ padding: '9px 12px', fontSize: '13.5px', fontWeight: 700 }}>
                      {formatBillCode(billPrefix, billSeqMode, billNextSeq)}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-header">
              <div>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ShoppingBag size={17} aria-hidden="true" />
                  <span>Danh sách món / dịch vụ &amp; Kết nối nguồn hàng có sẵn</span>
                </h2>
                <p className="panel-sub">
                  Nhân viên chỉ cần gõ tìm và bấm chọn món trong lúc tạo hoá đơn, không phải gõ lại tên và giá thủ công.
                </p>
              </div>
              <span className="badge badge-neutral">
                {catalogPresetItems.length} món đã lưu
              </span>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
              <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '13.5px' }}>
                    1. Nối nguồn hàng có sẵn &amp; Ghép cột dữ liệu (Web / Google Trang tính / AI)
                  </strong>
                  <div className="segmented" role="tablist" aria-label="Cách lấy danh sách món">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={catalogSourceMode === 'url'}
                      className={catalogSourceMode === 'url' ? 'is-active' : ''}
                      onClick={() => setCatalogSourceMode('url')}
                    >
                      Từ đường dẫn (URL)
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={catalogSourceMode === 'paste_json'}
                      className={catalogSourceMode === 'paste_json' ? 'is-active' : ''}
                      onClick={() => setCatalogSourceMode('paste_json')}
                    >
                      Dán JSON từ AI
                    </button>
                  </div>
                </div>

                {catalogSourceMode === 'url' ? (
                  <div className="form-grid">
                    <label className="field">
                      <span className="field-label">Đường dẫn lấy danh sách sản phẩm (catalog_api_url)</span>
                      <input
                        type="url"
                        className="input mono"
                        placeholder="https://shopcuaban.vn/api/products hoặc https://script.google.com/macros/s/.../exec"
                        value={catalogApiUrl}
                        onChange={(e) => {
                          const nextUrl = e.target.value;
                          if (
                            settings?.catalog_api_url &&
                            nextUrl.trim() &&
                            !sameOriginLoose(settings.catalog_api_url, nextUrl) &&
                            catalogApiKey.includes('••••')
                          ) {
                            setCatalogApiKey('');
                          }
                          setCatalogApiUrl(nextUrl);
                        }}
                      />
                    </label>

                    <div className="field">
                      <label htmlFor="catalog-api-key-input" className="field-label">
                        Mã khoá bảo mật (nếu web của bạn có yêu cầu)
                      </label>
                      <div className="input-with-action">
                        <input
                          id="catalog-api-key-input"
                          type={showCatalogKey || catalogApiKey.includes('••••') ? 'text' : 'password'}
                          className="input mono"
                          style={{ paddingRight: 36 }}
                          placeholder="Bỏ trống nếu đường dẫn mở công khai"
                          value={catalogApiKey}
                          onChange={(e) => setCatalogApiKey(e.target.value)}
                        />
                        <button
                          type="button"
                          className="input-trailing-btn"
                          onClick={() => {
                            if (catalogApiKey.includes('••••')) {
                              setCatalogApiKey('');
                              setShowCatalogKey(true);
                            } else {
                              setShowCatalogKey((v) => !v);
                            }
                          }}
                          aria-label={showCatalogKey ? 'Ẩn mã khoá' : 'Hiện mã khoá'}
                        >
                          {showCatalogKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <label className="field">
                    <span className="field-label">Dán đoạn dữ liệu JSON mà ChatGPT / Claude / Gemini xuất ra</span>
                    <textarea
                      className="textarea mono"
                      rows={5}
                      placeholder={'[\n  { "name": "Cà phê sữa đá", "price": 29000, "sku": "CF01", "unit": "Ly" },\n  { "name": "Trà đào cam sả", "price": 35000, "sku": "TD02", "unit": "Ly" }\n]'}
                      value={pastedAiJson}
                      onChange={(e) => setPastedAiJson(e.target.value)}
                    />
                  </label>
                )}

                <div className="field">
                  <span className="field-label">Kiểu dữ liệu nguồn (chọn nhanh hoặc tự ghép cột)</span>
                  <div className="chip-group">
                    {(
                      [
                        ['auto', 'Tự nhận diện'],
                        ['sheets', 'Google Trang tính'],
                        ['woocommerce', 'WordPress / Woo'],
                        ['shopify', 'Shopify / Haravan'],
                        ['airtable', 'Airtable'],
                        ['custom', 'Tự ghép cột (JSON Map)'],
                      ] as const
                    ).map(([presetKey, label]) => (
                      <button
                        key={presetKey}
                        type="button"
                        className={`filter-chip${catalogMapping.preset === presetKey ? ' is-active' : ''}`}
                        onClick={() => selectCatalogPreset(presetKey)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleTestCatalogApi()}
                    disabled={
                      testingCatalog ||
                      (catalogSourceMode === 'url' ? !catalogApiUrl.trim() : !pastedAiJson.trim())
                    }
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>
                      {testingCatalog
                        ? 'Đang đọc cấu trúc...'
                        : catalogSourceMode === 'url'
                          ? 'Kiểm tra & Đọc cấu trúc'
                          : 'Đọc thử dữ liệu JSON'}
                    </span>
                  </button>
                  {catalogSourceMode === 'paste_json' && catalogTestResult && catalogTestResult.allItems.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={importTestedItemsToPreset}
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span>Nạp {catalogTestResult.allItems.length} món vào Menu của quán</span>
                    </button>
                  )}
                  {catalogTestResult && (
                    <span className={catalogTestResult.count > 0 ? 'badge badge-success' : 'badge badge-neutral'}>
                      Đọc được {catalogTestResult.count} sản phẩm
                    </span>
                  )}
                </div>

                <details
                  className="raw-details"
                  open={showMapperFields}
                  onToggle={(e) => setShowMapperFields(e.currentTarget.open)}
                >
                  <summary>
                    <span>Ghép cột dữ liệu nâng cao (JSON Map)</span>
                  </summary>
                  <div
                    className="raw-details-body"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <datalist id="catalog-array-paths">
                      {(catalogTestResult?.detectedArrayPaths || []).map((p) => (
                        <option key={p || '__root__'} value={p}>
                          {p || '(Mảng ở ngoài cùng)'}
                        </option>
                      ))}
                    </datalist>
                    <datalist id="catalog-sample-keys">
                      {(catalogTestResult?.sampleKeys || []).map((k) => (
                        <option key={k} value={k} />
                      ))}
                    </datalist>

                    <div style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
                      Nếu web của bạn đặt tên cột khác (ví dụ <code className="mono">TenMon</code>,{' '}
                      <code className="mono">GiaBan</code> hoặc lồng trong{' '}
                      <code className="mono">variants.0.price</code>), hãy chọn tên cột tương ứng dưới đây. Bỏ trống = hệ thống tự tìm.
                    </div>

                    <div className="form-grid">
                      <label className="field">
                        <span className="field-label">Vị trí danh sách món (items_path)</span>
                        <input
                          className="input mono"
                          list="catalog-array-paths"
                          placeholder="Tự tìm (VD: data.items, products, records)"
                          value={catalogMapping.items_path}
                          onChange={(e) => updateMappingField('items_path', e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Đơn vị giá trong dữ liệu</span>
                        <select
                          className="select"
                          value={String(catalogMapping.price_multiplier)}
                          onChange={(e) => updateMappingField('price_multiplier', Number(e.target.value) || 1)}
                        >
                          <option value="1">Đúng số tiền VND (VD: 29000 → 29.000 đ)</option>
                          <option value="1000">Viết tắt nghìn đồng (VD: 29 → 29.000 đ)</option>
                        </select>
                      </label>
                    </div>

                    <div className="form-grid">
                      <label className="field">
                        <span className="field-label">Cột Tên món (name_path)</span>
                        <input
                          className="input mono"
                          list="catalog-sample-keys"
                          placeholder="Tự tìm (VD: name, title, TenMon)"
                          value={catalogMapping.name_path}
                          onChange={(e) => updateMappingField('name_path', e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Cột Giá bán (price_path)</span>
                        <input
                          className="input mono"
                          list="catalog-sample-keys"
                          placeholder="Tự tìm (VD: price, variants.0.price, Gia)"
                          value={catalogMapping.price_path}
                          onChange={(e) => updateMappingField('price_path', e.target.value)}
                        />
                      </label>
                    </div>

                    <div className="form-grid">
                      <label className="field">
                        <span className="field-label">Cột Mã món / SKU (tuỳ chọn)</span>
                        <input
                          className="input mono"
                          list="catalog-sample-keys"
                          placeholder="Tự tìm (VD: sku, code, MaSP)"
                          value={catalogMapping.sku_path}
                          onChange={(e) => updateMappingField('sku_path', e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Cột Nhóm hàng (tuỳ chọn)</span>
                        <input
                          className="input mono"
                          list="catalog-sample-keys"
                          placeholder="Tự tìm (VD: category, product_type)"
                          value={catalogMapping.category_path}
                          onChange={(e) => updateMappingField('category_path', e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Cột Đơn vị tính (tuỳ chọn)</span>
                        <input
                          className="input mono"
                          list="catalog-sample-keys"
                          placeholder="Tự tìm (VD: unit, DVT)"
                          value={catalogMapping.unit_path}
                          onChange={(e) => updateMappingField('unit_path', e.target.value)}
                        />
                      </label>
                    </div>

                    {catalogTestResult && catalogTestResult.sampleKeys.length > 0 && (
                      <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                        <strong>Các cột vừa tìm thấy:</strong>{' '}
                        {catalogTestResult.sampleKeys.slice(0, 14).map((k) => (
                          <code key={k} className="mono" style={{ marginRight: 8 }}>
                            {k}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>
                </details>

                {catalogTestResult && catalogTestResult.sample.length > 0 && (
                  <div className="chip-group">
                    {catalogTestResult.sample.map((item) => (
                      <span key={item.id} className="badge badge-neutral">
                        {item.name} · {formatVND(item.price)}
                      </span>
                    ))}
                  </div>
                )}

                {catalogTestResult && catalogTestResult.rawSample.length > 0 && (
                  <details className="raw-details">
                    <summary>
                      <span>Xem dữ liệu gốc đọc được từ nguồn (2 sản phẩm đầu)</span>
                    </summary>
                    <div className="raw-details-body">
                      <pre className="code-block">{JSON.stringify(catalogTestResult.rawSample, null, 2)}</pre>
                    </div>
                  </details>
                )}

                <details className="raw-details">
                  <summary>
                    <span>
                      Câu lệnh mẫu giao cho AI xuất JSON / Tự sửa qua MCP (Bấm chép 1 chạm)
                    </span>
                  </summary>
                  <div className="raw-details-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div className="segmented" role="tablist" aria-label="Chọn mẫu câu lệnh AI">
                        {aiPrompts.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            role="tab"
                            aria-selected={activeAiPromptTab === p.id}
                            className={activeAiPromptTab === p.id ? 'is-active' : ''}
                            onClick={() => setActiveAiPromptTab(p.id)}
                          >
                            {p.title}
                          </button>
                        ))}
                      </div>
                      {onNavigate && (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => onNavigate('mcp')}
                        >
                          <Bot size={13} aria-hidden="true" />
                          <span>Mở cấu hình MCP cho AI →</span>
                        </button>
                      )}
                    </div>

                    <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--ink-secondary)', lineHeight: 1.5 }}>
                      {selectedAiPrompt.subtitle}
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: '12.5px' }}>Câu lệnh gửi cho AI (ChatGPT / Claude / Cursor / Antigravity):</strong>
                        <CopyButton value={selectedAiPrompt.prompt} label="Chép câu lệnh AI" />
                      </div>
                      <pre className="code-block" style={{ whiteSpace: 'pre-wrap' }}>{selectedAiPrompt.prompt}</pre>
                    </div>

                    {selectedAiPrompt.script && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <strong style={{ fontSize: '12.5px' }}>Mã Google Apps Script (dán thẳng vào Extensions → Apps Script):</strong>
                          <CopyButton value={selectedAiPrompt.script} label="Chép mã Google Script" />
                        </div>
                        <pre className="code-block">{selectedAiPrompt.script}</pre>
                      </div>
                    )}
                  </div>
                </details>
              </div>

              <div className="field">
                <span className="field-label">2. Hoặc lưu sẵn danh sách món / dịch vụ trực tiếp tại đây</span>
                <div className="form-grid" style={{ alignItems: 'end' }}>
                  <label className="field">
                    <span className="field-label">Tên món / dịch vụ</span>
                    <input
                      className="input"
                      placeholder="VD: Cà phê muối"
                      value={newMenuItemName}
                      onChange={(e) => setNewMenuItemName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addMenuItem();
                        }
                      }}
                    />
                  </label>
                  <div className="copy-row" style={{ alignItems: 'flex-end' }}>
                    <label className="field" style={{ flex: 1 }}>
                      <span className="field-label">Đơn giá (VND)</span>
                      <input
                        className="input mono"
                        inputMode="numeric"
                        placeholder="VD: 35000"
                        value={newMenuItemPrice}
                        onChange={(e) => setNewMenuItemPrice(e.target.value.replace(/\D/g, ''))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addMenuItem();
                          }
                        }}
                      />
                    </label>
                    <button type="button" className="btn" onClick={addMenuItem}>
                      <Plus size={14} aria-hidden="true" />
                      <span>Thêm món</span>
                    </button>
                  </div>
                </div>

                {catalogPresetItems.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    {catalogPresetItems.map((item, idx) => (
                      <span
                        key={`${item.id}-${idx}`}
                        className="badge badge-neutral"
                        style={{ padding: '4px 8px 4px 10px', gap: 6, fontSize: '12.5px' }}
                      >
                        <span>
                          {item.name} · <strong className="mono">{formatVND(item.price)}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setCatalogPresetItems((prev) => prev.filter((_, pIdx) => pIdx !== idx))
                          }
                          aria-label={`Xoá ${item.name}`}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            padding: 0,
                            display: 'inline-flex',
                            cursor: 'pointer',
                          }}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <details className="raw-details" style={{ marginTop: 8 }}>
                  <summary>
                    <span>Nhập nhanh nhiều món cùng lúc (mỗi dòng 1 món)</span>
                  </summary>
                  <div className="raw-details-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <textarea
                      className="textarea"
                      rows={4}
                      placeholder={'Cà phê sữa đá - 29k\nTrà đào cam sả - 35.000\nBánh mì pate | 25000'}
                      value={bulkMenuText}
                      onChange={(e) => setBulkMenuText(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        ref={menuScanInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        style={{ display: 'none' }}
                        onChange={(e) => void handleScanMenuImage(e)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={scanningMenuImage}
                        onClick={() => menuScanInputRef.current?.click()}
                      >
                        <Camera size={13} aria-hidden="true" />
                        <span>{scanningMenuImage ? 'Đang quét ảnh...' : 'Quét ảnh menu (AI)'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={importBulkMenu}
                        disabled={!bulkMenuText.trim()}
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>Nạp danh sách vào menu</span>
                      </button>
                      <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                        Nhớ bấm <strong>Lưu toàn bộ Cài đặt</strong> bên dưới sau khi thêm món.
                      </span>
                    </div>
                  </div>
                </details>
              </div>
            </div>
          </section>
          </>
        )}

        {subTab === 'receipt' && (
          <div className="receipt-workspace">
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Palette size={17} aria-hidden="true" />
                    <span>Mẫu hoá đơn (10 kiểu), Logo &amp; Phong cách riêng</span>
                  </h2>
                  <p className="panel-sub">
                    Chọn 1 trong 10 hình dáng hoá đơn, gắn logo cửa hàng và tuỳ chỉnh màu sắc mặc định cho toàn bộ mục In hoá đơn.
                  </p>
                </div>
                <button
                  type="submit"
                  className="btn btn-sm btn-primary"
                  disabled={saving}
                >
                  <Save size={13} aria-hidden="true" />
                  <span>{saving ? 'Đang lưu...' : 'Lưu làm mặc định'}</span>
                </button>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div className="field">
                  <span className="field-label">10 Mẫu hoá đơn với hình dáng &amp; phong cách khác nhau</span>
                  <div className="template-picker-grid" role="radiogroup" aria-label="Chọn mẫu hoá đơn">
                    {RECEIPT_TEMPLATES.map((tpl) => {
                      const active = receiptStyle.template === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`template-card${active ? ' is-active' : ''}`}
                          onClick={() => applyTemplatePreset(tpl)}
                          style={{ ['--tpl-c' as string]: tpl.defaultAccent }}
                        >
                          <div className={`template-mini-shape shape-${tpl.id}`} aria-hidden="true" />
                          <div className="template-card-title">{tpl.name}</div>
                          <div className="template-card-sub">{tpl.shapeLabel}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '13.5px', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ImageIcon size={15} aria-hidden="true" />
                      <span>Logo cửa hàng trên đầu hoá đơn</span>
                    </strong>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '12.5px', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={receiptStyle.show_logo}
                        onChange={(e) => setReceiptStyle((p) => ({ ...p, show_logo: e.target.checked }))}
                      />
                      <span>Hiện logo</span>
                    </label>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    {receiptLogo ? (
                      <img
                        src={receiptLogo}
                        alt="Xem trước logo cửa hàng"
                        width={52}
                        height={52}
                        className={`r-logo-img is-${receiptStyle.logo_shape}`}
                        style={{ border: '1px solid var(--border-subtle)' }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 52,
                          height: 52,
                          borderRadius: 10,
                          border: '1px dashed var(--border-strong)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: 'var(--ink-muted)',
                          fontSize: '11px',
                        }}
                      >
                        Chưa có
                      </div>
                    )}

                    <input
                      ref={logoFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={(e) => void handleUploadLogoFile(e)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => logoFileInputRef.current?.click()}
                    >
                      <Upload size={13} aria-hidden="true" />
                      <span>Tải ảnh logo từ máy</span>
                    </button>

                    {receiptLogo && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          setActivePresetEmblem(null);
                          setReceiptLogo('');
                        }}
                      >
                        <X size={13} aria-hidden="true" />
                        <span>Xoá logo</span>
                      </button>
                    )}
                  </div>

                  <div className="field">
                    <span className="field-label">Hoặc chọn nhanh 1 trong 10 biểu tượng ngành nghề</span>
                    <div className="chip-group">
                      {PRESET_LOGO_EMBLEMS.map((em) => (
                        <button
                          key={em.key}
                          type="button"
                          className={`filter-chip${activePresetEmblem === em.key ? ' is-active' : ''}`}
                          onClick={() => handleSelectPresetEmblem(em.key)}
                        >
                          {em.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="form-grid">
                    <div className="field">
                      <span className="field-label">Khung &amp; Kích cỡ logo</span>
                      <div className="chip-group">
                        {(
                          [
                            ['rounded', 'Bo góc'],
                            ['circle', 'Hình tròn'],
                            ['square', 'Hình vuông'],
                          ] as Array<[ReceiptLogoShape, string]>
                        ).map(([shape, label]) => (
                          <button
                            key={shape}
                            type="button"
                            className={`filter-chip${receiptStyle.logo_shape === shape ? ' is-active' : ''}`}
                            onClick={() => setReceiptStyle((p) => ({ ...p, logo_shape: shape }))}
                          >
                            {label}
                          </button>
                        ))}
                        {(
                          [
                            [42, 'Nhỏ'],
                            [56, 'Vừa'],
                            [74, 'Lớn'],
                          ] as const
                        ).map(([sz, label]) => (
                          <button
                            key={sz}
                            type="button"
                            className={`filter-chip${receiptStyle.logo_size === sz ? ' is-active' : ''}`}
                            onClick={() => setReceiptStyle((p) => ({ ...p, logo_size: sz }))}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="field">
                      <span className="field-label">Lấy logo từ đường dẫn ảnh có sẵn</span>
                      <div className="copy-row">
                        <input
                          type="url"
                          className="input mono"
                          placeholder="https://tenmien.vn/logo.png"
                          value={logoUrlInput}
                          onChange={(e) => setLogoUrlInput(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={fetchingLogo || !logoUrlInput.trim()}
                          onClick={() => void handleFetchLogoUrl()}
                        >
                          <span>{fetchingLogo ? 'Đang tải...' : 'Lấy ảnh'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="form-grid">
                  <div className="field">
                    <span className="field-label">Màu chủ đạo hoá đơn</span>
                    <div className="color-swatch-row">
                      {RECEIPT_ACCENT_SWATCHES.map((sw) => (
                        <button
                          key={sw.hex}
                          type="button"
                          aria-label={`Chọn màu ${sw.label}`}
                          title={sw.label}
                          className={`color-swatch-btn${receiptStyle.accent_color.toLowerCase() === sw.hex ? ' is-active' : ''}`}
                          style={{ background: sw.hex }}
                          onClick={() => updateAccentColor(sw.hex)}
                        />
                      ))}
                      <input
                        type="color"
                        aria-label="Chọn màu tuỳ ý"
                        value={receiptStyle.accent_color}
                        onChange={(e) => updateAccentColor(e.target.value)}
                        style={{ width: 32, height: 28, padding: 1, border: '1px solid var(--border-subtle)', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}
                      />
                    </div>
                  </div>

                  <div className="field">
                    <span className="field-label">Kiểu chữ &amp; Căn lề tiêu đề</span>
                    <div className="chip-group">
                      {(
                        [
                          ['sans', 'Hiện đại'],
                          ['mono', 'Máy in bill'],
                          ['serif', 'Thanh lịch'],
                        ] as Array<[ReceiptFontStyle, string]>
                      ).map(([f, label]) => (
                        <button
                          key={f}
                          type="button"
                          className={`filter-chip${receiptStyle.font_style === f ? ' is-active' : ''}`}
                          onClick={() => setReceiptStyle((p) => ({ ...p, font_style: f }))}
                        >
                          {label}
                        </button>
                      ))}
                      {(
                        [
                          ['center', 'Căn giữa'],
                          ['left', 'Căn trái'],
                        ] as const
                      ).map(([al, label]) => (
                        <button
                          key={al}
                          type="button"
                          className={`filter-chip${effectiveAlign === al ? ' is-active' : ''}`}
                          onClick={() => setReceiptStyle((p) => ({ ...p, header_align: al }))}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="form-grid">
                  <label className="field">
                    <span className="field-label">Đường kẻ phân tách</span>
                    <select
                      className="select"
                      value={receiptStyle.divider_style}
                      onChange={(e) =>
                        setReceiptStyle((p) => ({ ...p, divider_style: e.target.value as 'auto' | ReceiptDividerStyle }))
                      }
                    >
                      <option value="auto">Tự động theo mẫu ({tplMeta.defaultDivider})</option>
                      <option value="dashed">Nét đứt (- - - -)</option>
                      <option value="dotted">Chấm tròn (. . . .)</option>
                      <option value="solid">Nét liền (————)</option>
                      <option value="double">Kẻ đôi trang trọng (════)</option>
                      <option value="ornament">Hoa văn ở giữa (— ❖ —)</option>
                    </select>
                  </label>

                  <label className="field">
                    <span className="field-label">Khẩu hiệu dưới tên cửa hàng (tuỳ chọn)</span>
                    <input
                      className="input"
                      placeholder="VD: Cà phê rang xay nguyên chất · Open 7h-22h"
                      value={receiptStyle.custom_tagline}
                      onChange={(e) => setReceiptStyle((p) => ({ ...p, custom_tagline: e.target.value }))}
                    />
                  </label>
                </div>

                <div className="field">
                  <span className="field-label">Con dấu đóng trên hoá đơn (tuỳ chọn)</span>
                  <div className="chip-group" style={{ alignItems: 'center' }}>
                    {['', 'ĐÃ THANH TOÁN', 'CHỜ THANH TOÁN', 'KHÁCH VIP'].map((st) => (
                      <button
                        key={st || 'none'}
                        type="button"
                        className={`filter-chip${receiptStyle.stamp_label === st ? ' is-active' : ''}`}
                        onClick={() => setReceiptStyle((p) => ({ ...p, stamp_label: st }))}
                      >
                        {st || 'Không đóng dấu'}
                      </button>
                    ))}
                    <input
                      className="input mono"
                      style={{ maxWidth: 190 }}
                      placeholder="Hoặc tự gõ chữ dấu..."
                      value={receiptStyle.stamp_label}
                      onChange={(e) => setReceiptStyle((p) => ({ ...p, stamp_label: e.target.value.toUpperCase().slice(0, 36) }))}
                    />
                  </div>
                </div>
              </div>
            </section>

            <section className="panel receipt-preview-wrap">
              <div className="panel-header">
                <div>
                  <h2>Xem trước mẫu hoá đơn (K80)</h2>
                  <p className="panel-sub">{tplMeta.name} · {tplMeta.shapeLabel}</p>
                </div>
                {onNavigate && enabled(prefs, 'billing') && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onNavigate('billing')}
                  >
                    <Printer size={13} aria-hidden="true" />
                    <span>Mở In hoá đơn →</span>
                  </button>
                )}
              </div>

              <div className="receipt-canvas">
                <article
                  className={`printable-receipt-sheet paper-k80 tpl-${receiptStyle.template} font-${receiptStyle.font_style} header-${effectiveAlign}`}
                  style={{ ['--r-accent' as string]: receiptStyle.accent_color }}
                >
                  <div className="r-header">
                    {receiptStyle.show_logo && receiptLogo && (
                      <div className="r-logo-wrap">
                        <img
                          src={receiptLogo}
                          alt={`Logo ${shopName.trim() || 'Pay Personal'}`}
                          width={receiptStyle.logo_size}
                          height={receiptStyle.logo_size}
                          className={`r-logo-img is-${receiptStyle.logo_shape}`}
                        />
                      </div>
                    )}
                    <div className="r-shop">{shopName.trim() || 'Pay Personal'}</div>
                    {receiptStyle.custom_tagline && <div className="r-tagline">{receiptStyle.custom_tagline}</div>}
                    {shopAddress.trim() && <div className="r-sub">{shopAddress.trim()}</div>}
                    {shopPhone.trim() && <div className="r-sub">ĐT: {shopPhone.trim()}</div>}
                  </div>

                  {effectiveDivider === 'ornament' ? (
                    <div className="r-divider-ornament" aria-hidden="true">❖</div>
                  ) : (
                    <div className={`r-divider div-${effectiveDivider}`} />
                  )}

                  <div className="r-title">HOÁ ĐƠN THANH TOÁN</div>
                  <div className="r-kv">
                    <span>Số HĐ:</span>
                    <strong className="mono">{formatBillCode(billPrefix, billSeqMode, billNextSeq)}</strong>
                  </div>
                  <div className="r-kv">
                    <span>Khách hàng:</span>
                    <span>Khách lẻ</span>
                  </div>

                  <div className={`r-divider div-${effectiveDivider}`} />

                  <table className="r-table">
                    <thead>
                      <tr>
                        <th>Tên hàng</th>
                        <th style={{ textAlign: 'center' }}>SL</th>
                        <th style={{ textAlign: 'right' }}>T.Tiền</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <div>Cà phê sữa đá</div>
                          <div className="r-item-unit mono">{formatVND(35000)}</div>
                        </td>
                        <td style={{ textAlign: 'center' }} className="mono">1</td>
                        <td style={{ textAlign: 'right' }} className="mono">{formatVND(35000)}</td>
                      </tr>
                      <tr>
                        <td>
                          <div>Bánh ngọt tươi</div>
                          <div className="r-item-unit mono">{formatVND(50000)}</div>
                        </td>
                        <td style={{ textAlign: 'center' }} className="mono">1</td>
                        <td style={{ textAlign: 'right' }} className="mono">{formatVND(50000)}</td>
                      </tr>
                    </tbody>
                  </table>

                  <div className={receiptStyle.template === 'ticket_stub' ? 'r-ticket-perf' : `r-divider div-${effectiveDivider}`} />

                  <div className="r-total-box" style={{ marginTop: 6 }}>
                    <div className="r-total-label">TỔNG CỘNG</div>
                    <div className="r-total-val mono">{formatVND(85000)}</div>
                    <div className="r-words">({amountToVietnameseWords(85000)})</div>
                    {receiptStyle.stamp_label && (
                      <div className="r-stamp-wrap">
                        <span className="r-stamp-badge">{receiptStyle.stamp_label}</span>
                      </div>
                    )}
                  </div>

                  {effectiveDivider === 'ornament' ? (
                    <div className="r-divider-ornament" aria-hidden="true">❖</div>
                  ) : (
                    <div className={`r-divider div-${effectiveDivider}`} />
                  )}
                  <div className="r-footer">{receiptFooter.trim() || 'Cảm ơn Quý khách và hẹn gặp lại!'}</div>
                </article>
              </div>
            </section>
          </div>
        )}

        {subTab === 'alerts' && (
          <>
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Nhận tin báo thu chi qua Telegram</h2>
                  <p className="panel-sub">
                    Mỗi khi có tiền vào hoặc tiền ra, Bot sẽ nhắn ngay vào Telegram cá nhân hoặc nhóm làm việc của bạn.
                  </p>
                </div>
                <span className={teleEnabled ? 'badge badge-success' : 'badge badge-neutral'}>
                  {teleEnabled ? 'Đang bật' : 'Đang tắt'}
                </span>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
                <div className="flat-well" style={{ fontSize: '13px', color: 'var(--ink-secondary)', lineHeight: 1.55 }}>
                  <strong>Cách lấy thông số trong 1 phút:</strong> Mở Telegram tìm{' '}
                  <code className="mono">@BotFather</code> → gõ <code className="mono">/newbot</code> để nhận{' '}
                  <strong>Mã bot (Bot Token)</strong> (nhớ bấm <em>Start</em> với bot vừa tạo). Sau đó mở{' '}
                  <code className="mono">@userinfobot</code> để lấy dãy số <strong>Chat ID</strong> của bạn.
                </div>

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Bật gửi tin nhắn báo biến động qua Telegram</strong>
                    <span>Tự động gửi tóm tắt số tiền, ngân hàng, mã đơn và nội dung ngay khi ghi sổ.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={teleEnabled}
                    onChange={(e) => setTeleEnabled(e.target.checked)}
                  />
                </label>

                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="tele-token-input" className="field-label">
                      Mã bot Telegram (Bot Token lấy từ @BotFather)
                    </label>
                    <div className="input-with-action">
                      <input
                        id="tele-token-input"
                        type={showTeleToken ? 'text' : 'password'}
                        className="input mono"
                        style={{ paddingRight: 36 }}
                        placeholder="VD: 7123456789:AAH..."
                        value={teleToken}
                        onChange={(e) => setTeleToken(e.target.value)}
                      />
                      <button
                        type="button"
                        className="input-trailing-btn"
                        onClick={() => setShowTeleToken((v) => !v)}
                        aria-label={showTeleToken ? 'Ẩn mã bot và Chat ID' : 'Hiện mã bot và Chat ID'}
                      >
                        {showTeleToken ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                      </button>
                    </div>
                  </div>

                  <label className="field">
                    <span className="field-label">Chat ID nhận tin (tối đa 10, cách nhau bằng dấu phẩy)</span>
                    <input
                      className="input mono"
                      placeholder="VD: 987654321, -100123456789"
                      type={showTeleToken ? 'text' : 'password'}
                      autoComplete="off"
                      value={teleChatId}
                      onChange={(e) => setTeleChatId(e.target.value)}
                    />
                  </label>
                </div>

                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={testingTele || !teleToken.trim() || !teleChatId.trim()}
                    onClick={() => void handleTestTelegram()}
                  >
                    <Send size={13} aria-hidden="true" />
                    <span>{testingTele ? 'Đang gửi thử...' : 'Lưu & Gửi tin nhắn thử vào Telegram'}</span>
                  </button>
                </div>
                <div className="field">
                  <strong>Điều khiển qua Telegram Bot</strong>
                  <p className="muted">
                    Lưu Bot Token và Chat ID trước khi kết nối. Gửi /ghinhanh 50k ăn trưa để ghi chi,
                    /homnay hoặc /thang để xem báo cáo PNG. Nội dung trả lời hiển thị cho cả nhóm.
                  </p>
                  <label className="field-label" htmlFor="telegram-users">User ID được phép ra lệnh trong nhóm</label>
                  <input id="telegram-users" className="input mono" value={telegramUsers}
                    placeholder="123456789, 987654321" onChange={e => setTelegramUsers(e.target.value)} />
                  <small className="muted">
                    Chat riêng chỉ cho phép chính chủ. Với nhóm, nhập ít nhất một ID. Chọn Kiểm tra để tải danh sách đã lưu.
                    Kết nối sẽ thay webhook và danh sách quyền hiện tại của bot.
                  </small>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button type="button" className="btn btn-sm" disabled={testingTele || !settings?.telegram_enabled ||
                      !settings.telegram_bot_token || !settings.telegram_chat_id || !teleEnabled ||
                      teleToken.trim() !== settings.telegram_bot_token || teleChatId.trim() !== settings.telegram_chat_id}
                      onClick={() => void manageBot('setup')}>Kết nối webhook</button>
                    <button type="button" className="btn btn-sm" disabled={testingTele || !settings?.telegram_bot_token}
                      onClick={() => void manageBot('info')}>Kiểm tra</button>
                    <button type="button" className="btn btn-sm" disabled={testingTele || !settings?.telegram_bot_token}
                      onClick={() => void manageBot('remove')}>Ngắt webhook</button>
                  </div>
                  {botStatus && <small role="status">{botStatus}</small>}
                </div>
              </div>
            </section>

            {/* Voice Announcer Settings (per-device, synced live) */}
            {enabled(prefs, 'voice') && <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Cấu hình Loa đọc tiền về &amp; Chuông Ting Ting (Trên thiết bị này)</h2>
                  <p className="panel-sub">
                    Thay đổi có hiệu lực ngay lập tức trên tab Loa đọc tiền về, Màn hình QR Quầy và Cổng Thu Ngân trên thiết bị đang mở.
                  </p>
                </div>
                <span className="badge badge-brand">Lưu tự động</span>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Phát chuông "Ting ting" khi có tiền về</strong>
                    <span>Âm báo ngân hàng rõ ràng, không cần file MP3 ngoài.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={voicePrefs.chimeEnabled}
                    onChange={(e) => updateVoicePrefs({ chimeEnabled: e.target.checked })}
                  />
                </label>

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Đọc thành tiếng số tiền bằng giọng Google Tiếng Việt</strong>
                    <span>Ví dụ: "Đã nhận hai trăm năm mươi nghìn đồng".</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={voicePrefs.voiceEnabled}
                    onChange={(e) => updateVoicePrefs({ voiceEnabled: e.target.checked })}
                  />
                </label>

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Chỉ đọc giao dịch tiền vào (+)</strong>
                    <span>Bỏ qua tiếng báo với các khoản chuyển đi / thanh toán ra.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={voicePrefs.creditOnly}
                    onChange={(e) => updateVoicePrefs({ creditOnly: e.target.checked })}
                  />
                </label>

                <div className="form-grid">
                  <label className="switch-row" style={{ cursor: 'pointer' }}>
                    <div className="switch-copy">
                      <strong>Đọc tên ngân hàng</strong>
                      <span>VD: "...vào Vietcombank"</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={voicePrefs.includeBank}
                      onChange={(e) => updateVoicePrefs({ includeBank: e.target.checked })}
                    />
                  </label>

                  <label className="switch-row" style={{ cursor: 'pointer' }}>
                    <div className="switch-copy">
                      <strong>Đọc mã đơn hàng</strong>
                      <span>VD: "...mã đơn DH1024"</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={voicePrefs.includeOrder}
                      onChange={(e) => updateVoicePrefs({ includeOrder: e.target.checked })}
                    />
                  </label>
                </div>

                <label className="field">
                  <span className="field-label">Cách phát giọng đọc</span>
                  <select
                    className="select"
                    value={voicePrefs.engineMode}
                    onChange={(e) => updateVoicePrefs({ engineMode: e.target.value as SpeechEngineMode })}
                  >
                    <option value="hybrid">
                      Tự động kết hợp (ưu tiên giọng rõ nhất, mất mạng vẫn đọc được)
                    </option>
                    <option value="native">
                      Giọng có sẵn trên máy (phát ngay, không cần mạng)
                    </option>
                    <option value="cloud">
                      Giọng đọc Google trực tuyến (đồng nhất mọi thiết bị)
                    </option>
                  </select>
                </label>

                <div className="form-grid">
                  <label className="field">
                    <span className="field-label">Kiểu giọng đọc Google</span>
                    <select
                      className="select"
                      value={voicePrefs.voicePreset}
                      onChange={(e) => updateVoicePrefs({ voicePreset: e.target.value })}
                    >
                      <option value="google-vi">Giọng Nữ Google chuẩn (Mặc định · Miễn phí)</option>
                      <option value="google-vi-slow">Giọng Nữ đọc chậm rõ từng số (Miễn phí)</option>
                      {edgeCapabilities?.google_tts_configured && (
                        <>
                          <option value="vi-VN-Neural2-A">Giọng Nữ tự nhiên cao cấp 1</option>
                          <option value="vi-VN-Neural2-D">Giọng Nam tự nhiên cao cấp 1</option>
                          <option value="vi-VN-Wavenet-A">Giọng Nữ truyền cảm 2</option>
                          <option value="vi-VN-Wavenet-B">Giọng Nam truyền cảm 2</option>
                        </>
                      )}
                    </select>
                  </label>

                  {(voicePrefs.engineMode === 'native' || voicePrefs.engineMode === 'hybrid') && (
                    <label className="field">
                      <span className="field-label">
                        Giọng đọc có sẵn trên máy này ({nativeVoices.length} giọng tiếng Việt)
                      </span>
                      <select
                        className="select"
                        value={voicePrefs.nativeVoiceURI}
                        onChange={(e) => updateVoicePrefs({ nativeVoiceURI: e.target.value })}
                        disabled={nativeVoices.length === 0}
                      >
                        {nativeVoices.length === 0 ? (
                          <option value="">Không tìm thấy giọng trên máy (tự dùng giọng Google)</option>
                        ) : (
                          <>
                            <option value="">Tự chọn giọng rõ nhất ({nativeVoices[0].name})</option>
                            {nativeVoices.map((v) => (
                              <option key={v.voiceURI} value={v.voiceURI}>
                                {v.name} {v.isNatural ? '★ Tự nhiên' : ''}
                              </option>
                            ))}
                          </>
                        )}
                      </select>
                    </label>
                  )}
                </div>

                <div className="form-grid">
                  <label className="field">
                    <span className="field-label">Tốc độ đọc ({voicePrefs.rate.toFixed(2)}x)</span>
                    <input
                      type="range"
                      min={0.75}
                      max={1.35}
                      step={0.05}
                      value={voicePrefs.rate}
                      onChange={(e) => updateVoicePrefs({ rate: Number(e.target.value) })}
                    />
                  </label>

                  <label className="field">
                    <span className="field-label">Cao độ giọng ({voicePrefs.pitch.toFixed(2)})</span>
                    <input
                      type="range"
                      min={0.7}
                      max={1.3}
                      step={0.05}
                      value={voicePrefs.pitch}
                      onChange={(e) => updateVoicePrefs({ pitch: Number(e.target.value) })}
                    />
                  </label>

                  <label className="field">
                    <span className="field-label">Âm lượng ({Math.round(voicePrefs.volume * 100)}%)</span>
                    <input
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.05}
                      value={voicePrefs.volume}
                      onChange={(e) => updateVoicePrefs({ volume: Number(e.target.value) })}
                    />
                  </label>
                </div>

                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={testingVoice}
                    onClick={() => void handleTestVoice()}
                  >
                    <Play size={13} aria-hidden="true" />
                    <span>{testingVoice ? 'Đang phát...' : 'Nghe thử giọng đọc hiện tại'}</span>
                  </button>
                </div>
              </div>
            </section>}
          </>
        )}

        {subTab === 'parser' && (
          <>
            <InternalTransfers />
            <ReportRules rules={reportRules} onChange={setReportRules} onSaved={rules => {
              setReportRules(rules);
              setSettings(prev => prev && { ...prev, report_exclude_rules: rules });
              onSettingsSaved?.();
            }} />
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Từ khoá nhận diện mã đơn hàng &amp; Lọc Email</h2>
                  <p className="panel-sub">
                    Giúp hệ thống tự tách đúng mã đơn (như <code className="mono">DH1024</code>, <code className="mono">NAP88</code>) từ nội dung chuyển khoản của khách.
                  </p>
                </div>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="field-label">Các tiền tố mã đơn đang nhận diện</span>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setPrefixes(['DH', 'ORD', 'PAY', 'TT'])}
                    >
                      Đặt lại mặc định
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    {prefixes.map((p) => (
                      <span
                        key={p}
                        className="badge badge-brand mono"
                        style={{ padding: '4px 8px 4px 10px', gap: 6, fontSize: '12.5px' }}
                      >
                        <span>{p}*</span>
                        <button
                          type="button"
                          onClick={() => removePrefixTag(p)}
                          aria-label={`Xoá tiền tố ${p}`}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            padding: 0,
                            display: 'inline-flex',
                            cursor: 'pointer',
                          }}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>

                  <div className="copy-row" style={{ maxWidth: 460, marginTop: 4 }}>
                    <input
                      className="input mono"
                      placeholder="Thêm tiền tố mới (VD: NAP, SHOP)..."
                      value={newPrefixInput}
                      onChange={(e) => setNewPrefixInput(e.target.value.toUpperCase())}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addPrefixTag();
                        }
                      }}
                    />
                    <button type="button" className="btn" onClick={addPrefixTag}>
                      <Plus size={14} aria-hidden="true" />
                      <span>Thêm</span>
                    </button>
                  </div>
                </div>

                <hr className="section-divider" />

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Chỉ nhận Email gửi từ các địa chỉ ngân hàng chính thức bên dưới</strong>
                    <span>Nên bật nếu bạn dùng tính năng chuyển tiếp Gmail để chặn thư rác hoặc thư giả mạo.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={strictWhitelist}
                    onChange={(e) => setStrictWhitelist(e.target.checked)}
                  />
                </label>

                {strictWhitelist && (
                  <details className="raw-details">
                    <summary>
                      <span>Xem / sửa danh sách Email ngân hàng cho phép ({parsedSenders.length} địa chỉ)</span>
                    </summary>
                    <div className="raw-details-body field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <label htmlFor="allowed-senders-textarea" className="field-label">
                          Mỗi địa chỉ Email 1 dòng
                        </label>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => setAllowedSendersText(DEFAULT_AUTHORIZED_EMAIL_SENDERS.join('\n'))}
                        >
                          Khôi phục danh sách chuẩn
                        </button>
                      </div>
                      <textarea
                        id="allowed-senders-textarea"
                        className="textarea mono"
                        rows={5}
                        value={allowedSendersText}
                        onChange={(e) => setAllowedSendersText(e.target.value)}
                      />
                    </div>
                  </details>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Trí tuệ nhân tạo (Lọc tin rác &amp; Soi ảnh Bill / Menu)</h2>
                  <p className="panel-sub">
                    Dùng Workers AI miễn phí sẵn có của Cloudflare hoặc gắn API AI riêng chuẩn OpenAI-compatible (Gemini, OpenAI, OpenRouter, Groq, Proxy...).
                  </p>
                </div>
                <span className={aiFallbackEnabled ? 'badge badge-success' : 'badge badge-neutral'}>
                  {!aiFallbackEnabled
                    ? 'Đang tắt'
                    : aiProvider === 'openai_compatible'
                      ? 'API riêng (OpenAI-compatible)'
                      : 'Cloudflare AI Free'}
                </span>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Bật AI chống nhận nhầm thông báo rác / nhắc hoá đơn</strong>
                    <span>Chỉ kích hoạt khi gặp tin nhắn lạ hoặc mập mờ; tin ngân hàng chuẩn vẫn chạy tức thì 0ms.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={aiFallbackEnabled}
                    onChange={(e) => setAiFallbackEnabled(e.target.checked)}
                  />
                </label>

                <div className="field">
                  <span className="field-label">Nguồn xử lý AI (cho cả Lọc tin nhắn &amp; Soi ảnh Bill / Quét Menu)</span>
                  <div className="segmented" role="radiogroup" aria-label="Nguồn xử lý AI">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={aiProvider === 'workers_ai'}
                      className={aiProvider === 'workers_ai' ? 'is-active' : ''}
                      onClick={() => setAiProvider('workers_ai')}
                    >
                      Cloudflare Workers AI (Miễn phí 10k Neurons/ngày)
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={aiProvider === 'openai_compatible'}
                      className={aiProvider === 'openai_compatible' ? 'is-active' : ''}
                      onClick={() => setAiProvider('openai_compatible')}
                    >
                      API AI Riêng (OpenAI-compatible)
                    </button>
                  </div>
                </div>

                {aiProvider === 'workers_ai' ? (
                  <div className="form-grid">
                    <label className="field">
                      <span className="field-label">Model Cloudflare Workers AI</span>
                      <input className="input" list="workers-ai-models" value={aiModel} onChange={(e) => setAiModel(e.target.value)} />
                      <datalist id="workers-ai-models">
                        {AI_MODEL_OPTIONS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                        {!AI_MODEL_OPTIONS.some((m) => m.value === aiModel) && (
                          <option value={aiModel}>{aiModel}</option>
                        )}
                      </datalist>
                    </label>
                    <label className="field"><span className="field-label">AI timeout (ms)</span><input className="input" type="number" min={1000} max={60000} value={aiTuning.ai_timeout_ms} onChange={e => setAiTuning(v => ({ ...v, ai_timeout_ms: Number(e.target.value) }))} /></label>
                    <label className="field"><span className="field-label">Max output tokens</span><input className="input" type="number" min={128} max={4096} value={aiTuning.ai_max_tokens} onChange={e => setAiTuning(v => ({ ...v, ai_max_tokens: Number(e.target.value) }))} /></label>
                    <label className="field"><span className="field-label">Regex AI timeout (ms)</span><input className="input" type="number" min={1000} max={60000} value={aiTuning.ai_regex_timeout_ms} onChange={e => setAiTuning(v => ({ ...v, ai_regex_timeout_ms: Number(e.target.value) }))} /></label>
                    <label className="field"><span className="field-label">JSON mode</span><input type="checkbox" checked={aiTuning.ai_json_mode} onChange={e => setAiTuning(v => ({ ...v, ai_json_mode: e.target.checked }))} /></label>

                    <div className="field">
                      <span className="field-label">Trạng thái binding trên Worker</span>
                      <div className="flat-well" style={{ padding: '9px 12px', fontSize: '13px' }}>
                        {edgeCapabilities?.ai_bound
                          ? 'Đã sẵn sàng (miễn phí 10.000 Neurons/ngày)'
                          : 'Chưa gắn binding AI (bạn có thể chuyển sang API AI Riêng)'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="field">
                      <span className="field-label">Chọn nhanh nhà cung cấp (tự điền Base URL &amp; Model gợi ý)</span>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {OPENAI_PROVIDER_PRESETS.map((preset) => {
                          const isSelected =
                            preset.id === 'custom'
                              ? activeAiPreset.id === 'custom'
                              : sameOriginLoose(preset.baseUrl, aiCustomBaseUrl);
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className={isSelected ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                              onClick={() => handleApplyAiPreset(preset)}
                            >
                              <span>{preset.label}</span>
                              {preset.badge && (
                                <span
                                  style={{
                                    fontSize: '10.5px',
                                    opacity: 0.85,
                                    marginLeft: 2,
                                  }}
                                >
                                  · {preset.badge}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                      <span className="field-hint">{activeAiPreset.keyHint}</span>
                    </div>

                    <div className="form-grid">
                      <label className="field">
                        <span className="field-label">Base URL (chuẩn OpenAI-compatible)</span>
                        <input
                          type="url"
                          className="input mono"
                          placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
                          value={aiCustomBaseUrl}
                          onChange={(e) => setAiCustomBaseUrl(e.target.value)}
                        />
                        <span className="field-hint mono" style={{ wordBreak: 'break-all' }}>
                          {resolvedPreviewEndpoint
                            ? `→ Tự gọi tới: ${resolvedPreviewEndpoint}`
                            : 'Nhập URL gốc (tự động gắn /v1/chat/completions nếu chưa có)'}
                        </span>
                      </label>

                      <div className="field">
                        <span className="field-label">
                          API Key {settings?.ai_custom_has_key && aiCustomApiKey.includes('••••') ? '(đang dùng khoá đã lưu)' : ''}
                        </span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            type={showCustomAiKey || aiCustomApiKey.includes('••••') ? 'text' : 'password'}
                            className="input mono"
                            placeholder="sk-... / AIza... / gsk_... (để trống nếu proxy không cần key)"
                            value={aiCustomApiKey}
                            onChange={(e) => setAiCustomApiKey(e.target.value)}
                            autoComplete="new-password"
                          />
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              if (aiCustomApiKey.includes('••••')) {
                                setAiCustomApiKey('');
                                setShowCustomAiKey(true);
                              } else {
                                setShowCustomAiKey((prev) => !prev);
                              }
                            }}
                            title={aiCustomApiKey.includes('••••') ? 'Nhập khoá mới' : showCustomAiKey ? 'Ẩn khoá' : 'Hiện khoá'}
                            aria-label={showCustomAiKey ? 'Ẩn API Key' : 'Hiện API Key'}
                          >
                            {showCustomAiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                          {aiCustomApiKey && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => {
                                setAiCustomApiKey('');
                                setShowCustomAiKey(false);
                              }}
                              title="Xoá API Key"
                            >
                              Xoá
                            </button>
                          )}
                        </div>
                        <span className="field-hint">
                          Khoá được lưu an toàn trong D1 và tự động che bớt khi hiển thị lại trên trình duyệt.
                        </span>
                      </div>
                    </div>

                    <div className="form-grid">
                      <div className="field">
                        <span className="field-label">Tên Model chính (Lọc tin nhắn &amp; chữ)</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            type="text"
                            list="openai-compat-model-list"
                            className="input mono"
                            placeholder="VD: gemini-2.5-flash, gpt-4o-mini..."
                            value={aiCustomTextModel}
                            onChange={(e) => setAiCustomTextModel(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={loadingAiModels || !aiCustomBaseUrl.trim()}
                            onClick={() => void handleFetchAiModels()}
                            title="Gọi GET /models để lấy danh sách model thật từ API của bạn"
                          >
                            <RefreshCw size={13} className={loadingAiModels ? 'spin-icon' : undefined} aria-hidden="true" />
                            <span>{loadingAiModels ? 'Đang lấy...' : 'Lấy DS Model'}</span>
                          </button>
                        </div>
                        <datalist id="openai-compat-model-list">
                          {modelSuggestions.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                        {fetchedAiModels.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                            {fetchedAiModels.slice(0, 8).map((m) => (
                              <button
                                key={m}
                                type="button"
                                className={aiCustomTextModel === m ? 'btn btn-sm btn-primary mono' : 'btn btn-sm mono'}
                                onClick={() => setAiCustomTextModel(m)}
                              >
                                {m}
                              </button>
                            ))}
                            {fetchedAiModels.length > 8 && (
                              <span className="field-hint">+{fetchedAiModels.length - 8} model khác trong ô gợi ý</span>
                            )}
                          </div>
                        )}
                      </div>

                      <label className="field">
                        <span className="field-label">Model Vision đọc ảnh Bill &amp; Menu (tuỳ chọn)</span>
                        <input
                          type="text"
                          list="openai-compat-model-list"
                          className="input mono"
                          placeholder="Để trống = dùng chung Model chính ở bên trái"
                          value={aiCustomVisionModel}
                          onChange={(e) => setAiCustomVisionModel(e.target.value)}
                        />
                        <span className="field-hint">
                          Gemini / GPT-4o-mini đã hỗ trợ sẵn ảnh nên có thể để trống; chỉ điền nếu model chính không đọc được ảnh.
                        </span>
                      </label>
                    </div>

                    <label className="switch-row" style={{ cursor: 'pointer' }}>
                      <div className="switch-copy">
                        <strong>Tự động dự phòng bằng Cloudflare Workers AI miễn phí khi API riêng lỗi</strong>
                        <span>Nếu API riêng hết hạn mức hoặc chậm quá 6.5s, hệ thống tự chuyển qua Workers AI để không gián đoạn đơn hàng.</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={aiWorkersFallback}
                        onChange={(e) => setAiWorkersFallback(e.target.checked)}
                      />
                    </label>

                    <label className="switch-row" style={{ cursor: 'pointer' }}>
                      <div className="switch-copy">
                        <strong>Cảnh báo qua Telegram khi API AI riêng gặp lỗi</strong>
                        <span>
                          Áp dụng khi phân loại giao dịch và tạo Regex. Cần bật Telegram và cấu hình Bot Token, Chat ID.
                          Mỗi phiên Worker gửi tối đa một tin mỗi phút đến Chat ID đầu tiên, kể cả khi đã tắt dự phòng.
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={aiFallbackTelegramNotify}
                        onChange={(e) => setAiFallbackTelegramNotify(e.target.checked)}
                      />
                    </label>
                  </div>
                )}

                <hr className="section-divider" />

                <div className="field">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="field-label">Chạy thử AI với dữ liệu đang nhập (không cần lưu trước)</span>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {AI_SAMPLE_MESSAGES.map((sample) => (
                        <button
                          key={sample.label}
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setAiTestSender(sample.sender);
                            setAiTestText(sample.text);
                          }}
                        >
                          {sample.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                    <input
                      type="text"
                      className="input"
                      placeholder="Người gửi (VD: TPBank)"
                      value={aiTestSender}
                      onChange={(e) => setAiTestSender(e.target.value)}
                    />
                    <input
                      type="text"
                      className="input"
                      placeholder="Nội dung thông báo cần kiểm tra..."
                      value={aiTestText}
                      onChange={(e) => setAiTestText(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={testingAi || !aiTestText.trim()}
                      onClick={() => void handleTestAi()}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      <span>{testingAi ? 'Đang phân tích...' : 'Chạy thử AI ngay'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={savingAiConfig}
                      onClick={() => void handleSaveAiConfig()}
                    >
                      <Save size={13} aria-hidden="true" />
                      <span>{savingAiConfig ? 'Đang lưu...' : 'Lưu cấu hình AI'}</span>
                    </button>
                  </div>
                  {aiTestResult && (
                    <div className="flat-well" style={{ marginTop: 8, fontSize: '13px', lineHeight: 1.55 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <strong>Kết quả:</strong>
                        {aiTestResult.parsed.is_transaction ? (
                          <span className="amount-credit">
                            Giao dịch ({aiTestResult.parsed.transaction_type}) · {formatVND(aiTestResult.parsed.amount)} ·{' '}
                            {aiTestResult.parsed.bank_name}
                          </span>
                        ) : (
                          <span className="badge badge-neutral">Bỏ qua (không phải biến động số dư)</span>
                        )}
                        <span className="badge badge-brand">{aiProviderLabel(aiTestResult.provider)}</span>
                        {aiTestResult.model && <span className="badge badge-neutral mono">{aiTestResult.model}</span>}
                        {typeof aiTestResult.latency_ms === 'number' && (
                          <span className="badge badge-neutral mono">{aiTestResult.latency_ms}ms</span>
                        )}
                      </div>
                      {aiTestResult.ai_reason && (
                        <div style={{ color: 'var(--ink-secondary)', marginTop: 4 }}>
                          Giải thích AI: {aiTestResult.ai_reason}
                        </div>
                      )}
                      {aiTestResult.ai_error && (
                        <div style={{ color: 'var(--danger, #b91c1c)', marginTop: 4 }}>
                          Chi tiết lỗi API: {aiTestResult.ai_error}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </>
        )}

        {subTab === 'security' && (
          <>
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Đăng nhập quản trị</h2>
                  <p className="panel-sub">
                    Quản lý passkey, mật khẩu và tài khoản Google được phép đăng nhập.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={authMethod && authMethod !== 'password' ? 'badge badge-success' : 'badge badge-brand'}>
                    Đang đăng nhập: {authMethodLabel(authMethod)}
                  </span>
                  {(userEmail || accessEmail) && (
                    <span className="badge badge-neutral mono">{userEmail || accessEmail}</span>
                  )}
                </div>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <PasskeySettings defaultName={summarizeUserAgent(navigator.userAgent)} />
                <hr className="section-divider" />
                <div
                  className="flat-well"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                    padding: '11px 14px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <Lock size={16} style={{ flexShrink: 0, color: 'var(--brand-ink)' }} aria-hidden="true" />
                    <div style={{ fontSize: '13px' }}>
                      <strong>Nguồn mật khẩu quản trị: </strong>
                      {passwordSource === 'env' ? (
                        <span>Biến môi trường <code className="mono">ADMIN_PASSWORD</code> (đã khoá chỉnh sửa trên web)</span>
                      ) : passwordSource === 'custom' ? (
                        <span>Mật khẩu tuỳ chỉnh (PBKDF2 SHA-256 trong D1)</span>
                      ) : (
                        <span>Mật khẩu khởi tạo tự động (có thể đổi sang mật khẩu riêng bên dưới)</span>
                      )}
                    </div>
                  </div>
                  <span className={passwordSource === 'env' ? 'badge badge-neutral' : 'badge badge-success'}>
                    {passwordSource === 'env' ? 'Khoá bởi env' : passwordSource === 'custom' ? 'PBKDF2' : 'Khởi tạo'}
                  </span>
                </div>

                {passwordSource === 'env' ? (
                  <div className="notice notice-info" style={{ marginBottom: 0, flexDirection: 'column', gap: 10 }}>
                    <span style={{ fontSize: '13px', lineHeight: 1.5 }}>
                      Mật khẩu đang được cố định bởi secret <code className="mono">ADMIN_PASSWORD</code> trên máy chủ Cloudflare Workers. Bạn có thể đổi sang mật khẩu mới (kể cả khi quên mật khẩu cũ) hoặc xoá secret để mở lại chức năng đổi mật khẩu trên web:
                    </span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                      <div className="copy-row" style={{ width: '100%' }}>
                        <input
                          readOnly
                          className="input mono"
                          value="pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal"
                          aria-label="Lệnh đổi ADMIN_PASSWORD"
                        />
                        <CopyButton
                          value="pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal"
                          label="lệnh đặt lại ADMIN_PASSWORD"
                          text="Chép"
                          size="sm"
                        />
                      </div>
                      <div className="copy-row" style={{ width: '100%' }}>
                        <input
                          readOnly
                          className="input mono"
                          value="pnpm exec wrangler secret delete ADMIN_PASSWORD --name pay-personal"
                          aria-label="Lệnh xoá ADMIN_PASSWORD để mở khoá đổi trên web"
                        />
                        <CopyButton
                          value="pnpm exec wrangler secret delete ADMIN_PASSWORD --name pay-personal"
                          label="lệnh xoá ADMIN_PASSWORD"
                          text="Chép"
                          size="sm"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '13.5px', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <KeyRound size={15} aria-hidden="true" />
                        <span>Đổi mật khẩu quản trị</span>
                      </strong>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setShowAdminPwFields((v) => !v)}
                      >
                        {showAdminPwFields ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        <span>{showAdminPwFields ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}</span>
                      </button>
                    </div>

                    <div className="form-grid-3">
                      <label className="field">
                        <span className="field-label">Mật khẩu hiện tại</span>
                        <input
                          type={showAdminPwFields ? 'text' : 'password'}
                          className="input"
                          autoComplete="current-password"
                          placeholder="Nhập mật khẩu đang dùng..."
                          value={currentPasswordInput}
                          onChange={(e) => setCurrentPasswordInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleChangePassword();
                            }
                          }}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Mật khẩu mới (tối thiểu 8 ký tự)</span>
                        <input
                          type={showAdminPwFields ? 'text' : 'password'}
                          className="input"
                          autoComplete="new-password"
                          placeholder="Tối thiểu 8 ký tự..."
                          value={newPasswordInput}
                          onChange={(e) => setNewPasswordInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleChangePassword();
                            }
                          }}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Xác nhận mật khẩu mới</span>
                        <input
                          type={showAdminPwFields ? 'text' : 'password'}
                          className="input"
                          autoComplete="new-password"
                          placeholder="Nhập lại mật khẩu mới..."
                          value={confirmPasswordInput}
                          onChange={(e) => setConfirmPasswordInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleChangePassword();
                            }
                          }}
                        />
                      </label>
                    </div>

                    {passwordError && (
                      <div role="alert" className="notice notice-danger" style={{ marginBottom: 0, padding: '9px 12px' }}>
                        <span style={{ fontSize: '13px', fontWeight: 500 }}>{passwordError}</span>
                      </div>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span className="field-hint">
                          Sau khi đổi mật khẩu, phiên đang mở được giữ lại và các thiết bị khác sẽ tự động đăng xuất.
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          style={{ padding: '2px 8px', height: 26, fontSize: '12px' }}
                          aria-expanded={showForgotCurrentPwHelp}
                          aria-controls="settings-forgot-password-guide"
                          onClick={() => setShowForgotCurrentPwHelp((v) => !v)}
                        >
                          {showForgotCurrentPwHelp ? 'Ẩn hướng dẫn reset' : 'Quên mật khẩu hiện tại?'}
                        </button>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={changingPassword || !currentPasswordInput || !newPasswordInput || !confirmPasswordInput}
                        onClick={() => void handleChangePassword()}
                      >
                        <KeyRound size={14} aria-hidden="true" />
                        <span>{changingPassword ? 'Đang cập nhật...' : 'Đổi mật khẩu quản trị'}</span>
                      </button>
                    </div>

                    {showForgotCurrentPwHelp && (
                      <div
                        id="settings-forgot-password-guide"
                        className="flat-well"
                        style={{
                          padding: '12px 14px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          fontSize: '12.5px',
                          lineHeight: 1.5,
                        }}
                      >
                        <strong style={{ fontSize: '13px' }}>
                          Hướng dẫn đổi / đặt lại mật khẩu khi quên mật khẩu hiện tại
                        </strong>
                        <div>
                          <div style={{ fontWeight: 600, marginBottom: 4 }}>
                            Cách 1 — Ghi đè nhanh bằng Cloudflare Secret (Terminal hoặc Dashboard → Variables and Secrets):
                          </div>
                          <div className="copy-row" style={{ width: '100%' }}>
                            <input
                              readOnly
                              className="input mono"
                              value="pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal"
                              aria-label="Lệnh đặt lại ADMIN_PASSWORD"
                            />
                            <CopyButton
                              value="pnpm exec wrangler secret put ADMIN_PASSWORD --name pay-personal"
                              label="lệnh đặt lại ADMIN_PASSWORD"
                              text="Chép"
                              size="sm"
                            />
                          </div>
                        </div>
                        <div>
                          <div style={{ fontWeight: 600, marginBottom: 4 }}>
                            Cách 2 — Đặt mật khẩu tạm trong D1 Console (giữ chế độ đổi mật khẩu trên Web PBKDF2):
                          </div>
                          <div style={{ color: 'var(--ink-muted)', marginBottom: 6 }}>
                            Vào <strong>Cloudflare Dashboard → Storage &amp; Databases → D1 → pay-personal-db → Console</strong>, chạy lệnh SQL bên dưới để đặt mật khẩu tạm{' '}
                            <code className="mono">MatKhauTam_2026!</code> rồi nhập vào ô <strong>Mật khẩu hiện tại</strong> ở trên:
                          </div>
                          <div className="copy-row" style={{ width: '100%' }}>
                            <input
                              readOnly
                              className="input mono"
                              value="DELETE FROM settings WHERE key = 'admin_password_hash'; INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('generated_admin_password', 'MatKhauTam_2026!', datetime('now')), ('generated_admin_password_claimed', 'true', datetime('now'));"
                              aria-label="Lệnh SQL đặt lại mật khẩu tạm trong D1"
                            />
                            <CopyButton
                              value="DELETE FROM settings WHERE key = 'admin_password_hash'; INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('generated_admin_password', 'MatKhauTam_2026!', datetime('now')), ('generated_admin_password_claimed', 'true', datetime('now'));"
                              label="câu lệnh SQL đặt lại mật khẩu"
                              text="Chép"
                              size="sm"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <hr className="section-divider" />

                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Bật đăng nhập bằng Google (Google Identity Services)</strong>
                    <span>Cho phép mở trang quản trị bằng tài khoản Google có email thuộc danh sách cho phép bên dưới.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={googleAuthEnabled}
                    onChange={(e) => setGoogleAuthEnabled(e.target.checked)}
                  />
                </label>

                <div className="form-grid">
                  <label className="field">
                    <span className="field-label">Google OAuth Client ID</span>
                    <input
                      className="input mono"
                      placeholder="1234567890-abc....apps.googleusercontent.com"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                    />
                    <span className="field-hint">
                      Có thể bỏ trống nếu đã cấu hình qua biến môi trường <code className="mono">GOOGLE_CLIENT_ID</code>.
                    </span>
                  </label>

                  <label className="field">
                    <span className="field-label">
                      Email quản trị được phép đăng nhập ({parsedAdminAllowedEmails.length} email)
                    </span>
                    <textarea
                      className="textarea mono"
                      rows={3}
                      placeholder={'ban@gmail.com\nquanly@cuahang.vn'}
                      value={adminAllowedEmailsText}
                      onChange={(e) => setAdminAllowedEmailsText(e.target.value)}
                    />
                    <span className="field-hint">
                      Mỗi dòng 1 email hoặc ngăn cách bằng dấu phẩy (tự ghép cùng <code className="mono">ADMIN_ALLOWED_EMAILS</code> nếu có).
                    </span>
                  </label>
                </div>

                <details className="raw-details">
                  <summary>
                    <span>Hướng dẫn lấy Google OAuth Client ID (không cần Redirect URI)</span>
                  </summary>
                  <div className="raw-details-body" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)', lineHeight: 1.6 }}>
                    <ol style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                      <li>Mở Google Cloud Console &rarr; <strong>APIs &amp; Services &rarr; Credentials</strong> &rarr; <strong>Create Credentials &rarr; OAuth client ID</strong> (loại <strong>Web application</strong>).</li>
                      <li>
                        Tại mục <strong>Authorized JavaScript origins</strong>, thêm domain hiện tại:{' '}
                        <code className="mono">{typeof window !== 'undefined' ? window.location.origin : 'https://your-domain'}</code>.
                      </li>
                      <li>
                        Không cần điền Authorized redirect URIs vì Pay Personal xác thực trực tiếp bằng <strong>Google ID Token (RS256 JWKS)</strong> ngay trên trang đăng nhập.
                      </li>
                      <li>Dán Client ID và thêm ít nhất 1 email vào danh sách cho phép, rồi bấm <strong>Lưu cài đặt</strong> bên dưới.</li>
                    </ol>
                  </div>
                </details>
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Thiết bị đang đăng nhập ({adminSessions.length})</h2>
                  <p className="panel-sub">
                    Theo dõi các phiên trình duyệt đang có quyền quản trị và thu hồi ngay thiết bị lạ hoặc không còn sử dụng.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={loadingAdminSessions}
                    onClick={() => void loadAdminSessions()}
                  >
                    <RefreshCw size={13} className={loadingAdminSessions ? 'spin-icon' : ''} aria-hidden="true" />
                    <span>Làm mới</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={revokingOtherSessions || adminSessions.filter((s) => !s.is_current).length === 0}
                    onClick={() => void handleRevokeOtherAdminSessions()}
                  >
                    <LogOut size={13} aria-hidden="true" />
                    <span>{revokingOtherSessions ? 'Đang đăng xuất...' : 'Đăng xuất mọi thiết bị khác'}</span>
                  </button>
                </div>
              </div>

              <div className="panel-body">
                {adminSessions.length === 0 ? (
                  <div className="empty-state" style={{ padding: '22px 14px' }}>
                    <div className="empty-state-icon" aria-hidden="true">
                      <Laptop size={18} />
                    </div>
                    <h3>Chưa ghi nhận phiên đăng nhập nào</h3>
                    <p style={{ marginBottom: 0 }}>
                      {loadingAdminSessions
                        ? 'Đang tải danh sách thiết bị đang hoạt động...'
                        : 'Các phiên đăng nhập bằng mật khẩu, passkey hoặc Google sẽ hiển thị tại đây.'}
                    </p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Thiết bị / Trình duyệt</th>
                          <th>Phương thức</th>
                          <th>Địa chỉ IP</th>
                          <th>Hoạt động gần nhất</th>
                          <th className="align-right">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {adminSessions.map((session) => {
                          const isRevoking = revokingAdminSessionId === session.id;
                          return (
                            <tr key={session.id}>
                              <td>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                  <strong title={session.user_agent || undefined}>
                                    {summarizeUserAgent(session.user_agent)}
                                  </strong>
                                  {session.is_current && (
                                    <span className="badge badge-success">Thiết bị này</span>
                                  )}
                                </div>
                                {session.user_email && (
                                  <div className="mono" style={{ fontSize: '12px', color: 'var(--ink-muted)', marginTop: 2 }}>
                                    {session.user_email}
                                  </div>
                                )}
                              </td>
                              <td>
                                <span className={session.auth_method !== 'password' ? 'badge badge-success' : 'badge badge-brand'}>
                                  {authMethodLabel(session.auth_method)}
                                </span>
                              </td>
                              <td className="mono" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }}>
                                {maskSessionIp(session.ip_address)}
                              </td>
                              <td className="mono" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }}>
                                {formatSessionTime(session.last_used_at)}
                              </td>
                              <td className="align-right">
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  disabled={isRevoking}
                                  onClick={() => void handleRevokeAdminSession(session.id)}
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                  <span>{isRevoking ? 'Đang thu hồi...' : 'Thu hồi'}</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Chia sẻ biến động cho Nhân viên / Thu ngân (Ẩn số dư gốc)</h2>
                  <p className="panel-sub">
                    Cấp riêng 1 link cho nhân viên xem tiền vào (+) theo thời gian thực, bật loa đọc tiền và tạo QR quầy mà không lộ số dư tài khoản hay chi tiêu cá nhân.
                  </p>
                </div>
                <span className={staffViewerEnabled ? 'badge badge-success' : 'badge badge-neutral'}>
                  {staffViewerEnabled ? 'Đang bật' : 'Đang tắt'}
                </span>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <label className="switch-row" style={{ cursor: 'pointer' }}>
                  <div className="switch-copy">
                    <strong>Bật cổng Thu Ngân riêng (/staff/...)</strong>
                    <span>Chống giả mạo bill chuyển khoản: thu ngân chỉ thấy tiền vào và không thể sửa hay xoá sổ.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={staffViewerEnabled}
                    onChange={(e) => setStaffViewerEnabled(e.target.checked)}
                  />
                </label>

                <div className="field">
                  <span className="field-label">Đường dẫn mở trên máy Thu ngân / Quầy</span>
                  <div className="copy-row">
                    <input
                      readOnly
                      type="password"
                      aria-label="Đường dẫn thu ngân"
                      className="input mono"
                      value={
                        settings?.staff_viewer_token
                          ? `${typeof window !== 'undefined' ? window.location.origin : ''}/staff/${settings.staff_viewer_token}`
                          : ''
                      }
                    />
                    <CopyButton
                      value={
                        settings?.staff_viewer_token
                          ? `${typeof window !== 'undefined' ? window.location.origin : ''}/staff/${settings.staff_viewer_token}`
                          : ''
                      }
                      label="Link Thu Ngân"
                      text="Chép Link"
                    />
                    {confirmRotate !== 'staff_token' ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setConfirmRotate('staff_token')}
                        title="Đổi link thu ngân mới"
                      >
                        <RotateCw size={14} aria-hidden="true" />
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={rotating}
                          onClick={() => void handleRotate('staff_token')}
                        >
                          Đổi link?
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => setConfirmRotate(null)}>
                          Huỷ
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="field">
                  <span className="field-label">
                    Lọc ngân hàng cho Thu ngân xem (bỏ chọn hết = xem tất cả ngân hàng)
                  </span>
                  <div className="chip-group">
                    {VIETQR_BANKS.slice(0, 12).map((b) => {
                      const active = staffAllowedBanks.includes(b.code);
                      return (
                        <button
                          key={b.code}
                          type="button"
                          className={`filter-chip${active ? ' is-active' : ''}`}
                          onClick={() =>
                            setStaffAllowedBanks((prev) =>
                              prev.includes(b.code) ? prev.filter((c) => c !== b.code) : [...prev, b.code],
                            )
                          }
                        >
                          <Users size={11} aria-hidden="true" />
                          <span>{b.shortName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Khoá bảo mật kết nối điện thoại</h2>
                  <p className="panel-sub">
                    Nếu nghi ngờ bị lộ mã kết nối, bạn có thể bấm nút tạo mã mới bất kỳ lúc nào.
                  </p>
                </div>
              </div>

              <div className="panel-body">
                <div className="form-grid">
                  <div className="field">
                    <span className="field-label">Mã kết nối điện thoại (dùng cho iPhone / Android)</span>
                    <div className="copy-row">
                      <div className="input-with-action" style={{ flex: 1 }}>
                        <input
                          readOnly
                          className="input mono"
                          style={{ paddingRight: 34 }}
                          value={displayApiKey}
                          aria-label="Mã kết nối điện thoại"
                        />
                        <button
                          type="button"
                          className="input-trailing-btn"
                          onClick={() => setShowApiKey((v) => !v)}
                          aria-label={showApiKey ? 'Ẩn mã kết nối' : 'Hiện mã kết nối'}
                        >
                          {showApiKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        </button>
                      </div>
                      <CopyButton value={settings?.ingest_api_key || ''} label="mã kết nối điện thoại" text="Chép" />
                      {confirmRotate !== 'api_key' ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setConfirmRotate('api_key')}
                          title="Đổi mã kết nối mới"
                        >
                          <RotateCw size={14} aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={rotating}
                            onClick={() => void handleRotate('api_key')}
                          >
                            Đổi mã mới?
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setConfirmRotate(null)}
                          >
                            Huỷ
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="field">
                    <span className="field-label">Mã chữ ký bảo mật (dành cho phần mềm riêng)</span>
                    <div className="copy-row">
                      <div className="input-with-action" style={{ flex: 1 }}>
                        <input
                          readOnly
                          className="input mono"
                          style={{ paddingRight: 34 }}
                          value={displayHmac}
                          aria-label="Mã chữ ký bảo mật"
                        />
                        <button
                          type="button"
                          className="input-trailing-btn"
                          onClick={() => setShowHmac((v) => !v)}
                          aria-label={showHmac ? 'Ẩn mã chữ ký bảo mật' : 'Hiện mã chữ ký bảo mật'}
                        >
                          {showHmac ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        </button>
                      </div>
                      <CopyButton value={settings?.ingest_hmac_secret || ''} label="mã chữ ký bảo mật" text="Chép" />
                      {confirmRotate !== 'hmac' ? (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setConfirmRotate('hmac')}
                          title="Đổi sang mã bảo mật mới"
                        >
                          <RotateCw size={14} aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={rotating}
                            onClick={() => void handleRotate('hmac')}
                          >
                            Đổi mã mới?
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setConfirmRotate(null)}
                          >
                            Huỷ
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Trạng thái bảo vệ &amp; Hoạt động</h2>
                  <p className="panel-sub">
                    Theo dõi tốc độ xử lý, nhận thông báo trực tiếp và lớp bảo vệ tài khoản của bạn.
                  </p>
                </div>
                <span className="badge badge-brand">
                  <Shield size={12} aria-hidden="true" />
                  <span>Đang bảo vệ</span>
                </span>
              </div>
              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="flat-well" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Bot size={18} aria-hidden="true" />
                    <div>
                      <strong style={{ fontSize: '13.5px' }}>Trợ lý AI quản lý cửa hàng</strong>
                      <div style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                        Quản lý mã kết nối, phân quyền xem/tạo đơn và dùng thử các lệnh AI cho Claude, Cursor, Antigravity.
                      </div>
                    </div>
                  </div>
                  {onNavigate && (
                    <button type="button" className="btn btn-sm" onClick={() => onNavigate('mcp')}>
                      <Bot size={13} aria-hidden="true" />
                      <span>Mở Trợ lý AI quản lý →</span>
                    </button>
                  )}
                </div>

                <div className="ledger-table">
                  <div className="ledger-cell">
                    <span className="ledger-label">Tối ưu tốc độ phản hồi</span>
                    <div className="ledger-val">
                      <span className="badge badge-success">Đã bật</span>
                    </div>
                  </div>
                  <div className="ledger-cell">
                    <span className="ledger-label">Nhận thông báo tiền về tức thì</span>
                    <div className="ledger-val">
                      <span className={edgeCapabilities?.realtime_bound ? 'badge badge-success' : 'badge badge-neutral'}>
                        {edgeCapabilities?.realtime_bound ? 'Đang hoạt động' : 'Chưa bật'}
                      </span>
                    </div>
                  </div>
                  <div className="ledger-cell">
                    <span className="ledger-label">Chống dò mật khẩu tự động</span>
                    <div className="ledger-val">
                      <span className={edgeCapabilities?.turnstile_configured ? 'badge badge-success' : 'badge badge-neutral'}>
                        {edgeCapabilities?.turnstile_configured
                          ? 'Đang bật ô xác minh'
                          : 'Chưa bật xác minh bổ sung'}
                      </span>
                    </div>
                  </div>
                  <div className="ledger-cell">
                    <span className="ledger-label">Bảo vệ đăng nhập hai lớp</span>
                    <div className="ledger-val">
                      <span className={edgeCapabilities?.access_configured ? 'badge badge-success' : 'badge badge-neutral'}>
                        {edgeCapabilities?.access_configured
                          ? accessEmail
                            ? `Đang bật (${accessEmail})`
                            : 'Đang bật'
                          : 'Dùng mật khẩu quản lý'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {subTab !== 'data' && subTab !== 'advanced' && !personalizing && <div className="sticky-save-bar">
          <span
            style={{
              fontSize: '13px',
              color: isDirty ? 'var(--brand-ink)' : 'var(--ink-muted)',
              fontWeight: isDirty ? 600 : 500,
            }}
          >
            {isDirty
              ? 'Bạn có thay đổi chưa lưu — bấm Lưu cài đặt để đồng bộ ngay.'
              : 'Tất cả cài đặt hệ thống đã được lưu đồng bộ.'}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {isDirty && settings && (
              <button
                type="button"
                className="btn"
                onClick={() => applyLoaded(settings)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Hoàn tác</span>
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} aria-hidden="true" />
              <span>{saving ? 'Đang lưu...' : 'Lưu cài đặt'}</span>
            </button>
          </div>
        </div>}
      </form>
    </div>
  );
}
