import {
  decideInternalTransfer, getAccountGroups, listInternalTransfers, reconcileInternalTransfers,
  saveAccountGroup, updateReportVisibility,
} from './internal-transfers';
import { discoverWorkersModels } from './ai-model-registry';
import { resolveAiTuning, validateAiTuning, validateWorkersModel, validateAiFallbackModels } from '../shared/ai-config';
import { publicEndpoint } from './direct-webhooks';
import { findBank, VIETQR_BANKS } from '../shared/banks';
import {
  CATALOG_MAPPING_PRESETS,
  type CatalogInspectionResult,
  inspectCatalogPayload,
  normalizeCatalogPayload,
  parseQuickMenuLines,
  RECEIPT_TEMPLATE_IDS,
  sanitizeCatalogMapping,
  sanitizeReceiptStyle,
} from '../shared/catalog';
import {
  buildDefaultHalftoneArtGrid,
  bytesToBase64,
  CANONICAL_HALFTONE_GRID_W,
  normalizeColorMode,
  normalizeDitherMethod,
  packDarkBits,
  parseHexRgb,
  sanitizeHalftonePreset,
} from '../shared/halftone';
import { getMcpWidgetHtml, MCP_APP_MIME, MCP_WIDGET_URIS } from '../shared/mcp-widgets';
import { parseStoredMail } from '../shared/mail';
import type {
  AiProviderMode,
  AiTestMode,
  AppSettings,
  BankAccountRecord,
  BillSeqMode,
  CatalogFieldMapping,
  CatalogItem,
  HalftoneColorMode,
  HalftoneDitherMethod,
  HalftonePreset,
  McpToolGroupId,
  OrderLineItem,
  PaymentLinkRecord,
  QrStudioTemplate,
  ReceiptDividerStyle,
  ReceiptFontStyle,
  ReceiptLogoShape,
  ReceiptStyleConfig,
  ReceiptTemplateId,
  TransactionRecord,
  UniversalParserConfig,
  UniversalParserRule,
  UniversalParserRuleVersion,
  UniversalParserSample,
  WebhookRule,
} from '../shared/types';
import {
  buildAiRuleGeneratorPrompt,
  compileTemplateToRegex,
  filterConfigForOwner,
  MAX_PREVIOUS_RULE_VERSIONS,
  parseAiGeneratedParserPayload,
  sanitizeOwnerId,
  sanitizeSourceName,
  sanitizeUniversalParserRuleInput,
  UNIVERSAL_PARSER_PRESETS,
  validateSafeRegex,
} from '../shared/universal-parser';
import { buildVietQRImageUrl, formatVND, generateVietQRPayload, normalizeAccountNumber } from '../shared/vietqr';
import { amountToVietnameseWords } from '../shared/vn-speech';
import {
  buildParserAiStatus,
  classifyWithWorkersAi,
  generateRegexRuleWithWorkersAi,
  isAiRuntimeAvailable,
} from './ai-classifier';
import {
  fetchOpenAiCompatibleModels,
  resolveOpenAiEndpoints,
  resolveOriginBoundSecret,
  resolveSubmittedAiApiKey,
} from './openai-compat';
import { verifyTransferReceiptImage, VisionInputError } from './vision';
import { fetchRemoteCatalogPayload, loadMergedCatalog } from './catalog-fetcher';
import { sha256Hex, timingSafeEqualStr } from './crypto';
import {
  cancelPaymentLink,
  checkLoginRateLimit,
  consumeActionRateLimit,
  createPaymentLink,
  createWebhook,
  ensureSchema,
  getDashboardSummary,
  getSettings,
  getTransactionDetail,
  getUniversalParserConfig,
  getWebhookById,
  invalidateBankAccountsCache,
  invalidateDashboardCache,
  listBankAccounts,
  listDeliveries,
  listInboundEvents,
  listPaymentLinks,
  listTransactions,
  listWebhooks,
  mapPaymentLinkRow,
  mapTransactionRow,
  recordLoginFailure,
  saveUniversalParserConfig,
  updateSettings,
  updateWebhook,
} from './db';
import {
  assertAllowedWebhookUrl,
  normalizeWebhookMethod,
  retryTransactionDeliveries,
  sendTestWebhook,
} from './dispatcher';
import type { Env } from './env';
import { splitNotificationBatch } from './parser';
import { evaluateNotificationPipeline, ingestUniversalPayload, ingestWebhookJson } from './pipeline';
import { renderVietQrPng } from './qr-png';
import {
  broadcastRealtimePaymentLink,
  broadcastRealtimeTransactionUpdate,
  revokeStaffRealtimeSockets,
  scheduleRealtimeWakeup,
  syncRealtimeAlarmFromDb,
} from './realtime';
import { deleteStaffPushSubscriptions } from './web-push';

const SUPPORTED_MCP_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
const MAX_BATCH_SIZE = 20;
const MAX_MCP_BYTES = 256 * 1024;
const MCP_SERVER_INSTRUCTIONS =
  'Pay Personal MCP (VietQR, VND, SePay, Regex & Workers AI). VND uses integers. Order codes: uppercase alphanumeric (e.g. DH1024). QR/links require shop bank_accounts allowlist. Read: get_dashboard_summary, list_transactions, check_order_payment, generate_vietqr, parse_bank_message, get_regex_and_ai_config. Write: create_payment_link, ingest_notification, manage_regex_rules, manage_workers_ai, update_shop_settings.';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  _meta?: Record<string, unknown>;
}

interface McpResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  _meta?: Record<string, unknown>;
}

export interface PublicHalftonePresetSummary {
  preset_id: string;
  name: string;
  dither: HalftoneDitherMethod;
  color_mode: HalftoneColorMode;
  fg: string;
  bg: string;
  created_at: string;
}

export interface PublicMcpSettingsView {
  shop_name: string;
  shop_phone: string;
  shop_address: string;
  receipt_footer: string;
  qr_subtitle: string;
  qr_preset_tags: string[];
  order_prefixes: string[];
  bill_prefix: string;
  bill_seq_mode: BillSeqMode;
  bill_next_seq: number;
  receipt_style: ReceiptStyleConfig;
  has_receipt_logo: boolean;
  halftone_presets: PublicHalftonePresetSummary[];
  catalog_api_url: string;
  has_catalog_api_key: boolean;
  catalog_mapping: CatalogFieldMapping;
  catalog_preset_count: number;
  strict_email_whitelist: boolean;
  allowed_email_senders: string[];
  telegram_enabled: boolean;
  has_telegram_bot_token: boolean;
  telegram_chat_id: string;
  ai_fallback_enabled: boolean;
  ai_model: string;
  ai_timeout_ms?: number;
  ai_max_tokens?: number;
  ai_json_mode?: boolean;
  ai_regex_timeout_ms?: number;
  ai_fallback_models?: string[];
  ai_provider: AiProviderMode;
  ai_custom_base_url: string;
  has_ai_custom_api_key: boolean;
  ai_custom_text_model: string;
  ai_custom_vision_model: string;
  ai_workers_fallback: boolean;
  staff_viewer_enabled: boolean;
  staff_allowed_banks: string[];
  mcp_enabled: boolean;
  mcp_allow_write: boolean;
  can_write: boolean;
  inbound_email_address: string;
  email_backup_forward_to: string;
}

function summarizeHalftonePreset(p: HalftonePreset): PublicHalftonePresetSummary {
  return {
    preset_id: p.preset_id,
    name: p.name,
    dither: p.dither,
    color_mode: p.color_mode,
    fg: p.fg,
    bg: p.bg,
    created_at: p.created_at,
  };
}

function toPublicMcpSettings(s: AppSettings, canWrite = s.mcp_allow_write): PublicMcpSettingsView {
  return {
    shop_name: s.shop_name,
    shop_phone: s.shop_phone,
    shop_address: s.shop_address,
    receipt_footer: s.receipt_footer,
    qr_subtitle: s.qr_subtitle,
    qr_preset_tags: s.qr_preset_tags,
    order_prefixes: s.order_prefixes,
    bill_prefix: s.bill_prefix,
    bill_seq_mode: s.bill_seq_mode,
    bill_next_seq: s.bill_next_seq,
    receipt_style: s.receipt_style,
    has_receipt_logo: Boolean(s.receipt_logo),
    halftone_presets: s.halftone_presets.map(summarizeHalftonePreset),
    catalog_api_url: s.catalog_api_url,
    has_catalog_api_key: Boolean(s.catalog_api_key),
    catalog_mapping: s.catalog_mapping,
    catalog_preset_count: s.catalog_preset_items.length,
    strict_email_whitelist: s.strict_email_whitelist,
    allowed_email_senders: s.allowed_email_senders,
    telegram_enabled: s.telegram_enabled,
    has_telegram_bot_token: Boolean(s.telegram_bot_token),
    telegram_chat_id: s.telegram_chat_id,
    ai_fallback_enabled: s.ai_fallback_enabled,
    ai_model: s.ai_model,
    ...resolveAiTuning(s),
    ai_fallback_models: s.ai_fallback_models ?? [],
    ai_provider: s.ai_provider,
    ai_custom_base_url: s.ai_custom_base_url,
    has_ai_custom_api_key: Boolean(s.ai_custom_api_key),
    ai_custom_text_model: s.ai_custom_text_model,
    ai_custom_vision_model: s.ai_custom_vision_model,
    ai_workers_fallback: s.ai_workers_fallback,
    staff_viewer_enabled: s.staff_viewer_enabled,
    staff_allowed_banks: s.staff_allowed_banks,
    mcp_enabled: s.mcp_enabled,
    mcp_allow_write: s.mcp_allow_write,
    can_write: canWrite,
    inbound_email_address: s.inbound_email_address,
    email_backup_forward_to: s.email_backup_forward_to,
  };
}

function redactWebhookRule(rule: WebhookRule): WebhookRule {
  return {
    ...rule,
    ...publicEndpoint(rule),
    secret_key: rule.secret_key ? '***' : null,
    api_key: rule.api_key ? '***' : null,
    extra_headers: rule.extra_headers ? '***' : null,
  };
}

function redactDashboardSummaryForMcp(
  summary: Awaited<ReturnType<typeof getDashboardSummary>>,
  allowSensitiveTokens: boolean,
) {
  return {
    ...summary,
    pending_confirmations: summary.pending_confirmations.map((ev) => {
      const mail = parseStoredMail(ev.payload_json);
      return {
        id: ev.id,
        channel: ev.channel,
        external_event_id: ev.external_event_id,
        status: ev.status,
        sender: ev.sender,
        recipient: ev.recipient,
        subject: ev.subject,
        has_confirmation: true,
        ...(allowSensitiveTokens
          ? {
              preview: ev.preview,
              confirmation_code: mail?.confirmation_code || null,
              confirmation_link: mail?.confirmation_link || null,
              requested_by: mail?.requested_by || null,
            }
          : {}),
        received_at: ev.received_at,
      };
    }),
  };
}

async function resolveOwnedMcpBankAccount(
  db: D1Database,
  args: Record<string, unknown>,
): Promise<
  | {
      ok: true;
      bank: NonNullable<ReturnType<typeof findBank>>;
      accountNumber: string;
      accountHolder: string;
    }
  | { ok: false; error: string }
> {
  const accounts = await listBankAccounts(db);
  if (accounts.length === 0) {
    return {
      ok: false,
      error: 'Chưa có tài khoản ngân hàng nào được cấu hình trong shop. Hãy gọi upsert_bank_account trước.',
    };
  }
  const reqBankCode = typeof args.bank_code === 'string' && args.bank_code.trim() ? args.bank_code.trim() : '';
  const reqAccNum = normalizeAccountNumber(typeof args.account_number === 'string' ? args.account_number : '');

  if (reqBankCode || reqAccNum) {
    const reqBank = reqBankCode ? findBank(reqBankCode) : undefined;
    if (reqBankCode && !reqBank) {
      return { ok: false, error: `Mã ngân hàng "${reqBankCode}" không hợp lệ` };
    }
    const matched = accounts.find((a) => {
      const codeMatch = reqBank ? (findBank(a.bank_code)?.code || a.bank_code).toUpperCase() === reqBank.code : true;
      const accMatch = reqAccNum ? normalizeAccountNumber(a.account_number) === reqAccNum : true;
      return codeMatch && accMatch;
    });
    if (!matched) {
      return {
        ok: false,
        error:
          'Tài khoản ngân hàng chưa được đăng ký trong cấu hình shop (bank_accounts). Hãy gọi upsert_bank_account để thêm tài khoản trước.',
      };
    }
    const bank = findBank(matched.bank_code);
    if (!bank) {
      return { ok: false, error: 'Tài khoản ngân hàng đã lưu có mã ngân hàng không hợp lệ' };
    }
    return {
      ok: true,
      bank,
      accountNumber: normalizeAccountNumber(matched.account_number),
      accountHolder: matched.account_holder,
    };
  }

  const defAcc = getDefaultBankAccount(accounts)!;
  const bank = findBank(defAcc.bank_code);
  if (!bank) {
    return { ok: false, error: 'Tài khoản ngân hàng mặc định không hợp lệ' };
  }
  return {
    ok: true,
    bank,
    accountNumber: normalizeAccountNumber(defAcc.account_number),
    accountHolder: defAcc.account_holder,
  };
}

function mcpCorsHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Authorization, X-Api-Key, X-MCP-Key, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  };
}

function mcpJson(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...mcpCorsHeaders(extraHeaders),
    },
  });
}

function rpcOk(id: string | number | null, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function rpcErr(id: string | number | null, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function toolOk(payload: unknown) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolErr(message: string) {
  const payload = { ok: false, error: message };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  };
}

function transferTool(
  name: string, title: string, description: string, readOnlyHint: boolean,
  properties: Record<string, unknown>, required: string[] = [],
): McpToolDef {
  return {name,title,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint,destructiveHint:false}};
}
const transferPairId = {type:'integer',minimum:1};

