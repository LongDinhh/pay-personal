import { fetchWithRetry } from './fetch-with-retry';
import {
  startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import type { CreateDebtInput, CreateDebtPaymentInput, DebtRecord, DebtSummary, UpdateDebtInput } from '../shared/types';
import type { StoredMail } from '../shared/mail';
import type {
  AdminAuthMethod,
  AdminPasskey,
  AdminPasswordSource,
  AdminSessionRecord,
  AiGeneratedRuleOutcome,
  AiProviderMode,
  AiTestMode,
  AppSettings,
  BankAccountRecord,
  KnownAccountOption,
  CatalogFieldMapping,
  CatalogItem,
  DashboardSummary,
  EdgeCapabilities,
  HalftonePreset,
  InboundEventRecord,
  McpOauthClientRecord,
  McpOauthSessionRecord,
  McpToolGroupId,
  NotificationPipelineStages,
  OrderLineItem,
  ParsedTransactionResult,
  ParserAiStatus,
  PaymentLinkRecord,
  PublicLegalInfo,
  PublicPaymentCheckout,
  ReceiptVerificationResult,
  ScannedMenuResult,
  SystemDiagnosticsSnapshot,
  SystemVersionStatus,
  TransactionRecord,
  TransactionTagRecord,
  ReportExcludeRule,
  UpdateTransactionInput,
  UniversalParsedTransaction,
  UniversalParserConfig,
  UniversalParserEngineResult,
  UniversalParserRule,
  UniversalParserSample,
  WebhookDeliveryRecord,
  WebhookRule,
} from '../shared/types';

import type { OpenApiKeyRecord, OpenApiKeysMeta, OpenApiScope } from '../shared/open-api';
import { recordClientError } from './error-tracker';

export type {
  AdminAuthMethod,
  AdminPasswordSource,
  AdminSessionRecord,
  McpOauthClientRecord,
  McpToolGroupId,
  OpenApiKeyRecord,
  OpenApiKeysMeta,
  OpenApiScope,
};

export type AppSettingsWithOtter = AppSettings;

export class UnauthorizedError extends Error {
  constructor(message = 'Phiên đăng nhập hết hạn') {
    super(message);
  }
}

let onUnauthorizedCallback: ((path: string) => void) | null = null;

export function setOnUnauthorized(cb: ((path: string) => void) | null) {
  onUnauthorizedCallback = cb;
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const isDiagnostics = path.startsWith('/api/system/diagnostics');
  let res: Response;
  try {
    res = await fetchWithRetry(path, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init?.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Blob)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError') && !isDiagnostics) {
      recordClientError({
        kind: 'network',
        source: path,
        message: err instanceof Error ? err.message : 'Network request failed',
      });
    }
    throw err;
  }

  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    onUnauthorizedCallback?.(path);
    throw new UnauthorizedError();
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = (data as { error?: string }).error || `Lỗi HTTP ${res.status}`;
    if (res.status >= 500 && !isDiagnostics) {
      recordClientError({
        kind: 'api_5xx',
        status: res.status,
        source: path,
        message: errMsg,
      });
    }
    throw new Error(errMsg);
  }
  return data as T;
}