export const MCP_TOOLS: McpToolDef[] = [
  transferTool('manage_account_groups','Quản lý nhóm tài khoản',
    'Liệt kê hoặc lưu nhóm tài khoản đã đăng ký. Một tài khoản chỉ thuộc một nhóm. Tự ghép mặc định tắt.',
    false,{action:{type:'string',enum:['list','save']},group_id:{type:'string'},name:{type:'string',maxLength:80},
      account_ids:{type:'array',items:transferPairId,maxItems:20}, window_minutes:{type:'integer',minimum:1,maximum:60,default:5},
      auto_match:{type:'boolean',default:false}},['action']),
  transferTool('list_internal_transfers','Xem đối soát chuyển nội bộ',
    'Liệt kê các cặp đang chờ, đã xác nhận hoặc đã từ chối; chỉ hiện bốn số cuối tài khoản.',
    true,{status:{type:'string',enum:['pending','matched','rejected']},before_id:transferPairId,limit:{type:'integer',minimum:1,maximum:100}}),
  transferTool('reconcile_internal_transfers','Xem trước hoặc tạo đề xuất đối soát',
    'Mặc định chỉ xem trước. Áp dụng với preview_revision và preview_fingerprint chỉ tạo đề xuất, không ẩn giao dịch lịch sử.',
    false,{group_id:{type:'string'},from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},
      dry_run:{type:'boolean',default:true},preview_revision:{type:'integer',minimum:0},preview_fingerprint:{type:'string',maxLength:64}},['group_id','from','to']),
  transferTool('confirm_internal_transfer','Xác nhận chuyển nội bộ',
    'Xác nhận cặp pending và ẩn cả hai khỏi thu/chi; không thay đổi số dư hay xóa giao dịch.',
    false,{id:transferPairId},['id']),
  transferTool('reject_internal_transfer','Từ chối hoặc hủy ghép',
    'Từ chối cặp pending hoặc hủy cặp matched. Khôi phục trạng thái hiển thị trước khi ghép.',
    false,{id:transferPairId},['id']),
  transferTool('update_transaction_report_visibility','Đổi hiển thị giao dịch trong báo cáo',
    'Đổi cờ báo cáo của một giao dịch. Không được hiện riêng một vế đang ghép chuyển nội bộ.',
    false,{transaction_id:transferPairId,exclude_from_report:{type:'boolean'}},['transaction_id','exclude_from_report']),

  {
    name: 'get_profile',
    title: 'Hồ sơ tài khoản kết nối',
    description:
      "Return the profile represented by this request's authenticated credentials. The opaque id is unique within this app and remains unchanged across token refresh, reconnection, and display-metadata changes.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        id: {
          type: 'string',
          minLength: 1,
          pattern: '\\S',
          description:
            'Opaque profile identifier, unique within this app and unchanged across token refresh, reconnection, and display-metadata changes.',
        },
        name: { type: 'string', description: 'Display name for the authenticated profile.' },
        email: { type: 'string', description: 'Email address for display; not used as the profile identity.' },
        nickname: { type: 'string', description: 'Short label distinguishing this connected shop profile.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: { 'openai/profile': true },
  },
  {
    name: 'get_dashboard_summary',
    title: 'Xem tổng quan doanh thu & số dư',
    description:
      'Lấy tổng thu/chi hôm nay, số lượng giao dịch, tỷ lệ bắn webhook, số dư từng tài khoản ngân hàng và 10 giao dịch mới nhất.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.dashboard, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.dashboard,
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Pay Personal — Dòng tiền' },
          { type: 'global', title: 'Pay Personal — Dòng tiền' },
        ],
      },
    },
  },
  {
    name: 'list_transactions',
    title: 'Tra cứu lịch sử giao dịch',
    description:
      'Tìm kiếm và lọc danh sách biến động số dư (tiền vào / tiền ra) theo từ khoá, mã đơn, ngân hàng, ngày.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'number', description: 'Trang (mặc định 1)' },
        limit: { type: 'number', description: 'Số dòng mỗi trang (1-100, mặc định 20)' },
        search: { type: 'string', description: 'Từ khoá nội dung, mã đơn, mã tham chiếu hoặc STK' },
        bank_code: { type: 'string', description: 'Mã ngân hàng (VD: TPB, VCB, ACB, MOMO)' },
        type: { type: 'string', enum: ['credit', 'debit'], description: 'credit = tiền vào, debit = tiền ra' },
        date_from: { type: 'string', description: 'Từ ngày ISO (VD: 2026-12-01)' },
        date_to: { type: 'string', description: 'Đến ngày ISO' },
        tag_id: { type: 'integer', minimum: 1 },
        report_visibility: { type: 'string', enum: ['all', 'visible', 'hidden'] },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.dashboard, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.dashboard,
    },
  },
  {
    name: 'get_transaction_detail',
    title: 'Xem chi tiết giao dịch',
    description: 'Lấy chi tiết đầy đủ một giao dịch theo ID kèm lịch sử gửi webhook đi các hệ thống khác.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'number', description: 'ID giao dịch trong sổ' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'check_order_payment',
    title: 'Kiểm tra đơn hàng đã thanh toán chưa',
    description:
      'Nếu có Link thanh toán, kiểm tra số tiền đã đối soát trên link. Nếu không, tìm tiền vào theo mã đơn. Không tính khoản ghi tay hoặc mô phỏng.',
    inputSchema: {
      type: 'object',
      required: ['order_code'],
      properties: {
        order_code: { type: 'string', description: 'Mã đơn hàng hoặc slug link thanh toán (VD: DH1024, PAY88)' },
        expected_amount: { type: 'number', description: 'Số tiền kỳ vọng (nếu không có Link thanh toán sẵn)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.qrCheckout, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.qrCheckout,
    },
  },
  {
    name: 'list_bank_accounts',
    title: 'Danh sách tài khoản ngân hàng nhận tiền',
    description: 'Liệt kê các tài khoản ngân hàng đã cấu hình (đánh dấu tài khoản mặc định) và tuỳ chọn danh sách ngân hàng VietQR hỗ trợ.',
    inputSchema: {
      type: 'object',
      properties: {
        include_supported_banks: { type: 'boolean', description: 'Kèm danh sách mã ngân hàng VietQR hỗ trợ' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'generate_vietqr',
    title: 'Sinh mã VietQR thu tiền nhanh & QR Studio PNG',
    description:
      'Tạo chuỗi EMV VietQR, link ảnh PNG tự host (/img?...) theo mẫu thẻ (sepay/standee/compact/qronly/halftone) và link ảnh SVG. Bỏ trống bank_code hoặc account_number để tự dùng tài khoản mặc định.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'Số tiền VND (bỏ trống hoặc 0 để khách tự nhập)' },
        content: { type: 'string', description: 'Nội dung chuyển khoản / mã đơn (VD: DH1024)' },
        bank_code: { type: 'string', description: 'Mã ngân hàng (VD: TPB, VCB). Bỏ trống = dùng TK mặc định' },
        account_number: { type: 'string', description: 'Số tài khoản nhận. Bỏ trống = dùng TK mặc định' },
        account_holder: { type: 'string', description: 'Tên chủ tài khoản không dấu' },
        template: {
          type: 'string',
          enum: ['sepay', 'standee', 'compact', 'qronly', 'halftone'],
          description: 'Mẫu thẻ PNG QR Studio (mặc định sepay)',
        },
        badge: { type: 'string', description: 'Nhãn chữ ngắn ở tâm mã QR (VD: CAFE, VIP)' },
        dither: {
          type: 'string',
          enum: ['floyd', 'atkinson', 'bayer', 'threshold'],
          description: 'Thuật toán chấm hạt Halftone (khi dùng template=halftone)',
        },
        contrast: { type: 'number', description: 'Độ tương phản Halftone (0.2 - 3.0)' },
        brightness: { type: 'number', description: 'Độ sáng Halftone (-0.8 - 0.8)' },
        color_mode: {
          type: 'string',
          enum: ['custom', 'bank', 'photo'],
          description: 'Chế độ màu Halftone',
        },
        fg: { type: 'string', description: 'Màu chấm tối hex (VD: #0f172a)' },
        bg: { type: 'string', description: 'Màu nền hex (VD: #ffffff)' },
        preset: { type: 'string', description: 'preset_id của mẫu Halftone đã lưu' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.qrCheckout, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.qrCheckout,
    },
  },
  {
    name: 'list_payment_links',
    title: 'Danh sách Link thanh toán',
    description: 'Liệt kê các Link thanh toán đã tạo kèm trạng thái pending / underpaid / paid / overpaid / expired / cancelled.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'underpaid', 'paid', 'overpaid', 'expired', 'cancelled'],
          description: 'Lọc theo trạng thái',
        },
        limit: { type: 'number', description: 'Số lượng tối đa (1-200, mặc định 30)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'list_webhooks_and_deliveries',
    title: 'Xem cấu hình Webhook & nhật ký bắn đơn',
    description: 'Lấy danh sách Webhook đang cấu hình (đã che khoá bí mật) và tuỳ chọn nhật ký gửi gần nhất.',
    inputSchema: {
      type: 'object',
      properties: {
        include_deliveries: { type: 'boolean', description: 'Bao gồm nhật ký deliveries gần nhất' },
        delivery_status: { type: 'string', enum: ['pending', 'success', 'failed', 'dead'] },
        limit: { type: 'number', description: 'Số bản ghi deliveries tối đa (mặc định 20)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'parse_bank_message',
    title: 'Kiểm thử luồng 5 bước Regex Engine + Cloudflare Workers AI (chỉ đọc)',
    description:
      'Chạy thử đầy đủ luồng Tiền xử lý (iPhone/SMS/Email/Telegram) -> Regex Engine (quy tắc tùy chỉnh + ngân hàng VN) -> Workers AI Fallback -> Validate & kiểm tra trùng (reference_code / order_id) mà không ghi vào D1. Trả về trace từng bước và câu lệnh AI.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Nội dung tin nhắn thông báo từ iPhone / ngân hàng / ví' },
        payload: { type: 'object', description: 'Payload JSON thô (tuỳ chọn thay cho text, VD: { title: "Iphone", message: "..." })' },
        source: {
          type: 'string',
          description: 'Nguồn thông báo: ios_shortcut (hoặc iphone), sms, email, telegram, android_notification, webhook',
        },
        sender: { type: 'string', description: 'Tên app, ngân hàng hoặc địa chỉ người gửi (VD: MoMo, TPBank)' },
        subject: { type: 'string', description: 'Tiêu đề thông báo (tuỳ chọn)' },
        use_ai: { type: 'boolean', description: 'Bật/tắt Workers AI (tương đương ai_mode=force/off)' },
        ai_mode: {
          type: 'string',
          enum: ['auto', 'force', 'off'],
          description: 'auto = fallback khi Regex mơ hồ; force = luôn đi qua Workers AI; off = chỉ Regex',
        },
        owner_id: { type: 'string', description: 'Owner ID bộ quy tắc (mặc định default)' },
        draft_rule: { type: 'object', description: 'Quy tắc Regex/Template/Builder nháp để thử trực tiếp (tuỳ chọn)' },
        model_override: { type: 'string' },
        ai_timeout_ms: { type: 'integer', minimum: 1000, maximum: 60000 },
        ai_max_tokens: { type: 'integer', minimum: 128, maximum: 4096 },
        ai_json_mode: { type: 'boolean' },
        ai_regex_timeout_ms: { type: 'integer', minimum: 1000, maximum: 60000 },
        ai_fallback_models: { type: 'array', items: { type: 'string' }, maxItems: 3 },

      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'ingest_notification',
    title: 'Nhận & ghi sổ thông báo iPhone / SMS / Push qua Pipeline 5 bước',
    description:
      'Đưa thông báo thô (iPhone Shortcut, SMS, Push Notification, Telegram, Email text) qua trọn vẹn 5 bước: Tiền xử lý -> Regex Engine -> Workers AI Fallback -> Validate + Chống trùng (idempotency & reference_code) -> Ghi sổ giao dịch, đối soát Payment Link và bắn Webhook/Ting Ting.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Nội dung thông báo thô hoặc cụm nhiều thông báo gộp từ iPhone' },
        payload: { type: 'object', description: 'Object JSON đầy đủ từ iPhone Shortcut / Webhook' },
        source: { type: 'string', description: 'Nguồn: ios_shortcut, sms, telegram, email, android_notification, webhook' },
        sender: { type: 'string', description: 'Tên ngân hàng / ví / ứng dụng' },
        subject: { type: 'string', description: 'Tiêu đề thông báo' },
        external_event_id: { type: 'string', description: 'Khoá chống trùng idempotency tuỳ chọn' },
        owner_id: { type: 'string', description: 'Owner ID bộ quy tắc (mặc định default)' },
        ai_mode: { type: 'string', enum: ['auto', 'force', 'off'], description: 'Chế độ Workers AI (mặc định auto)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'get_shop_settings',
    title: 'Xem cấu hình cửa hàng & cổng thanh toán (đã che khoá bí mật)',
    description: 'Đọc tên shop, địa chỉ, SĐT, lời chào hoá đơn, mẫu QR quầy, tiền tố mã đơn và trạng thái bật/tắt Telegram/Workers AI/MCP.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.shopStudio, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.shopStudio,
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'aux_pane', title: 'Pay Personal — Mẫu hoá đơn' }],
      },
    },
  },
  {
    name: 'create_payment_link',
    title: 'Tạo Link thanh toán cho khách',
    description:
      'Tạo một Link thanh toán đối soát tự động (kiểu SePay), hỗ trợ danh sách món (items) và giảm giá (discount). Tự động dùng tài khoản ngân hàng mặc định nếu không truyền bank_code / account_number.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', description: 'Tên đơn hàng / mô tả hiển thị cho khách' },
        expected_amount: {
          type: 'number',
          description: 'Số tiền cần thu (VND). Nếu bỏ trống và có items, hệ thống tự tính tổng món trừ discount.',
        },
        items: {
          type: 'array',
          description: 'Danh sách món / dịch vụ chi tiết trong đơn (tuỳ chọn)',
          items: {
            type: 'object',
            required: ['name', 'qty', 'price'],
            properties: {
              name: { type: 'string', description: 'Tên món / dịch vụ' },
              qty: { type: 'number', description: 'Số lượng (>= 1)' },
              price: { type: 'number', description: 'Đơn giá VND' },
            },
            additionalProperties: false,
          },
        },
        discount: { type: 'number', description: 'Số tiền giảm giá VND (mặc định 0)' },
        order_code: { type: 'string', description: 'Mã đơn đối soát (tự sinh nếu bỏ trống)' },
        customer_name: { type: 'string', description: 'Tên khách hàng (tuỳ chọn)' },
        expires_in_minutes: { type: 'number', description: 'Thời hạn hiệu lực (phút, VD: 60)' },
        bank_code: { type: 'string', description: 'Mã ngân hàng (bỏ trống = dùng TK mặc định)' },
        account_number: { type: 'string', description: 'Số tài khoản (bỏ trống = dùng TK mặc định)' },
        account_holder: { type: 'string', description: 'Chủ tài khoản (bỏ trống = dùng TK mặc định)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.qrCheckout, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.qrCheckout,
    },
  },
  {
    name: 'cancel_payment_link',
    title: 'Huỷ Link thanh toán',
    description: 'Huỷ một Link thanh toán đang chờ theo ID hoặc order_code.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID của Payment Link' },
        order_code: { type: 'string', description: 'Mã đơn hàng nếu không biết ID' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'delete_payment_link',
    title: 'Xoá Link thanh toán',
    description: 'Xoá vĩnh viễn một Link thanh toán khỏi sổ theo ID hoặc order_code / slug.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'ID của Payment Link' },
        order_code: { type: 'string', description: 'Mã đơn hàng hoặc slug nếu không biết ID' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  {
    name: 'upsert_bank_account',
    title: 'Thêm hoặc cập nhật tài khoản ngân hàng nhận tiền',
    description: 'Lưu mới hoặc cập nhật tài khoản ngân hàng (khớp theo bank_code + account_number) và đặt làm mặc định nếu muốn.',
    inputSchema: {
      type: 'object',
      required: ['bank_code', 'account_number', 'account_holder'],
      properties: {
        bank_code: { type: 'string', description: 'Mã ngân hàng (VD: TPB, VCB, ACB, MB)' },
        account_number: { type: 'string', description: 'Số tài khoản ngân hàng' },
        account_holder: { type: 'string', description: 'Tên chủ tài khoản viết hoa không dấu' },
        default_prefix: { type: 'string', description: 'Tiền tố mã đơn mặc định (mặc định DH)' },
        is_default: { type: 'boolean', description: 'Đặt làm tài khoản mặc định cho toàn hệ thống' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'set_default_bank_account',
    title: 'Đổi tài khoản ngân hàng mặc định',
    description: 'Chọn một tài khoản ngân hàng đã lưu theo ID làm tài khoản mặc định.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'number', description: 'ID tài khoản ngân hàng' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'delete_bank_account',
    title: 'Xoá tài khoản ngân hàng',
    description: 'Xoá một tài khoản ngân hàng khỏi danh sách đã lưu theo ID.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'number', description: 'ID tài khoản cần xoá' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'update_shop_settings',
    title: 'Cập nhật cài đặt cửa hàng, hoá đơn & mẫu QR',
    description:
      'Cập nhật thông tin cửa hàng (tên shop, SĐT, địa chỉ, chân bill), lời nhắc QR quầy, mẫu nội dung QR nhanh, tiền tố mã đơn và cờ bật/tắt AI hoặc Telegram.',
    inputSchema: {
      type: 'object',
      properties: {
        shop_name: { type: 'string' },
        shop_phone: { type: 'string' },
        shop_address: { type: 'string' },
        receipt_footer: { type: 'string' },
        qr_subtitle: { type: 'string' },
        qr_preset_tags: { type: 'array', items: { type: 'string' } },
        order_prefixes: { type: 'array', items: { type: 'string' } },
        ai_fallback_enabled: { type: 'boolean' },
        telegram_enabled: { type: 'boolean' },
        inbound_email_address: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.shopStudio, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.shopStudio,
    },
  },
  {
    name: 'manage_webhook',
    title: 'Quản lý & kiểm tra Webhook outbound',
    description:
      'Tạo, sửa, xoá, gửi thử Webhook hoặc bắn lại Webhook cho một giao dịch bị lỗi (có kiểm tra chống SSRF).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'delete', 'test', 'retry_transaction'],
          description: 'Hành động thực hiện',
        },
        id: { type: 'number', description: 'ID Webhook (cho update/delete/test)' },
        transaction_id: { type: 'number', description: 'ID giao dịch (cho retry_transaction)' },
        name: { type: 'string' },
        url: { type: 'string' },
        http_method: { type: 'string' },
        payload_format: { type: 'string', enum: ['sepay', 'standard', 'custom'] },
        filter_type: { type: 'string', enum: ['credit', 'debit', 'both'] },
        is_active: { type: 'boolean' },
        require_sepay_ack: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'record_manual_transaction',
    title: 'Ghi nhận giao dịch thủ công / mô phỏng tiền về',
    description:
      'Ghi vào sổ với nguồn thủ công, không xác nhận thanh toán trên Payment Link. Vẫn có thể phát thông báo qua WebSocket, Telegram hoặc Webhook.',
    inputSchema: {
      type: 'object',
      required: ['amount'],
      properties: {
        amount: { type: 'number', description: 'Số tiền VND (> 0)' },
        transaction_type: { type: 'string', enum: ['credit', 'debit'], description: 'Mặc định credit (tiền vào)' },
        bank_code: { type: 'string', description: 'Mã ngân hàng. Cần chỉ rõ nếu bí danh trùng giữa các ngân hàng.' },
        account_number: { type: 'string', description: 'Số tài khoản hoặc bí danh. Chỉ dùng mặc định nếu cùng ngân hàng.' },
        sender_name: { type: 'string', description: 'Tên người chuyển' },
        order_code: { type: 'string', description: 'Mã đơn hàng liên kết' },
        description: { type: 'string', description: 'Nội dung chuyển khoản' },
        reference_code: { type: 'string', description: 'Mã tham chiếu ngân hàng (tự sinh nếu bỏ trống)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'get_product_catalog',
    title: 'Xem bảng giá món / dịch vụ & cấu hình API sản phẩm',
    description:
      'Đọc catalog_api_url, cấu hình ghép cột JSON (catalog_mapping), danh sách món lưu sẵn và toàn bộ danh sách sản phẩm đã đồng bộ từ nguồn ngoài (đã ẩn mã khoá API).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'configure_catalog_api',
    title: 'Kiểm tra & chuẩn hoá cấu trúc JSON cho catalog_api_url',
    description:
      'Kiểm tra cấu trúc JSON trả về từ catalog_api_url (hoặc sample_json mẫu), trả về detected_array_paths, sample_keys, 2 dòng dữ liệu gốc raw_sample để AI tự suy luận và lưu lại catalog_mapping (items_path, name_path, price_path, price_multiplier...) cho chuẩn tên món và giá VND.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Đường dẫn API sản phẩm hoặc Google Apps Script (bỏ trống để dùng url đã lưu; truyền chuỗi rỗng để ngắt kết nối)' },
        api_key: { type: 'string', description: 'Mã khoá API tuỳ chọn (nếu nguồn yêu cầu)' },
        sample_json: { description: 'Chuỗi JSON hoặc object/array mẫu để kiểm tra thử ánh xạ mà không cần gọi mạng' },
        mapping: {
          type: 'object',
          description: 'Cấu hình ghép cột JSON sang bảng giá Pay Personal',
          properties: {
            preset: { type: 'string', enum: ['auto', 'woocommerce', 'shopify', 'airtable', 'sheets', 'custom'] },
            items_path: { type: 'string', description: 'Đường dẫn mảng món (VD: data.items, products, records)' },
            name_path: { type: 'string', description: 'Đường dẫn tên món (VD: name, title, fields.TenMon)' },
            price_path: { type: 'string', description: 'Đường dẫn giá bán (VD: price, variants.0.price, fields.Gia)' },
            sku_path: { type: 'string' },
            category_path: { type: 'string' },
            unit_path: { type: 'string' },
            price_multiplier: { type: 'number', description: 'Hệ số nhân giá (1 = VND, 1000 = đơn vị nghìn đồng)' },
          },
          additionalProperties: false,
        },
        save: { type: 'boolean', description: 'Mặc định true (lưu cấu hình vào D1). Đặt false nếu chỉ muốn đọc cấu trúc để kiểm tra trước.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'manage_product_catalog',
    title: 'Cập nhật nhanh menu món / dịch vụ lưu sẵn trên D1',
    description:
      'Thêm, thay thế toàn bộ, nhập theo văn bản từng dòng hoặc xoá món trong danh sách món lưu sẵn (catalog_preset_items) dùng ngay tại màn hình Hoá đơn.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['upsert', 'replace', 'delete', 'import_lines'],
          description: 'Hành động cập nhật danh sách món lưu sẵn',
        },
        items: {
          type: 'array',
          description: 'Danh sách object sản phẩm (dùng với upsert hoặc replace)',
          items: { type: 'object' },
        },
        mapping: {
          type: 'object',
          description: 'Ánh xạ tuỳ chọn nếu items truyền vào chưa theo chuẩn { name, price }',
        },
        lines_text: {
          type: 'string',
          description: 'Danh sách nhiều dòng dạng "Cà phê sữa - 29k" (dùng với import_lines)',
        },
        delete_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Danh sách ID hoặc tên món cần xoá (dùng với delete)',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'configure_receipt_style',
    title: 'Tuỳ biến mẫu hoá đơn, logo & cách đánh số bill',
    description:
      'Cập nhật 1 trong 10 mẫu thiết kế hoá đơn, màu nhấn, font chữ, căn lề, đường kẻ, kích thước/kiểu dáng logo, khẩu hiệu, con dấu, chân bill và cách đánh số hoá đơn.',
    inputSchema: {
      type: 'object',
      properties: {
        template: {
          type: 'string',
          enum: [...RECEIPT_TEMPLATE_IDS],
          description: 'Mã mẫu thiết kế hoá đơn (1 trong 10 mẫu)',
        },
        accent_color: { type: 'string', description: 'Màu nhấn hex #RRGGBB (VD: #1d4ed8)' },
        font_style: { type: 'string', enum: ['sans', 'mono', 'serif'] },
        header_align: { type: 'string', enum: ['auto', 'center', 'left'] },
        divider_style: {
          type: 'string',
          enum: ['auto', 'dashed', 'dotted', 'solid', 'double', 'ornament'],
        },
        show_logo: { type: 'boolean', description: 'Hiển thị logo trên hoá đơn' },
        logo_shape: { type: 'string', enum: ['rounded', 'circle', 'square'] },
        logo_size: { type: 'number', minimum: 28, maximum: 96, description: 'Kích thước logo (28-96 px)' },
        custom_tagline: { type: 'string', description: 'Khẩu hiệu ngắn dưới tên cửa hàng' },
        stamp_label: { type: 'string', description: 'Nhãn con dấu đóng trên bill (VD: ĐÃ THANH TOÁN)' },
        receipt_footer: { type: 'string', description: 'Lời cảm ơn / ghi chú chân hoá đơn' },
        bill_prefix: { type: 'string', description: 'Tiền tố số hoá đơn (tối đa 10 ký tự chữ/số, VD: HD)' },
        bill_seq_mode: { type: 'string', enum: ['date_random', 'counter', 'random'] },
        bill_next_seq: { type: 'number', minimum: 1, maximum: 9999999 },
        clear_logo: { type: 'boolean', description: 'Đặt true để xoá ảnh logo hoá đơn đang lưu' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    _meta: {
      ui: { resourceUri: MCP_WIDGET_URIS.shopStudio, visibility: ['model', 'app'] },
      'openai/outputTemplate': MCP_WIDGET_URIS.shopStudio,
    },
  },
  {
    name: 'configure_alerts_and_security',
    title: 'Cấu hình Telegram, Workers AI, lọc email & quyền Thu ngân',
    description:
      'Thiết lập thông báo Telegram, mô hình Cloudflare Workers AI, danh sách email ngân hàng được phép (replace/add/remove), email nhận/chuyển tiếp dự phòng và giới hạn ngân hàng cho trang Thu ngân.',
    inputSchema: {
      type: 'object',
      properties: {
        telegram_enabled: { type: 'boolean' },
        telegram_bot_token: { type: 'string', description: 'Bot Token từ @BotFather (được ẩn khỏi kết quả trả về)' },
        telegram_chat_id: { type: 'string', description: 'Chat ID / Group ID Telegram nhận thông báo' },
        ai_fallback_enabled: { type: 'boolean' },
        ai_model: { type: 'string', description: 'Model Cloudflare Workers AI (@cf/... hoặc @hf/...)' },
        strict_email_whitelist: { type: 'boolean' },
        allowed_email_senders: {
          type: 'array',
          items: { type: 'string' },
          description: 'Danh sách địa chỉ email ngân hàng được phép',
        },
        senders_action: {
          type: 'string',
          enum: ['replace', 'add', 'remove'],
          description: 'Chế độ cập nhật whitelist email (replace = thay toàn bộ, add = thêm, remove = xoá bớt)',
        },
        senders: {
          type: 'array',
          items: { type: 'string' },
          description: 'Danh sách email dùng kèm senders_action',
        },
        inbound_email_address: { type: 'string', description: 'Email nhận biến động cố định (VD: pay@shop.vn)' },
        email_backup_forward_to: { type: 'string', description: 'Email nhận bản sao dự phòng' },
        staff_viewer_enabled: { type: 'boolean', description: 'Bật/tắt trang Thu ngân chỉ đọc' },
        staff_allowed_banks: {
          type: 'array',
          items: { type: 'string' },
          description: 'Danh sách mã ngân hàng thu ngân được xem (rỗng = tất cả)',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'manage_halftone_presets',
    title: 'Quản lý mẫu QR Nghệ thuật Halftone',
    description:
      'Liệt kê, tạo mới mẫu Halftone QR nghệ thuật tự sinh (procedural) hoặc xoá mẫu theo preset_id (ẩn dữ liệu nhị phân bits_pack/rgb_pack).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create_procedural', 'delete'],
          description: 'Hành động với danh sách mẫu Halftone',
        },
        preset_id: { type: 'string', description: 'Mã mẫu Halftone (bắt buộc khi delete, tự sinh nếu bỏ trống khi tạo)' },
        name: { type: 'string', description: 'Tên hiển thị mẫu Halftone' },
        dither: { type: 'string', enum: ['floyd', 'atkinson', 'bayer', 'threshold'] },
        contrast: { type: 'number', description: 'Độ tương phản (0.2 - 3.0, mặc định 1.25)' },
        brightness: { type: 'number', description: 'Độ sáng (-0.8 - 0.8, mặc định 0)' },
        color_mode: { type: 'string', enum: ['custom', 'bank', 'photo'] },
        fg: { type: 'string', description: 'Màu chấm tối hex (#0f172a)' },
        bg: { type: 'string', description: 'Màu nền hex (#ffffff)' },
        grid_w: { type: 'number', description: 'Độ phân giải lưới (63 - 270, mặc định 135)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'list_inbound_events',
    title: 'Xem hộp thư & sự kiện nhận tin đầu vào',
    description:
      'Kiểm tra danh sách email/webhook đến gần đây theo trạng thái (processed, failed, ignored, forward_confirmation...) và trích xuất link/mã xác nhận chuyển tiếp Gmail (đã ẩn raw MIME).',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: 'Lọc theo trạng thái (VD: processed, failed, ignored, forward_confirmation, pending)',
        },
        channel: {
          type: 'string',
          enum: ['email', 'webhook'],
          description: 'Lọc theo kênh nhận tin',
        },
        limit: { type: 'number', description: 'Số lượng tối đa (1-100, mặc định 20)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'verify_transfer_receipt',
    title: 'Kiểm tra ảnh biên lai chuyển khoản bằng Workers AI Vision',
    description:
      'Trích xuất số tiền, ngân hàng, STK nhận, nội dung CK và mã tham chiếu từ ảnh biên lai rồi đối chiếu chỉ-đọc (read-only) với D1 bank_accounts & transactions. KHÔNG tự động cộng tiền hay gạch nợ đơn.',
    inputSchema: {
      type: 'object',
      properties: {
        image_data_url: {
          type: 'string',
          description: 'Data URL ảnh PNG/JPEG/WebP dạng data:image/...;base64,... (tối đa 1.5MB)',
        },
        expected_order_code: {
          type: 'string',
          description: 'Mã đơn hàng dự kiến để đối chiếu thêm (VD: DH901)',
        },
        expected_amount: {
          type: 'number',
          description: 'Số tiền VND dự kiến để đối chiếu thêm',
        },
      },
      required: ['image_data_url'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'get_regex_and_ai_config',
    title: 'Xem quy tắc Regex Engine, trạng thái Workers AI & câu lệnh AI',
    description:
      'Đọc danh sách quy tắc Universal Parser (Regex/Template/Builder), mẫu kiểm thử đã lưu, trạng thái Cloudflare Workers AI (đã che API key), kiểm tra nhanh an toàn ReDoS cho biểu thức Regex/Template và lấy câu lệnh prompt sẵn cho AI.',
    inputSchema: {
      type: 'object',
      properties: {
        owner_id: { type: 'string', description: 'Owner ID bộ quy tắc (mặc định default)' },
        validate_pattern: { type: 'string', description: 'Biểu thức Regex cần kiểm tra ReDoS & tương thích Rust (tuỳ chọn)' },
        template_pattern: { type: 'string', description: 'Mẫu Template {amount} cần biên dịch thử sang Regex (tuỳ chọn)' },
        sample_text: { type: 'string', description: 'Tin nhắn mẫu để sinh câu lệnh prompt cho AI (tuỳ chọn)' },
        sample_source: { type: 'string', description: 'Nguồn của sample_text (VD: ios_shortcut, sms)' },
        sample_sender: { type: 'string', description: 'Người gửi của sample_text (VD: TPBank)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    name: 'manage_regex_rules',
    title: 'Quản lý quy tắc Regex / Template / Builder & mẫu kiểm thử',
    description:
      'Tạo, sửa, bật/tắt, xoá, khôi phục phiên bản quy tắc Universal Parser (có kiểm tra chống ReDoS), bật/tắt Fallback ngân hàng VN, lưu/xoá mẫu kiểm thử hoặc nhập trực tiếp JSON/Regex từ phản hồi AI.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: [
            'create',
            'update',
            'toggle',
            'delete',
            'restore_version',
            'set_builtin_fallback',
            'save_sample',
            'delete_sample',
            'import_ai_payload',
          ],
          description: 'Hành động quản lý quy tắc Regex Engine',
        },
        owner_id: { type: 'string', description: 'Owner ID bộ quy tắc (mặc định default)' },
        rule_id: { type: 'string', description: 'ID quy tắc (dùng cho update, toggle, delete, restore_version)' },
        rule: { type: 'object', description: 'Cấu hình quy tắc { name, mode, regex_pattern, template_pattern, builder_fields, sources, priority... }' },
        enabled: { type: 'boolean', description: 'Trạng thái bật/tắt (cho toggle)' },
        version: { type: 'number', description: 'Số phiên bản cần khôi phục (cho restore_version)' },
        builtin_fallback_enabled: { type: 'boolean', description: 'Bật/tắt Fallback bộ tách ngân hàng VN mặc định (cho set_builtin_fallback)' },
        sample: {
          type: 'object',
          description: 'Mẫu kiểm thử { name, source, sender, raw_message, expected_amount } (cho save_sample)',
        },
        sample_id: { type: 'string', description: 'ID mẫu cần xoá (cho delete_sample)' },
        ai_reply_text: { type: 'string', description: 'Đoạn JSON hoặc Regex do AI trả về để kiểm tra ReDoS và lưu (cho import_ai_payload)' },
        sample_text: { type: 'string', description: 'Mẫu tin nhắn để chạy thử khi import_ai_payload (tuỳ chọn)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'manage_workers_ai',
    title: 'Cấu hình, kiểm thử phân loại & sinh Regex bằng Cloudflare Workers AI',
    description:
      'Liệt kê model Workers AI / OpenAI-compatible, cấu hình chế độ Workers AI / Fallback, chạy thử phân loại giao dịch trên thông báo iPhone (kèm JSON thô, độ trễ & câu lệnh prompt), hoặc nhờ Workers AI tự sinh quy tắc Regex an toàn ReDoS và chạy thử (tuỳ chọn lưu vào D1).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['configure', 'test_classify', 'generate_regex_rule', 'list_models'],
          description: 'Hành động với Cloudflare Workers AI',
        },
        ai_fallback_enabled: { type: 'boolean' },
        ai_provider: { type: 'string', enum: ['workers_ai', 'openai_compatible'] },
        ai_model: { type: 'string', description: 'Model Cloudflare Workers AI (@cf/...)' },
        model_override: { type: 'string' },
        ai_timeout_ms: { type: 'integer', minimum: 1000, maximum: 60000 },
        ai_max_tokens: { type: 'integer', minimum: 128, maximum: 4096 },
        ai_json_mode: { type: 'boolean' },
        ai_regex_timeout_ms: { type: 'integer', minimum: 1000, maximum: 60000 },
        ai_fallback_models: { type: 'array', items: { type: 'string' }, maxItems: 3 },

        ai_custom_base_url: { type: 'string' },
        ai_custom_api_key: { type: 'string' },
        ai_custom_text_model: { type: 'string' },
        ai_custom_vision_model: { type: 'string' },
        ai_workers_fallback: { type: 'boolean' },
        base_url: { type: 'string', description: 'Base URL để lấy danh sách model OpenAI-compatible (cho list_models)' },
        api_key: { type: 'string', description: 'API key tạm để lấy danh sách model (tuỳ chọn)' },
        text: { type: 'string', description: 'Nội dung tin nhắn dùng cho test_classify' },
        sample_text: { type: 'string', description: 'Thông báo mẫu dùng cho generate_regex_rule' },
        sender: { type: 'string' },
        subject: { type: 'string' },
        source: { type: 'string', description: 'Nguồn thông báo (VD: ios_shortcut, sms, telegram)' },
        owner_id: { type: 'string' },
        save: { type: 'boolean', description: 'Đặt true để tự động lưu quy tắc Regex AI vừa sinh vào D1 (cho generate_regex_rule)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
];

export type { McpToolGroupId };

export interface McpToolGroupDef {
  id: McpToolGroupId;
  label: string;
  description: string;
  toolNames: readonly string[];
  approxTokens: number;
}

export const MCP_TOOL_GROUPS: readonly McpToolGroupDef[] = [
  {
    id: 'ledger',
    label: 'Sổ giao dịch & Đối soát',
    description:
      'Tổng quan doanh thu, tra cứu giao dịch, kiểm tra đơn hàng, phân tích/nhận thông báo iPhone 5 bước và ghi nhận giao dịch.',
    toolNames: [
      'get_profile',
      'get_dashboard_summary',
      'list_transactions',
      'get_transaction_detail',
      'check_order_payment',
      'parse_bank_message',
      'ingest_notification',
      'verify_transfer_receipt',
      'record_manual_transaction',
      'manage_account_groups', 'list_internal_transfers', 'reconcile_internal_transfers',
      'confirm_internal_transfer', 'reject_internal_transfer', 'update_transaction_report_visibility',
    ],
    approxTokens: 1250,
  },
  {
    id: 'pos_qr',
    label: 'POS, VietQR & Payment Links',
    description:
      'Quản lý tài khoản ngân hàng nhận tiền, sinh mã VietQR Studio và tạo/huỷ/xoá Link thanh toán.',
    toolNames: [
      'list_bank_accounts',
      'generate_vietqr',
      'list_payment_links',
      'create_payment_link',
      'cancel_payment_link',
      'delete_payment_link',
      'upsert_bank_account',
      'set_default_bank_account',
      'delete_bank_account',
    ],
    approxTokens: 1650,
  },
  {
    id: 'studio',
    label: 'Cửa hàng, Hoá đơn & Bảng giá',
    description:
      'Cấu hình cửa hàng, mẫu hoá đơn, mẫu Halftone QR và đồng bộ bảng giá sản phẩm.',
    toolNames: [
      'get_shop_settings',
      'update_shop_settings',
      'configure_receipt_style',
      'manage_halftone_presets',
      'get_product_catalog',
      'configure_catalog_api',
      'manage_product_catalog',
    ],
    approxTokens: 1550,
  },
  {
    id: 'ops',
    label: 'Vận hành, Regex, Workers AI & Bảo mật',
    description:
      'Hộp thư đầu vào, cấu hình Webhook outbound, Regex Engine, Cloudflare Workers AI, Telegram và quyền Thu ngân.',
    toolNames: [
      'list_inbound_events',
      'list_webhooks_and_deliveries',
      'manage_webhook',
      'configure_alerts_and_security',
      'get_regex_and_ai_config',
      'manage_regex_rules',
      'manage_workers_ai',
    ],
    approxTokens: 1450,
  },
] as const;

const TOOL_GROUP_BY_NAME = new Map<string, McpToolGroupDef>();
for (const group of MCP_TOOL_GROUPS) {
  for (const toolName of group.toolNames) {
    TOOL_GROUP_BY_NAME.set(toolName, group);
  }
}

function getDisabledGroupSet(settings: AppSettings): Set<string> {
  const raw = (settings as { mcp_disabled_groups?: string[] }).mcp_disabled_groups ?? [];
  return new Set(Array.isArray(raw) ? raw.map((g) => String(g).trim()).filter(Boolean) : []);
}

function getToolDisabledGroup(toolName: string, disabledGroups: Set<string>): McpToolGroupDef | null {
  const group = TOOL_GROUP_BY_NAME.get(toolName);
  if (group && disabledGroups.has(group.id)) return group;
  return null;
}

const MCP_RESOURCES: McpResourceDef[] = [
  {
    uri: 'pay://dashboard/summary',
    name: 'Tổng quan dòng tiền',
    description: 'Doanh thu hôm nay, số dư tài khoản và giao dịch gần nhất.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://accounts/list',
    name: 'Danh sách tài khoản ngân hàng',
    description: 'Các tài khoản nhận tiền đã cấu hình trong hệ thống.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://transactions/recent',
    name: '25 giao dịch gần nhất',
    description: 'Lịch sử tiền vào / tiền ra mới nhất.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://payment-links/active',
    name: 'Link thanh toán đang mở',
    description: 'Các link thanh toán đang chờ hoặc thanh toán thiếu.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://settings/public',
    name: 'Cấu hình cửa hàng công khai',
    description: 'Cấu hình vận hành của cửa hàng và cổng thanh toán (đã che mọi khoá bí mật).',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://banks/supported',
    name: 'Danh mục ngân hàng VietQR',
    description: 'Danh sách mã ngân hàng và mã BIN Napas được hỗ trợ.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://catalog/items',
    name: 'Danh sách sản phẩm / bảng giá hiện tại',
    description: 'Toàn bộ món / dịch vụ đã đồng bộ từ catalog_api_url và danh sách lưu sẵn cùng cấu hình catalog_mapping.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://receipt/templates',
    name: 'Mẫu hoá đơn & thẻ VietQR Studio',
    description: 'Danh sách 10 mẫu thiết kế hoá đơn, 5 mẫu thẻ VietQR Studio và các tuỳ chọn kiểu dáng hợp lệ.',
    mimeType: 'application/json',
  },
  {
    uri: 'pay://parser/rules',
    name: 'Quy tắc Regex Engine & Trạng thái Workers AI',
    description: 'Danh sách quy tắc Universal Parser, preset mẫu ngân hàng VN, mẫu kiểm thử và cấu hình Cloudflare Workers AI (đã ẩn API key).',
    mimeType: 'application/json',
  },
  {
    uri: MCP_WIDGET_URIS.qrCheckout,
    name: 'Thẻ VietQR & Đối soát trực tiếp',
    description: 'Widget tương tác hiển thị mã VietQR PNG, đổi 5 mẫu thẻ và kiểm tra tiền về ngay trong khung chat.',
    mimeType: MCP_APP_MIME,
    _meta: { ui: { prefersBorder: false } },
  },
  {
    uri: MCP_WIDGET_URIS.dashboard,
    name: 'Bảng Doanh thu 7 ngày & Giao dịch',
    description: 'Widget tổng quan thu/chi, biểu đồ 7 ngày, số dư tài khoản và bảng tra cứu giao dịch trực tiếp.',
    mimeType: MCP_APP_MIME,
    _meta: { ui: { prefersBorder: false } },
  },
  {
    uri: MCP_WIDGET_URIS.shopStudio,
    name: 'Xưởng Mẫu hoá đơn & Cài đặt Shop',
    description: 'Widget tuỳ biến 10 mẫu hoá đơn, 8 màu nhấn và thông tin cửa hàng ngay trong khung chat.',
    mimeType: MCP_APP_MIME,
    _meta: { ui: { prefersBorder: false } },
  },
];

const MCP_PROMPTS = [
  {
    name: 'doi-soat-doanh-thu-hom-nay',
    title: 'Đối soát doanh thu hôm nay',
    description: 'Tổng hợp dòng tiền vào/ra, đơn hàng đang chờ và cảnh báo webhook lỗi trong ngày.',
    arguments: [],
  },
  {
    name: 'tao-link-thu-tien-khach',
    title: 'Tạo Link thu tiền nhanh cho khách',
    description: 'Quy trình tạo Payment Link kèm QR VietQR bằng tài khoản mặc định của cửa hàng.',
    arguments: [
      { name: 'amount', description: 'Số tiền cần thu (VND)', required: true },
      { name: 'title', description: 'Tên sản phẩm / đơn hàng', required: true },
      { name: 'customer_name', description: 'Tên khách hàng (tuỳ chọn)', required: false },
    ],
  },
  {
    name: 'kiem-tra-don-hang',
    title: 'Kiểm tra trạng thái thanh toán đơn hàng',
    description: 'Kiểm tra khách đã chuyển đủ tiền cho một mã đơn hay chưa.',
    arguments: [
      { name: 'order_code', description: 'Mã đơn hàng cần kiểm tra', required: true },
    ],
  },
  {
    name: 'chuan-hoa-api-san-pham',
    title: 'Kiểm tra & chuẩn hoá cấu trúc JSON cho catalog_api_url',
    description: 'Đọc dữ liệu gốc từ API sản phẩm của cửa hàng, suy luận đường dẫn trường tên/giá/mã rồi tự lưu catalog_mapping chuẩn VND.',
    arguments: [
      { name: 'url', description: 'Đường dẫn catalog_api_url mới (bỏ trống để kiểm tra link đã lưu)', required: false },
    ],
  },
  {
    name: 'cau-hinh-cua-hang-tron-goi',
    title: 'Kiểm tra và cấu hình trọn gói cửa hàng từ A-Z',
    description: 'Quy trình từng bước giúp AI thiết lập tài khoản ngân hàng, thông tin cửa hàng, mẫu hoá đơn, QR quầy, bảng giá và cảnh báo.',
    arguments: [
      { name: 'shop_name', description: 'Tên cửa hàng muốn đặt (tuỳ chọn)', required: false },
      { name: 'business_type', description: 'Loại hình kinh doanh (VD: Quán cà phê, Spa, Shop thời trang)', required: false },
    ],
  },
  {
    name: 'tao-regex-thong-bao-iphone',
    title: 'Phân tích & tạo quy tắc Regex + Workers AI cho thông báo iPhone',
    description: 'Quy trình 5 bước giúp AI kiểm thử mẫu thông báo biến động số dư iPhone qua Regex Engine + Cloudflare Workers AI, sinh quy tắc an toàn ReDoS và lưu vào hệ thống.',
    arguments: [
      { name: 'sample_text', description: 'Nội dung tin nhắn/thông báo mẫu từ iPhone', required: true },
      { name: 'sender', description: 'Tên ngân hàng hoặc ứng dụng (VD: TPBank, MoMo)', required: false },
      { name: 'source', description: 'Nguồn thông báo (mặc định ios_shortcut)', required: false },
    ],
  },
];

const RECEIPT_TEMPLATES_META: ReadonlyArray<{
  id: ReceiptTemplateId;
  name: string;
  shapeLabel: string;
  desc: string;
  defaultAccent: string;
  defaultFont: ReceiptFontStyle;
  defaultDivider: ReceiptDividerStyle;
  defaultAlign: 'center' | 'left';
  isDark?: boolean;
}> = [
  { id: 'classic_thermal', name: 'Bill Nhiệt Răng Cưa', shapeLabel: 'Răng cưa trên & dưới', desc: 'Quán ăn, tạp hoá, siêu thị mini', defaultAccent: '#0f172a', defaultFont: 'mono', defaultDivider: 'dashed', defaultAlign: 'center' },
  { id: 'modern_card', name: 'Thẻ Bo Tròn Hiện Đại', shapeLabel: 'Thẻ bo tròn đầu màu', desc: 'Shop online, gửi ảnh qua Zalo', defaultAccent: '#1d4ed8', defaultFont: 'sans', defaultDivider: 'dashed', defaultAlign: 'center' },
  { id: 'ticket_stub', name: 'Cuống Vé Đục Lỗ', shapeLabel: 'Khoét tròn 2 bên cuống vé', desc: 'Cà phê, trà bánh, vé dịch vụ', defaultAccent: '#047857', defaultFont: 'sans', defaultDivider: 'dashed', defaultAlign: 'center' },
  { id: 'vintage_stamp', name: 'Tem Thư Cổ Điển', shapeLabel: 'Viền tem lượn sóng', desc: 'Tiệm bánh, thủ công, phong cách retro', defaultAccent: '#92400e', defaultFont: 'serif', defaultDivider: 'ornament', defaultAlign: 'center' },
  { id: 'luxury_frame', name: 'Khung Vát 8 Cạnh', shapeLabel: 'Vát 4 góc & khung đôi', desc: 'Spa, salon tóc, mỹ phẩm, boutique', defaultAccent: '#7c2d12', defaultFont: 'serif', defaultDivider: 'double', defaultAlign: 'center' },
  { id: 'minimal_nordic', name: 'Tối Giản Thanh Dọc', shapeLabel: 'Nẹp màu dọc bên trái', desc: 'Studio, phụ kiện, phong cách gọn sạch', defaultAccent: '#0f172a', defaultFont: 'sans', defaultDivider: 'solid', defaultAlign: 'left' },
  { id: 'bold_street', name: 'Cá Tính Viền Đậm', shapeLabel: 'Viền dày & bóng đổ cứng', desc: 'Local brand, barber, thời trang trẻ', defaultAccent: '#111827', defaultFont: 'mono', defaultDivider: 'solid', defaultAlign: 'left' },
  { id: 'corporate_invoice', name: 'Phiếu Thu Chuyên Nghiệp', shapeLabel: 'Đầu 2 cột & dòng kẻ sọc', desc: 'Điện máy, phòng khám, công ty dịch vụ', defaultAccent: '#1e40af', defaultFont: 'sans', defaultDivider: 'solid', defaultAlign: 'left' },
  { id: 'pastel_ribbon', name: 'Vòm Mềm Dễ Thương', shapeLabel: 'Đầu vòm cong mềm mại', desc: 'Trà sữa, tiệm hoa, quà tặng', defaultAccent: '#be185d', defaultFont: 'sans', defaultDivider: 'dotted', defaultAlign: 'center' },
  { id: 'dark_vip', name: 'Thẻ Đen Ánh Kim VIP', shapeLabel: 'Thẻ nền tối viền vàng đồng', desc: 'Nhà hàng, lounge, dịch vụ cao cấp', defaultAccent: '#d97706', defaultFont: 'sans', defaultDivider: 'solid', defaultAlign: 'center', isDark: true },
];

const QR_STUDIO_TEMPLATES_META: ReadonlyArray<{
  id: QrStudioTemplate;
  name: string;
  desc: string;
}> = [
  { id: 'sepay', name: 'Thẻ chuẩn SePay', desc: 'Đầy đủ logo ngân hàng, chủ TK, số tiền và nội dung' },
  { id: 'standee', name: 'Standee Quầy', desc: 'Poster thu ngân rõ nét để bàn quầy thanh toán' },
  { id: 'compact', name: 'Nhỏ gọn', desc: 'Gọn nhẹ để nhúng app, web hoặc gửi tin nhắn' },
  { id: 'qronly', name: 'Chỉ mã QR', desc: 'Tối giản nền trắng sắc nét' },
  { id: 'halftone', name: 'Halftone Art', desc: 'Mã QR chấm hạt nghệ thuật chuẩn ECC Level H' },
];

const VALID_QR_TEMPLATES = new Set<QrStudioTemplate>(['sepay', 'standee', 'compact', 'qronly', 'halftone']);
const VALID_RECEIPT_FONTS = new Set<ReceiptFontStyle>(['sans', 'mono', 'serif']);
const VALID_HEADER_ALIGNS = new Set<'auto' | 'center' | 'left'>(['auto', 'center', 'left']);
const VALID_DIVIDERS = new Set<'auto' | ReceiptDividerStyle>(['auto', 'dashed', 'dotted', 'solid', 'double', 'ornament']);
const VALID_LOGO_SHAPES = new Set<ReceiptLogoShape>(['rounded', 'circle', 'square']);
const VALID_BILL_SEQ_MODES = new Set<BillSeqMode>(['date_random', 'counter', 'random']);

function getDefaultBankAccount(accounts: BankAccountRecord[]): BankAccountRecord | null {
  return accounts.find((a) => a.is_default) || accounts[0] || null;
}

async function resolveOrderPaymentCheck(db: D1Database, rawCode: string, explicitExpected?: number) {
  const orderCode = rawCode.trim();
  if (!orderCode) throw new Error('Thiếu mã đơn hàng order_code');

  const linkRow = await db
    .prepare('SELECT * FROM payment_links WHERE UPPER(order_code) = UPPER(?) OR LOWER(slug) = LOWER(?) LIMIT 1')
    .bind(orderCode, orderCode)
    .first<Record<string, unknown>>();
  const paymentLink = linkRow ? mapPaymentLinkRow(linkRow) : null;
  const searchCode = paymentLink?.order_code || orderCode;

  const escapedLike = searchCode.replace(/[\\%_]/g, '\\$&');
  const { results: txRows } = await (paymentLink
    ? db.prepare(`SELECT t.* FROM transactions t JOIN payment_allocations a ON a.transaction_id=t.id
        WHERE a.payment_link_id=? ORDER BY t.id DESC LIMIT 25`).bind(paymentLink.id)
    : db.prepare(
      `SELECT * FROM transactions
       WHERE transaction_type = 'credit' AND LOWER(source) NOT IN ('manual','cash','debt','simulation','import')
         AND (UPPER(COALESCE(order_id, '')) = UPPER(?) OR UPPER(COALESCE(description, '')) LIKE UPPER(?) ESCAPE '\\')
       ORDER BY id DESC LIMIT 25`,
    ).bind(searchCode, `%${escapedLike}%`)).all<Record<string, unknown>>();

  const escaped = searchCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const codeRe = new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:$|[^A-Za-z0-9])`, 'i');
  const matchedTransactions: TransactionRecord[] = txRows
    .map(mapTransactionRow)
    .filter((tx) => (tx.order_id || '').toUpperCase() === searchCode.toUpperCase() || codeRe.test(tx.description || ''));

  const totalFromTxs = matchedTransactions.reduce((sum, tx) => sum + tx.amount, 0);
  const totalReceived = paymentLink ? paymentLink.paid_amount : totalFromTxs;
  const expectedAmount =
    paymentLink && paymentLink.expected_amount > 0
      ? paymentLink.expected_amount
      : typeof explicitExpected === 'number' && Number.isFinite(explicitExpected) && explicitExpected > 0
        ? Math.round(explicitExpected)
        : 0;

  let status: 'paid' | 'underpaid' | 'overpaid' | 'unpaid' = 'unpaid';
  if (totalReceived > 0) {
    if (expectedAmount > 0) {
      if (totalReceived < expectedAmount) status = 'underpaid';
      else if (totalReceived > expectedAmount) status = 'overpaid';
      else status = 'paid';
    } else {
      status = 'paid';
    }
  } else if (paymentLink && (paymentLink.status === 'paid' || paymentLink.status === 'overpaid')) {
    status = paymentLink.status;
  }

  return {
    order_code: searchCode,
    paid: status === 'paid' || status === 'overpaid',
    status,
    expected_amount: expectedAmount,
    total_received: totalReceived,
    remaining_amount: expectedAmount > 0 ? Math.max(0, expectedAmount - totalReceived) : 0,
    payment_link: paymentLink,
    matched_transactions: matchedTransactions,
  };
}

async function getOrCreateStableProfileId(db: D1Database): Promise<string> {
  const existing = await db
    .prepare("SELECT value FROM settings WHERE key = 'mcp_profile_id' LIMIT 1")
    .first<{ value: string }>();
  if (existing?.value && /\S/.test(existing.value)) {
    return existing.value.trim();
  }
  const candidate = `prof_${crypto.randomUUID().replace(/-/g, '')}`;
  await db
    .prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('mcp_profile_id', ?, ?)")
    .bind(candidate, new Date().toISOString())
    .run();
  const persisted = await db
    .prepare("SELECT value FROM settings WHERE key = 'mcp_profile_id' LIMIT 1")
    .first<{ value: string }>();
  return persisted?.value && /\S/.test(persisted.value) ? persisted.value.trim() : candidate;
}

async function enforceMcpAiRateLimit(
  db: D1Database,
  clientIp: string,
): Promise<ReturnType<typeof toolErr> | null> {
  const rate = await consumeActionRateLimit(db, `mcp_ai:${clientIp || 'local'}`, 20, 60);
  if (!rate.allowed) {
    return toolErr(`Gọi tác vụ AI qua MCP quá nhanh. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`);
  }
  return null;
}

async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  origin: string,
  settings: AppSettings,
  effectiveAllowWrite: boolean,
  waitUntil?: (p: Promise<unknown>) => void,
  clientIp = 'local',
) {
  const def = MCP_TOOLS.find((t) => t.name === name);
  if (!def) {
    return { unknownTool: true as const };
  }

  const disabledGroup = getToolDisabledGroup(name, getDisabledGroupSet(settings));
  if (disabledGroup) {
    return {
      result: toolErr(
        `Công cụ "${name}" thuộc nhóm "${disabledGroup.id}" (${disabledGroup.label}) đang bị tắt trong MCP Tool Groups.`,
      ),
    };
  }

  const transferReadOnly = (name === 'manage_account_groups' && args.action === 'list')
    || (name === 'reconcile_internal_transfers' && args.dry_run !== false);
  if (!def.annotations.readOnlyHint && !transferReadOnly && !effectiveAllowWrite) {
    const reason = !settings.mcp_allow_write
      ? `Công cụ "${name}" bị chặn vì MCP đang bật chế độ Chỉ đọc (mcp_allow_write = false). Hãy bật quyền Ghi trong trang MCP cho AI điều khiển nếu muốn cho phép thao tác này.`
      : `Công cụ "${name}" bị chặn vì OAuth token hiện tại chỉ có quyền Chỉ đọc (scope mcp:read, thiếu mcp:write). Hãy cấp quyền mcp:write khi uỷ quyền OAuth để thực hiện thao tác này.`;
    return {
      result: toolErr(reason),
    };
  }

  const allowLocal = env.ALLOW_LOCAL_WEBHOOKS === 'true';

  try {
    switch (name) {
      case 'manage_account_groups':
        if (args.action === 'list') return {result:toolOk(await getAccountGroups(env.DB))};
        if (args.action === 'save') return {result:toolOk(await saveAccountGroup(env.DB,args))};
        return {result:toolErr('action phải là list hoặc save')};
      case 'list_internal_transfers':
        return {result:toolOk(await listInternalTransfers(env.DB,args))};
      case 'reconcile_internal_transfers':
        return {result:toolOk(await reconcileInternalTransfers(env.DB,args))};
      case 'confirm_internal_transfer':
        return {result:toolOk(await decideInternalTransfer(env.DB,args,'matched'))};
      case 'reject_internal_transfer':
        return {result:toolOk(await decideInternalTransfer(env.DB,args,'rejected'))};
      case 'update_transaction_report_visibility':
        return {result:toolOk(await updateReportVisibility(env.DB,args))};
      case 'get_profile': {
        const id = await getOrCreateStableProfileId(env.DB);
        const nameLabel = settings.shop_name.trim() || env.APP_TITLE || 'Pay Personal';
        const emailRaw = settings.inbound_email_address.trim();
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          host = '';
        }
        const profile: { id: string; name: string; email?: string; nickname: string } = {
          id,
          name: nameLabel,
          nickname: host ? `${nameLabel} (${host})` : nameLabel,
        };
        if (emailRaw.includes('@')) {
          profile.email = emailRaw;
        }
        return { result: toolOk(profile) };
      }

      case 'get_dashboard_summary': {
        const summary = await getDashboardSummary(env.DB);
        return { result: toolOk(redactDashboardSummaryForMcp(summary, effectiveAllowWrite)) };
      }

      case 'list_transactions': {
        const data = await listTransactions(env.DB, {
          page: typeof args.page === 'number' ? args.page : 1,
          limit: typeof args.limit === 'number' ? Math.min(100, Math.max(1, args.limit)) : 20,
          search: typeof args.search === 'string' ? args.search : undefined,
          bank_code: typeof args.bank_code === 'string' ? args.bank_code : undefined,
          type: typeof args.type === 'string' ? args.type : undefined,
          source: typeof args.source === 'string' ? args.source : undefined,
          webhook_status: typeof args.webhook_status === 'string' ? args.webhook_status : undefined,
          date_from: typeof args.date_from === 'string' ? args.date_from : undefined,
          tag_id: typeof args.tag_id === 'number' ? args.tag_id : undefined,
          report_visibility: typeof args.report_visibility === 'string' ? args.report_visibility : undefined,
          date_to: typeof args.date_to === 'string' ? args.date_to : undefined,
        });
        return { result: toolOk(data) };
      }

      case 'get_transaction_detail': {
        const id = Number(args.id);
        if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID giao dịch hợp lệ') };
        const detail = await getTransactionDetail(env.DB, id);
        if (!detail) return { result: toolErr(`Không tìm thấy giao dịch #${id}`) };
        return { result: toolOk(detail) };
      }

      case 'check_order_payment': {
        const code = typeof args.order_code === 'string' ? args.order_code : '';
        const expected = typeof args.expected_amount === 'number' ? args.expected_amount : undefined;
        const report = await resolveOrderPaymentCheck(env.DB, code, expected);

        let bank: ReturnType<typeof findBank>;
        let accNumber = '';
        let accHolder = '';
        if (report.payment_link) {
          bank = findBank(report.payment_link.bank_code);
          accNumber = normalizeAccountNumber(report.payment_link.account_number);
          accHolder = report.payment_link.account_holder;
        } else {
          const defAcc = getDefaultBankAccount(await listBankAccounts(env.DB));
          if (defAcc) {
            bank = findBank(defAcc.bank_code);
            accNumber = normalizeAccountNumber(defAcc.account_number);
            accHolder = defAcc.account_holder;
          }
        }

        const checkoutMeta = report.payment_link ? { checkout_url: `${origin}/pay/${report.payment_link.slug}` } : {};
        if (bank && accNumber) {
          const qrAmount =
            report.status === 'underpaid' && report.remaining_amount > 0
              ? report.remaining_amount
              : report.expected_amount > 0
                ? report.expected_amount
                : 0;
          const emvPayload = generateVietQRPayload({
            bin: bank.bin,
            accountNumber: accNumber,
            amount: qrAmount > 0 ? qrAmount : undefined,
            addInfo: report.order_code || undefined,
          });
          const pngBytes = renderVietQrPng({
            payload: emvPayload,
            template: 'sepay',
            bankCode: bank.code,
            bankShortName: bank.shortName,
            accountNumber: accNumber,
            accountHolder: accHolder,
            amount: qrAmount > 0 ? qrAmount : undefined,
            addInfo: report.order_code || undefined,
            shopName: settings.shop_name.trim() || env.APP_TITLE || 'Pay Personal',
          });
          const imgParams = new URLSearchParams({ bank: bank.code, acc: accNumber, template: 'sepay' });
          if (qrAmount > 0) imgParams.set('amount', String(qrAmount));
          if (report.order_code) imgParams.set('des', report.order_code);

          return {
            result: toolOk({
              ...report,
              bank_code: bank.code,
              bank_name: bank.shortName,
              account_number: accNumber,
              account_holder: accHolder,
              qr_amount: qrAmount,
              qr_png_url: `${origin}/img?${imgParams.toString()}`,
              qr_png_data_url: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
              amount_in_words: report.expected_amount > 0 ? amountToVietnameseWords(report.expected_amount) : null,
              ...checkoutMeta,
            }),
          };
        }

        return { result: toolOk({ ...report, ...checkoutMeta }) };
      }

      case 'list_bank_accounts': {
        const accounts = await listBankAccounts(env.DB);
        const includeBanks = Boolean(args.include_supported_banks);
        return {
          result: toolOk({
            accounts,
            default_account: getDefaultBankAccount(accounts),
            ...(includeBanks
              ? {
                  supported_banks: VIETQR_BANKS.map((b) => ({
                    code: b.code,
                    shortName: b.shortName,
                    bin: b.bin,
                    name: b.name,
                  })),
                }
              : {}),
          }),
        };
      }

      case 'generate_vietqr': {
        const owned = await resolveOwnedMcpBankAccount(env.DB, args);
        if (!owned.ok) {
          return { result: toolErr(owned.error) };
        }
        const { bank, accountNumber: accNumber, accountHolder: accHolder } = owned;

        const rawTemplate = typeof args.template === 'string' ? args.template.trim().toLowerCase() : 'sepay';
        if (!VALID_QR_TEMPLATES.has(rawTemplate as QrStudioTemplate)) {
          return { result: toolErr('template phải là sepay, standee, compact, qronly hoặc halftone') };
        }
        const template = rawTemplate as QrStudioTemplate;

        const amountNum = typeof args.amount === 'number' && Number.isFinite(args.amount) && args.amount > 0 ? Math.round(args.amount) : 0;
        const content = typeof args.content === 'string' ? args.content.trim().slice(0, 50) : '';
        const emvPayload = generateVietQRPayload({
          bin: bank.bin,
          accountNumber: accNumber,
          amount: amountNum > 0 ? amountNum : undefined,
          addInfo: content || undefined,
        });
        const qrSvgParams = new URLSearchParams({ bank: bank.code, acc: accNumber });
        if (amountNum > 0) qrSvgParams.set('amount', String(amountNum));
        if (content) qrSvgParams.set('des', content);

        const badgeText = typeof args.badge === 'string' && args.badge.trim() ? args.badge.trim().slice(0, 24) : undefined;
        const imgParams = new URLSearchParams({ bank: bank.code, acc: accNumber, template });
        if (amountNum > 0) imgParams.set('amount', String(amountNum));
        if (content) imgParams.set('des', content);
        if (badgeText) imgParams.set('badge', badgeText);
        if (typeof args.dither === 'string' && args.dither.trim()) imgParams.set('dither', normalizeDitherMethod(args.dither));
        if (typeof args.contrast === 'number' && Number.isFinite(args.contrast)) {
          imgParams.set('contrast', String(Math.max(0.2, Math.min(3.0, args.contrast))));
        }
        if (typeof args.brightness === 'number' && Number.isFinite(args.brightness)) {
          imgParams.set('brightness', String(Math.max(-0.8, Math.min(0.8, args.brightness))));
        }
        if (typeof args.color_mode === 'string' && args.color_mode.trim()) {
          imgParams.set('colormode', normalizeColorMode(args.color_mode));
        }
        if (typeof args.fg === 'string' && args.fg.trim()) imgParams.set('fg', args.fg.trim());
        if (typeof args.bg === 'string' && args.bg.trim()) imgParams.set('bg', args.bg.trim());
        if (typeof args.preset === 'string' && args.preset.trim()) imgParams.set('preset', args.preset.trim());

        const presetId = typeof args.preset === 'string' ? args.preset.trim() : '';
        const presetObj = presetId
          ? settings.halftone_presets.find((p) => p.preset_id === presetId) || null
          : null;
        const pngBytes = renderVietQrPng({
          payload: emvPayload,
          template,
          bankCode: bank.code,
          bankShortName: bank.shortName,
          accountNumber: accNumber,
          accountHolder: accHolder,
          amount: amountNum > 0 ? amountNum : undefined,
          addInfo: content || undefined,
          shopName: settings.shop_name.trim() || env.APP_TITLE || 'Pay Personal',
          badge: badgeText,
          dither: typeof args.dither === 'string' && args.dither.trim() ? normalizeDitherMethod(args.dither) : undefined,
          contrast:
            typeof args.contrast === 'number' && Number.isFinite(args.contrast)
              ? Math.max(0.2, Math.min(3.0, args.contrast))
              : undefined,
          brightness:
            typeof args.brightness === 'number' && Number.isFinite(args.brightness)
              ? Math.max(-0.8, Math.min(0.8, args.brightness))
              : undefined,
          colorMode:
            typeof args.color_mode === 'string' && args.color_mode.trim()
              ? normalizeColorMode(args.color_mode)
              : undefined,
          fgColor: typeof args.fg === 'string' && args.fg.trim() ? args.fg.trim() : undefined,
          bgColor: typeof args.bg === 'string' && args.bg.trim() ? args.bg.trim() : undefined,
          preset: presetObj,
        });

        return {
          result: toolOk({
            bank_code: bank.code,
            bank_name: bank.shortName,
            account_number: accNumber,
            account_holder: accHolder,
            amount: amountNum,
            amount_formatted: amountNum > 0 ? formatVND(amountNum) : 'Khách tự nhập',
            amount_in_words: amountNum > 0 ? amountToVietnameseWords(amountNum) : null,
            content,
            template,
            ...(badgeText ? { badge: badgeText } : {}),
            emv_payload: emvPayload,
            qr_png_url: `${origin}/img?${imgParams.toString()}`,
            qr_png_data_url: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
            qr_svg_url: `${origin}/api/qr/img?${qrSvgParams.toString()}`,
            vietqr_image_url: buildVietQRImageUrl({
              bankCode: bank.code,
              accountNumber: accNumber,
              accountHolder: accHolder || undefined,
              amount: amountNum > 0 ? amountNum : undefined,
              addInfo: content || undefined,
            }),
          }),
        };
      }

      case 'list_payment_links': {
        const status = typeof args.status === 'string' ? args.status : undefined;
        const limit = typeof args.limit === 'number' ? args.limit : 30;
        const links = await listPaymentLinks(env.DB, { status, limit });
        return {
          result: toolOk({
            payment_links: links.map((l) => ({
              ...l,
              checkout_url: `${origin}/pay/${l.slug}`,
              qr_svg_url: `${origin}/api/qr/img?bank=${encodeURIComponent(l.bank_code)}&acc=${encodeURIComponent(l.account_number)}&amount=${l.expected_amount}&des=${encodeURIComponent(l.order_code)}`,
            })),
          }),
        };
      }

      case 'list_webhooks_and_deliveries': {
        const rules = (await listWebhooks(env.DB)).map(redactWebhookRule);
        const includeDeliveries = Boolean(args.include_deliveries);
        if (!includeDeliveries) {
          return { result: toolOk({ webhooks: rules }) };
        }
        const limit = typeof args.limit === 'number' ? Math.min(100, Math.max(1, args.limit)) : 20;
        const status = typeof args.delivery_status === 'string' ? args.delivery_status : undefined;
        const deliveries = await listDeliveries(env.DB, limit, status);
        return { result: toolOk({ webhooks: rules, deliveries }) };
      }

      case 'parse_bank_message': {
        const hasPayloadObj = args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload);
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!text && !hasPayloadObj) {
          return { result: toolErr('Thiếu nội dung text hoặc payload để phân tích') };
        }
        const sender = typeof args.sender === 'string' && args.sender.trim() ? args.sender.trim() : undefined;
        const subject = typeof args.subject === 'string' && args.subject.trim() ? args.subject.trim() : undefined;
        const source = typeof args.source === 'string' && args.source.trim() ? args.source.trim() : undefined;
        const ownerId = sanitizeOwnerId(typeof args.owner_id === 'string' ? args.owner_id : 'default');

        const aiModeRaw = typeof args.ai_mode === 'string' ? args.ai_mode.trim().toLowerCase() : '';
        const aiMode: AiTestMode =
          aiModeRaw === 'force' || aiModeRaw === 'auto' || aiModeRaw === 'off'
            ? (aiModeRaw as AiTestMode)
            : typeof args.use_ai === 'boolean'
              ? args.use_ai
                ? 'force'
                : 'off'
              : 'auto';

        if (
          (aiMode === 'force' || (aiMode === 'auto' && settings.ai_fallback_enabled)) &&
          isAiRuntimeAvailable(env, settings)
        ) {
          const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
          if (rateErr) return { result: rateErr };
        }

        let draftRule: UniversalParserRule | null = null;
        if (args.draft_rule && typeof args.draft_rule === 'object' && !Array.isArray(args.draft_rule)) {
          const dr = sanitizeUniversalParserRuleInput(
            { id: 'draft_mcp_preview', ...(args.draft_rule as Record<string, unknown>) },
            undefined,
            ownerId,
            new Date().toISOString(),
          );
          if (dr.error || !dr.rule) {
            return { result: toolErr(dr.error || 'draft_rule không hợp lệ') };
          }
          draftRule = dr.rule;
        }

        const previewSettings = { ...settings, ...validateAiTuning(args), ...(args.model_override !== undefined ? { ai_provider: 'workers_ai' as const, ai_model: validateWorkersModel(args.model_override), ai_fallback_models: [] } : {}), ...(args.ai_fallback_models !== undefined ? { ai_fallback_models: validateAiFallbackModels(args.ai_fallback_models) } : {}), ai_fallback_telegram_notify: false };
        const payloadVal = hasPayloadObj ? args.payload : text;
        const evalRes = await evaluateNotificationPipeline({
          waitUntil,
          db: env.DB,
          env,
          payload: payloadVal,
          source,
          sender,
          subject,
          ownerId,
          draftRule,
          aiMode,
          settings: previewSettings,
        });

        return {
          result: toolOk({
            used_ai: evalRes.aiMeta.usedAi,
            provider: evalRes.aiMeta.providerUsed,
            model: evalRes.aiMeta.modelUsed,
            ai_reason: evalRes.aiMeta.aiReason,
            ai_error: evalRes.aiMeta.aiError,
            parsed: evalRes.finalParsed,
            engine: evalRes.engine,
            normalized: evalRes.finalNormalized,
            stages: evalRes.stages,
            duplicate_check: evalRes.stages.validation_and_dedupe.duplicate_check,
            ai_prompts: evalRes.aiPrompts,
          }),
        };
      }

      case 'ingest_notification': {
        const hasPayloadObj = args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload);
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!text && !hasPayloadObj) {
          return { result: toolErr('Thiếu nội dung text hoặc payload thông báo') };
        }
        const sender = typeof args.sender === 'string' && args.sender.trim() ? args.sender.trim() : undefined;
        const subject = typeof args.subject === 'string' && args.subject.trim() ? args.subject.trim() : undefined;
        const source = typeof args.source === 'string' && args.source.trim() ? args.source.trim() : undefined;
        const externalEventId =
          typeof args.external_event_id === 'string' && args.external_event_id.trim()
            ? args.external_event_id.trim()
            : undefined;
        const ownerId = typeof args.owner_id === 'string' && args.owner_id.trim() ? args.owner_id.trim() : undefined;
        const aiModeRaw = typeof args.ai_mode === 'string' ? args.ai_mode.trim().toLowerCase() : '';
        const aiMode: AiTestMode =
          aiModeRaw === 'force' || aiModeRaw === 'auto' || aiModeRaw === 'off' ? (aiModeRaw as AiTestMode) : 'auto';

        if (aiMode === 'force' && isAiRuntimeAvailable(env, settings)) {
          const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
          if (rateErr) return { result: rateErr };
        }

        const payloadObj: Record<string, unknown> = hasPayloadObj
          ? { ...(args.payload as Record<string, unknown>) }
          : {
              message: text,
              ...(sender ? { sender } : {}),
              ...(subject ? { title: subject, subject } : {}),
              ...(source ? { source } : {}),
              ...(externalEventId ? { event_id: externalEventId } : {}),
            };

        if (text && !ownerId && splitNotificationBatch(text).length > 1) {
          const batchOutcome = await ingestWebhookJson({
            db: env.DB,
            env,
            rawBody: JSON.stringify(payloadObj),
            body: payloadObj,
            waitUntil,
          });
          return { result: toolOk(batchOutcome) };
        }

        const outcome = await ingestUniversalPayload({
          db: env.DB,
          env,
          rawBody: JSON.stringify(payloadObj),
          payload: payloadObj,
          source,
          sender,
          subject,
          externalEventId,
          ownerId,
          aiMode,
          waitUntil,
        });
        return { result: toolOk(outcome) };
      }

      case 'verify_transfer_receipt': {
        const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
        if (rateErr) return { result: rateErr };
        try {
          const result = await verifyTransferReceiptImage({
            db: env.DB,
            ai: env.AI,
            settings,
            allowLocal,
            imageDataUrl: args.image_data_url,
            expectedOrderCode: typeof args.expected_order_code === 'string' ? args.expected_order_code : undefined,
            expectedAmount: typeof args.expected_amount === 'number' ? args.expected_amount : undefined,
          });
          return { result: toolOk(result) };
        } catch (err) {
          if (err instanceof VisionInputError) {
            return { result: toolErr(err.message) };
          }
          return {
            result: toolErr(err instanceof Error ? err.message : 'Không thể phân tích ảnh biên lai'),
          };
        }
      }

      case 'get_shop_settings': {
        return { result: toolOk(toPublicMcpSettings(settings, effectiveAllowWrite)) };
      }

      case 'create_payment_link': {
        const owned = await resolveOwnedMcpBankAccount(env.DB, args);
        if (!owned.ok) {
          return { result: toolErr(owned.error) };
        }
        const { bank, accountNumber, accountHolder } = owned;
        const bankCode = bank.code;

        const created: PaymentLinkRecord = await createPaymentLink(env.DB, {
          title: typeof args.title === 'string' ? args.title : '',
          expected_amount: typeof args.expected_amount === 'number' ? args.expected_amount : undefined,
          discount: typeof args.discount === 'number' ? args.discount : undefined,
          items: Array.isArray(args.items) ? (args.items as OrderLineItem[]) : undefined,
          order_code: typeof args.order_code === 'string' ? args.order_code : undefined,
          customer_name: typeof args.customer_name === 'string' ? args.customer_name : undefined,
          expires_in_minutes:
            typeof args.expires_in_minutes === 'number' ? args.expires_in_minutes : undefined,
          bank_code: bankCode,
          account_number: accountNumber,
          account_holder: accountHolder,
        });
        if (created.expires_at) {
          await scheduleRealtimeWakeup(env, Date.parse(created.expires_at));
        }

        const emvPayload = generateVietQRPayload({
          bin: bank.bin,
          accountNumber: created.account_number,
          amount: created.expected_amount > 0 ? created.expected_amount : undefined,
          addInfo: created.order_code || undefined,
        });
        const pngBytes = renderVietQrPng({
          payload: emvPayload,
          template: 'sepay',
          bankCode: created.bank_code,
          bankShortName: bank.shortName,
          accountNumber: created.account_number,
          accountHolder: created.account_holder,
          amount: created.expected_amount > 0 ? created.expected_amount : undefined,
          addInfo: created.order_code || undefined,
          shopName: settings.shop_name.trim() || env.APP_TITLE || 'Pay Personal',
        });

        return {
          result: toolOk({
            payment_link: created,
            checkout_url: `${origin}/pay/${created.slug}`,
            qr_png_url: `${origin}/img?bank=${encodeURIComponent(created.bank_code)}&acc=${encodeURIComponent(created.account_number)}&amount=${created.expected_amount}&des=${encodeURIComponent(created.order_code)}&template=sepay`,
            qr_png_data_url: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
            qr_svg_url: `${origin}/api/qr/img?bank=${encodeURIComponent(created.bank_code)}&acc=${encodeURIComponent(created.account_number)}&amount=${created.expected_amount}&des=${encodeURIComponent(created.order_code)}`,
            amount_in_words: created.expected_amount > 0 ? amountToVietnameseWords(created.expected_amount) : null,
          }),
        };
      }

      case 'cancel_payment_link': {
        let linkId = typeof args.id === 'number' ? args.id : 0;
        if (!linkId && typeof args.order_code === 'string' && args.order_code.trim()) {
          const row = await env.DB
            .prepare('SELECT id FROM payment_links WHERE UPPER(order_code) = UPPER(?) OR LOWER(slug) = LOWER(?) LIMIT 1')
            .bind(args.order_code.trim(), args.order_code.trim())
            .first<{ id: number }>();
          if (row) linkId = Number(row.id);
        }
        if (!linkId) return { result: toolErr('Cần truyền id hoặc order_code của Payment Link') };
        const updated = await cancelPaymentLink(env.DB, linkId);
        if (!updated) return { result: toolErr(`Không tìm thấy Link thanh toán #${linkId}`) };
        await broadcastRealtimePaymentLink(env, updated);
        return { result: toolOk(updated) };
      }

      case 'delete_payment_link': {
        let row: { id: number; order_code: string; slug: string } | null = null;
        if (typeof args.id === 'number' && Number.isInteger(args.id) && args.id > 0) {
          row = await env.DB
            .prepare('SELECT id, order_code, slug FROM payment_links WHERE id = ? LIMIT 1')
            .bind(args.id)
            .first<{ id: number; order_code: string; slug: string }>();
        } else if (typeof args.order_code === 'string' && args.order_code.trim()) {
          const code = args.order_code.trim();
          row = await env.DB
            .prepare('SELECT id, order_code, slug FROM payment_links WHERE UPPER(order_code) = UPPER(?) OR LOWER(slug) = LOWER(?) LIMIT 1')
            .bind(code, code)
            .first<{ id: number; order_code: string; slug: string }>();
        } else {
          return { result: toolErr('Cần truyền id hoặc order_code của Payment Link cần xoá') };
        }
        if (!row) {
          return { result: toolErr('Không tìm thấy Link thanh toán để xoá') };
        }
        await env.DB.prepare('DELETE FROM payment_links WHERE id = ?').bind(row.id).run();
        return {
          result: toolOk({
            deleted: true,
            id: Number(row.id),
            order_code: String(row.order_code),
            slug: String(row.slug),
          }),
        };
      }

      case 'upsert_bank_account': {
        const bank = findBank(typeof args.bank_code === 'string' ? args.bank_code : '');
        const accNum = normalizeAccountNumber(typeof args.account_number === 'string' ? args.account_number : '');
        const holder = typeof args.account_holder === 'string' ? args.account_holder.trim().toUpperCase() : '';
        const prefix =
          typeof args.default_prefix === 'string' && args.default_prefix.trim()
            ? args.default_prefix.trim().toUpperCase()
            : 'DH';
        if (!bank || !accNum || !holder) {
          return { result: toolErr('Thiếu hoặc sai bank_code / account_number / account_holder') };
        }

        const existing = await env.DB
          .prepare(
            "SELECT id FROM bank_accounts WHERE UPPER(bank_code) = UPPER(?) AND REPLACE(REPLACE(REPLACE(REPLACE(account_number, ' ', ''), CHAR(160), ''), '-', ''), '.', '') = ? LIMIT 1",
          )
          .bind(bank.code, accNum)
          .first<{ id: number }>();
        const existingCount = await env.DB
          .prepare('SELECT COUNT(*) as cnt FROM bank_accounts')
          .first<{ cnt: number }>();
        const shouldBeDefault = Boolean(args.is_default) || (!existing && (existingCount?.cnt || 0) === 0);

        if (shouldBeDefault) {
          await env.DB.prepare('UPDATE bank_accounts SET is_default = 0').run();
        }

        if (existing) {
          await env.DB
            .prepare(
              'UPDATE bank_accounts SET bank_bin = ?, bank_name = ?, account_number = ?, account_holder = ?, default_prefix = ?, is_default = CASE WHEN ? = 1 THEN 1 ELSE is_default END WHERE id = ?',
            )
            .bind(bank.bin, bank.shortName, accNum, holder, prefix, shouldBeDefault ? 1 : 0, existing.id)
            .run();
        } else {
          await env.DB
            .prepare(
              `INSERT INTO bank_accounts (
                bank_code, bank_bin, bank_name, account_number, account_holder, default_prefix, is_default, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(bank.code, bank.bin, bank.shortName, accNum, holder, prefix, shouldBeDefault ? 1 : 0, new Date().toISOString())
            .run();
        }

        invalidateBankAccountsCache(env.DB);
        const accounts = await listBankAccounts(env.DB);
        return { result: toolOk({ accounts, default_account: getDefaultBankAccount(accounts) }) };
      }

      case 'set_default_bank_account': {
        const id = Number(args.id);
        if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID tài khoản hợp lệ') };
        const row = await env.DB.prepare('SELECT id FROM bank_accounts WHERE id = ?').bind(id).first<{ id: number }>();
        if (!row) return { result: toolErr(`Không tìm thấy tài khoản ngân hàng #${id}`) };
        await env.DB.batch([
          env.DB.prepare('UPDATE bank_accounts SET is_default = 0'),
          env.DB.prepare('UPDATE bank_accounts SET is_default = 1 WHERE id = ?').bind(id),
        ]);
        invalidateBankAccountsCache(env.DB);
        const accounts = await listBankAccounts(env.DB);
        return { result: toolOk({ accounts, default_account: getDefaultBankAccount(accounts) }) };
      }

      case 'delete_bank_account': {
        const id = Number(args.id);
        if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID tài khoản hợp lệ') };
        const row = await env.DB.prepare('SELECT id FROM bank_accounts WHERE id = ?').bind(id).first<{ id: number }>();
        if (!row) return { result: toolErr(`Không tìm thấy tài khoản ngân hàng #${id}`) };
        await env.DB.prepare('DELETE FROM bank_accounts WHERE id = ?').bind(id).run();
        invalidateBankAccountsCache(env.DB);
        return { result: toolOk({ deleted_id: id, accounts: await listBankAccounts(env.DB) }) };
      }

      case 'update_shop_settings': {
        const safePatch: Partial<AppSettings> = {};
        if (args.shop_name !== undefined) safePatch.shop_name = String(args.shop_name);
        if (args.shop_phone !== undefined) safePatch.shop_phone = String(args.shop_phone);
        if (args.shop_address !== undefined) safePatch.shop_address = String(args.shop_address);
        if (args.receipt_footer !== undefined) safePatch.receipt_footer = String(args.receipt_footer);
        if (args.qr_subtitle !== undefined) safePatch.qr_subtitle = String(args.qr_subtitle);
        if (args.qr_preset_tags !== undefined) {
          safePatch.qr_preset_tags = Array.isArray(args.qr_preset_tags) ? args.qr_preset_tags.map(String) : [];
        }
        if (args.order_prefixes !== undefined) {
          safePatch.order_prefixes = Array.isArray(args.order_prefixes) ? args.order_prefixes.map(String) : [];
        }
        if (args.ai_fallback_enabled !== undefined) {
          safePatch.ai_fallback_enabled = Boolean(args.ai_fallback_enabled);
        }
        if (args.telegram_enabled !== undefined) {
          safePatch.telegram_enabled = Boolean(args.telegram_enabled);
        }
        if (args.inbound_email_address !== undefined) {
          safePatch.inbound_email_address = String(args.inbound_email_address);
        }
        const updated = await updateSettings(env.DB, safePatch, env);
        return { result: toolOk(toPublicMcpSettings(updated, effectiveAllowWrite)) };
      }

      case 'manage_webhook': {
        const action = typeof args.action === 'string' ? args.action : '';
        if (action === 'create') {
          const whName = typeof args.name === 'string' ? args.name.trim() : '';
          const whUrl = typeof args.url === 'string' ? args.url.trim() : '';
          if (!whName || !whUrl) return { result: toolErr('Tạo Webhook cần name và url') };
          assertAllowedWebhookUrl(whUrl, allowLocal);
          const created = await createWebhook(env.DB, {
            name: whName,
            url: whUrl,
            http_method: normalizeWebhookMethod(typeof args.http_method === 'string' ? args.http_method : undefined),
            payload_format: (args.payload_format as WebhookRule['payload_format']) || 'sepay',
            auth_type: 'none',
            filter_type: (args.filter_type as WebhookRule['filter_type']) || 'credit',
            require_sepay_ack: Boolean(args.require_sepay_ack),
            is_active: args.is_active !== false,
          });
          return { result: toolOk({ webhook: redactWebhookRule(created) }) };
        }
        if (action === 'update') {
          const id = Number(args.id);
          if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID webhook') };
          const patch: Record<string, unknown> = {};
          if (args.name !== undefined) patch.name = String(args.name);
          if (args.url !== undefined) {
            assertAllowedWebhookUrl(String(args.url), allowLocal);
            patch.url = String(args.url);
          }
          if (args.http_method !== undefined) patch.http_method = normalizeWebhookMethod(String(args.http_method));
          if (args.payload_format !== undefined) patch.payload_format = args.payload_format;
          if (args.filter_type !== undefined) patch.filter_type = args.filter_type;
          if (args.is_active !== undefined) patch.is_active = Boolean(args.is_active);
          if (args.require_sepay_ack !== undefined) patch.require_sepay_ack = Boolean(args.require_sepay_ack);
          const updated = await updateWebhook(env.DB, id, patch, allowLocal);
          if (!updated) return { result: toolErr(`Webhook #${id} không tồn tại`) };
          return { result: toolOk({ webhook: redactWebhookRule(updated) }) };
        }
        if (action === 'delete') {
          const id = Number(args.id);
          if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID webhook') };
          await env.DB.batch([
            env.DB.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').bind(id),
            env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(id),
          ]);
          invalidateDashboardCache(env.DB);
          return { result: toolOk({ deleted_webhook_id: id }) };
        }
        if (action === 'test') {
          const id = Number(args.id);
          if (!Number.isInteger(id) || id <= 0) return { result: toolErr('Thiếu ID webhook') };
          const rule = await getWebhookById(env.DB, id);
          if (!rule) return { result: toolErr(`Webhook #${id} không tồn tại`) };
          const testOutcome = await sendTestWebhook(rule, {}, allowLocal);
          return { result: toolOk({ ...testOutcome, request_headers: undefined }) };
        }
        if (action === 'retry_transaction') {
          const txId = Number(args.transaction_id || args.id);
          if (!Number.isInteger(txId) || txId <= 0) return { result: toolErr('Thiếu transaction_id') };
          const detail = await getTransactionDetail(env.DB, txId);
          if (!detail) return { result: toolErr(`Giao dịch #${txId} không tồn tại`) };
          await retryTransactionDeliveries(env.DB, detail, settings, allowLocal);
          await syncRealtimeAlarmFromDb(env);
          const updatedDetail = await getTransactionDetail(env.DB, txId);
          if (updatedDetail) {
            await broadcastRealtimeTransactionUpdate(env, {
              ...updatedDetail,
              raw_data: null,
              deliveries: [],
            });
          }
          return { result: toolOk({ retried_transaction_id: txId, detail: updatedDetail }) };
        }
        return { result: toolErr('action phải là create, update, delete, test hoặc retry_transaction') };
      }

      case 'record_manual_transaction': {
        const amount = Math.round(Number(args.amount || 0));
        if (!Number.isFinite(amount) || amount <= 0) {
          return { result: toolErr('Số tiền giao dịch phải > 0 VND') };
        }
        const accounts = await listBankAccounts(env.DB);
        const defAcc = getDefaultBankAccount(accounts);
        const txType = args.transaction_type === 'debit' ? 'debit' : 'credit';
        const rawArgAcc = normalizeAccountNumber(typeof args.account_number === 'string' ? args.account_number : '');
        const explicitBank = typeof args.bank_code === 'string' ? args.bank_code.trim().toUpperCase() : '';
        // A nickname without a bank must be unique across the whole shop.
        const bankCode = explicitBank || (/[^\d]/.test(rawArgAcc) ? 'OTHER' : defAcc?.bank_code || 'TPB');
        const bank = findBank(bankCode);
        const fallback = defAcc?.bank_code === (bank?.code || bankCode) ? defAcc.account_number : '';
        const accountNumber = rawArgAcc || normalizeAccountNumber(fallback);
        const orderCode = typeof args.order_code === 'string' ? args.order_code.trim().toUpperCase() : '';
        const refCode =
          typeof args.reference_code === 'string' && args.reference_code.trim()
            ? args.reference_code.trim()
            : `MCP${Date.now()}${Math.floor(10 + Math.random() * 90)}`;
        const senderName = typeof args.sender_name === 'string' ? args.sender_name.trim() : '';
        const rawDesc = typeof args.description === 'string' ? args.description.trim() : '';
        const content = [orderCode, senderName ? `Tu ${senderName}` : '', rawDesc || 'Ghi nhan qua MCP']
          .filter(Boolean)
          .join(' ');

        const payload = {
          id: refCode,
          gateway: bank?.shortName || bankCode,
          accountNumber,
          transferType: txType === 'debit' ? 'out' : 'in',
          transferAmount: amount,
          content,
          code: orderCode || undefined,
          referenceCode: refCode,
        };
        const outcome = await ingestWebhookJson({
          db: env.DB,
          env,
          rawBody: JSON.stringify(payload),
          body: payload,
          origin: 'manual',
          waitUntil,
        });
        return { result: toolOk(outcome) };
      }

      case 'get_product_catalog': {
        const catalog = await loadMergedCatalog(settings, allowLocal);
        return {
          result: toolOk({
            catalog_api_url: settings.catalog_api_url,
            has_catalog_api_key: Boolean(settings.catalog_api_key),
            preset_items: settings.catalog_preset_items,
            ...catalog,
          }),
        };
      }

      case 'configure_catalog_api': {
        const rawMap =
          args.mapping && typeof args.mapping === 'object' && !Array.isArray(args.mapping)
            ? (args.mapping as Record<string, unknown>)
            : null;
        const baseMap =
          rawMap &&
          typeof rawMap.preset === 'string' &&
          rawMap.preset in CATALOG_MAPPING_PRESETS &&
          rawMap.preset !== settings.catalog_mapping.preset
            ? CATALOG_MAPPING_PRESETS[rawMap.preset as keyof typeof CATALOG_MAPPING_PRESETS]
            : settings.catalog_mapping;
        const nextMapping = rawMap ? sanitizeCatalogMapping({ ...baseMap, ...rawMap }) : settings.catalog_mapping;

        const targetUrl = args.url !== undefined ? String(args.url).trim() : settings.catalog_api_url;
        const shouldSave = args.save !== false;

        const keyRes = resolveOriginBoundSecret({
          storedUrl: settings.catalog_api_url,
          storedSecret: settings.catalog_api_key,
          targetUrl,
          submittedSecret: typeof args.api_key === 'string' ? args.api_key : undefined,
          allowLocal,
          secretLabel: 'API Key nguồn sản phẩm',
        });

        let report: CatalogInspectionResult | null = null;
        if (args.sample_json !== undefined) {
          let parsedSample: unknown = args.sample_json;
          if (typeof args.sample_json === 'string') {
            try {
              parsedSample = JSON.parse(args.sample_json);
            } catch {
              return { result: toolErr('sample_json không phải dữ liệu JSON hợp lệ') };
            }
          }
          report = inspectCatalogPayload(parsedSample, nextMapping, 'sorted');
        } else if (targetUrl) {
          const rawPayload = await fetchRemoteCatalogPayload(targetUrl, keyRes.secret, allowLocal);
          report = inspectCatalogPayload(rawPayload, nextMapping, 'sorted');
        } else if (args.url !== '') {
          return {
            result: toolErr('Chưa có catalog_api_url. Hãy truyền url hoặc sample_json để kiểm tra và ánh xạ cấu trúc.'),
          };
        }

        let updatedSettings = settings;
        if (shouldSave) {
          const patch: Partial<AppSettings> = { catalog_mapping: nextMapping };
          if (args.url !== undefined) patch.catalog_api_url = targetUrl;
          if (typeof args.api_key === 'string') patch.catalog_api_key = args.api_key;
          updatedSettings = await updateSettings(env.DB, patch, env);
        }

        return {
          result: toolOk({
            saved: shouldSave,
            catalog_api_url: updatedSettings.catalog_api_url,
            has_catalog_api_key: Boolean(updatedSettings.catalog_api_key),
            catalog_mapping: nextMapping,
            count: report?.count ?? 0,
            detected_array_paths: report?.detected_array_paths ?? [],
            sample_keys: report?.sample_keys ?? [],
            raw_sample: report?.raw_sample ?? [],
            mapped_preview: report ? report.items.slice(0, 15) : [],
          }),
        };
      }

      case 'manage_product_catalog': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        const current = [...settings.catalog_preset_items];
        let nextItems: CatalogItem[];

        if (action === 'upsert' || action === 'replace') {
          if (!Array.isArray(args.items)) {
            return { result: toolErr(`Thao tác "${action}" cần truyền mảng items`) };
          }
          const incomingMapping =
            args.mapping && typeof args.mapping === 'object' && !Array.isArray(args.mapping)
              ? sanitizeCatalogMapping(args.mapping)
              : undefined;
          const normalized = normalizeCatalogPayload(args.items, incomingMapping);
          if (action === 'replace') {
            nextItems = normalized.slice(0, 300);
          } else {
            const byName = new Map<string, CatalogItem>();
            for (const item of current) byName.set(item.name.toLowerCase(), item);
            for (const item of normalized) byName.set(item.name.toLowerCase(), item);
            nextItems = Array.from(byName.values()).slice(0, 300);
          }
        } else if (action === 'import_lines') {
          const text = typeof args.lines_text === 'string' ? args.lines_text : '';
          const parsed = parseQuickMenuLines(text);
          if (parsed.length === 0) {
            return { result: toolErr('Không nhận diện được dòng món nào trong lines_text (VD: "Cà phê sữa - 29k")') };
          }
          const byName = new Map<string, CatalogItem>();
          for (const item of current) byName.set(item.name.toLowerCase(), item);
          for (const item of parsed) byName.set(item.name.toLowerCase(), item);
          nextItems = Array.from(byName.values()).slice(0, 300);
        } else if (action === 'delete') {
          const targets = Array.isArray(args.delete_ids)
            ? new Set(args.delete_ids.map((x) => String(x).trim().toLowerCase()).filter(Boolean))
            : new Set<string>();
          if (targets.size === 0) {
            return { result: toolErr('Cần truyền mảng delete_ids gồm ID hoặc tên món muốn xoá') };
          }
          nextItems = current.filter(
            (item) => !targets.has(item.id.toLowerCase()) && !targets.has(item.name.toLowerCase()),
          );
        } else {
          return { result: toolErr('action phải là upsert, replace, delete hoặc import_lines') };
        }

        const updated = await updateSettings(env.DB, { catalog_preset_items: nextItems }, env);
        return {
          result: toolOk({
            action,
            preset_count: updated.catalog_preset_items.length,
            preset_items: updated.catalog_preset_items,
          }),
        };
      }

      case 'configure_receipt_style': {
        const nextStyleDraft: Record<string, unknown> = { ...settings.receipt_style };
        let styleTouched = false;

        if (args.template !== undefined) {
          const tpl = String(args.template).trim();
          if (!(RECEIPT_TEMPLATE_IDS as readonly string[]).includes(tpl)) {
            return { result: toolErr(`Mẫu hoá đơn không hợp lệ. Chọn 1 trong: ${RECEIPT_TEMPLATE_IDS.join(', ')}`) };
          }
          nextStyleDraft.template = tpl;
          styleTouched = true;
        }
        if (args.accent_color !== undefined) {
          const hex = String(args.accent_color).trim();
          if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
            return { result: toolErr('accent_color phải là mã màu hex 6 ký tự dạng #RRGGBB (VD: #1d4ed8)') };
          }
          nextStyleDraft.accent_color = hex.toLowerCase();
          styleTouched = true;
        }
        if (args.font_style !== undefined) {
          const fs = String(args.font_style).trim();
          if (!VALID_RECEIPT_FONTS.has(fs as ReceiptFontStyle)) {
            return { result: toolErr('font_style phải là sans, mono hoặc serif') };
          }
          nextStyleDraft.font_style = fs;
          styleTouched = true;
        }
        if (args.header_align !== undefined) {
          const ha = String(args.header_align).trim();
          if (!VALID_HEADER_ALIGNS.has(ha as 'auto' | 'center' | 'left')) {
            return { result: toolErr('header_align phải là auto, center hoặc left') };
          }
          nextStyleDraft.header_align = ha;
          styleTouched = true;
        }
        if (args.divider_style !== undefined) {
          const ds = String(args.divider_style).trim();
          if (!VALID_DIVIDERS.has(ds as 'auto' | ReceiptDividerStyle)) {
            return { result: toolErr('divider_style phải là auto, dashed, dotted, solid, double hoặc ornament') };
          }
          nextStyleDraft.divider_style = ds;
          styleTouched = true;
        }
        if (args.show_logo !== undefined) {
          nextStyleDraft.show_logo = Boolean(args.show_logo);
          styleTouched = true;
        }
        if (args.logo_shape !== undefined) {
          const ls = String(args.logo_shape).trim();
          if (!VALID_LOGO_SHAPES.has(ls as ReceiptLogoShape)) {
            return { result: toolErr('logo_shape phải là rounded, circle hoặc square') };
          }
          nextStyleDraft.logo_shape = ls;
          styleTouched = true;
        }
        if (args.logo_size !== undefined) {
          const sz = Number(args.logo_size);
          if (!Number.isFinite(sz) || sz < 28 || sz > 96) {
            return { result: toolErr('logo_size phải nằm trong khoảng 28 đến 96') };
          }
          nextStyleDraft.logo_size = Math.round(sz);
          styleTouched = true;
        }
        if (args.custom_tagline !== undefined) {
          nextStyleDraft.custom_tagline = String(args.custom_tagline);
          styleTouched = true;
        }
        if (args.stamp_label !== undefined) {
          nextStyleDraft.stamp_label = String(args.stamp_label);
          styleTouched = true;
        }

        const patch: Partial<AppSettings> = {};
        if (styleTouched) {
          patch.receipt_style = sanitizeReceiptStyle(nextStyleDraft);
        }
        if (args.receipt_footer !== undefined) {
          patch.receipt_footer = String(args.receipt_footer);
        }
        if (args.bill_prefix !== undefined) {
          patch.bill_prefix = String(args.bill_prefix);
        }
        if (args.bill_seq_mode !== undefined) {
          const mode = String(args.bill_seq_mode).trim();
          if (!VALID_BILL_SEQ_MODES.has(mode as BillSeqMode)) {
            return { result: toolErr('bill_seq_mode phải là date_random, counter hoặc random') };
          }
          patch.bill_seq_mode = mode as BillSeqMode;
        }
        if (args.bill_next_seq !== undefined) {
          patch.bill_next_seq = Number(args.bill_next_seq);
        }
        if (args.clear_logo === true) {
          patch.receipt_logo = '';
        }

        const updated = await updateSettings(env.DB, patch, env);
        if (patch.staff_viewer_enabled === false || patch.staff_allowed_banks !== undefined) {
          await revokeStaffRealtimeSockets(env);
          await deleteStaffPushSubscriptions(env.DB);
        }
        return { result: toolOk(toPublicMcpSettings(updated, effectiveAllowWrite)) };
      }

      case 'configure_alerts_and_security': {
        const patch: Partial<AppSettings> = {};
        if (args.telegram_enabled !== undefined) patch.telegram_enabled = Boolean(args.telegram_enabled);
        if (args.telegram_bot_token !== undefined) patch.telegram_bot_token = String(args.telegram_bot_token);
        if (args.telegram_chat_id !== undefined) patch.telegram_chat_id = String(args.telegram_chat_id);
        if (args.ai_fallback_enabled !== undefined) patch.ai_fallback_enabled = Boolean(args.ai_fallback_enabled);
        if (args.ai_model !== undefined) patch.ai_model = String(args.ai_model);
        if (args.strict_email_whitelist !== undefined) {
          patch.strict_email_whitelist = Boolean(args.strict_email_whitelist);
        }
        if (args.inbound_email_address !== undefined) {
          patch.inbound_email_address = String(args.inbound_email_address);
        }
        if (args.email_backup_forward_to !== undefined) {
          patch.email_backup_forward_to = String(args.email_backup_forward_to);
        }
        if (args.staff_viewer_enabled !== undefined) {
          patch.staff_viewer_enabled = Boolean(args.staff_viewer_enabled);
        }
        if (args.staff_allowed_banks !== undefined) {
          if (!Array.isArray(args.staff_allowed_banks)) {
            return { result: toolErr('staff_allowed_banks phải là mảng mã ngân hàng') };
          }
          patch.staff_allowed_banks = args.staff_allowed_banks.map((b) => String(b).trim().toUpperCase()).filter(Boolean);
        }

        const rawSenders = Array.isArray(args.senders)
          ? args.senders
          : Array.isArray(args.allowed_email_senders)
            ? args.allowed_email_senders
            : null;
        if (args.senders_action !== undefined && rawSenders === null) {
          return { result: toolErr('Cần truyền mảng senders (hoặc allowed_email_senders) khi dùng senders_action') };
        }
        if (rawSenders !== null) {
          const action = typeof args.senders_action === 'string' ? args.senders_action.trim() : 'replace';
          const normalized = rawSenders.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
          if (action === 'add') {
            patch.allowed_email_senders = Array.from(new Set([...settings.allowed_email_senders, ...normalized]));
          } else if (action === 'remove') {
            const removeSet = new Set(normalized);
            patch.allowed_email_senders = settings.allowed_email_senders.filter(
              (s) => !removeSet.has(s.trim().toLowerCase()),
            );
          } else if (action === 'replace') {
            patch.allowed_email_senders = Array.from(new Set(normalized));
          } else {
            return { result: toolErr('senders_action phải là replace, add hoặc remove') };
          }
        }

        const updated = await updateSettings(env.DB, patch, env);
        if (patch.staff_viewer_enabled === false || patch.staff_allowed_banks !== undefined) {
          await revokeStaffRealtimeSockets(env);
          await deleteStaffPushSubscriptions(env.DB);
        }
        return { result: toolOk(toPublicMcpSettings(updated, effectiveAllowWrite)) };
      }

      case 'manage_halftone_presets': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        if (action === 'list') {
          return {
            result: toolOk({
              action: 'list',
              count: settings.halftone_presets.length,
              presets: settings.halftone_presets.map(summarizeHalftonePreset),
            }),
          };
        }
        if (action === 'create_procedural') {
          if (args.fg !== undefined && !parseHexRgb(String(args.fg))) {
            return { result: toolErr('Màu fg phải là mã hex hợp lệ (VD: #0f172a)') };
          }
          if (args.bg !== undefined && !parseHexRgb(String(args.bg))) {
            return { result: toolErr('Màu bg phải là mã hex hợp lệ (VD: #ffffff)') };
          }
          const gridW =
            typeof args.grid_w === 'number' && Number.isFinite(args.grid_w)
              ? Math.max(63, Math.min(270, Math.floor(args.grid_w)))
              : CANONICAL_HALFTONE_GRID_W;
          const dither = normalizeDitherMethod(typeof args.dither === 'string' ? args.dither : undefined);
          const contrast =
            typeof args.contrast === 'number' && Number.isFinite(args.contrast)
              ? Math.max(0.2, Math.min(3.0, args.contrast))
              : 1.25;
          const brightness =
            typeof args.brightness === 'number' && Number.isFinite(args.brightness)
              ? Math.max(-0.8, Math.min(0.8, args.brightness))
              : 0;
          const colorMode = normalizeColorMode(typeof args.color_mode === 'string' ? args.color_mode : undefined);
          const bits = buildDefaultHalftoneArtGrid(gridW, { dither, contrast, brightness });
          const bitsPack = packDarkBits(bits);
          const rawId = typeof args.preset_id === 'string' ? args.preset_id.trim() : '';
          const presetId = rawId || `ht_${Date.now().toString(36)}_${Math.floor(100 + Math.random() * 900)}`;
          const sanitized = sanitizeHalftonePreset({
            preset_id: presetId,
            name: typeof args.name === 'string' && args.name.trim() ? args.name.trim() : presetId,
            grid_w: gridW,
            dither,
            contrast,
            brightness,
            color_mode: colorMode,
            fg: typeof args.fg === 'string' && args.fg.trim() ? args.fg.trim() : '#0f172a',
            bg: typeof args.bg === 'string' && args.bg.trim() ? args.bg.trim() : '#ffffff',
            bits_pack: bitsPack,
            created_at: new Date().toISOString(),
          });
          if (!sanitized) {
            return { result: toolErr('Thông số Halftone Preset không hợp lệ (preset_id chỉ gồm chữ, số, _ hoặc -)') };
          }
          const nextList = [
            sanitized,
            ...settings.halftone_presets.filter((p) => p.preset_id !== sanitized.preset_id),
          ].slice(0, 20);
          const updated = await updateSettings(env.DB, { halftone_presets: nextList }, env);
          return {
            result: toolOk({
              action: 'create_procedural',
              preset: summarizeHalftonePreset(sanitized),
              presets: updated.halftone_presets.map(summarizeHalftonePreset),
            }),
          };
        }
        if (action === 'delete') {
          const targetId = typeof args.preset_id === 'string' ? args.preset_id.trim() : '';
          if (!targetId) {
            return { result: toolErr('Cần truyền preset_id muốn xoá') };
          }
          const exists = settings.halftone_presets.some((p) => p.preset_id === targetId);
          if (!exists) {
            return { result: toolErr(`Không tìm thấy mẫu Halftone "${targetId}"`) };
          }
          const nextList = settings.halftone_presets.filter((p) => p.preset_id !== targetId);
          const updated = await updateSettings(env.DB, { halftone_presets: nextList }, env);
          return {
            result: toolOk({
              action: 'delete',
              deleted_preset_id: targetId,
              presets: updated.halftone_presets.map(summarizeHalftonePreset),
            }),
          };
        }
        return { result: toolErr('action phải là list, create_procedural hoặc delete') };
      }

      case 'list_inbound_events': {
        const limit =
          typeof args.limit === 'number' && Number.isFinite(args.limit)
            ? Math.min(100, Math.max(1, Math.floor(args.limit)))
            : 20;
        const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : undefined;
        const channel = typeof args.channel === 'string' && args.channel.trim() ? args.channel.trim() : undefined;
        const rows = await listInboundEvents(env.DB, { status, channel, limit, includePayload: true });
        const events = rows.map((ev) => {
          const mail = parseStoredMail(ev.payload_json);
          const hasConfirmation = Boolean(mail && (mail.confirmation_code || mail.confirmation_link || mail.requested_by));
          const confirmation = hasConfirmation
            ? effectiveAllowWrite
              ? {
                  confirmation_code: mail!.confirmation_code,
                  confirmation_link: mail!.confirmation_link,
                  requested_by: mail!.requested_by,
                }
              : {
                  has_confirmation: true,
                  confirmation_code: null,
                  confirmation_link: null,
                  requested_by: null,
                }
            : null;
          const hideBodyInReadOnly =
            !effectiveAllowWrite &&
            (ev.status === 'forward_confirmation' || ev.status === 'skipped' || ev.status === 'rejected_spoof');
          const summary = hideBodyInReadOnly
            ? null
            : mail?.text
              ? mail.text.slice(0, 240)
              : ev.preview || null;
          return {
            id: ev.id,
            channel: ev.channel,
            external_event_id: ev.external_event_id,
            status: ev.status,
            sender: ev.sender,
            recipient: ev.recipient,
            subject: ev.subject,
            preview: hideBodyInReadOnly ? null : ev.preview,
            summary,
            has_body: ev.has_body ?? Boolean(ev.payload_json && ev.payload_json.length > 2),
            confirmation,
            error_message: ev.error_message,
            transaction_id: ev.transaction_id,
            received_at: ev.received_at,
            processed_at: ev.processed_at,
          };
        });
        return {
          result: toolOk({
            count: events.length,
            events,
          }),
        };
      }

      case 'get_regex_and_ai_config': {
        const ownerId = sanitizeOwnerId(typeof args.owner_id === 'string' ? args.owner_id : 'default');
        const cfg = await getUniversalParserConfig(env.DB);
        const aiStatus = buildParserAiStatus(env, settings);

        const out: Record<string, unknown> = {
          owner_id: ownerId,
          parser_config: filterConfigForOwner(cfg, ownerId),
          presets: UNIVERSAL_PARSER_PRESETS,
          ai_status: aiStatus,
        };

        if (typeof args.validate_pattern === 'string' && args.validate_pattern.trim()) {
          out.regex_validation = validateSafeRegex(args.validate_pattern);
        }
        if (typeof args.template_pattern === 'string' && args.template_pattern.trim()) {
          out.template_compilation = compileTemplateToRegex(args.template_pattern);
        }
        if (typeof args.sample_text === 'string' && args.sample_text.trim()) {
          out.ai_prompts = {
            rule_generator: buildAiRuleGeneratorPrompt({
              sampleText: args.sample_text,
              source: typeof args.sample_source === 'string' ? args.sample_source : 'ios_shortcut',
              sender: typeof args.sample_sender === 'string' ? args.sample_sender : undefined,
            }),
          };
        }
        return { result: toolOk(out) };
      }

      case 'manage_regex_rules': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';
        const ownerId = sanitizeOwnerId(typeof args.owner_id === 'string' ? args.owner_id : 'default');
        const cfg = await getUniversalParserConfig(env.DB);
        const nowIso = new Date().toISOString();

        if (action === 'set_builtin_fallback') {
          if (ownerId !== 'default') {
            return {
              result: toolErr('Chỉ owner_id="default" mới được phép thay đổi cấu hình builtin_fallback_enabled toàn cục'),
            };
          }
          if (typeof args.builtin_fallback_enabled !== 'boolean') {
            return { result: toolErr('Cần truyền builtin_fallback_enabled (boolean)') };
          }
          const saved = await saveUniversalParserConfig(env.DB, {
            ...cfg,
            builtin_fallback_enabled: args.builtin_fallback_enabled,
          });
          return {
            result: toolOk({
              action,
              builtin_fallback_enabled: saved.builtin_fallback_enabled,
            }),
          };
        }

        if (action === 'create') {
          const rawRule = args.rule && typeof args.rule === 'object' && !Array.isArray(args.rule)
            ? (args.rule as Record<string, unknown>)
            : null;
          if (!rawRule) return { result: toolErr('Tạo quy tắc cần truyền object rule') };
          const ownerCount = cfg.rules.filter((r) => sanitizeOwnerId(r.owner_id) === ownerId).length;
          if (ownerCount >= 100) {
            return { result: toolErr('Đã đạt tối đa 100 quy tắc cho mỗi người dùng') };
          }
          const res = sanitizeUniversalParserRuleInput(rawRule, undefined, ownerId, nowIso);
          if (res.error || !res.rule) {
            return { result: toolErr(res.error || 'Quy tắc không hợp lệ') };
          }
          if (cfg.rules.some((r) => sanitizeOwnerId(r.owner_id) === ownerId && r.id === res.rule!.id)) {
            return { result: toolErr('ID quy tắc đã tồn tại') };
          }
          let createdRule = res.rule;
          if (cfg.rules.some((r) => r.id === createdRule.id)) {
            createdRule = {
              ...createdRule,
              id: `upr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
            };
          }
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: [...cfg.rules, createdRule] });
          return { result: toolOk({ action, rule: createdRule }) };
        }

        if (action === 'update') {
          const ruleId = typeof args.rule_id === 'string' ? args.rule_id.trim() : '';
          const rawRule = args.rule && typeof args.rule === 'object' && !Array.isArray(args.rule)
            ? (args.rule as Record<string, unknown>)
            : null;
          if (!ruleId || !rawRule) return { result: toolErr('Cập nhật quy tắc cần rule_id và rule') };
          const idx = cfg.rules.findIndex((r) => r.id === ruleId && sanitizeOwnerId(r.owner_id) === ownerId);
          if (idx < 0) return { result: toolErr(`Không tìm thấy quy tắc "${ruleId}"`) };
          const res = sanitizeUniversalParserRuleInput(rawRule, cfg.rules[idx], ownerId, nowIso);
          if (res.error || !res.rule) {
            return { result: toolErr(res.error || 'Quy tắc không hợp lệ') };
          }
          const nextRules = [...cfg.rules];
          nextRules[idx] = res.rule;
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: nextRules });
          return { result: toolOk({ action, rule: res.rule }) };
        }

        if (action === 'toggle') {
          const ruleId = typeof args.rule_id === 'string' ? args.rule_id.trim() : '';
          if (!ruleId) return { result: toolErr('Cần truyền rule_id') };
          const idx = cfg.rules.findIndex((r) => r.id === ruleId && sanitizeOwnerId(r.owner_id) === ownerId);
          if (idx < 0) return { result: toolErr(`Không tìm thấy quy tắc "${ruleId}"`) };
          const updated: UniversalParserRule = {
            ...cfg.rules[idx],
            enabled: typeof args.enabled === 'boolean' ? args.enabled : !cfg.rules[idx].enabled,
            updated_at: nowIso,
          };
          const nextRules = [...cfg.rules];
          nextRules[idx] = updated;
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: nextRules });
          return { result: toolOk({ action, rule: updated }) };
        }

        if (action === 'delete') {
          const ruleId = typeof args.rule_id === 'string' ? args.rule_id.trim() : '';
          if (!ruleId) return { result: toolErr('Cần truyền rule_id muốn xoá') };
          const nextRules = cfg.rules.filter((r) => !(r.id === ruleId && sanitizeOwnerId(r.owner_id) === ownerId));
          if (nextRules.length === cfg.rules.length) {
            return { result: toolErr(`Không tìm thấy quy tắc "${ruleId}"`) };
          }
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: nextRules });
          return { result: toolOk({ action, deleted_rule_id: ruleId }) };
        }

        if (action === 'restore_version') {
          const ruleId = typeof args.rule_id === 'string' ? args.rule_id.trim() : '';
          const targetVer = Number(args.version);
          if (!ruleId || !Number.isFinite(targetVer)) {
            return { result: toolErr('Khôi phục phiên bản cần rule_id và version') };
          }
          const idx = cfg.rules.findIndex((r) => r.id === ruleId && sanitizeOwnerId(r.owner_id) === ownerId);
          if (idx < 0) return { result: toolErr(`Không tìm thấy quy tắc "${ruleId}"`) };
          const existing = cfg.rules[idx];
          const snap = existing.previous_versions.find((v) => v.version === targetVer);
          if (!snap) return { result: toolErr(`Không tìm thấy phiên bản v${targetVer}`) };
          const currentSnapshot: UniversalParserRuleVersion = {
            version: existing.version,
            updated_at: nowIso,
            name: existing.name,
            mode: existing.mode,
            regex_pattern: existing.regex_pattern,
            template_pattern: existing.template_pattern,
            builder_fields: existing.builder_fields,
            field_mappings: existing.field_mappings,
            sources: existing.sources,
            sender_filter: existing.sender_filter,
            include_keywords: existing.include_keywords,
            exclude_keywords: existing.exclude_keywords,
            direction_mode: existing.direction_mode,
            currency: existing.currency,
            bank_code: existing.bank_code,
            bank_name: existing.bank_name,
            priority: existing.priority,
            case_insensitive: existing.case_insensitive,
            required_fields: existing.required_fields,
          };
          const restored: UniversalParserRule = {
            ...existing,
            version: existing.version + 1,
            updated_at: nowIso,
            name: snap.name,
            mode: snap.mode,
            regex_pattern: snap.regex_pattern,
            template_pattern: snap.template_pattern,
            builder_fields: snap.builder_fields,
            field_mappings: snap.field_mappings,
            sources: snap.sources,
            sender_filter: snap.sender_filter,
            include_keywords: snap.include_keywords,
            exclude_keywords: snap.exclude_keywords,
            direction_mode: snap.direction_mode,
            currency: snap.currency,
            bank_code: snap.bank_code,
            bank_name: snap.bank_name,
            priority: snap.priority,
            case_insensitive: snap.case_insensitive,
            required_fields: snap.required_fields,
            previous_versions: [currentSnapshot, ...existing.previous_versions].slice(0, MAX_PREVIOUS_RULE_VERSIONS),
          };
          const nextRules = [...cfg.rules];
          nextRules[idx] = restored;
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: nextRules });
          return { result: toolOk({ action, rule: restored }) };
        }

        if (action === 'save_sample') {
          const rawSample = args.sample && typeof args.sample === 'object' && !Array.isArray(args.sample)
            ? (args.sample as Record<string, unknown>)
            : null;
          const rawMsg = rawSample ? String(rawSample.raw_message ?? rawSample.rawMessage ?? '').trim() : '';
          if (!rawSample || !rawMsg) {
            return { result: toolErr('Lưu mẫu cần sample.raw_message không trống') };
          }
          const ownerCount = cfg.saved_samples.filter((s) => sanitizeOwnerId(s.owner_id) === ownerId).length;
          if (ownerCount >= 100) {
            return { result: toolErr('Đã đạt tối đa 100 mẫu kiểm thử cho mỗi người dùng') };
          }
          const rawExp = rawSample.expected_amount ?? rawSample.expectedAmount;
          const expAmt = rawExp !== null && rawExp !== undefined && Number.isFinite(Number(rawExp)) && Number(rawExp) >= 0
            ? Number(rawExp)
            : null;
          const sample: UniversalParserSample = {
            id: `ups_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            owner_id: ownerId,
            name: String(rawSample.name || 'Mẫu MCP').trim().slice(0, 100) || 'Mẫu MCP',
            source: sanitizeSourceName(typeof rawSample.source === 'string' ? rawSample.source : 'ios_shortcut'),
            sender: String(rawSample.sender || '').trim().slice(0, 100),
            rawMessage: rawMsg.slice(0, 4096),
            expectedAmount: expAmt,
            created_at: nowIso,
          };
          await saveUniversalParserConfig(env.DB, { ...cfg, saved_samples: [sample, ...cfg.saved_samples] });
          return { result: toolOk({ action, sample }) };
        }

        if (action === 'delete_sample') {
          const sampleId = typeof args.sample_id === 'string' ? args.sample_id.trim() : '';
          if (!sampleId) return { result: toolErr('Cần truyền sample_id muốn xoá') };
          const nextSamples = cfg.saved_samples.filter(
            (s) => !(s.id === sampleId && sanitizeOwnerId(s.owner_id) === ownerId),
          );
          if (nextSamples.length === cfg.saved_samples.length) {
            return { result: toolErr(`Không tìm thấy mẫu "${sampleId}"`) };
          }
          await saveUniversalParserConfig(env.DB, { ...cfg, saved_samples: nextSamples });
          return { result: toolOk({ action, deleted_sample_id: sampleId }) };
        }

        if (action === 'import_ai_payload') {
          const replyText = typeof args.ai_reply_text === 'string' ? args.ai_reply_text.trim() : '';
          if (!replyText) return { result: toolErr('Cần truyền ai_reply_text từ phản hồi của AI') };
          const parsed = parseAiGeneratedParserPayload(replyText, ownerId, nowIso);
          if (!parsed.ok || parsed.rules.length === 0) {
            return { result: toolErr(parsed.error || 'Không tìm thấy quy tắc hợp lệ trong phản hồi AI') };
          }
          const ownerCount = cfg.rules.filter((r) => sanitizeOwnerId(r.owner_id) === ownerId).length;
          if (ownerCount + parsed.rules.length > 100) {
            return { result: toolErr('Số quy tắc sau khi nhập vượt quá giới hạn 100 quy tắc/người dùng') };
          }
          const usedIds = new Set(cfg.rules.map((r) => r.id));
          const createdRules: UniversalParserRule[] = parsed.rules.map((r) => {
            let nextRule = r;
            if (usedIds.has(nextRule.id)) {
              nextRule = {
                ...nextRule,
                id: `upr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
              };
            }
            usedIds.add(nextRule.id);
            return nextRule;
          });
          await saveUniversalParserConfig(env.DB, { ...cfg, rules: [...cfg.rules, ...createdRules] });
          return {
            result: toolOk({
              action,
              imported_count: createdRules.length,
              rules: createdRules,
            }),
          };
        }

        return {
          result: toolErr(
            'action phải là create, update, toggle, delete, restore_version, set_builtin_fallback, save_sample, delete_sample hoặc import_ai_payload',
          ),
        };
      }

      case 'manage_workers_ai': {
        const action = typeof args.action === 'string' ? args.action.trim() : '';

        if (action === 'list_models') {
          const catalog = await discoverWorkersModels(env);
          const out: Record<string, unknown> = {
            action,
            ai_status: buildParserAiStatus(env, settings),
            workers_ai_models: catalog.models.map(m => m.id),
            workers_ai_catalog: catalog,
          };
          const targetBaseUrl = (
            typeof args.base_url === 'string' ? args.base_url : settings.ai_custom_base_url
          ).trim();
          if (targetBaseUrl) {
            const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
            if (rateErr) return { result: rateErr };
            resolveOpenAiEndpoints(targetBaseUrl, allowLocal);
            const keyRes = resolveSubmittedAiApiKey({
              storedBaseUrl: settings.ai_custom_base_url,
              storedApiKey: settings.ai_custom_api_key,
              targetBaseUrl,
              submittedApiKey: typeof args.api_key === 'string' ? args.api_key : undefined,
              allowLocal,
            });
            const remote = await fetchOpenAiCompatibleModels({
              baseUrl: targetBaseUrl,
              apiKey: keyRes.apiKey,
              allowLocal,
            });
            out.openai_compatible_models = remote.models;
            out.models_url = remote.modelsUrl;
          }
          return { result: toolOk(out) };
        }

        if (action === 'configure') {
          const patch: Partial<AppSettings> = validateAiTuning(args);
          if (args.ai_fallback_models !== undefined) patch.ai_fallback_models = validateAiFallbackModels(args.ai_fallback_models);
          if (args.ai_fallback_enabled !== undefined) patch.ai_fallback_enabled = Boolean(args.ai_fallback_enabled);
          if (args.ai_provider !== undefined) {
            if (args.ai_provider !== 'workers_ai' && args.ai_provider !== 'openai_compatible') {
              return { result: toolErr('ai_provider phải là workers_ai hoặc openai_compatible') };
            }
            patch.ai_provider = args.ai_provider;
          }
          if (args.ai_model !== undefined) patch.ai_model = String(args.ai_model).trim().slice(0, 160);
          if (args.ai_custom_text_model !== undefined) {
            patch.ai_custom_text_model = String(args.ai_custom_text_model).trim().slice(0, 160);
          }
          if (args.ai_custom_vision_model !== undefined) {
            patch.ai_custom_vision_model = String(args.ai_custom_vision_model).trim().slice(0, 160);
          }
          if (args.ai_workers_fallback !== undefined) {
            patch.ai_workers_fallback = Boolean(args.ai_workers_fallback);
          }
          const targetBaseUrl =
            args.ai_custom_base_url !== undefined
              ? String(args.ai_custom_base_url).trim().slice(0, 400)
              : settings.ai_custom_base_url;
          if (args.ai_custom_base_url !== undefined) {
            if (targetBaseUrl) resolveOpenAiEndpoints(targetBaseUrl, allowLocal);
            patch.ai_custom_base_url = targetBaseUrl;
          }
          if (args.ai_custom_api_key !== undefined || args.ai_custom_base_url !== undefined) {
            const keyRes = resolveSubmittedAiApiKey({
              storedBaseUrl: settings.ai_custom_base_url,
              storedApiKey: settings.ai_custom_api_key,
              targetBaseUrl,
              submittedApiKey: typeof args.ai_custom_api_key === 'string' ? args.ai_custom_api_key : undefined,
              allowLocal,
            });
            if (keyRes.shouldUpdate) {
              patch.ai_custom_api_key = keyRes.apiKey;
            }
          }
          const updated = await updateSettings(env.DB, patch, env);
          return { result: toolOk(toPublicMcpSettings(updated, effectiveAllowWrite)) };
        }

        if (action === 'test_classify') {
          const text = typeof args.text === 'string' && args.text.trim()
            ? args.text.trim()
            : typeof args.sample_text === 'string'
              ? args.sample_text.trim()
              : '';
          if (!text) return { result: toolErr('test_classify cần truyền text hoặc sample_text') };
          const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
          if (rateErr) return { result: rateErr };
          const evalRes = await evaluateNotificationPipeline({
            waitUntil,
            db: env.DB,
            env,
            payload: text,
            source: typeof args.source === 'string' ? args.source : 'ios_shortcut',
            sender: typeof args.sender === 'string' ? args.sender : undefined,
            subject: typeof args.subject === 'string' ? args.subject : undefined,
            ownerId: typeof args.owner_id === 'string' ? args.owner_id : 'default',
            aiMode: 'force',
            settings: { ...settings, ...validateAiTuning(args), ...(args.model_override !== undefined ? { ai_provider: 'workers_ai' as const, ai_model: validateWorkersModel(args.model_override), ai_fallback_models: [] } : {}), ...(args.ai_fallback_models !== undefined ? { ai_fallback_models: validateAiFallbackModels(args.ai_fallback_models) } : {}), ai_fallback_telegram_notify: false },
          });
          return {
            result: toolOk({
              action,
              used_ai: evalRes.aiMeta.usedAi,
              provider: evalRes.aiMeta.providerUsed,
              model: evalRes.aiMeta.modelUsed,
              ai_reason: evalRes.aiMeta.aiReason,
              ai_error: evalRes.aiMeta.aiError,
              parsed: evalRes.finalParsed,
              normalized: evalRes.finalNormalized,
              stages: evalRes.stages,
              ai_prompts: evalRes.aiPrompts,
            }),
          };
        }

        if (action === 'generate_regex_rule') {
          const sampleText =
            typeof args.sample_text === 'string' && args.sample_text.trim()
              ? args.sample_text.trim()
              : typeof args.text === 'string'
                ? args.text.trim()
                : '';
          if (!sampleText) return { result: toolErr('generate_regex_rule cần truyền sample_text') };
          const rateErr = await enforceMcpAiRateLimit(env.DB, clientIp);
          if (rateErr) return { result: rateErr };
          const ownerId = sanitizeOwnerId(typeof args.owner_id === 'string' ? args.owner_id : 'default');
          const gen = await generateRegexRuleWithWorkersAi({
            waitUntil,
            ai: env.AI,
            settings,
            allowLocal,
            sampleText,
            source: typeof args.source === 'string' ? args.source : 'ios_shortcut',
            sender: typeof args.sender === 'string' ? args.sender : undefined,
            ownerId,
          });
          let saved = false;
          if (args.save === true && gen.ok && gen.rules.length > 0) {
            const cfg = await getUniversalParserConfig(env.DB);
            const ownerCount = cfg.rules.filter((r) => sanitizeOwnerId(r.owner_id) === ownerId).length;
            if (ownerCount + gen.rules.length > 100) {
              return { result: toolErr('Số quy tắc sau khi lưu vượt quá giới hạn 100 quy tắc/người dùng') };
            }
            const usedIds = new Set(cfg.rules.map((r) => r.id));
            const nextAdded = gen.rules.map((r) => {
              let item = r;
              if (usedIds.has(item.id)) {
                item = {
                  ...item,
                  id: `upr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                };
              }
              usedIds.add(item.id);
              return item;
            });
            await saveUniversalParserConfig(env.DB, { ...cfg, rules: [...cfg.rules, ...nextAdded] });
            saved = true;
          }
          return {
            result: toolOk({
              action,
              ...gen,
              saved,
            }),
          };
        }

        return { result: toolErr('action phải là configure, test_classify, generate_regex_rule hoặc list_models') };
      }

      default:
        return { unknownTool: true as const };
    }
  } catch (err) {
    return {
      result: toolErr(err instanceof Error ? err.message : 'Lỗi thực thi công cụ MCP'),
    };
  }
}

async function readMcpResource(uri: string, env: Env, settings: AppSettings, effectiveAllowWrite: boolean) {
  switch (uri) {
    case 'pay://dashboard/summary':
      return JSON.stringify(
        redactDashboardSummaryForMcp(await getDashboardSummary(env.DB), effectiveAllowWrite),
        null,
        2,
      );
    case 'pay://accounts/list':
      return JSON.stringify(await listBankAccounts(env.DB), null, 2);
    case 'pay://transactions/recent':
      return JSON.stringify((await listTransactions(env.DB, { page: 1, limit: 25 })).data, null, 2);
    case 'pay://payment-links/active': {
      const pending = await listPaymentLinks(env.DB, { status: 'pending', limit: 50 });
      const underpaid = await listPaymentLinks(env.DB, { status: 'underpaid', limit: 50 });
      return JSON.stringify([...pending, ...underpaid], null, 2);
    }
    case 'pay://settings/public':
      return JSON.stringify(toPublicMcpSettings(settings, effectiveAllowWrite), null, 2);
    case 'pay://banks/supported':
      return JSON.stringify(
        VIETQR_BANKS.map((b) => ({ code: b.code, shortName: b.shortName, bin: b.bin, name: b.name })),
        null,
        2,
      );
    case 'pay://catalog/items':
      return JSON.stringify(await loadMergedCatalog(settings, env.ALLOW_LOCAL_WEBHOOKS === 'true'), null, 2);
    case 'pay://receipt/templates':
      return JSON.stringify(
        {
          receipt_templates: RECEIPT_TEMPLATES_META,
          qr_studio_templates: QR_STUDIO_TEMPLATES_META,
          enums: {
            receipt_template_ids: RECEIPT_TEMPLATE_IDS,
            font_styles: ['sans', 'mono', 'serif'],
            header_aligns: ['auto', 'center', 'left'],
            divider_styles: ['auto', 'dashed', 'dotted', 'solid', 'double', 'ornament'],
            logo_shapes: ['rounded', 'circle', 'square'],
            logo_size_range: { min: 28, max: 96 },
            bill_seq_modes: ['date_random', 'counter', 'random'],
            halftone_dither_methods: ['floyd', 'atkinson', 'bayer', 'threshold'],
            halftone_color_modes: ['custom', 'bank', 'photo'],
          },
        },
        null,
        2,
      );
    case 'pay://parser/rules': {
      const cfg = await getUniversalParserConfig(env.DB);
      return JSON.stringify(
        {
          owner_id: 'default',
          parser_config: filterConfigForOwner(cfg, 'default'),
          presets: UNIVERSAL_PARSER_PRESETS,
          ai_status: buildParserAiStatus(env, settings),
        },
        null,
        2,
      );
    }
    default:
      return null;
  }
}

function buildMcpPrompt(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'doi-soat-doanh-thu-hom-nay':
      return {
        description: 'Báo cáo nhanh doanh thu & trạng thái đơn trong ngày',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: 'Hãy gọi get_dashboard_summary, list_payment_links (status=pending) và list_webhooks_and_deliveries (include_deliveries=true) rồi tóm tắt ngắn gọn: tổng thu/chi hôm nay, số dư các tài khoản, đơn chưa thanh toán và lỗi webhook nếu có.',
            },
          },
        ],
      };
    case 'tao-link-thu-tien-khach': {
      const amount = Number(args.amount || 0);
      const title = String(args.title || 'Thanh toán đơn hàng');
      const customer = args.customer_name ? ` cho khách "${String(args.customer_name)}"` : '';
      return {
        description: 'Tạo Link thanh toán VietQR nhanh',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Hãy gọi create_payment_link với title="${title}", expected_amount=${amount}${args.customer_name ? `, customer_name="${String(args.customer_name)}"` : ''} (dùng tài khoản mặc định), sau đó gửi lại tôi checkout_url, mã đơn và link ảnh QR để gửi${customer}.`,
            },
          },
        ],
      };
    }
    case 'kiem-tra-don-hang': {
      const orderCode = String(args.order_code || '');
      return {
        description: 'Kiểm tra trạng thái thanh toán của một đơn hàng',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Hãy gọi check_order_payment với order_code="${orderCode}" và báo rõ khách đã chuyển đủ, chuyển thiếu hay chưa chuyển, kèm số tiền còn thiếu nếu có.`,
            },
          },
        ],
      };
    }
    case 'chuan-hoa-api-san-pham': {
      const targetUrl = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : '';
      return {
        description: 'Tự kiểm tra JSON và lưu catalog_mapping chuẩn cho catalog_api_url',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Hãy làm theo 3 bước sau bằng Pay Personal MCP:\n1. Gọi configure_catalog_api với ${targetUrl ? `url="${targetUrl}", ` : ''}save=false để đọc detected_array_paths, sample_keys và raw_sample.\n2. Quan sát dữ liệu gốc để suy luận đúng đường dẫn (items_path, name_path, price_path, sku_path, category_path, unit_path và price_multiplier nếu giá lưu theo nghìn đồng).\n3. Gọi lại configure_catalog_api với mapping vừa suy luận và save=true để lưu vào D1, sau đó báo lại danh sách sản phẩm mẫu đã đọc được bằng tiếng Việt.`,
            },
          },
        ],
      };
    }
    case 'cau-hinh-cua-hang-tron-goi': {
      const shopName = typeof args.shop_name === 'string' && args.shop_name.trim() ? args.shop_name.trim() : '';
      const bizType = typeof args.business_type === 'string' && args.business_type.trim() ? args.business_type.trim() : '';
      const hint = [shopName ? `tên "${shopName}"` : '', bizType ? `loại hình "${bizType}"` : ''].filter(Boolean).join(', ');
      return {
        description: 'Hướng dẫn AI kiểm tra hiện trạng và cấu hình toàn diện cửa hàng Pay Personal',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Hãy kiểm tra và cấu hình trọn gói cửa hàng Pay Personal giúp tôi${hint ? ` (${hint})` : ''} theo 5 bước:\n1. Đọc hiện trạng bằng get_shop_settings, list_bank_accounts, get_product_catalog, list_inbound_events và tài nguyên pay://receipt/templates.\n2. Báo ngắn gọn những gì đã có và hỏi hoặc cập nhật ngay thông tin cửa hàng (update_shop_settings) + tài khoản ngân hàng mặc định (upsert_bank_account).\n3. Đề xuất & lưu mẫu hoá đơn phù hợp (configure_receipt_style), kèm mẫu QR quầy hoặc Halftone nghệ thuật (manage_halftone_presets + generate_vietqr).\n4. Nhập hoặc chuẩn hoá bảng giá món/dịch vụ (manage_product_catalog / configure_catalog_api) nếu tôi cung cấp.\n5. Rà soát cảnh báo Telegram, Workers AI, whitelist email & quyền thu ngân (configure_alerts_and_security) và kiểm tra xem có email xác nhận chuyển tiếp Gmail (forward_confirmation) hay email lỗi nào trong list_inbound_events không.`,
            },
          },
        ],
      };
    }
    case 'tao-regex-thong-bao-iphone': {
      const sampleText = String(args.sample_text || '');
      const sender = typeof args.sender === 'string' && args.sender.trim() ? args.sender.trim() : '';
      const source = typeof args.source === 'string' && args.source.trim() ? args.source.trim() : 'ios_shortcut';
      return {
        description: 'Kiểm thử luồng 5 bước iPhone (Regex Engine + Workers AI) và tạo quy tắc mới',
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Hãy phân tích mẫu thông báo iPhone sau qua Pay Personal MCP theo 4 bước:\n1. Gọi parse_bank_message với source="${source}"${sender ? `, sender="${sender}"` : ''}, ai_mode="force" và text=${JSON.stringify(sampleText)} để xem kết quả Tiền xử lý -> Regex Engine -> Workers AI -> Kiểm tra trùng (reference_code).\n2. Đọc pay://parser/rules hoặc gọi get_regex_and_ai_config để xem quy tắc hiện có và trạng thái Workers AI.\n3. Nếu Regex chưa khớp chuẩn, gọi manage_workers_ai (action="generate_regex_rule", sample_text=..., source="${source}"${sender ? `, sender="${sender}"` : ''}, save=false) hoặc tự viết Regex tuyến tính an toàn ReDoS rồi kiểm thử lại qua parse_bank_message với draft_rule.\n4. Khi đã khớp chính xác số tiền, ngân hàng, mã đơn và mã tham chiếu, lưu quy tắc bằng manage_regex_rules (action="create") hoặc generate_regex_rule (save=true) và lưu mẫu test hồi quy (action="save_sample").`,
            },
          },
        ],
      };
    }
    default:
      return null;
  }
}

async function dispatchSingleRpc(
  req: JsonRpcRequest,
  env: Env,
  origin: string,
  settings: AppSettings,
  effectiveAllowWrite: boolean,
  negotiatedVersion: string,
  waitUntil?: (p: Promise<unknown>) => void,
  clientIp = 'local',
): Promise<{ response: Record<string, unknown> | null; negotiated?: string }> {
  const hasId = req.id !== undefined;
  const id = hasId ? (req.id as string | number | null) : null;
  const method = typeof req.method === 'string' ? req.method : '';

  if (!method || req.jsonrpc !== '2.0') {
    return {
      response: hasId ? rpcErr(id, -32600, 'Invalid Request: Yêu cầu jsonrpc: "2.0" và method hợp lệ') : null,
    };
  }

  // Notifications require no JSON-RPC response payload
  if (!hasId || method.startsWith('notifications/')) {
    return { response: null };
  }

  const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {};

  switch (method) {
    case 'initialize': {
      const reqVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const version = (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(reqVer)
        ? reqVer
        : negotiatedVersion;
      return {
        negotiated: version,
        response: rpcOk(id, {
          protocolVersion: version,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: 'pay-personal-mcp',
            version: '1.0.0',
          },
          instructions: MCP_SERVER_INSTRUCTIONS,
        }),
      };
    }

    case 'ping':
      return { response: rpcOk(id, {}) };

    case 'tools/list': {
      const disabledGroups = getDisabledGroupSet(settings);
      const tools =
        disabledGroups.size === 0
          ? MCP_TOOLS
          : MCP_TOOLS.filter((t) => !getToolDisabledGroup(t.name, disabledGroups));
      return { response: rpcOk(id, { tools }) };
    }

    case 'tools/call': {
      const toolName = typeof params.name === 'string' ? params.name.trim() : '';
      const rawArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!toolName) {
        return { response: rpcErr(id, -32602, 'Invalid params: Thiếu params.name') };
      }
      const outcome = await executeMcpTool(
        toolName,
        rawArgs,
        env,
        origin,
        settings,
        effectiveAllowWrite,
        waitUntil,
        clientIp,
      );
      if ('unknownTool' in outcome) {
        return { response: rpcErr(id, -32602, `Unknown tool: ${toolName}`) };
      }
      return { response: rpcOk(id, outcome.result) };
    }

    case 'resources/list':
      return { response: rpcOk(id, { resources: MCP_RESOURCES }) };

    case 'resources/read': {
      const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
      if (!uri) return { response: rpcErr(id, -32602, 'Invalid params: Thiếu params.uri') };
      const widgetHtml = getMcpWidgetHtml(uri);
      if (widgetHtml !== null) {
        return {
          response: rpcOk(id, {
            contents: [
              {
                uri,
                mimeType: MCP_APP_MIME,
                text: widgetHtml,
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          }),
        };
      }
      const text = await readMcpResource(uri, env, settings, effectiveAllowWrite);
      if (text === null) return { response: rpcErr(id, -32002, `Resource not found: ${uri}`) };
      return {
        response: rpcOk(id, {
          contents: [{ uri, mimeType: 'application/json', text }],
        }),
      };
    }

    case 'prompts/list':
      return { response: rpcOk(id, { prompts: MCP_PROMPTS }) };

    case 'prompts/get': {
      const promptName = typeof params.name === 'string' ? params.name.trim() : '';
      const promptArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const prompt = buildMcpPrompt(promptName, promptArgs);
      if (!prompt) return { response: rpcErr(id, -32602, `Prompt not found: ${promptName}`) };
      return { response: rpcOk(id, prompt) };
    }

    default:
      return { response: rpcErr(id, -32601, `Method not found: ${method}`) };
  }
}

const MAX_MCP_VISION_BYTES = Math.floor(2.2 * 1024 * 1024);

async function authenticateMcpCaller(
  request: Request,
  env: Env,
  isSameOriginAdmin: boolean,
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<
  | { ok: true; settings: AppSettings; isOauthToken: boolean; tokenAllowsWrite: boolean }
  | { ok: false; response: Response }
> {
  const url = new URL(request.url);
  await ensureSchema(env.DB);
  const clientIp = request.headers.get('cf-connecting-ip')?.trim() || 'local';
  const rateKey = `tok:${clientIp}`;
  if (!isSameOriginAdmin) {
    const rate = await checkLoginRateLimit(env.DB, rateKey);
    if (!rate.allowed) {
      return {
        ok: false,
        response: mcpJson(
          rpcErr(null, -32029, `Quá nhiều yêu cầu sai khoá xác thực. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`),
          429,
          { 'Retry-After': String(rate.retryAfterSec) },
        ),
      };
    }
  }

  const settings = await getSettings(env.DB, env);

  const suppliedKey =
    request.headers.get('x-mcp-key')?.trim() ||
    request.headers.get('x-api-key')?.trim() ||
    request.headers
      .get('authorization')
      ?.replace(/^(?:Bearer|Apikey)\s+/i, '')
      .trim() ||
    '';

  const isOauthToken = suppliedKey.startsWith('mcp_oa_');
  let tokenAllowsWrite = true;
  let keyMatched = false;

  if (isOauthToken) {
    const tokenHash = await sha256Hex(suppliedKey);
    let row: {
      id: number;
      scope: string;
      resource: string | null;
      expires_at: string;
      revoked_at: string | null;
      last_used_at: string | null;
    } | null = null;
    try {
      row = await env.DB
        .prepare(
          'SELECT id, scope, resource, expires_at, revoked_at, last_used_at FROM mcp_oauth_tokens WHERE access_token_hash = ? LIMIT 1',
        )
        .bind(tokenHash)
        .first<{
          id: number;
          scope: string;
          resource: string | null;
          expires_at: string;
          revoked_at: string | null;
          last_used_at: string | null;
        }>();
    } catch {
      row = null;
    }
    const nowMs = Date.now();
    const tokenResource = row?.resource ? String(row.resource).trim().replace(/\/+$/, '') : '';
    const resourceMatches =
      !tokenResource || tokenResource === url.origin || tokenResource === `${url.origin}/mcp`;
    if (row && !row.revoked_at && new Date(row.expires_at).getTime() > nowMs && resourceMatches) {
      keyMatched = true;
      tokenAllowsWrite = String(row.scope || '').split(/\s+/).includes('mcp:write');
      const lastUsedMs = row.last_used_at ? Date.parse(row.last_used_at) : NaN;
      if (!row.last_used_at || !Number.isFinite(lastUsedMs) || nowMs - lastUsedMs >= 60_000) {
        const touchPromise = env.DB
          .prepare('UPDATE mcp_oauth_tokens SET last_used_at = ? WHERE id = ?')
          .bind(new Date(nowMs).toISOString(), row.id)
          .run()
          .catch(() => {});
        if (waitUntil) waitUntil(touchPromise);
        else await touchPromise;
      }
    }
  } else if (suppliedKey) {
    keyMatched = await timingSafeEqualStr(suppliedKey, settings.mcp_api_key);
  }

  if (keyMatched) {
    if (!settings.mcp_enabled) {
      return {
        ok: false,
        response: mcpJson(rpcErr(null, -32003, 'Cổng MCP đang tạm tắt trong cài đặt'), 403),
      };
    }
  } else if (!isSameOriginAdmin) {
    await recordLoginFailure(env.DB, rateKey);
    return {
      ok: false,
      response: mcpJson(
        rpcErr(null, -32001, 'Unauthorized: Thiếu hoặc sai MCP API Key / OAuth Bearer Token'),
        401,
        {
          'WWW-Authenticate': `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource", scope="mcp:read mcp:write"`,
        },
      ),
    };
  }

  return { ok: true, settings, isOauthToken, tokenAllowsWrite };
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  isSameOriginAdmin: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const waitUntil = ctx ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }

  if (method === 'DELETE') {
    return mcpJson({ ok: true });
  }

  if (method === 'GET') {
    const accept = (request.headers.get('accept') || '').toLowerCase();
    if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
      return mcpJson(
        { error: 'This stateless MCP endpoint accepts JSON-RPC via POST requests.' },
        405,
        { Allow: 'GET, POST, DELETE, OPTIONS' },
      );
    }
    return mcpJson({
      service: 'pay-personal-mcp',
      protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
      versions: SUPPORTED_MCP_VERSIONS,
      endpoint: `${url.origin}/mcp`,
      auth: 'Authorization: Bearer <mcp_api_key>',
      tools_count: MCP_TOOLS.length,
      resources_count: MCP_RESOURCES.length,
      prompts_count: MCP_PROMPTS.length,
    });
  }

  if (method !== 'POST') {
    return mcpJson({ error: 'Method Not Allowed' }, 405, { Allow: 'GET, POST, DELETE, OPTIONS' });
  }

  const caller = await authenticateMcpCaller(request, env, isSameOriginAdmin, waitUntil);
  if (!caller.ok) {
    return caller.response;
  }
  const clientIp = request.headers.get('cf-connecting-ip')?.trim() || 'local';
  const { settings, isOauthToken, tokenAllowsWrite } = caller;
  const effectiveAllowWrite = settings.mcp_allow_write && (isOauthToken ? tokenAllowsWrite : true);

  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_MCP_VISION_BYTES) {
    return mcpJson(rpcErr(null, -32600, 'Payload vượt quá giới hạn tối đa'), 413);
  }

  let parsedBody: unknown;
  let bodyByteLength = 0;
  try {
    const rawBuf = await request.arrayBuffer();
    bodyByteLength = rawBuf.byteLength;
    if (bodyByteLength > MAX_MCP_VISION_BYTES) {
      return mcpJson(rpcErr(null, -32600, 'Payload vượt quá giới hạn tối đa'), 413);
    }
    const raw = new TextDecoder().decode(rawBuf);
    parsedBody = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return mcpJson(rpcErr(null, -32700, 'Parse error: JSON không hợp lệ'), 400);
  }

  const isVisionToolCall =
    !Array.isArray(parsedBody) &&
    Boolean(parsedBody) &&
    typeof parsedBody === 'object' &&
    (parsedBody as { method?: unknown }).method === 'tools/call' &&
    (parsedBody as { params?: { name?: unknown } }).params?.name === 'verify_transfer_receipt';

  if (bodyByteLength > MAX_MCP_BYTES && !isVisionToolCall) {
    return mcpJson(rpcErr(null, -32600, 'Payload vượt quá giới hạn 256KB'), 413);
  }

  const sessionId = request.headers.get('mcp-session-id')?.trim() || crypto.randomUUID();
  const headerProto = request.headers.get('mcp-protocol-version')?.trim() || '';
  let negotiatedVersion: string = (SUPPORTED_MCP_VERSIONS as readonly string[]).includes(headerProto)
    ? headerProto
    : '2025-03-26';

  if (Array.isArray(parsedBody)) {
    if (parsedBody.length === 0 || parsedBody.length > MAX_BATCH_SIZE) {
      return mcpJson(rpcErr(null, -32600, `Invalid Request: Batch phải có từ 1 đến ${MAX_BATCH_SIZE} mục`), 400);
    }
    let currentSettings = settings;
    const responses: Record<string, unknown>[] = [];
    for (const item of parsedBody) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        responses.push(rpcErr(null, -32600, 'Invalid Request'));
        continue;
      }
      const reqItem = item as JsonRpcRequest;
      const itemAllowWrite = currentSettings.mcp_allow_write && (isOauthToken ? tokenAllowsWrite : true);
      const out = await dispatchSingleRpc(
        reqItem,
        env,
        url.origin,
        currentSettings,
        itemAllowWrite,
        negotiatedVersion,
        waitUntil,
        clientIp,
      );
      if (out.negotiated) negotiatedVersion = out.negotiated;
      if (out.response) responses.push(out.response);
      if (reqItem.method === 'tools/call') {
        currentSettings = await getSettings(env.DB, env);
      }
    }
    if (responses.length === 0) {
      return new Response(null, {
        status: 202,
        headers: mcpCorsHeaders({
          'Mcp-Session-Id': sessionId,
          'MCP-Protocol-Version': negotiatedVersion,
        }),
      });
    }
    return mcpJson(responses, 200, {
      'Mcp-Session-Id': sessionId,
      'MCP-Protocol-Version': negotiatedVersion,
    });
  }

  if (!parsedBody || typeof parsedBody !== 'object') {
    return mcpJson(rpcErr(null, -32600, 'Invalid Request'), 400);
  }

  const out = await dispatchSingleRpc(
    parsedBody as JsonRpcRequest,
    env,
    url.origin,
    settings,
    effectiveAllowWrite,
    negotiatedVersion,
    waitUntil,
    clientIp,
  );
  if (out.negotiated) negotiatedVersion = out.negotiated;

  if (!out.response) {
    return new Response(null, {
      status: 202,
      headers: mcpCorsHeaders({
        'Mcp-Session-Id': sessionId,
        'MCP-Protocol-Version': negotiatedVersion,
      }),
    });
  }

  return mcpJson(out.response, 200, {
    'Mcp-Session-Id': sessionId,
    'MCP-Protocol-Version': negotiatedVersion,
  });
}