export const api = {
  // ── Quản lý Vay / Nợ (Debts & Loans) ───────────────────────────────────────
  listDebts: (params?: { direction?: string; status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.direction) qs.set('direction', params.direction);
    if (params?.status) qs.set('status', params.status);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ items: DebtRecord[]; summary: DebtSummary }>(`/api/debts${suffix}`);
  },

  exportDebtsCsvUrl: (params?: { direction?: string; status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.direction) qs.set('direction', params.direction);
    if (params?.status) qs.set('status', params.status);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/api/debts/export.csv${suffix}`;
  },

  getDebt: (id: number) => requestJson<DebtRecord>(`/api/debts/${id}`),

  createDebt: (payload: CreateDebtInput) =>
    requestJson<DebtRecord>('/api/debts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDebt: (id: number, payload: UpdateDebtInput) =>
    requestJson<DebtRecord>(`/api/debts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteDebt: (id: number) =>
    requestJson<{ ok: boolean; id: number }>(`/api/debts/${id}`, {
      method: 'DELETE',
    }),

  addDebtPayment: (debtId: number, payload: CreateDebtPaymentInput) =>
    requestJson<DebtRecord>(`/api/debts/${debtId}/payments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteDebtPayment: (debtId: number, paymentId: number) =>
    requestJson<DebtRecord>(`/api/debts/${debtId}/payments/${paymentId}`, {
      method: 'DELETE',
    }),

  authMe: () =>
    requestJson<{
      authenticated: boolean;
      preferences?: import('../shared/preferences').Preferences;
      access_email?: string | null;
      auth_method?: AdminAuthMethod | null;
      user_email?: string | null;
      password_source?: AdminPasswordSource;
      google_auth_enabled?: boolean;
      google_client_id?: string | null;
      app_title: string;
      password_configured: boolean;
      generated_admin_password: string | null;
      turnstile_site_key?: string | null;
      edge_capabilities?: EdgeCapabilities;
    }>('/api/auth/me', { cache: 'no-store' }),

  claimBootstrapPassword: () =>
    requestJson<{ ok: boolean; claimed: boolean }>('/api/auth/claim-bootstrap', {
      method: 'POST',
      body: '{}',
    }),

  login: (password: string, turnstileToken?: string) =>
    requestJson<{ ok: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password, turnstile_token: turnstileToken || undefined }),
    }),

  loginWithGoogle: (credential: string, turnstileToken?: string) =>
    requestJson<{ ok: boolean; email?: string }>('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential, turnstile_token: turnstileToken || undefined }),
    }),

  loginWithPasskey: async (turnstileToken?: string) => {
    const optionsJSON = await requestJson<PublicKeyCredentialRequestOptionsJSON>(
      '/api/auth/passkeys/login/options', { method: 'POST', body: '{}' },
    );
    const credential = await startAuthentication({ optionsJSON });
    return requestJson<{ ok: boolean }>('/api/auth/passkeys/login/verify', {
      method: 'POST',
      body: JSON.stringify({ challenge: optionsJSON.challenge, credential, turnstile_token: turnstileToken }),
    });
  },

  listPasskeys: () => requestJson<{ data: AdminPasskey[] }>('/api/auth/passkeys', { cache: 'no-store' }),

  addPasskey: async (name: string) => {
    const optionsJSON = await requestJson<PublicKeyCredentialCreationOptionsJSON>(
      '/api/auth/passkeys/register/options', { method: 'POST', body: '{}' },
    );
    const credential = await startRegistration({ optionsJSON });
    return requestJson<{ data: AdminPasskey[] }>('/api/auth/passkeys/register/verify', {
      method: 'POST',
      body: JSON.stringify({ challenge: optionsJSON.challenge, credential, name }),
    });
  },

  deletePasskey: (id: number) =>
    requestJson<{ data: AdminPasskey[] }>(`/api/auth/passkeys/${id}`, { method: 'DELETE' }),

  changePassword: (currentPassword: string, newPassword: string) =>
    requestJson<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    }),

  listAdminSessions: () =>
    requestJson<{ data: AdminSessionRecord[] }>('/api/auth/sessions'),

  revokeAdminSession: (id: number) =>
    requestJson<{ ok: boolean; data?: AdminSessionRecord[] }>(`/api/auth/sessions/${id}`, {
      method: 'DELETE',
    }),

  revokeOtherAdminSessions: () =>
    requestJson<{ ok: boolean; revoked?: number }>('/api/auth/sessions/revoke-others', {
      method: 'POST',
    }),

  logout: () =>
    requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  dashboard: () => requestJson<{ data: DashboardSummary }>('/api/dashboard'),

  createTransaction: (payload: {
    transaction_type: 'credit' | 'debit';
    amount: number;
    bank_code?: string;
    bank_name?: string;
    account_number?: string | null;
    description?: string;
    transaction_date?: string;
    sender_name?: string | null;
    exclude_from_report?: boolean;
  }) =>
    requestJson<{ ok: boolean; data: TransactionRecord }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listKnownAccounts: () => requestJson<{ data: KnownAccountOption[] }>('/api/known-accounts'),

  listTransactions: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return requestJson<{ data: TransactionRecord[]; total: number; page: number; limit: number }>(
      `/api/transactions?${qs.toString()}`,
    );
  },

  getTransaction: (id: number) =>
    requestJson<{ data: TransactionRecord }>(`/api/transactions/${id}`),

  updateTransaction: (id: number, payload: UpdateTransactionInput) =>
    requestJson<{ ok: boolean; data: TransactionRecord }>(`/api/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listTransactionTags: () =>
    requestJson<{ data: TransactionTagRecord[] }>('/api/transaction-tags'),

  createTransactionTag: (payload: { name: string; color?: string }) =>
    requestJson<{ data: TransactionTagRecord }>('/api/transaction-tags', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteTransactionTag: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/transaction-tags/${id}`, { method: 'DELETE' }),

  setTransactionTags: (txId: number, tagIds: number[]) =>
    requestJson<{ ok: boolean; data: TransactionTagRecord[] }>(`/api/transactions/${txId}/tags`, {
      method: 'PUT',
      body: JSON.stringify({ tag_ids: tagIds }),
    }),

  bulkTagTransactions: (ids: number[], tagId: number, action: 'add' | 'remove' = 'add') =>
    requestJson<{ ok: boolean; updated: number }>('/api/transactions/bulk-tag', {
      method: 'POST',
      body: JSON.stringify({ ids, tag_id: tagId, action }),
    }),

  deleteTransaction: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/transactions/${id}`, { method: 'DELETE' }),

  bulkDeleteTransactions: (ids: number[]) =>
    requestJson<{ ok: boolean; deleted: number }>('/api/transactions/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  retryTransactionWebhook: (id: number) =>
    requestJson<{ ok: boolean; data: TransactionRecord }>(`/api/transactions/${id}/retry`, {
      method: 'POST',
    }),

  exportTransactionsCsv: async (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, v);
    }
    const res = await fetchWithRetry(`/api/transactions/export.csv?${qs.toString()}`, {
      credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('Không thể xuất CSV');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `giao-dich-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  listInboundEvents: (
    params: {
      channel?: string;
      status?: string;
      box?: 'inbox' | 'spam';
      q?: string;
      limit?: number;
      offset?: number;
      view?: 'summary' | 'full';
    } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.channel) qs.set('channel', params.channel);
    if (params.status) qs.set('status', params.status);
    if (params.box) qs.set('box', params.box);
    if (params.q) qs.set('q', params.q);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    if (params.view) qs.set('view', params.view);
    return requestJson<{ data: InboundEventRecord[] }>(`/api/inbound-events?${qs.toString()}`);
  },

  getInboundEvent: (id: number) =>
    requestJson<{ data: InboundEventRecord; mail: StoredMail | null; webhook_payload?: string | null }>(
      `/api/inbound-events/${id}`,
    ),

  deleteInboundEvent: (id: number, deleteTransaction = false) =>
    requestJson<{ ok: boolean; deleted_transactions?: number }>(
      `/api/inbound-events/${id}${deleteTransaction ? '?delete_transaction=1' : ''}`,
      { method: 'DELETE' },
    ),

  bulkDeleteInboundEvents: (payload: {
    ids?: number[];
    channel?: string;
    status?: string;
    all?: boolean;
    box?: 'inbox' | 'spam';
    q?: string;
    delete_transaction?: boolean;
  }) =>
    requestJson<{ ok: boolean; deleted: number; deleted_transactions?: number }>('/api/inbound-events/bulk-delete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  bulkReparseInboundEvents: (ids: number[]) =>
    requestJson<{
      ok: boolean;
      total: number;
      processed: number;
      skipped: number;
      duplicate: number;
      already_linked: number;
      failed: number;
    }>('/api/inbound-events/bulk-reparse', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  markInboundEventSpam: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/inbound-events/${id}/mark-spam`, { method: 'POST' }),

  reparseInboundEvent: (id: number) =>
    requestJson<{
      ok: boolean;
      status: string;
      message: string;
      used_ai: boolean;
      transaction?: TransactionRecord | null;
    }>(`/api/inbound-events/${id}/reparse`, { method: 'POST' }),

  dismissInboundEvent: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/inbound-events/${id}/dismiss`, { method: 'POST' }),

  listWebhooks: () => requestJson<{ data: WebhookRule[] }>('/api/webhooks'),

  createWebhook: (payload: Partial<WebhookRule>) =>
    requestJson<{ data: WebhookRule }>('/api/webhooks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWebhook: (id: number, payload: Partial<WebhookRule>) =>
    requestJson<{ data: WebhookRule }>(`/api/webhooks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteWebhook: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/webhooks/${id}`, { method: 'DELETE' }),

  testWebhook: (id: number, overrides?: Record<string, unknown>) =>
    requestJson<{
      data: {
        ok: boolean;
        status: number | null;
        response_time_ms: number;
        response_body: string;
        request_headers: Record<string, string>;
        payload: unknown;
        error?: string;
      };
    }>(`/api/webhooks/${id}/test`, {
      method: 'POST',
      body: JSON.stringify(overrides || {}),
    }),

  listDeliveries: (status?: string) =>
    requestJson<{ data: WebhookDeliveryRecord[] }>(
      `/api/deliveries${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  retryDelivery: (id: number) =>
    requestJson<{ data: WebhookDeliveryRecord }>(`/api/deliveries/${id}/retry`, {
      method: 'POST',
    }),

  listOpenApiKeys: () =>
    requestJson<{ data: OpenApiKeyRecord[]; meta: OpenApiKeysMeta }>('/api/open-api/keys'),

  createOpenApiKey: (payload: {
    name: string;
    scopes: OpenApiScope[];
    allowed_banks?: string[];
    order_prefixes?: string[];
    allowed_origins?: string[];
    allow_sensitive?: boolean;
  }) =>
    requestJson<{ data: OpenApiKeyRecord; raw_key: string }>('/api/open-api/keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateOpenApiKey: (
    id: number,
    payload: Partial<{
      name: string;
      scopes: OpenApiScope[];
      allowed_banks: string[];
      order_prefixes: string[];
      allowed_origins: string[];
      allow_sensitive: boolean;
      is_active: boolean;
    }>,
  ) =>
    requestJson<{ data: OpenApiKeyRecord }>(`/api/open-api/keys/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteOpenApiKey: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/open-api/keys/${id}`, { method: 'DELETE' }),

  testOpenApiKeyEvent: (id: number, payload?: { amount?: number; order_code?: string }) =>
    requestJson<{ ok: boolean; delivered_sockets: number; event: Record<string, unknown> }>(
      `/api/open-api/keys/${id}/test-event`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      },
    ),

  listBankAccounts: () => requestJson<{ data: BankAccountRecord[] }>('/api/bank-accounts'),

  createBankAccount: (payload: {
    bank_code: string;
    account_number: string;
    account_holder: string;
    default_prefix?: string;
    aliases?: string[] | string;
    is_default?: boolean;
  }) =>
    requestJson<{ data: BankAccountRecord[] }>('/api/bank-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateBankAccount: (
    id: number,
    payload: {
      aliases: string[] | string;
    },
  ) =>
    requestJson<{ data: BankAccountRecord[] }>(`/api/bank-accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  setDefaultBankAccount: (id: number) =>
    requestJson<{ data: BankAccountRecord[] }>(`/api/bank-accounts/${id}/default`, { method: 'POST' }),
  deleteBankAccount: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/bank-accounts/${id}`, { method: 'DELETE' }),

  getSettings: () => requestJson<{ data: AppSettingsWithOtter }>('/api/settings'),

  updateSettings: (patch: Partial<AppSettingsWithOtter>) =>
    requestJson<{ data: AppSettingsWithOtter }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  applyReportExcludeRules: (rules: ReportExcludeRule[], before?: number) =>
    requestJson<{ ok: boolean; data: { matched: number; updated: number; before: number | null } }>(
      '/api/settings/report-exclude-apply',
      {
        method: 'POST',
        body: JSON.stringify({ rules, before }),
      },
    ),

  rotateKeys: (target: 'api_key' | 'hmac' | 'both' | 'staff_token' | 'mcp_key') =>
    requestJson<{ data: AppSettingsWithOtter }>('/api/settings/rotate-keys', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),

  callMcpRpc: (rpcBody: Record<string, unknown>) =>
    requestJson<Record<string, unknown>>('/api/mcp', {
      method: 'POST',
      body: JSON.stringify(rpcBody),
    }),

  listMcpOauthSessions: () =>
    requestJson<{ data: McpOauthSessionRecord[] }>('/api/mcp/oauth/sessions'),

  revokeMcpOauthSession: (id: number) =>
    requestJson<{ ok: boolean; data: McpOauthSessionRecord[] }>(`/api/mcp/oauth/sessions/${id}`, {
      method: 'DELETE',
    }),

  listMcpOauthClients: () =>
    requestJson<{ data: McpOauthClientRecord[] }>('/api/mcp/oauth/clients'),

  createMcpOauthClient: (payload: {
    client_name: string;
    redirect_uris: string[];
    token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  }) =>
    requestJson<{ data: McpOauthClientRecord; client_secret?: string }>('/api/mcp/oauth/clients', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMcpOauthClient: (clientId: string) =>
    requestJson<{ ok: boolean }>(`/api/mcp/oauth/clients/${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
    }),

  autoBindEmailDomain: (payload: {
    domain: string;
    local_part?: string;
    catch_all?: boolean;
    worker_name?: string;
    api_token?: string;
    backup_forward_to?: string;
  }) =>
    requestJson<{
      data: {
        zone_id: string;
        zone_name: string;
        domain: string;
        email_address: string;
        worker_name: string;
        mode: 'catch_all' | 'created' | 'updated';
        dns_status: string;
        rule_id: string;
        settings: AppSettings;
      };
    }>('/api/email-routing/auto-bind', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listPaymentLinks: (status?: string) =>
    requestJson<{ data: PaymentLinkRecord[] }>(
      `/api/payment-links${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  createPaymentLink: (payload: {
    title: string;
    order_code?: string;
    customer_name?: string;
    expected_amount: number;
    discount?: number;
    items?: OrderLineItem[];
    bank_code: string;
    account_number: string;
    account_holder: string;
    expires_in_minutes?: number | null;
  }) =>
    requestJson<{ data: PaymentLinkRecord }>('/api/payment-links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  cancelPaymentLink: (id: number) =>
    requestJson<{ data: PaymentLinkRecord }>(`/api/payment-links/${id}/cancel`, { method: 'POST' }),

  deletePaymentLink: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/payment-links/${id}`, { method: 'DELETE' }),

  saveHalftonePreset: (preset: HalftonePreset) =>
    requestJson<{ ok: boolean; preset: HalftonePreset; presets: HalftonePreset[] }>('/api/halftone/preset', {
      method: 'POST',
      body: JSON.stringify(preset),
    }),

  deleteHalftonePreset: (presetId: string) =>
    requestJson<{ ok: boolean; presets: HalftonePreset[] }>(`/api/halftone/preset/${encodeURIComponent(presetId)}`, {
      method: 'DELETE',
    }),

  getPublicPayLink: (slug: string) =>
    requestJson<{ data: PublicPaymentCheckout }>(`/api/public/pay/${encodeURIComponent(slug)}`),

  getPublicLegal: () =>
    requestJson<{ data: PublicLegalInfo }>('/api/public/legal'),

  getStaffFeed: (staffToken: string) =>
    requestJson<{
      data: {
        app_title: string;
        allowed_banks: string[];
        bank_accounts: BankAccountRecord[];
        transactions: TransactionRecord[];
      };
    }>(`/api/staff/feed?staff_token=${encodeURIComponent(staffToken)}`),

  getCatalogItems: () =>
    requestJson<{
      data: {
        items: CatalogItem[];
        remote_count: number;
        preset_count: number;
        api_configured: boolean;
        catalog_mapping?: CatalogFieldMapping;
        source_error: string | null;
      };
    }>('/api/catalog/items'),

  testCatalogApi: (payload: {
    url?: string;
    api_key?: string;
    mapping?: Partial<CatalogFieldMapping>;
    raw_json?: string;
  }) =>
    requestJson<{
      data: {
        items: CatalogItem[];
        count: number;
        detected_array_paths: string[];
        sample_keys: string[];
        raw_sample: Record<string, unknown>[];
      };
    }>('/api/catalog/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  fetchLogoAsDataUrl: (url: string) =>
    requestJson<{
      data: {
        data_url: string;
      };
    }>('/api/settings/fetch-logo', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  telegramWebhook: (action: 'setup' | 'info' | 'remove', users: string) =>
    requestJson<{ data: { active: boolean; users?: string[]; pending?: number } }>(
      action === 'info' ? '/api/telegram/webhook-info' : `/api/telegram/${action}-webhook`,
      action === 'info' ? {} : { method: 'POST', body: JSON.stringify({ allowed_users: users }) },
    ),
  testTelegram: () =>
    requestJson<{ data: { ok: boolean; description?: string } }>('/api/settings/test-telegram', {
      method: 'POST',
    }),

  testAi: (payload?: {
    text?: string;
    sender?: string;
    subject?: string;
    draft_ai?: {
      ai_provider?: AiProviderMode;
      ai_model?: string;
      ai_timeout_ms?: number;
      ai_max_tokens?: number;
      ai_json_mode?: boolean;
      ai_regex_timeout_ms?: number;
      ai_custom_base_url?: string;
      ai_custom_api_key?: string;
      ai_custom_text_model?: string;
      ai_custom_vision_model?: string;
      ai_workers_fallback?: boolean;
      ai_fallback_telegram_notify?: boolean;
    };
  }) =>
    requestJson<{
      data: {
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
      };
    }>('/api/settings/test-ai', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  fetchAiModels: (payload: { base_url: string; api_key?: string }) =>
    requestJson<{
      data: {
        models: string[];
        models_url: string;
      };
    }>('/api/settings/ai-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  simulateJson: (payload: {
    mode: 'email' | 'webhook';
    commit: boolean;
    from?: string;
    subject?: string;
    text?: string;
    html?: string;
    webhook_payload?: Record<string, unknown>;
  }) =>
    requestJson<{
      data: {
        status: string;
        message?: string;
        parsed?: ParsedTransactionResult;
        transaction?: TransactionRecord;
      };
    }>('/api/sandbox/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  simulateRawEml: (buffer: ArrayBuffer, commit: boolean) =>
    requestJson<{
      data: {
        status: string;
        message?: string;
        parsed?: ParsedTransactionResult;
        transaction?: TransactionRecord;
      };
    }>(`/api/sandbox/simulate?commit=${commit ? 'true' : 'false'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'message/rfc822' },
      body: buffer,
    }),

  getVapidPublicKey: () =>
    requestJson<{ data: { public_key: string } }>('/api/push/vapid-public-key'),

  subscribeWebPush: (subscription: PushSubscriptionJSON) =>
    requestJson<{ ok: boolean }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),

  unsubscribeWebPush: (endpoint: string) =>
    requestJson<{ ok: boolean; removed: boolean }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  sendTestWebPush: () =>
    requestJson<{ data: { sent: number; failed: number; pruned: number } }>('/api/push/test', {
      method: 'POST',
    }),

  verifyTransferReceipt: (payload: {
    image_data_url: string;
    expected_order_code?: string;
    expected_amount?: number;
  }) =>
    requestJson<{ data: ReceiptVerificationResult }>('/api/vision/verify-receipt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanMenuImage: (image_data_url: string) =>
    requestJson<{ data: ScannedMenuResult }>('/api/vision/scan-menu', {
      method: 'POST',
      body: JSON.stringify({ image_data_url }),
    }),

  getSystemVersion: (force = false) =>
    requestJson<{ data: SystemVersionStatus }>(
      force ? '/api/system/version?force=1' : '/api/system/version',
    ),

  getSystemDiagnostics: () =>
    requestJson<{ data: SystemDiagnosticsSnapshot }>('/api/system/diagnostics', {
      cache: 'no-store',
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(2500)
        : undefined,
    }),

  getParserConfig: () =>
    requestJson<{
      data: UniversalParserConfig;
      presets: Array<Partial<UniversalParserRule>>;
      owner_id: string;
      ai_status?: ParserAiStatus;
    }>('/api/parser/config'),

  saveParserConfig: (payload: Partial<UniversalParserConfig>) =>
    requestJson<{ data: UniversalParserConfig }>('/api/parser/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  createParserRule: (rule: Record<string, unknown>) =>
    requestJson<{ data: UniversalParserRule }>('/api/parser/rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),

  updateParserRule: (id: string, rule: Record<string, unknown>) =>
    requestJson<{ data: UniversalParserRule }>(`/api/parser/rules/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(rule),
    }),

  toggleParserRule: (id: string, enabled?: boolean) =>
    requestJson<{ data: UniversalParserRule }>(
      `/api/parser/rules/${encodeURIComponent(id)}/toggle`,
      {
        method: 'POST',
        body: JSON.stringify(enabled === undefined ? {} : { enabled }),
      },
    ),

  restoreParserRuleVersion: (id: string, version: number) =>
    requestJson<{ data: UniversalParserRule }>(
      `/api/parser/rules/${encodeURIComponent(id)}/restore-version`,
      {
        method: 'POST',
        body: JSON.stringify({ version }),
      },
    ),

  deleteParserRule: (id: string) =>
    requestJson<{ success: boolean }>(`/api/parser/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  createParserSample: (sample: {
    name: string;
    source: string;
    sender?: string;
    rawMessage: string;
    expectedAmount?: number | null;
  }) =>
    requestJson<{ data: UniversalParserSample }>('/api/parser/samples', {
      method: 'POST',
      body: JSON.stringify(sample),
    }),

  deleteParserSample: (id: string) =>
    requestJson<{ success: boolean }>(`/api/parser/samples/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testParser: (payload: {
    payload?: unknown;
    raw_message?: string;
    source?: string;
    sender?: string;
    subject?: string;
    ai_mode?: AiTestMode;
    use_ai?: boolean;
    draft_rule?: Record<string, unknown> | null;
    commit?: boolean;
  }) =>
    requestJson<{
      data: {
        status: string;
        message?: string;
        duplicate?: boolean;
        transaction?: TransactionRecord | null;
        engine: UniversalParserEngineResult;
        normalized?: UniversalParsedTransaction;
        legacy_parsed: ParsedTransactionResult;
        stages?: NotificationPipelineStages;
        ai_prompts?: {
          classifier_system: string;
          classifier_user: string;
          rule_generator: string;
        };
      };
    }>('/api/parser/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  generateParserRuleWithAi: (payload: {
    sample_text: string;
    source?: string;
    sender?: string;
    save?: boolean;
  }) =>
    requestJson<{ data: AiGeneratedRuleOutcome }>('/api/parser/ai-generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getParserLogs: (params?: { channel?: string; status?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.status) qs.set('status', params.status);
    if (params?.limit) qs.set('limit', String(params.limit));
    const qStr = qs.toString();
    return requestJson<{ data: InboundEventRecord[] }>(
      qStr ? `/api/parser/logs?${qStr}` : '/api/parser/logs',
    );
  },
};

async function staffRequestJson<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithRetry(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Staff-Token': token,
      ...(init?.headers || {}),
    },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((payload as { error?: string }).error || `Lỗi ${res.status}`);
  }
  return payload as T;
}

export const staffApi = {
  getVapidPublicKey: (token: string) =>
    staffRequestJson<{ data: { public_key: string } }>('/api/push/vapid-public-key', token),

  subscribeWebPush: (token: string, subscription: PushSubscriptionJSON) =>
    staffRequestJson<{ ok: boolean }>('/api/push/subscribe', token, {
      method: 'POST',
      body: JSON.stringify(subscription),
    }),

  unsubscribeWebPush: (token: string, endpoint: string) =>
    staffRequestJson<{ ok: boolean; removed: boolean }>('/api/push/unsubscribe', token, {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  verifyTransferReceipt: (
    token: string,
    payload: {
      image_data_url: string;
      expected_order_code?: string;
      expected_amount?: number;
    },
  ) =>
    staffRequestJson<{ data: ReceiptVerificationResult }>('/api/staff/verify-receipt', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