export function buildOpenApiSpec(
  origin: string,
  appTitle: string,
  settings: AppSettings,
): Record<string, unknown> {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const disabledGroups = getDisabledGroupSet(settings);
  const paths: Record<string, unknown> = {};

  for (const tool of MCP_TOOLS) {
    if (getToolDisabledGroup(tool.name, disabledGroups)) continue;
    const isWrite = !tool.annotations.readOnlyHint;
    if (isWrite && !settings.mcp_allow_write) continue;

    const group = TOOL_GROUP_BY_NAME.get(tool.name);
    const requiredFields = (tool.inputSchema as { required?: unknown[] }).required;
    const hasRequired = Array.isArray(requiredFields) && requiredFields.length > 0;

    paths[`/api/gpt/actions/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.title,
        description: tool.description,
        ...(group ? { tags: [group.id] } : {}),
        'x-openai-isConsequential': isWrite,
        security: [
          { oauth2: isWrite ? ['mcp:read', 'mcp:write'] : ['mcp:read'] },
          { bearerAuth: [] },
        ],
        requestBody: {
          required: hasRequired,
          content: {
            'application/json': {
              schema: tool.inputSchema,
            },
          },
        },
        responses: {
          '200': {
            description: 'Kết quả thực thi công cụ thành công',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                  },
                },
              },
            },
          },
          '400': { description: 'Lỗi dữ liệu đầu vào hoặc lỗi thực thi công cụ' },
          '401': { description: 'Thiếu hoặc sai Bearer token / MCP API Key' },
          '403': { description: 'Cổng MCP đang tắt hoặc không đủ quyền' },
          '429': { description: 'Vượt quá giới hạn tần suất xác thực' },
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: `${appTitle} — ChatGPT Actions & MCP API`,
      version: '1.0.0',
      description:
        'REST bridge over Pay Personal MCP tools for ChatGPT Custom GPT Actions and OAuth 2.1 clients.',
    },
    servers: [{ url: cleanOrigin }],
    components: {
      securitySchemes: {
        oauth2: {
          type: 'oauth2',
          flows: {
            authorizationCode: {
              authorizationUrl: `${cleanOrigin}/oauth/authorize`,
              tokenUrl: `${cleanOrigin}/oauth/token`,
              scopes: {
                'mcp:read': 'Xem tổng quan doanh thu, giao dịch, đối soát đơn và sinh VietQR',
                'mcp:write': 'Tạo/huỷ Payment Link, cấu hình cửa hàng, mẫu hoá đơn và Webhook',
              },
            },
          },
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'OAuth 2.1 Token or MCP API Key',
        },
      },
    },
    security: [{ oauth2: ['mcp:read'] }, { bearerAuth: [] }],
    paths,
  };
}

export async function handleGptActionRequest(
  request: Request,
  env: Env,
  toolName: string,
  ctx: ExecutionContext | undefined,
  isSameOriginAdmin: boolean,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }
  if (method !== 'POST') {
    return mcpJson({ ok: false, error: 'Method Not Allowed' }, 405, { Allow: 'POST, OPTIONS' });
  }

  const cleanToolName = toolName.trim();
  const toolDef = MCP_TOOLS.find((t) => t.name === cleanToolName);
  if (!toolDef) {
    return mcpJson({ ok: false, error: `Unknown GPT action tool: ${cleanToolName}` }, 404);
  }

  const waitUntil = ctx ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;
  const authCheck = await authenticateMcpCaller(request, env, isSameOriginAdmin, waitUntil);
  if (!authCheck.ok) {
    const errRes = authCheck.response;
    const extraHeaders: Record<string, string> = {};
    for (const h of ['www-authenticate', 'retry-after']) {
      const v = errRes.headers.get(h);
      if (v) extraHeaders[h] = v;
    }
    let errMsg = `HTTP ${errRes.status}`;
    try {
      const j = (await errRes.json()) as { error?: { message?: string } };
      if (j?.error?.message) errMsg = j.error.message;
    } catch {
      // ignore
    }
    return mcpJson({ ok: false, error: errMsg }, errRes.status, extraHeaders);
  }

  const byteCap = cleanToolName === 'verify_transfer_receipt' ? MAX_MCP_VISION_BYTES : MAX_MCP_BYTES;
  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > byteCap) {
    return mcpJson({ ok: false, error: 'Payload vượt quá giới hạn cho phép' }, 413);
  }

  let args: Record<string, unknown> = {};
  try {
    const rawBuf = await request.arrayBuffer();
    if (rawBuf.byteLength > byteCap) {
      return mcpJson({ ok: false, error: 'Payload vượt quá giới hạn cho phép' }, 413);
    }
    const raw = new TextDecoder().decode(rawBuf);
    if (raw.trim()) {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return mcpJson({ ok: false, error: 'Request body phải là JSON object' }, 400);
      }
      args = parsed as Record<string, unknown>;
    }
  } catch {
    return mcpJson({ ok: false, error: 'Dữ liệu JSON không hợp lệ' }, 400);
  }

  const reqUrl = new URL(request.url);
  const fwdHeaders = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json',
  });
  for (const h of ['authorization', 'x-mcp-key', 'x-api-key', 'cf-connecting-ip']) {
    const val = request.headers.get(h);
    if (val) fwdHeaders.set(h, val);
  }

  const rpcReq = new Request(`${reqUrl.origin}/mcp`, {
    method: 'POST',
    headers: fwdHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: cleanToolName, arguments: args },
    }),
  });

  const rpcRes = await handleMcpRequest(rpcReq, env, ctx, isSameOriginAdmin);
  const extraHeaders: Record<string, string> = {};
  const wwwAuth = rpcRes.headers.get('www-authenticate');
  if (wwwAuth) extraHeaders['WWW-Authenticate'] = wwwAuth;
  const retryAfter = rpcRes.headers.get('retry-after');
  if (retryAfter) extraHeaders['Retry-After'] = retryAfter;

  type UnwrappedRpcBody = {
    result?: {
      isError?: boolean;
      structuredContent?: unknown;
      content?: Array<{ type?: string; text?: string }>;
    };
    error?: { code?: number; message?: string } | string;
  };
  let rpcJson: UnwrappedRpcBody | null = null;
  try {
    rpcJson = (await rpcRes.json()) as UnwrappedRpcBody;
  } catch {
    rpcJson = null;
  }

  if (!rpcRes.ok) {
    const errMsg =
      typeof rpcJson?.error === 'string'
        ? rpcJson.error
        : rpcJson?.error?.message || `HTTP ${rpcRes.status}`;
    return mcpJson({ ok: false, error: errMsg }, rpcRes.status, extraHeaders);
  }

  if (rpcJson?.error) {
    const errMsg = typeof rpcJson.error === 'string' ? rpcJson.error : rpcJson.error.message || 'MCP error';
    return mcpJson({ ok: false, error: errMsg }, 400, extraHeaders);
  }

  const result = rpcJson?.result;
  if (result?.isError) {
    const sc = result.structuredContent;
    if (sc && typeof sc === 'object' && !Array.isArray(sc)) {
      return mcpJson({ ok: false, ...(sc as Record<string, unknown>) }, 400, extraHeaders);
    }
    return mcpJson(
      { ok: false, error: result.content?.[0]?.text || 'Tool execution failed' },
      400,
      extraHeaders,
    );
  }

  const sc = result?.structuredContent;
  if (sc && typeof sc === 'object' && !Array.isArray(sc)) {
    return mcpJson({ ok: true, ...(sc as Record<string, unknown>) }, 200, extraHeaders);
  }
  return mcpJson({ ok: true, data: sc ?? null }, 200, extraHeaders);
}
