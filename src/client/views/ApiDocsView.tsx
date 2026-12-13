import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Code2,
  Eye,
  EyeOff,
  FileJson,
  KeyRound,
  Layers,
  Lock,
  Menu,
  Play,
  Radio,
  RefreshCw,
  Send,
  Server,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { ThemePicker } from '../theme';
import { APP_VERSION } from '../../shared/version';
import type {
  OpenApiBankAccount,
  OpenApiConnectedMessage,
  OpenApiErrorResponse,
  OpenApiEventEnvelope,
  OpenApiPaymentLink,
  OpenApiPaymentLinkSnapshot,
  OpenApiScope,
  OpenApiTransaction,
} from '../../shared/open-api';
import type { PaymentLinkStatus } from '../../shared/types';
import { CopyButton, CopyChip, useToast } from '../components/Toast';

export type OpenApiLinkStatus = PaymentLinkStatus;
export type {
  OpenApiBankAccount,
  OpenApiConnectedMessage,
  OpenApiErrorResponse,
  OpenApiEventEnvelope,
  OpenApiPaymentLink,
  OpenApiPaymentLinkSnapshot,
  OpenApiScope,
  OpenApiTransaction,
};

/* ═══════════════════════════════════════════════════════════════════════════
   Static Documentation Metadata
   ═══════════════════════════════════════════════════════════════════════════ */

const TOC_ITEMS = [
  { id: 'architecture', label: '1. Bắt đầu với API v1', icon: 'zap' },
  { id: 'auth-scopes', label: '2. Xác thực, Scopes & CORS', icon: 'shield' },
  { id: 'types-schema', label: '3. Từ điển Type & Schema', icon: 'layers' },
  { id: 'endpoints', label: '4. Chi tiết Endpoint API', icon: 'server' },
  { id: 'code-examples', label: '5. Code mẫu Reconnect & REST', icon: 'code' },
  { id: 'playground', label: '6. Playground & Live WS', icon: 'terminal' },
] as const;

const SCOPES_SPEC = [
  {
    scope: 'events:stream',
    endpoints: 'WS /api/v1/stream, GET /api/v1/events',
    desc: 'Nhận luồng sự kiện realtime qua WebSocket Hibernation và đồng bộ bù missed events theo since_id.',
  },
  {
    scope: 'transactions:read',
    endpoints: 'GET /api/v1/transactions*, GET /api/v1/bank-accounts (hoặc links:read), WS /api/v1/stream, GET /api/v1/events, GET /userapi/*',
    desc: 'Truy vấn lịch sử giao dịch, chi tiết giao dịch, danh sách tài khoản ngân hàng, stream sự kiện và API tương thích SePay.',
  },
  {
    scope: 'links:read',
    endpoints: 'GET /api/v1/payment-links*, GET /api/v1/bank-accounts, GET /api/v1/events, WS /api/v1/stream',
    desc: 'Xem danh sách, trạng thái thanh toán (pending, underpaid, paid, overpaid, expired, cancelled) của link thu tiền và danh sách ngân hàng.',
  },
  {
    scope: 'links:write',
    endpoints: 'POST /api/v1/payment-links, POST /api/v1/payment-links/:slug_or_order/cancel',
    desc: 'Tạo link thanh toán VietQR mới (tự sinh mã đơn, hạn thanh toán, QR) và huỷ link đang chờ.',
  },
] as const;

const HTTP_ERRORS_SPEC = [
  {
    status: 400,
    code: 'BAD_REQUEST · VALIDATION_ERROR · INVALID_BANK_ACCOUNT',
    meaning: 'Payload JSON sai, amount <= 0, order_code sai định dạng, hoặc bank_code/account_number không khớp tài khoản shop.',
  },
  {
    status: 401,
    code: 'UNAUTHORIZED · QUERY_KEY_FORBIDDEN',
    meaning: 'Thiếu API Key, key sai/bị tắt/thu hồi, hoặc truyền ?api_key= trực tiếp trên URL (bị từ chối ngay).',
  },
  {
    status: 403,
    code: 'INSUFFICIENT_SCOPE · ORIGIN_FORBIDDEN · BANK_FORBIDDEN · ORDER_PREFIX_FORBIDDEN',
    meaning: 'Thiếu scope yêu cầu, Origin trình duyệt không nằm trong allowed_origins, hoặc ngân hàng / tiền tố mã đơn vượt phạm vi API Key.',
  },
  {
    status: 404,
    code: 'NOT_FOUND',
    meaning: 'Không tìm thấy giao dịch, payment link (hoặc bị ẩn bởi bộ lọc key), hoặc endpoint.',
  },
  {
    status: 409,
    code: 'CONFLICT · ALREADY_PAID',
    meaning: 'Trùng order_code khi tạo payment link (CONFLICT) hoặc link đã hoàn tất paid/overpaid nên không thể huỷ (ALREADY_PAID).',
  },
  {
    status: 426,
    code: 'UPGRADE_REQUIRED',
    meaning: 'Gọi HTTP thường vào /api/v1/stream mà thiếu header Upgrade: websocket.',
  },
  {
    status: 429,
    code: 'RATE_LIMITED · TOO_MANY_CONNECTIONS',
    meaning: 'Vượt 120 REST req/60s hoặc 20 WS upgrades/60s (RATE_LIMITED, kèm Retry-After/retry_after) hoặc vượt 100 kết nối WS toàn cục trên HTTP upgrade (TOO_MANY_CONNECTIONS).',
  },
] as const;

const TYPESCRIPT_DICTIONARY_CODE = `export type OpenApiLinkStatus =
  | 'pending'
  | 'underpaid'
  | 'paid'
  | 'overpaid'
  | 'expired'
  | 'cancelled';

export interface OpenApiConnectedMessage {
  type: 'connected';
  key_id: number;
  key_name: string;
  scopes: OpenApiScope[];
  latest_event_id: number;
  replayed_count: number;
  missed_events: boolean;
  timestamp: string;
}

export interface OpenApiEventEnvelope {
  event_id: number;
  type: 'transaction.created' | 'payment_link.updated';
  test: boolean;
  timestamp: string;
  data: OpenApiTransaction | OpenApiPaymentLinkSnapshot;
}

export interface OpenApiTransaction {
  id: number;
  bank_code: string;
  bank_name: string;
  account_number: string | null;
  amount: number;
  currency: 'VND';
  transaction_type: 'credit' | 'debit';
  order_code: string | null;
  reference_code: string | null;
  sender_name: string | null;
  description: string;
  transaction_date: string;
  created_at: string;
  balance_after: number | null;
}

export interface OpenApiPaymentLink {
  slug: string;
  order_code: string;
  title: string;
  customer_name: string | null;
  expected_amount: number;
  paid_amount: number;
  remaining_amount: number;
  discount: number;
  status: OpenApiLinkStatus;
  bank_code: string;
  bank_bin: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  checkout_url: string;
  qr_image_url: string;
  vietqr_payload: string;
  matched_tx_id: number | null;
  expires_at: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface OpenApiPaymentLinkSnapshot {
  slug: string;
  order_code: string;
  status: OpenApiLinkStatus;
  expected_amount: number;
  paid_amount: number;
  remaining_amount: number;
  bank_code: string;
  paid_at: string | null;
  updated_at: string;
}

export interface OpenApiBankAccount {
  id: number;
  bank_code: string;
  bank_bin: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  default_prefix: string;
  is_default: boolean;
  qr_image_url: string;
}

export interface OpenApiErrorResponse {
  error: string;
  code: string;
  status: number;
  retry_after?: number;
}`;

interface SchemaFieldRow {
  field: string;
  type: string;
  nullable: string;
  description: string;
}

interface SchemaDefinition {
  name: string;
  subtitle: string;
  fields: SchemaFieldRow[];
}

const SCHEMAS_DATA: SchemaDefinition[] = [
  {
    name: 'OpenApiConnectedMessage',
    subtitle: 'Khung JSON đầu tiên server đẩy xuống ngay khi WebSocket handshake thành công.',
    fields: [
      { field: 'type', type: `'connected'`, nullable: 'No', description: 'Định danh bản tin chào mừng.' },
      { field: 'key_id', type: 'number', nullable: 'No', description: 'ID nội bộ (số nguyên) của API Key đang kết nối.' },
      { field: 'key_name', type: 'string', nullable: 'No', description: 'Tên gợi nhớ của API Key.' },
      { field: 'scopes', type: 'OpenApiScope[]', nullable: 'No', description: 'Danh sách quyền được cấp cho key này.' },
      { field: 'latest_event_id', type: 'number', nullable: 'No', description: 'Event ID mới nhất hiện có trong Durable Object SQLite.' },
      { field: 'replayed_count', type: 'number', nullable: 'No', description: 'Số event cũ đã được phát bù ngay sau handshake theo ?since_id.' },
      { field: 'missed_events', type: 'boolean', nullable: 'No', description: 'true nếu có event bị trôi ngoài cửa sổ 100 event của DO (hãy gọi REST GET /api/v1/transactions để backfill).' },
      { field: 'timestamp', type: 'string', nullable: 'No', description: 'Thời điểm server tạo khung (ISO 8601 UTC).' },
    ],
  },
  {
    name: 'OpenApiEventEnvelope',
    subtitle: 'Vỏ bọc chuẩn cho mọi sự kiện realtime qua WebSocket và REST /api/v1/events.',
    fields: [
      { field: 'event_id', type: 'number', nullable: 'No', description: 'ID tăng dần đơn điệu, dùng làm con trỏ ?since_id khi reconnect.' },
      { field: 'type', type: `'transaction.created' | 'payment_link.updated'`, nullable: 'No', description: 'Loại sự kiện nghiệp vụ.' },
      { field: 'test', type: 'boolean', nullable: 'No', description: 'true nếu là sự kiện thử nghiệm (không phải tiền thật).' },
      { field: 'timestamp', type: 'string', nullable: 'No', description: 'Thời gian phát sinh sự kiện (ISO 8601 UTC).' },
      { field: 'data', type: 'OpenApiTransaction | OpenApiPaymentLinkSnapshot', nullable: 'No', description: 'Payload chi tiết tương ứng với trường type.' },
    ],
  },
  {
    name: 'OpenApiTransaction',
    subtitle: 'Bản ghi giao dịch ngân hàng đã chuẩn hoá.',
    fields: [
      { field: 'id', type: 'number', nullable: 'No', description: 'ID duy nhất của giao dịch trong hệ thống.' },
      { field: 'bank_code', type: 'string', nullable: 'No', description: 'Mã ngân hàng chuẩn (vd: MB, VCB, TCB, ACB, TPB).' },
      { field: 'bank_name', type: 'string', nullable: 'No', description: 'Tên đầy đủ ngân hàng.' },
      { field: 'account_number', type: 'string | null', nullable: 'Yes', description: 'Số tài khoản thụ hưởng / phát sinh (có thể null với một số nguồn).' },
      { field: 'amount', type: 'number', nullable: 'No', description: 'Số tiền giao dịch (số nguyên dương, đơn vị VND).' },
      { field: 'currency', type: `'VND'`, nullable: 'No', description: 'Đơn vị tiền tệ (mặc định VND).' },
      { field: 'transaction_type', type: `'credit' | 'debit'`, nullable: 'No', description: 'credit = tiền vào, debit = tiền ra (bị ẩn nếu allow_sensitive=false).' },
      { field: 'order_code', type: 'string | null', nullable: 'Yes', description: 'Mã đơn trích xuất tự động từ nội dung chuyển khoản.' },
      { field: 'reference_code', type: 'string | null', nullable: 'Yes', description: 'Mã tham chiếu ngân hàng (FT / Trace).' },
      { field: 'sender_name', type: 'string | null', nullable: 'Yes', description: 'Tên người chuyển (nếu parser nhận diện được).' },
      { field: 'description', type: 'string', nullable: 'No', description: 'Nội dung chuyển khoản gốc (chuỗi rỗng nếu không có).' },
      { field: 'transaction_date', type: 'string', nullable: 'No', description: 'Thời điểm ngân hàng ghi nhận giao dịch (ISO 8601).' },
      { field: 'created_at', type: 'string', nullable: 'No', description: 'Thời điểm Pay Personal lưu vào hệ thống (ISO 8601).' },
      { field: 'balance_after', type: 'number | null', nullable: 'Yes', description: 'Số dư sau giao dịch; luôn trả null khi allow_sensitive = false.' },
    ],
  },
  {
    name: 'OpenApiPaymentLink',
    subtitle: 'Đối tượng Link thanh toán VietQR đầy đủ.',
    fields: [
      { field: 'slug', type: 'string', nullable: 'No', description: 'Mã đường dẫn ngắn duy nhất của trang checkout (/pay/:slug).' },
      { field: 'order_code', type: 'string', nullable: 'No', description: 'Mã đơn hàng gắn với nội dung chuyển khoản VietQR.' },
      { field: 'title', type: 'string', nullable: 'No', description: 'Tiêu đề đơn hàng hiển thị cho khách.' },
      { field: 'customer_name', type: 'string | null', nullable: 'Yes', description: 'Tên khách hàng (tuỳ chọn).' },
      { field: 'expected_amount', type: 'number', nullable: 'No', description: 'Tổng số tiền cần thanh toán (VND).' },
      { field: 'paid_amount', type: 'number', nullable: 'No', description: 'Tổng số tiền đã nhận được cho link này.' },
      { field: 'remaining_amount', type: 'number', nullable: 'No', description: 'Số tiền còn thiếu (0 nếu đã đủ hoặc chuyển dư).' },
      { field: 'discount', type: 'number', nullable: 'No', description: 'Số tiền giảm giá áp dụng.' },
      { field: 'status', type: `'pending' | 'underpaid' | 'paid' | 'overpaid' | 'expired' | 'cancelled'`, nullable: 'No', description: 'Trạng thái đối soát hiện tại.' },
      { field: 'bank_code', type: 'string', nullable: 'No', description: 'Mã ngân hàng nhận tiền.' },
      { field: 'bank_bin', type: 'string', nullable: 'No', description: 'Mã BIN Napas 6 chữ số.' },
      { field: 'bank_name', type: 'string', nullable: 'No', description: 'Tên ngân hàng nhận tiền.' },
      { field: 'account_number', type: 'string', nullable: 'No', description: 'Số tài khoản ngân hàng nhận tiền.' },
      { field: 'account_holder', type: 'string', nullable: 'No', description: 'Tên chủ tài khoản.' },
      { field: 'checkout_url', type: 'string', nullable: 'No', description: 'URL trang thanh toán công khai đầy đủ.' },
      { field: 'qr_image_url', type: 'string', nullable: 'No', description: 'URL ảnh VietQR sẵn sàng nhúng thẻ <img>.' },
      { field: 'vietqr_payload', type: 'string', nullable: 'No', description: 'Chuỗi EMVCo VietQR thô để tự render QR.' },
      { field: 'matched_tx_id', type: 'number | null', nullable: 'Yes', description: 'ID giao dịch khớp gần nhất.' },
      { field: 'expires_at', type: 'string | null', nullable: 'Yes', description: 'Thời điểm hết hạn link (ISO 8601).' },
      { field: 'paid_at', type: 'string | null', nullable: 'Yes', description: 'Thời điểm hoàn tất thanh toán.' },
      { field: 'created_at', type: 'string', nullable: 'No', description: 'Thời điểm tạo link.' },
      { field: 'updated_at', type: 'string', nullable: 'No', description: 'Thời điểm cập nhật trạng thái gần nhất.' },
    ],
  },
  {
    name: 'OpenApiPaymentLinkSnapshot',
    subtitle: 'Bản tóm tắt gọn nhẹ gửi kèm sự kiện payment_link.updated.',
    fields: [
      { field: 'slug', type: 'string', nullable: 'No', description: 'Slug của link thanh toán.' },
      { field: 'order_code', type: 'string', nullable: 'No', description: 'Mã đơn hàng.' },
      { field: 'status', type: 'OpenApiLinkStatus', nullable: 'No', description: 'Trạng thái mới của link.' },
      { field: 'expected_amount', type: 'number', nullable: 'No', description: 'Số tiền gốc cần thanh toán.' },
      { field: 'paid_amount', type: 'number', nullable: 'No', description: 'Số tiền đã nhận.' },
      { field: 'remaining_amount', type: 'number', nullable: 'No', description: 'Số tiền còn thiếu.' },
      { field: 'bank_code', type: 'string', nullable: 'No', description: 'Mã ngân hàng nhận.' },
      { field: 'paid_at', type: 'string | null', nullable: 'Yes', description: 'Thời điểm thanh toán xong (nếu đã paid/overpaid).' },
      { field: 'updated_at', type: 'string', nullable: 'No', description: 'Thời điểm cập nhật.' },
    ],
  },
  {
    name: 'OpenApiBankAccount',
    subtitle: 'Thông tin tài khoản ngân hàng cấu hình trong Pay Personal.',
    fields: [
      { field: 'id', type: 'number', nullable: 'No', description: 'ID tài khoản ngân hàng.' },
      { field: 'bank_code', type: 'string', nullable: 'No', description: 'Mã ngân hàng (MB, VCB, ACB...).' },
      { field: 'bank_bin', type: 'string', nullable: 'No', description: 'Mã BIN Napas.' },
      { field: 'bank_name', type: 'string', nullable: 'No', description: 'Tên ngân hàng.' },
      { field: 'account_number', type: 'string', nullable: 'No', description: 'Số tài khoản.' },
      { field: 'account_holder', type: 'string', nullable: 'No', description: 'Tên chủ tài khoản.' },
      { field: 'default_prefix', type: 'string', nullable: 'No', description: 'Tiền tố mã đơn mặc định gắn với tài khoản này.' },
      { field: 'is_default', type: 'boolean', nullable: 'No', description: 'true nếu là tài khoản mặc định khi tạo link.' },
      { field: 'qr_image_url', type: 'string', nullable: 'No', description: 'URL ảnh VietQR tĩnh của tài khoản.' },
    ],
  },
  {
    name: 'OpenApiErrorResponse',
    subtitle: 'Cấu trúc lỗi JSON thống nhất cho mọi mã 4xx / 5xx.',
    fields: [
      { field: 'error', type: 'string', nullable: 'No', description: 'Thông báo lỗi dễ hiểu cho lập trình viên.' },
      { field: 'code', type: 'string', nullable: 'No', description: 'Mã lỗi ổn định dạng UPPER_SNAKE_CASE.' },
      { field: 'status', type: 'number', nullable: 'No', description: 'HTTP status code tương ứng.' },
      { field: 'retry_after', type: 'number', nullable: 'Optional', description: 'Số giây nên chờ trước khi thử lại (chỉ có khi HTTP 429).' },
    ],
  },
];

interface EndpointParam {
  name: string;
  in: 'path' | 'query' | 'body' | 'header';
  type: string;
  required: boolean;
  description: string;
}

interface EndpointDoc {
  id: string;
  group: 'v1' | 'sepay';
  method: 'GET' | 'POST' | 'WS';
  path: string;
  scope: string;
  etagSupport?: boolean;
  summary: string;
  notes?: string[];
  params: EndpointParam[];
  requestExample: (origin: string) => string;
  responseStatus: string;
  responseExample: (origin: string) => string;
}

const ENDPOINTS_DATA: EndpointDoc[] = [
  {
    id: 'ep-openapi',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/openapi.json',
    scope: 'Public',
    etagSupport: true,
    summary: 'Tải đặc tả OpenAPI 3.1 JSON đầy đủ của hệ thống (không cần API Key).',
    params: [],
    requestExample: (origin) => `curl -s "${origin}/api/v1/openapi.json"`,
    responseStatus: '200 OK · application/json',
    responseExample: (origin) =>
      JSON.stringify(
        {
          openapi: '3.1.0',
          info: { title: 'Pay Personal Open API', version: APP_VERSION },
          servers: [{ url: origin }],
          paths: { '/api/v1/events': {}, '/api/v1/transactions': {}, '/api/v1/payment-links': {} },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-stream',
    group: 'v1',
    method: 'WS',
    path: '/api/v1/stream?since_id=0',
    scope: 'events:stream | transactions:read | links:read',
    summary: 'Kết nối WebSocket Hibernation nhận sự kiện tiền về và cập nhật Payment Link theo thời gian thực.',
    notes: [
      'events:stream nhận cả hai loại sự kiện; transactions:read chỉ nhận giao dịch, links:read chỉ nhận thay đổi link thu tiền khi dùng riêng.',
      'Giới hạn kết nối: tối đa 5 socket/API Key (mở socket thứ 6 sẽ đóng socket cũ nhất với code 1000 theo FIFO), tối đa 100 socket apikey toàn cục (vượt ngưỡng trả HTTP 429 TOO_MANY_CONNECTIONS khi upgrade), và tối đa 20 WS upgrades/60s (429 RATE_LIMITED).',
      'Kích thước frame gửi lên tối đa 256 bytes (gửi text "ping" mỗi 25s nếu muốn keepalive chủ động; máy chủ trả "pong").',
      'Close codes: 1000 (Normal / FIFO vượt 5 socket), 1008 (Key bị thu hồi, tắt hoặc cập nhật quyền/bộ lọc khi đang kết nối), 1009 (Frame > 256B), 1011 (Lỗi WebSocket nội bộ).',
      'Trình duyệt bắt buộc truyền subprotocol ["pay-v1", "ppk_..."] (server echo header Sec-WebSocket-Protocol: pay-v1). Server/CLI dùng Authorization: Bearer ppk_... hoặc X-Api-Key.',
    ],
    params: [
      {
        name: 'since_id',
        in: 'query',
        type: 'number',
        required: false,
        description: 'Event ID cuối cùng client đã nhận. Server phát bù tối đa 100 event mới hơn trong DO SQLite.',
      },
      {
        name: 'Sec-WebSocket-Protocol',
        in: 'header',
        type: 'string',
        required: false,
        description: 'Bắt buộc trên trình duyệt: new WebSocket(url, ["pay-v1", "ppk_..."]).',
      },
    ],
    requestExample: (origin) => {
      const wsOrigin = origin.replace(/^http/, 'ws');
      return `const ws = new WebSocket('${wsOrigin}/api/v1/stream?since_id=42', ['pay-v1', 'ppk_your_key']);`;
    },
    responseStatus: '101 Switching Protocols · WebSocket JSON Frames',
    responseExample: () =>
      [
        '// 1. Frame chào mừng:',
        JSON.stringify(
          {
            type: 'connected',
            key_id: 1,
            key_name: 'Shop Backend',
            scopes: ['events:stream', 'transactions:read', 'links:read', 'links:write'],
            latest_event_id: 43,
            replayed_count: 1,
            missed_events: false,
            timestamp: '2026-12-05T05:30:00.000Z',
          },
          null,
          2,
        ),
        '',
        '// 2. Frame sự kiện giao dịch mới:',
        JSON.stringify(
          {
            event_id: 44,
            type: 'transaction.created',
            test: false,
            timestamp: '2026-12-05T05:31:12.400Z',
            data: {
              id: 1024,
              bank_code: 'MB',
              bank_name: 'MBBank',
              account_number: '0987654321',
              amount: 250000,
              currency: 'VND',
              transaction_type: 'credit',
              order_code: 'DH1024',
              reference_code: 'FT263390019283',
              sender_name: 'NGUYEN VAN A',
              description: 'MBVCB.77123.DH1024',
              transaction_date: '2026-12-05T05:31:10.000Z',
              created_at: '2026-12-05T05:31:12.350Z',
              balance_after: null,
            },
          },
          null,
          2,
        ),
      ].join('\n'),
  },
  {
    id: 'ep-events',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/events',
    scope: 'events:stream | transactions:read | links:read',
    etagSupport: true,
    summary: 'Lấy danh sách sự kiện gần nhất từ Durable Object SQLite (dùng cho polling hoặc bù event sau khi mất mạng).',
    params: [
      { name: 'since_id', in: 'query', type: 'number', required: false, description: 'Chỉ trả event có event_id > since_id (mặc định 0).' },
      { name: 'limit', in: 'query', type: 'number', required: false, description: 'Số event tối đa trả về (1..100, mặc định 50).' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" \\\n  "${origin}/api/v1/events?since_id=40&limit=50"`,
    responseStatus: '200 OK (hoặc 304 Not Modified với If-None-Match)',
    responseExample: () =>
      JSON.stringify(
        {
          data: [
            {
              event_id: 44,
              type: 'payment_link.updated',
              test: false,
              timestamp: '2026-12-05T05:31:12.410Z',
              data: {
                slug: 'dh1024-x9k2',
                order_code: 'DH1024',
                status: 'paid',
                expected_amount: 250000,
                paid_amount: 250000,
                remaining_amount: 0,
                bank_code: 'MB',
                paid_at: '2026-12-05T05:31:12.400Z',
                updated_at: '2026-12-05T05:31:12.400Z',
              },
            },
          ],
          meta: {
            latest_event_id: 44,
            count: 1,
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-transactions',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/transactions',
    scope: 'transactions:read',
    etagSupport: true,
    summary: 'Liệt kê lịch sử giao dịch đã chuẩn hoá (tự động áp dụng bộ lọc allowed_banks, order_prefixes và allow_sensitive của API Key).',
    params: [
      { name: 'since_id', in: 'query', type: 'number', required: false, description: 'Lấy giao dịch có id > since_id.' },
      { name: 'bank_code', in: 'query', type: 'string', required: false, description: 'Lọc theo mã ngân hàng (vd: MB, VCB).' },
      { name: 'order_code', in: 'query', type: 'string', required: false, description: 'Lọc theo mã đơn hàng khớp.' },
      { name: 'type', in: 'query', type: `'credit' | 'debit'`, required: false, description: 'Lọc tiền vào / tiền ra (debit bị ẩn nếu allow_sensitive=false).' },
      { name: 'limit', in: 'query', type: 'number', required: false, description: 'Số bản ghi tối đa (1..100, mặc định 50).' },
    ],
    requestExample: (origin) =>
      `curl -H "X-Api-Key: ppk_your_key" \\\n  "${origin}/api/v1/transactions?bank_code=MB&type=credit&limit=20"`,
    responseStatus: '200 OK · ETag supported',
    responseExample: () =>
      JSON.stringify(
        {
          data: [
            {
              id: 1024,
              bank_code: 'MB',
              bank_name: 'MBBank',
              account_number: '0987654321',
              amount: 250000,
              currency: 'VND',
              transaction_type: 'credit',
              order_code: 'DH1024',
              reference_code: 'FT263390019283',
              sender_name: 'NGUYEN VAN A',
              description: 'MBVCB.77123.DH1024',
              transaction_date: '2026-12-05T05:31:10.000Z',
              created_at: '2026-12-05T05:31:12.350Z',
              balance_after: null,
            },
          ],
          meta: {
            count: 1,
            latest_id: 1024,
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-tx-detail',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/transactions/:id',
    scope: 'transactions:read',
    summary: 'Lấy chi tiết một giao dịch theo ID.',
    params: [
      { name: 'id', in: 'path', type: 'number', required: true, description: 'ID giao dịch cần xem.' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/api/v1/transactions/1024"`,
    responseStatus: '200 OK',
    responseExample: () =>
      JSON.stringify(
        {
          data: {
            id: 1024,
            bank_code: 'MB',
            bank_name: 'MBBank',
            account_number: '0987654321',
            amount: 250000,
            currency: 'VND',
            transaction_type: 'credit',
            order_code: 'DH1024',
            reference_code: 'FT263390019283',
            sender_name: 'NGUYEN VAN A',
            description: 'MBVCB.77123.DH1024',
            transaction_date: '2026-12-05T05:31:10.000Z',
            created_at: '2026-12-05T05:31:12.350Z',
            balance_after: null,
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-bank-accounts',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/bank-accounts',
    scope: 'transactions:read | links:read',
    summary: 'Lấy danh sách tài khoản ngân hàng được phép truy cập (lọc theo allowed_banks nếu key có giới hạn).',
    params: [],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/api/v1/bank-accounts"`,
    responseStatus: '200 OK',
    responseExample: (origin) =>
      JSON.stringify(
        {
          data: [
            {
              id: 1,
              bank_code: 'MB',
              bank_bin: '970422',
              bank_name: 'MBBank',
              account_number: '0987654321',
              account_holder: 'NGUYEN VAN A',
              default_prefix: 'DH',
              is_default: true,
              qr_image_url: `${origin}/img?bank=MB&acc=0987654321`,
            },
          ],
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-links-list',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/payment-links',
    scope: 'links:read',
    summary: 'Liệt kê các Payment Link thu tiền theo trạng thái (tính trạng thái expired ngay trên RAM, không ghi D1).',
    params: [
      {
        name: 'status',
        in: 'query',
        type: 'OpenApiLinkStatus',
        required: false,
        description: 'pending | underpaid | paid | overpaid | expired | cancelled',
      },
      { name: 'limit', in: 'query', type: 'number', required: false, description: 'Số lượng tối đa (1..100, mặc định 50).' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/api/v1/payment-links?status=pending&limit=20"`,
    responseStatus: '200 OK',
    responseExample: (origin) =>
      JSON.stringify(
        {
          data: [
            {
              slug: 'dh1024-x9k2',
              order_code: 'DH1024',
              title: 'Thanh toán đơn #1024',
              customer_name: 'Trần Minh',
              expected_amount: 250000,
              paid_amount: 0,
              remaining_amount: 250000,
              discount: 0,
              status: 'pending',
              bank_code: 'MB',
              bank_bin: '970422',
              bank_name: 'MBBank',
              account_number: '0987654321',
              account_holder: 'NGUYEN VAN A',
              checkout_url: `${origin}/pay/dh1024-x9k2`,
              qr_image_url: `${origin}/img?bank=MB&acc=0987654321&amount=250000&des=DH1024`,
              vietqr_payload: '00020101021238540010A00000072701240006970422011009876543210208QRIBFTTA530370454062500005802VN62100806DH10246304ABCD',
              matched_tx_id: null,
              expires_at: '2026-12-05T06:00:00.000Z',
              paid_at: null,
              created_at: '2026-12-05T05:30:00.000Z',
              updated_at: '2026-12-05T05:30:00.000Z',
            },
          ],
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-links-create',
    group: 'v1',
    method: 'POST',
    path: '/api/v1/payment-links',
    scope: 'links:write',
    summary: 'Tạo Payment Link VietQR mới, trả về URL trang thanh toán, ảnh QR và payload EMVCo.',
    params: [
      { name: 'amount', in: 'body', type: 'number', required: true, description: 'Số tiền cần thu (VND, bắt buộc > 0).' },
      { name: 'title', in: 'body', type: 'string', required: false, description: 'Tiêu đề hiển thị trên trang thanh toán.' },
      { name: 'order_code', in: 'body', type: 'string', required: false, description: 'Mã đơn hàng (bỏ trống để tự sinh theo prefix tài khoản hoặc order_prefixes của key).' },
      { name: 'customer_name', in: 'body', type: 'string', required: false, description: 'Tên khách hàng.' },
      { name: 'discount', in: 'body', type: 'number', required: false, description: 'Giảm giá (VND).' },
      { name: 'bank_code', in: 'body', type: 'string', required: false, description: 'Mã ngân hàng nhận tiền (mặc định tài khoản chính).' },
      { name: 'account_number', in: 'body', type: 'string', required: false, description: 'Số tài khoản cụ thể (nếu có nhiều TK cùng ngân hàng).' },
      { name: 'expires_in_minutes', in: 'body', type: 'number', required: false, description: 'Thời hạn hiệu lực (phút).' },
    ],
    requestExample: (origin) =>
      `curl -X POST "${origin}/api/v1/payment-links" \\\n  -H "Authorization: Bearer ppk_your_key" \\\n  -H "Content-Type: application/json" \\\n  -d '{"amount": 250000, "title": "Đơn hàng #1025", "order_code": "DH1025", "customer_name": "Lê An", "expires_in_minutes": 30}'`,
    responseStatus: '201 Created',
    responseExample: (origin) =>
      JSON.stringify(
        {
          data: {
            slug: 'dh1025-a4f8',
            order_code: 'DH1025',
            title: 'Đơn hàng #1025',
            customer_name: 'Lê An',
            expected_amount: 250000,
            paid_amount: 0,
            remaining_amount: 250000,
            discount: 0,
            status: 'pending',
            bank_code: 'MB',
            bank_bin: '970422',
            bank_name: 'MBBank',
            account_number: '0987654321',
            account_holder: 'NGUYEN VAN A',
            checkout_url: `${origin}/pay/dh1025-a4f8`,
            qr_image_url: `${origin}/img?bank=MB&acc=0987654321&amount=250000&des=DH1025`,
            vietqr_payload: '00020101021238540010A000000727...',
            matched_tx_id: null,
            expires_at: '2026-12-05T06:00:00.000Z',
            paid_at: null,
            created_at: '2026-12-05T05:30:00.000Z',
            updated_at: '2026-12-05T05:30:00.000Z',
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-links-get',
    group: 'v1',
    method: 'GET',
    path: '/api/v1/payment-links/:slug_or_order',
    scope: 'links:read',
    etagSupport: true,
    summary: 'Tra cứu chi tiết và trạng thái đối soát của Payment Link bằng slug hoặc order_code.',
    params: [
      { name: 'slug_or_order', in: 'path', type: 'string', required: true, description: 'Slug (vd: dh1025-a4f8) hoặc order_code (vd: DH1025).' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/api/v1/payment-links/DH1025"`,
    responseStatus: '200 OK · ETag supported',
    responseExample: (origin) =>
      JSON.stringify(
        {
          data: {
            slug: 'dh1025-a4f8',
            order_code: 'DH1025',
            title: 'Đơn hàng #1025',
            customer_name: 'Lê An',
            expected_amount: 250000,
            paid_amount: 250000,
            remaining_amount: 0,
            discount: 0,
            status: 'paid',
            bank_code: 'MB',
            bank_bin: '970422',
            bank_name: 'MBBank',
            account_number: '0987654321',
            account_holder: 'NGUYEN VAN A',
            checkout_url: `${origin}/pay/dh1025-a4f8`,
            qr_image_url: `${origin}/img?bank=MB&acc=0987654321&amount=250000&des=DH1025`,
            vietqr_payload: '00020101021238540010A000000727...',
            matched_tx_id: 1024,
            expires_at: '2026-12-05T06:00:00.000Z',
            paid_at: '2026-12-05T05:35:00.000Z',
            created_at: '2026-12-05T05:30:00.000Z',
            updated_at: '2026-12-05T05:35:00.000Z',
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-links-cancel',
    group: 'v1',
    method: 'POST',
    path: '/api/v1/payment-links/:slug_or_order/cancel',
    scope: 'links:write',
    summary: 'Huỷ một Payment Link đang ở trạng thái pending / underpaid (trả 409 ALREADY_PAID nếu đã thanh toán).',
    params: [
      { name: 'slug_or_order', in: 'path', type: 'string', required: true, description: 'Slug hoặc order_code của link cần huỷ.' },
    ],
    requestExample: (origin) =>
      `curl -X POST -H "Authorization: Bearer ppk_your_key" \\\n  "${origin}/api/v1/payment-links/DH1025/cancel"`,
    responseStatus: '200 OK',
    responseExample: (origin) =>
      JSON.stringify(
        {
          data: {
            slug: 'dh1025-a4f8',
            order_code: 'DH1025',
            title: 'Đơn hàng #1025',
            customer_name: 'Lê An',
            expected_amount: 250000,
            paid_amount: 0,
            remaining_amount: 250000,
            discount: 0,
            status: 'cancelled',
            bank_code: 'MB',
            bank_bin: '970422',
            bank_name: 'MBBank',
            account_number: '0987654321',
            account_holder: 'NGUYEN VAN A',
            checkout_url: `${origin}/pay/dh1025-a4f8`,
            qr_image_url: `${origin}/img?bank=MB&acc=0987654321&amount=250000&des=DH1025`,
            vietqr_payload: '00020101021238540010A000000727...',
            matched_tx_id: null,
            expires_at: '2026-12-05T06:00:00.000Z',
            paid_at: null,
            created_at: '2026-12-05T05:30:00.000Z',
            updated_at: '2026-12-05T05:40:00.000Z',
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-sepay-tx-list',
    group: 'sepay',
    method: 'GET',
    path: '/userapi/transactions/list',
    scope: 'transactions:read',
    summary: 'Endpoint tương thích SePay (drop-in replacement): chỉ cần đổi base URL + Bearer ppk_... để chạy lại SDK/plugin SePay.',
    params: [
      { name: 'account_number', in: 'query', type: 'string', required: false, description: 'Lọc theo số tài khoản.' },
      { name: 'transaction_date_min', in: 'query', type: 'string', required: false, description: 'Ngày bắt đầu (YYYY-MM-DD HH:mm:ss).' },
      { name: 'transaction_date_max', in: 'query', type: 'string', required: false, description: 'Ngày kết thúc.' },
      { name: 'since_id', in: 'query', type: 'number', required: false, description: 'Lấy giao dịch mới hơn since_id.' },
      { name: 'limit', in: 'query', type: 'number', required: false, description: 'Số dòng tối đa.' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/userapi/transactions/list?limit=20"`,
    responseStatus: '200 OK · SePay Format',
    responseExample: () =>
      JSON.stringify(
        {
          status: 200,
          error: null,
          messages: { success: true },
          transactions: [
            {
              id: '1024',
              bank_brand_name: 'MBBank',
              account_number: '0987654321',
              transaction_date: '2026-12-05 12:31:10',
              amount_out: '0',
              amount_in: '250000',
              accumulated: '0',
              transaction_content: 'MBVCB.77123.DH1024',
              reference_number: 'FT263390019283',
              code: 'DH1024',
              sub_account: null,
              bank_account_id: 'MB',
            },
          ],
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-sepay-tx-detail',
    group: 'sepay',
    method: 'GET',
    path: '/userapi/transactions/details/:id',
    scope: 'transactions:read',
    summary: 'Chi tiết một giao dịch theo định dạng phản hồi chuẩn SePay.',
    params: [
      { name: 'id', in: 'path', type: 'number', required: true, description: 'ID giao dịch.' },
    ],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/userapi/transactions/details/1024"`,
    responseStatus: '200 OK · SePay Format',
    responseExample: () =>
      JSON.stringify(
        {
          status: 200,
          error: null,
          messages: { success: true },
          transaction: {
            id: '1024',
            bank_brand_name: 'MBBank',
            account_number: '0987654321',
            transaction_date: '2026-12-05 12:31:10',
            amount_out: '0',
            amount_in: '250000',
            accumulated: '0',
            transaction_content: 'MBVCB.77123.DH1024',
            reference_number: 'FT263390019283',
            code: 'DH1024',
            sub_account: null,
            bank_account_id: 'MB',
          },
        },
        null,
        2,
      ),
  },
  {
    id: 'ep-sepay-banks',
    group: 'sepay',
    method: 'GET',
    path: '/userapi/bankaccounts/list',
    scope: 'transactions:read',
    summary: 'Danh sách tài khoản ngân hàng theo định dạng phản hồi chuẩn SePay.',
    params: [],
    requestExample: (origin) =>
      `curl -H "Authorization: Bearer ppk_your_key" "${origin}/userapi/bankaccounts/list"`,
    responseStatus: '200 OK · SePay Format',
    responseExample: () =>
      JSON.stringify(
        {
          status: 200,
          error: null,
          messages: { success: true },
          bankaccounts: [
            {
              id: '1',
              bank_short_name: 'MBBank',
              bank_code: 'MB',
              account_number: '0987654321',
              account_holder_name: 'NGUYEN VAN A',
              active: '1',
            },
          ],
        },
        null,
        2,
      ),
  },
];

/* ═══════════════════════════════════════════════════════════════════════════
   Code Examples & AI Markdown Generator
   ═══════════════════════════════════════════════════════════════════════════ */

type CodeLang = 'node' | 'python' | 'go' | 'browser' | 'curl';

function buildCodeExamples(origin: string): Record<CodeLang, { label: string; filename: string; code: string }> {
  const wsOrigin = origin.replace(/^http/, 'ws');
  return {
    node: {
      label: 'Node.js / TypeScript',
      filename: 'pay-stream.ts',
      code: `// Node.js 22+ (cài \`ws\`): tự reconnect + bù since_id
import WebSocket from 'ws';

const BASE_WS = '${wsOrigin}';
const BASE_HTTP = '${origin}';
const API_KEY = process.env.PAY_API_KEY!; // ppk_...

let lastEventId = 0;
let attempt = 0;

function connect() {
  const url = \`\${BASE_WS}/api/v1/stream?since_id=\${lastEventId}\`;
  const ws = new WebSocket(url, {
    headers: { Authorization: \`Bearer \${API_KEY}\` },
  });

  let pingTimer: NodeJS.Timeout | null = null;

  ws.on('open', () => {
    attempt = 0;
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 25_000);
  });

  ws.on('message', async (raw) => {
    const text = raw.toString();
    if (text === 'pong') return;
    const msg = JSON.parse(text);

    if (msg.type === 'connected') {
      lastEventId = Math.max(lastEventId, msg.latest_event_id);
      if (msg.missed_events) {
        // Bù giao dịch từ D1 nếu rớt mạng lâu hơn 100 event
        const res = await fetch(\`\${BASE_HTTP}/api/v1/transactions?limit=50\`, {
          headers: { Authorization: \`Bearer \${API_KEY}\` },
        });
        console.log('Backfill D1:', await res.json());
      }
      return;
    }

    if (typeof msg.event_id === 'number') {
      lastEventId = Math.max(lastEventId, msg.event_id);
      console.log('Event:', msg.type, msg.data);
    }
  });

  ws.on('close', () => {
    if (pingTimer) clearInterval(pingTimer);
    const delay = Math.min(30_000, 1000 * 2 ** attempt++);
    setTimeout(connect, delay);
  });
}

connect();`,
    },
    python: {
      label: 'Python',
      filename: 'pay_stream.py',
      code: `# pip install websockets httpx
import asyncio, json, os, websockets, httpx

BASE_WS = "${wsOrigin}"
BASE_HTTP = "${origin}"
API_KEY = os.environ["PAY_API_KEY"]  # ppk_...

async def run_stream():
    last_event_id = 0
    attempt = 0

    while True:
        url = f"{BASE_WS}/api/v1/stream?since_id={last_event_id}"
        headers = {"Authorization": f"Bearer {API_KEY}"}
        try:
            async with websockets.connect(url, additional_headers=headers) as ws:
                attempt = 0

                async def keepalive():
                    while True:
                        await asyncio.sleep(25)
                        await ws.send("ping")

                ping_task = asyncio.create_task(keepalive())
                try:
                    async for raw in ws:
                        if raw == "pong":
                            continue
                        msg = json.loads(raw)
                        if msg.get("type") == "connected":
                            last_event_id = max(last_event_id, msg["latest_event_id"])
                            if msg.get("missed_events"):
                                async with httpx.AsyncClient() as client:
                                    r = await client.get(f"{BASE_HTTP}/api/v1/transactions", headers=headers)
                                    print("Backfill:", r.json())
                        elif "event_id" in msg:
                            last_event_id = max(last_event_id, msg["event_id"])
                            print("Event:", msg["type"], msg["data"])
                finally:
                    ping_task.cancel()
        except Exception as err:
            delay = min(30, 1.5 ** attempt)
            attempt += 1
            print(f"Disconnected ({err}), reconnecting in {delay:.1f}s...")
            await asyncio.sleep(delay)

asyncio.run(run_stream())`,
    },
    go: {
      label: 'Go',
      filename: 'main.go',
      code: `package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"time"

	"github.com/gorilla/websocket"
)

func main() {
	apiKey := os.Getenv("PAY_API_KEY") // ppk_...
	lastEventID := 0
	attempt := 0

	for {
		url := fmt.Sprintf("${wsOrigin}/api/v1/stream?since_id=%d", lastEventID)
		hdr := http.Header{"Authorization": {"Bearer " + apiKey}}
		conn, _, err := websocket.DefaultDialer.Dial(url, hdr)
		if err != nil {
			delay := time.Duration(math.Min(30, math.Pow(2, float64(attempt)))) * time.Second
			attempt++
			time.Sleep(delay)
			continue
		}
		attempt = 0

		done := make(chan struct{})
		go func() {
			ticker := time.NewTicker(25 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ticker.C:
					_ = conn.WriteMessage(websocket.TextMessage, []byte("ping"))
				case <-done:
					return
				}
			}
		}()

		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				break
			}
			if string(raw) == "pong" {
				continue
			}
			var msg map[string]any
			if json.Unmarshal(raw, &msg) == nil {
				if id, ok := msg["latest_event_id"].(float64); ok && int(id) > lastEventID {
					lastEventID = int(id)
				}
				if id, ok := msg["event_id"].(float64); ok && int(id) > lastEventID {
					lastEventID = int(id)
				}
				fmt.Println("Frame:", string(raw))
			}
		}
		close(done)
		conn.Close()
	}
}`,
    },
    browser: {
      label: 'Browser JS',
      filename: 'checkout-realtime.js',
      code: `// Trình duyệt dùng WebSocket subprotocol ['pay-v1', apiKey] (yêu cầu allowed_origins)
function connectPayStream(apiKey, onEvent) {
  let lastEventId = 0;
  let attempt = 0;
  let disposed = false;
  let ws = null;
  let pingId = null;

  const openSocket = () => {
    if (disposed) return;
    const url = \`${wsOrigin}/api/v1/stream?since_id=\${lastEventId}\`;
    ws = new WebSocket(url, ['pay-v1', apiKey]);

    ws.onopen = () => {
      attempt = 0;
      pingId = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) ws.send('ping');
      }, 25000);
    };

    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      const msg = JSON.parse(e.data);
      if (msg.type === 'connected') {
        lastEventId = Math.max(lastEventId, msg.latest_event_id || 0);
        return;
      }
      if (typeof msg.event_id === 'number') {
        lastEventId = Math.max(lastEventId, msg.event_id);
        onEvent(msg);
      }
    };

    ws.onclose = () => {
      if (pingId) window.clearInterval(pingId);
      if (disposed) return;
      const delay = Math.min(30000, 1000 * Math.pow(1.6, attempt++));
      window.setTimeout(openSocket, delay);
    };
  };

  openSocket();
  return () => {
    disposed = true;
    if (pingId) window.clearInterval(pingId);
    ws?.close(1000, 'Client closed');
  };
}`,
    },
    curl: {
      label: 'cURL (ETag 304 + Create Link)',
      filename: 'api-examples.sh',
      code: `# 1. Kiểm tra ETag để đạt 304 Not Modified (giảm dữ liệu tải lại)
ETAG=$(curl -sI -H "Authorization: Bearer ppk_your_key" \\
  "${origin}/api/v1/transactions?limit=10" | grep -i '^etag:' | awk '{print $2}' | tr -d '\\r')

curl -i -H "Authorization: Bearer ppk_your_key" \\
  -H "If-None-Match: $ETAG" \\
  "${origin}/api/v1/transactions?limit=10"
# -> HTTP/2 304 (nếu chưa có giao dịch mới)

# 2. Tạo Payment Link thu tiền VietQR mới
curl -X POST "${origin}/api/v1/payment-links" \\
  -H "Authorization: Bearer ppk_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "amount": 150000,
    "title": "Thanh toán gói Pro",
    "order_code": "DH2026",
    "customer_name": "Nguyễn Văn A",
    "expires_in_minutes": 30
  }'`,
    },
  };
}

function buildAiMarkdownSpec(origin: string): string {
  const wsOrigin = origin.replace(/^http/, 'ws');
  const endpointsMd = ENDPOINTS_DATA.map((ep) => {
    const paramRows =
      ep.params.length === 0
        ? '_Không có tham số._'
        : [
            '| Name | In | Type | Required | Description |',
            '| --- | --- | --- | --- | --- |',
            ...ep.params.map(
              (p) => `| \`${p.name}\` | ${p.in} | \`${p.type}\` | ${p.required ? 'Yes' : 'No'} | ${p.description} |`,
            ),
          ].join('\n');
    return `### \`${ep.method} ${ep.path}\` (Scope: \`${ep.scope}\`)\n\n${ep.summary}\n\n${paramRows}\n\n**Request:**\n\`\`\`bash\n${ep.requestExample(origin)}\n\`\`\`\n\n**Response (${ep.responseStatus}):**\n\`\`\`json\n${ep.responseExample(origin)}\n\`\`\`\n`;
  }).join('\n');

  return `# Pay Personal — Open API & Realtime v1 Specification

- **Base URL:** \`${origin}\`
- **WebSocket URL:** \`${wsOrigin}/api/v1/stream?since_id=0\`
- **OpenAPI 3.1 Spec:** \`${origin}/api/v1/openapi.json\`
- **Version:** \`v${APP_VERSION}\`

## 1. Realtime architecture
- **WebSocket Hibernation:** No duration charge while a Durable Object is idle and eligible for hibernation. Requests, storage, active processing and plan limits still apply.
- **Missed Event Replay:** \`?since_id=<event_id>\` replays up to \`<= 100\` recent events directly from Durable Object SQLite. If \`connected.missed_events === true\`, backfill via \`GET /api/v1/transactions\`.
- **Conditional Caching:** \`/api/v1/openapi.json\`, \`/api/v1/events\`, \`/api/v1/transactions\`, and \`/api/v1/payment-links/:slug_or_order\` emit \`ETag\`; passing \`If-None-Match\` returns \`304 Not Modified\`.
- **Zero-Write Payment Links:** \`GET /api/v1/payment-links\` and \`GET /api/v1/payment-links/:slug_or_order\` compute \`expired\` status in memory without writing to D1.

## 2. Authentication, Scopes, Filters & CORS
- **API Key format:** \`ppk_...\`
- **Server Auth:** \`Authorization: Bearer ppk_...\` or \`X-Api-Key: ppk_...\`
- **Browser WebSocket Auth:** \`new WebSocket(url, ['pay-v1', 'ppk_...'])\` (subprotocol; server echoes \`Sec-WebSocket-Protocol: pay-v1\`).
- **Security:** \`?api_key=\` in the query string is **rejected** (\`401 QUERY_KEY_FORBIDDEN\`).
- **Scopes:**
    - events:stream: stream both event types over WebSocket or GET /api/v1/events. Each read scope also grants access to events of its own type.
  - \`transactions:read\`: \`GET /api/v1/transactions*\`, \`GET /api/v1/bank-accounts\` (also accepts \`links:read\`), \`WS /api/v1/stream\`, \`GET /api/v1/events\`, \`GET /userapi/*\`
    - links:read: GET /api/v1/payment-links*, GET /api/v1/bank-accounts, GET /api/v1/events, WS /api/v1/stream
  - \`links:write\`: \`POST /api/v1/payment-links\`, \`POST /api/v1/payment-links/:slug_or_order/cancel\`
- **Per-Key Filters & Privacy:** \`allowed_banks\`, \`order_prefixes\`, \`allowed_origins\` (CORS whitelist), \`allow_sensitive\` (\`false\` hides \`debit\` transactions and sets \`balance_after: null\`).
- **Error Contract:** \`{ error: string, code: string, status: number, retry_after?: number }\` for HTTP \`400\`, \`401\`, \`403\`, \`404\`, \`409\`, \`426\`, \`429\` (with \`Retry-After\`).

## 3. TypeScript Data Contracts
\`\`\`ts
${TYPESCRIPT_DICTIONARY_CODE}
\`\`\`

## 4. Endpoints
${endpointsMd}

## 5. WebSocket Reconnect + \`since_id\` Example (Node.js/TS)
\`\`\`ts
${buildCodeExamples(origin).node.code}
\`\`\`
`;
}

/* ═══════════════════════════════════════════════════════════════════════════
   Playground Configuration
   ═══════════════════════════════════════════════════════════════════════════ */

interface PlaygroundPreset {
  id: string;
  method: 'GET' | 'POST';
  label: string;
  pathTemplate: string;
  hasPathParam?: { key: 'id' | 'slug_or_order'; label: string; defaultValue: string };
  defaultQuery: string;
  defaultBody?: string;
}

const PLAYGROUND_PRESETS: PlaygroundPreset[] = [
  {
    id: 'openapi',
    method: 'GET',
    label: 'GET /api/v1/openapi.json',
    pathTemplate: '/api/v1/openapi.json',
    defaultQuery: '',
  },
  {
    id: 'events',
    method: 'GET',
    label: 'GET /api/v1/events',
    pathTemplate: '/api/v1/events',
    defaultQuery: 'since_id=0&limit=20',
  },
  {
    id: 'tx-list',
    method: 'GET',
    label: 'GET /api/v1/transactions',
    pathTemplate: '/api/v1/transactions',
    defaultQuery: 'limit=20',
  },
  {
    id: 'tx-detail',
    method: 'GET',
    label: 'GET /api/v1/transactions/:id',
    pathTemplate: '/api/v1/transactions/:id',
    hasPathParam: { key: 'id', label: 'Transaction ID (:id)', defaultValue: '1' },
    defaultQuery: '',
  },
  {
    id: 'bank-accounts',
    method: 'GET',
    label: 'GET /api/v1/bank-accounts',
    pathTemplate: '/api/v1/bank-accounts',
    defaultQuery: '',
  },
  {
    id: 'links-list',
    method: 'GET',
    label: 'GET /api/v1/payment-links',
    pathTemplate: '/api/v1/payment-links',
    defaultQuery: 'limit=20',
  },
  {
    id: 'links-create',
    method: 'POST',
    label: 'POST /api/v1/payment-links',
    pathTemplate: '/api/v1/payment-links',
    defaultQuery: '',
    defaultBody: JSON.stringify(
      {
        amount: 50000,
        title: 'Test API Payment Link',
        customer_name: 'Khách test',
        expires_in_minutes: 15,
      },
      null,
      2,
    ),
  },
  {
    id: 'links-detail',
    method: 'GET',
    label: 'GET /api/v1/payment-links/:slug_or_order',
    pathTemplate: '/api/v1/payment-links/:slug_or_order',
    hasPathParam: { key: 'slug_or_order', label: 'Slug hoặc Order Code', defaultValue: 'DH1001' },
    defaultQuery: '',
  },
  {
    id: 'links-cancel',
    method: 'POST',
    label: 'POST /api/v1/payment-links/:slug_or_order/cancel',
    pathTemplate: '/api/v1/payment-links/:slug_or_order/cancel',
    hasPathParam: { key: 'slug_or_order', label: 'Slug hoặc Order Code', defaultValue: 'DH1001' },
    defaultQuery: '',
    defaultBody: '{}',
  },
  {
    id: 'sepay-tx-list',
    method: 'GET',
    label: 'GET /userapi/transactions/list (SePay)',
    pathTemplate: '/userapi/transactions/list',
    defaultQuery: 'limit=20',
  },
  {
    id: 'sepay-banks',
    method: 'GET',
    label: 'GET /userapi/bankaccounts/list (SePay)',
    pathTemplate: '/userapi/bankaccounts/list',
    defaultQuery: '',
  },
];

interface RestResultState {
  status: number;
  statusText: string;
  latencyMs: number;
  url: string;
  headers: Array<[string, string]>;
  bodyText: string;
  error?: string;
}

interface WsLogEntry {
  id: number;
  dir: 'in' | 'out' | 'sys';
  label: string;
  time: string;
  payload: string;
}

type WsStatus = 'disconnected' | 'connecting' | 'connected';

/* ═══════════════════════════════════════════════════════════════════════════
   Theme & Helpers
   ═══════════════════════════════════════════════════════════════════════════ */

function nowClock(): string {
  return new Date().toLocaleTimeString('vi-VN', { hour12: false });
}

function MethodBadge({ method }: { method: 'GET' | 'POST' | 'WS' }) {
  const cls =
    method === 'POST'
      ? 'docs-method docs-method-post'
      : method === 'WS'
        ? 'docs-method docs-method-ws'
        : 'docs-method docs-method-get';
  return <span className={cls}>{method}</span>;
}

function CodeSnippet({
  code,
  label,
  title,
}: {
  code: string;
  label?: string;
  title?: string;
}) {
  return (
    <div className="docs-code-wrap">
      {(title || label) && (
        <div className="docs-code-head">
          <span className="mono">{title || label}</span>
          <CopyButton value={code} label={label || 'code'} size="sm" text="Sao chép" />
        </div>
      )}
      <pre className="code-block docs-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Main View Component
   ═══════════════════════════════════════════════════════════════════════════ */

export function ApiDocsView() {
  const { notify, copyText } = useToast();
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [activeToc, setActiveToc] = useState<string>('architecture');
  const [copiedAiMd, setCopiedAiMd] = useState(false);

  // Endpoint filter & code language tab
  const [epFilter, setEpFilter] = useState<'all' | 'v1' | 'sepay'>('all');
  const [codeLang, setCodeLang] = useState<CodeLang>('node');

  // Shared API key in memory ONLY (never localStorage, never logged)
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);

  // REST Tester state
  const [presetId, setPresetId] = useState<string>('openapi');
  const [pathParamVal, setPathParamVal] = useState<string>('1');
  const [queryText, setQueryText] = useState<string>('');
  const [bodyText, setBodyText] = useState<string>('');
  const [authHeaderMode, setAuthHeaderMode] = useState<'bearer' | 'x-api-key'>('bearer');
  const [lastEtag, setLastEtag] = useState<string>('');
  const [useIfNoneMatch, setUseIfNoneMatch] = useState<boolean>(false);
  const [restLoading, setRestLoading] = useState<boolean>(false);
  const restGeneration = useRef(0);
  const [restResult, setRestResult] = useState<RestResultState | null>(null);

  // Live WebSocket Console state
  const [wsSinceId, setWsSinceId] = useState<string>('0');
  const [wsStatus, setWsStatus] = useState<WsStatus>('disconnected');
  const [wsCloseMeta, setWsCloseMeta] = useState<string>('');
  const [wsLogs, setWsLogs] = useState<WsLogEntry[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const wsLogIdRef = useRef(1);

  const origin = useMemo(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin;
    }
    return 'https://pay.example.workers.dev';
  }, []);

  const codeExamples = useMemo(() => buildCodeExamples(origin), [origin]);

  useEffect(() => {
    document.title = 'Tài liệu API Mở & Realtime v1 — Pay Personal';
  }, []);

  // Cleanup WebSocket on unmount
  useEffect(() => {
    return () => {
      try {
        wsRef.current?.close(1000, 'Docs view unmount');
      } catch {
        // ignore
      }
      wsRef.current = null;
    };
  }, []);

  // Scroll-spy for sidebar TOC active section
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const ids = TOC_ITEMS.map((item) => item.id);
    const ratios = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          ratios.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0);
        }
        let bestId: string | null = null;
        let bestRatio = 0;
        for (const id of ids) {
          const r = ratios.get(id) ?? 0;
          if (r > bestRatio) {
            bestRatio = r;
            bestId = id;
          }
        }
        if (bestId) {
          setActiveToc(bestId);
        }
      },
      { rootMargin: '-96px 0px -55% 0px', threshold: [0, 0.15, 0.4, 0.7] },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  // Close mobile TOC on Escape
  useEffect(() => {
    if (!mobileTocOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileTocOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileTocOpen]);

  const handleCopyAiMarkdown = () => {
    const md = buildAiMarkdownSpec(origin);
    copyText(md, 'tài liệu Markdown cho AI');
    setCopiedAiMd(true);
    window.setTimeout(() => setCopiedAiMd(false), 1800);
  };

  const scrollToSection = (id: string) => {
    setActiveToc(id);
    setMobileTocOpen(false);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const activePreset = useMemo(
    () => PLAYGROUND_PRESETS.find((p) => p.id === presetId) ?? PLAYGROUND_PRESETS[0],
    [presetId],
  );

  const handleSelectPreset = (nextId: string) => {
    const found = PLAYGROUND_PRESETS.find((p) => p.id === nextId);
    if (!found) return;
    setPresetId(nextId);
    setPathParamVal(found.hasPathParam?.defaultValue ?? '');
    setQueryText(found.defaultQuery);
    setBodyText(found.defaultBody ?? '');
    setUseIfNoneMatch(false);
    setLastEtag('');
    setRestResult(null);
  };

  const builtRestUrl = useMemo(() => {
    let path = activePreset.pathTemplate;
    if (activePreset.hasPathParam) {
      const safeVal = encodeURIComponent(pathParamVal.trim() || activePreset.hasPathParam.defaultValue);
      path = path.replace(`:${activePreset.hasPathParam.key}`, safeVal);
    }
    const cleanQuery = queryText.trim().replace(/^\?+/, '');
    return cleanQuery ? `${origin}${path}?${cleanQuery}` : `${origin}${path}`;
  }, [activePreset, origin, pathParamVal, queryText]);

  const handleSendRest = async () => {
    if (activePreset.method === 'POST' && bodyText.trim()) {
      try {
        JSON.parse(bodyText);
      } catch {
        notify('JSON body không hợp lệ, vui lòng kiểm tra lại cú pháp.', 'error');
        return;
      }
    }

    setRestLoading(true);
    const generation = restGeneration.current;
    const started = performance.now();
    try {
      const headers: Record<string, string> = {};
      const cleanKey = activePreset.id === 'openapi' ? '' : apiKey.trim();
      if (cleanKey) {
        if (authHeaderMode === 'bearer') {
          headers['Authorization'] = `Bearer ${cleanKey}`;
        } else {
          headers['X-Api-Key'] = cleanKey;
        }
      }
      if (activePreset.method === 'GET' && useIfNoneMatch && lastEtag) {
        headers['If-None-Match'] = lastEtag;
      }
      if (activePreset.method === 'POST') {
        headers['Content-Type'] = 'application/json';
      }

      const res = await fetch(builtRestUrl, {
        method: activePreset.method,
        headers,
        body: activePreset.method === 'POST' && bodyText.trim() ? bodyText : undefined,
      });

      const latencyMs = Math.round(performance.now() - started);
      const headerEntries: Array<[string, string]> = [];
      res.headers.forEach((value, key) => {
        headerEntries.push([key, value]);
      });

      if (generation !== restGeneration.current) return;

      let formattedBody = '';
      if (res.status === 304) {
        formattedBody = '// 304 Not Modified — Server xác nhận dữ liệu chưa thay đổi (body trống)';
      } else {
        const raw = await res.text();
        try {
          formattedBody = raw ? JSON.stringify(JSON.parse(raw), null, 2) : '(empty body)';
        } catch {
          formattedBody = raw || '(empty body)';
        }
      }

      if (generation !== restGeneration.current) return;
      const respEtag = res.headers.get('etag');
      if (respEtag) setLastEtag(respEtag);
      setRestResult({
        status: res.status,
        statusText: res.statusText,
        latencyMs,
        url: builtRestUrl,
        headers: headerEntries,
        bodyText: formattedBody,
      });
    } catch (err) {
      if (generation !== restGeneration.current) return;
      const latencyMs = Math.round(performance.now() - started);
      setRestResult({
        status: 0,
        statusText: 'NETWORK_ERROR',
        latencyMs,
        url: builtRestUrl,
        headers: [],
        bodyText: '',
        error: err instanceof Error ? err.message : 'Không thể kết nối tới máy chủ.',
      });
    } finally {
      setRestLoading(false);
    }
  };

  const appendWsLog = useCallback((dir: WsLogEntry['dir'], label: string, payload: string) => {
    const nextEntry: WsLogEntry = {
      id: wsLogIdRef.current++,
      dir,
      label,
      time: nowClock(),
      payload,
    };
    setWsLogs((prev) => [...prev.slice(-99), nextEntry]);
  }, []);

  const handleDisconnectWs = useCallback(() => {
    if (wsRef.current) {
      try {
        wsRef.current.close(1000, 'User disconnected');
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setWsStatus('disconnected');
  }, []);

  const clearPlaygroundKey = () => {
    // Ignore late replies, but keep Send disabled until the request finishes:
    // clearing the key cannot undo a POST that already reached the server.
    restGeneration.current++;
    handleDisconnectWs();
    setApiKey('');
    setShowKey(false);
    setRestResult(null);
    setLastEtag('');
    setUseIfNoneMatch(false);
    setWsLogs([]);
    setWsCloseMeta('');
    setWsSinceId('0');
  };

  const handleConnectWs = () => {
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
      notify('Vui lòng nhập API Key (ppk_...) trước khi kết nối WebSocket.', 'error');
      return;
    }
    if (wsRef.current) {
      handleDisconnectWs();
    }

    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sinceVal = Math.max(0, Number.parseInt(wsSinceId, 10) || 0);
    const wsUrl = `${wsProto}//${window.location.host}/api/v1/stream?since_id=${sinceVal}`;

    setWsStatus('connecting');
    setWsCloseMeta('');
    appendWsLog('sys', 'CONNECT', `${wsUrl} (subprotocol: pay-v1)`);

    try {
      const ws = new WebSocket(wsUrl, ['pay-v1', cleanKey]);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        setWsStatus('connected');
        appendWsLog('sys', 'OPEN', 'Kết nối WebSocket Hibernation thành công.');
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        const raw = typeof event.data === 'string' ? event.data : String(event.data);
        if (raw === 'pong') {
          appendWsLog('in', 'pong', 'pong');
          return;
        }
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const frameType = typeof parsed.type === 'string' ? parsed.type : 'frame';
          appendWsLog('in', frameType, JSON.stringify(parsed, null, 2));

          if (frameType === 'connected' && typeof parsed.latest_event_id === 'number') {
            setWsSinceId((prev) => String(Math.max(Number(prev) || 0, parsed.latest_event_id as number)));
          } else if (typeof parsed.event_id === 'number') {
            setWsSinceId((prev) => String(Math.max(Number(prev) || 0, parsed.event_id as number)));
          }
        } catch {
          appendWsLog('in', 'raw', raw);
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        appendWsLog('sys', 'ERROR', 'Lỗi kết nối WebSocket (kiểm tra API Key, quyền đọc sự kiện hoặc allowed_origins).');
      };

      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        setWsStatus('disconnected');
        const info = `Code ${ev.code}${ev.reason ? ` (${ev.reason})` : ''}`;
        setWsCloseMeta(info);
        appendWsLog('sys', 'CLOSED', info);
      };
    } catch (err) {
      setWsStatus('disconnected');
      appendWsLog('sys', 'ERROR', err instanceof Error ? err.message : 'Không thể khởi tạo WebSocket.');
    }
  };

  const handleSendWsPing = () => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) {
      notify('WebSocket chưa ở trạng thái kết nối.', 'info');
      return;
    }
    wsRef.current.send('ping');
    appendWsLog('out', 'ping', 'ping');
  };

  const visibleEndpoints = useMemo(
    () => (epFilter === 'all' ? ENDPOINTS_DATA : ENDPOINTS_DATA.filter((ep) => ep.group === epFilter)),
    [epFilter],
  );

  const renderTocIcon = (name: string) => {
    switch (name) {
      case 'zap':
        return <Zap size={14} aria-hidden="true" />;
      case 'shield':
        return <Shield size={14} aria-hidden="true" />;
      case 'layers':
        return <Layers size={14} aria-hidden="true" />;
      case 'server':
        return <Server size={14} aria-hidden="true" />;
      case 'code':
        return <Code2 size={14} aria-hidden="true" />;
      default:
        return <Terminal size={14} aria-hidden="true" />;
    }
  };

  return (
    <div className="docs-root">
      <style>{DOCS_SCOPED_CSS}</style>

      {/* Top Sticky Header */}
      <header className="docs-topbar">
        <div className="docs-topbar-inner">
          <div className="docs-brand-group">
            <button
              type="button"
              className="btn btn-sm docs-mobile-toc-btn"
              onClick={() => setMobileTocOpen((p) => !p)}
              aria-label="Mở mục lục tài liệu"
            >
              {mobileTocOpen ? <X size={15} /> : <Menu size={15} />}
            </button>
            <span className="brand-mark" aria-hidden="true">
              <BookOpen size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="docs-title-row">
                <h1 className="docs-main-title">Pay Personal — Tài liệu API Mở &amp; Realtime v1</h1>
                <span className="badge badge-brand mono">v{APP_VERSION}</span>
              </div>
              <div className="docs-subtitle">
                REST API v1 · WebSocket Hibernation · OpenAPI 3.1
              </div>
            </div>
          </div>

          <div className="docs-actions">
            <ThemePicker />

            <a href="/" className="btn btn-sm">
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Về trang quản trị</span>
            </a>

            <a
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm"
            >
              <FileJson size={14} aria-hidden="true" />
              <span>OpenAPI 3.1 JSON</span>
            </a>

            <button
              type="button"
              className={`btn btn-sm btn-primary${copiedAiMd ? ' is-copied-btn' : ''}`}
              onClick={handleCopyAiMarkdown}
            >
              {copiedAiMd ? <Check size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
              <span>{copiedAiMd ? 'Đã chép Markdown!' : 'Sao chép Markdown cho AI'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Layout: Sidebar TOC + Reference Content */}
      <div className="docs-shell">
        <aside className={`docs-toc${mobileTocOpen ? ' is-open' : ''}`} aria-label="Mục lục tài liệu API">
          <div className="docs-toc-card panel">
            <div className="docs-toc-title">Mục lục tài liệu</div>
            <nav className="docs-toc-nav">
              {TOC_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`docs-toc-link${activeToc === item.id ? ' is-active' : ''}`}
                  onClick={() => scrollToSection(item.id)}
                >
                  {renderTocIcon(item.icon)}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div className="docs-toc-foot">
              <div className="field-label" style={{ marginBottom: 4 }}>Base URL hiện tại</div>
              <CopyChip value={origin} label="Base URL" className="code-chip docs-origin-chip" />
            </div>
          </div>
        </aside>

        <main className="docs-content">
          {/* ─── Section 1: Architecture ─────────────────────────────────── */}
          <section id="architecture" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>1. Bắt đầu với API v1</h2>
                <p className="panel-sub">
                  Bắt đầu bằng GET /api/v1/openapi.json. Kết quả 200 trả về danh sách đường dẫn và định dạng dữ liệu, không cần khóa hay tài khoản.
                </p>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => {
                handleSelectPreset('openapi');
                scrollToSection('playground');
              }}>
                <Play size={14} aria-hidden="true" /> Thử GET không cần khóa
              </button>
            </div>
            <div className="panel-body docs-stack">
              <div className="docs-arch-grid">
                <div className="flat-well">
                  <div className="docs-well-head">
                    <Radio size={16} style={{ color: 'var(--emerald-ink)' }} aria-hidden="true" />
                    <strong>WebSocket Hibernation (wss://.../api/v1/stream)</strong>
                  </div>
                  <p className="docs-p">
                    Cloudflare không tính phí thời lượng khi Durable Object nhàn rỗi và đủ điều kiện ngủ đông. Xử lý sự kiện, yêu cầu API, lưu trữ và D1 vẫn chịu <a href="https://developers.cloudflare.com/durable-objects/platform/pricing/" target="_blank" rel="noopener noreferrer">hạn mức và biểu phí của gói</a>.
                  </p>
                  <p className="docs-p" style={{ marginBottom: 0 }}>
                    Các gói giữ kết nối <code className="docs-inline-code">ping</code> → <code className="docs-inline-code">pong</code> được cấu hình phản hồi tự động khi môi trường hỗ trợ.
                  </p>
                </div>

                <div className="flat-well">
                  <div className="docs-well-head">
                    <RefreshCw size={16} style={{ color: 'var(--brand-ink)' }} aria-hidden="true" />
                    <strong>Phát bù thông minh qua ?since_id=&lt;event_id&gt;</strong>
                  </div>
                  <p className="docs-p">
                    Durable Object lưu sẵn tối đa <code className="docs-inline-code">&lt;= 100</code> sự kiện gần nhất ngay trong <strong>DO SQLite nội bộ</strong>. Khi client mất mạng và kết nối lại với <code className="docs-inline-code">?since_id=42</code>, server phát bù tức thì các event bị lỡ (<code className="docs-inline-code">replayed_count</code>) từ bộ đệm này.
                  </p>
                  <p className="docs-p" style={{ marginBottom: 0 }}>
                    Nếu <code className="docs-inline-code">missed_events === true</code>, đối chiếu qua REST với <code className="docs-inline-code">transactions:read</code> hoặc <code className="docs-inline-code">links:read</code> tương ứng. Quyền xem sự kiện không thay thế quyền đọc lịch sử.
                  </p>
                </div>

                <div className="flat-well">
                  <div className="docs-well-head">
                    <Zap size={16} style={{ color: 'var(--warning)' }} aria-hidden="true" />
                    <strong>ETag / If-None-Match → 304 Not Modified</strong>
                  </div>
                  <p className="docs-p">
                    Các endpoint <code className="docs-inline-code">/api/v1/openapi.json</code>, <code className="docs-inline-code">/api/v1/events</code>, <code className="docs-inline-code">/api/v1/transactions</code> và <code className="docs-inline-code">/api/v1/payment-links/:slug_or_order</code> trả về header <code className="docs-inline-code">ETag</code>.
                  </p>
                  <p className="docs-p" style={{ marginBottom: 0 }}>
                    Khi client gửi kèm <code className="docs-inline-code">If-None-Match</code> khớp phiên bản mới nhất, máy chủ trả về <code className="docs-inline-code">304 Not Modified</code> với nội dung rỗng để giảm băng thông. Việc kiểm tra vẫn có thể đọc D1.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* ─── Section 2: Auth, Scopes, Filters & CORS ─────────────────── */}
          <section id="auth-scopes" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>2. Xác thực, Quyền (Scopes), Bộ lọc &amp; CORS</h2>
                <p className="panel-sub">
                  Cơ chế bảo mật theo từng API Key: tiền tố ppk_, phân quyền tối thiểu, giới hạn ngân hàng và bảo vệ dữ liệu nhạy cảm.
                </p>
              </div>
              <span className="badge badge-info">
                <KeyRound size={12} aria-hidden="true" /> Prefix: ppk_...
              </span>
            </div>
            <div className="panel-body docs-stack">
              <div className="kv-grid">
                <div className="kv-item">
                  <small>Backend / Server-to-Server Auth</small>
                  <div className="mono">Authorization: Bearer ppk_...</div>
                  <div className="mono" style={{ marginTop: 4 }}>hoặc X-Api-Key: ppk_...</div>
                </div>
                <div className="kv-item">
                  <small>Browser WebSocket Subprotocol</small>
                  <div className="mono">new WebSocket(url, ['pay-v1', 'ppk_...'])</div>
                  <div className="field-hint" style={{ marginTop: 4 }}>
                    Trình duyệt không gắn được Authorization header vào WebSocket, hãy truyền qua subprotocol.
                  </div>
                </div>
              </div>

              <div className="notice notice-danger" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                  <div>
                    <strong>Không truyền ?api_key= qua URL Query String</strong>
                    <div style={{ fontSize: 13, marginTop: 2 }}>
                      Hệ thống chủ động <strong>từ chối (401 Unauthorized)</strong> mọi yêu cầu chứa <code className="docs-inline-code">?api_key=...</code> trên URL để tránh rò rỉ khoá bí mật vào log proxy, lịch sử trình duyệt và header Referer.
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="docs-h3">Bảng phân quyền (Scopes)</h3>
                <div className="table-wrap docs-table-box">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Scope</th>
                        <th>Endpoint được phép</th>
                        <th>Mô tả quyền hạn</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SCOPES_SPEC.map((row) => (
                        <tr key={row.scope}>
                          <td>
                            <span className="badge badge-brand mono">{row.scope}</span>
                          </td>
                          <td className="mono" style={{ fontSize: 12 }}>
                            {row.endpoints}
                          </td>
                          <td>{row.desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="docs-h3">Bộ lọc theo từng API Key &amp; Chính sách CORS</h3>
                <div className="docs-filters-grid">
                  <div className="flat-well">
                    <strong className="mono">allowed_banks</strong>
                    <p className="docs-p-sm">
                      Danh sách mã ngân hàng được phép xem (vd: <code className="docs-inline-code">["MB", "VCB"]</code>). Để trống để nhận tất cả ngân hàng.
                    </p>
                  </div>
                  <div className="flat-well">
                    <strong className="mono">order_prefixes</strong>
                    <p className="docs-p-sm">
                      Chỉ đẩy sự kiện và trả giao dịch/link có <code className="docs-inline-code">order_code</code> bắt đầu bằng prefix quy định (vd: <code className="docs-inline-code">["DH", "POS"]</code>).
                    </p>
                  </div>
                  <div className="flat-well">
                    <strong className="mono">allowed_origins</strong>
                    <p className="docs-p-sm">
                      Whitelist domain cho phép gọi REST &amp; WebSocket trực tiếp từ trình duyệt (CORS + kiểm tra <code className="docs-inline-code">Origin</code> header).
                    </p>
                  </div>
                  <div className="flat-well">
                    <strong className="mono">allow_sensitive</strong>
                    <p className="docs-p-sm">
                      Khi <code className="docs-inline-code">false</code>, API tự động ẩn hoàn toàn giao dịch chi tiền (<code className="docs-inline-code">debit</code>) và gán <code className="docs-inline-code">balance_after: null</code>.
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="docs-h3">Chuẩn lỗi OpenApiErrorResponse &amp; Mã HTTP</h3>
                <p className="field-hint" style={{ margin: '0 0 10px' }}>
                  Mọi lỗi 4xx/5xx đều trả về JSON theo cấu trúc <code className="docs-inline-code">{'{ error, code, status, retry_after? }'}</code>:
                </p>
                <div className="table-wrap docs-table-box">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>HTTP</th>
                        <th>Code</th>
                        <th>Nguyên nhân &amp; Xử lý</th>
                      </tr>
                    </thead>
                    <tbody>
                      {HTTP_ERRORS_SPEC.map((err) => (
                        <tr key={err.status}>
                          <td>
                            <span className={`http-pill ${err.status === 429 ? '' : 'is-err'}`}>{err.status}</span>
                          </td>
                          <td className="mono" style={{ fontWeight: 600 }}>
                            {err.code}
                          </td>
                          <td>{err.meaning}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>

          {/* ─── Section 3: Type Dictionary & Data Schema ────────────────── */}
          <section id="types-schema" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>3. Từ điển Type &amp; Data Schema</h2>
                <p className="panel-sub">
                  Định nghĩa TypeScript đầy đủ và bảng mô tả từng trường dữ liệu cho tích hợp SDK hoặc Agent AI.
                </p>
              </div>
              <CopyButton value={TYPESCRIPT_DICTIONARY_CODE} label="toàn bộ TypeScript interfaces" size="sm" text="Sao chép tất cả Types" />
            </div>
            <div className="panel-body docs-stack">
              <CodeSnippet code={TYPESCRIPT_DICTIONARY_CODE} title="types/pay-personal-v1.d.ts" label="TypeScript Types" />

              {SCHEMAS_DATA.map((schema) => (
                <div key={schema.name} className="docs-schema-card">
                  <div className="docs-schema-head">
                    <div>
                      <h3 className="docs-schema-title mono">{schema.name}</h3>
                      <p className="panel-sub">{schema.subtitle}</p>
                    </div>
                    <span className="badge badge-neutral mono">{schema.fields.length} fields</span>
                  </div>
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>Type</th>
                          <th>Nullable</th>
                          <th>Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        {schema.fields.map((f) => (
                          <tr key={f.field}>
                            <td className="mono" style={{ fontWeight: 600 }}>
                              {f.field}
                            </td>
                            <td className="mono" style={{ fontSize: 12, color: 'var(--brand-ink)' }}>
                              {f.type}
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  f.nullable === 'Yes'
                                    ? 'badge-warning'
                                    : f.nullable === 'Optional'
                                      ? 'badge-info'
                                      : 'badge-neutral'
                                }`}
                              >
                                {f.nullable}
                              </span>
                            </td>
                            <td>{f.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* ─── Section 4: Endpoints Reference ──────────────────────────── */}
          <section id="endpoints" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>4. Chi tiết toàn bộ Endpoint</h2>
                <p className="panel-sub">
                  Bao gồm Open API v1 (/api/v1/*) và lớp tương thích SePay (/userapi/*) dùng chung khoá ppk_...
                </p>
              </div>
              <div className="segmented" role="tablist" aria-label="Lọc nhóm endpoint">
                <button
                  type="button"
                  className={epFilter === 'all' ? 'is-active' : ''}
                  onClick={() => setEpFilter('all')}
                >
                  Tất cả ({ENDPOINTS_DATA.length})
                </button>
                <button
                  type="button"
                  className={epFilter === 'v1' ? 'is-active' : ''}
                  onClick={() => setEpFilter('v1')}
                >
                  Open API v1 (10)
                </button>
                <button
                  type="button"
                  className={epFilter === 'sepay' ? 'is-active' : ''}
                  onClick={() => setEpFilter('sepay')}
                >
                  Tương thích SePay (3)
                </button>
              </div>
            </div>
            <div className="panel-body docs-stack">
              {visibleEndpoints.map((ep) => (
                <article key={ep.id} id={ep.id} className="docs-endpoint-card">
                  <div className="docs-endpoint-head">
                    <div className="docs-endpoint-title">
                      <MethodBadge method={ep.method} />
                      <code className="docs-endpoint-path mono">{ep.path}</code>
                    </div>
                    <div className="docs-endpoint-badges">
                      {ep.etagSupport && <span className="badge badge-success mono">ETag / 304</span>}
                      <span className={`badge ${ep.scope === 'Public' ? 'badge-neutral' : 'badge-info'} mono`}>
                        <Lock size={11} aria-hidden="true" /> {ep.scope}
                      </span>
                    </div>
                  </div>

                  <p className="docs-p">{ep.summary}</p>

                  {ep.notes && ep.notes.length > 0 && (
                    <ul className="docs-note-list">
                      {ep.notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  )}

                  {ep.params.length > 0 && (
                    <div className="table-wrap docs-table-box" style={{ marginBottom: 12 }}>
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Tham số</th>
                            <th>Vị trí</th>
                            <th>Kiểu</th>
                            <th>Bắt buộc</th>
                            <th>Mô tả</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ep.params.map((p) => (
                            <tr key={p.name}>
                              <td className="mono" style={{ fontWeight: 600 }}>
                                {p.name}
                              </td>
                              <td>
                                <span className="badge badge-neutral mono">{p.in}</span>
                              </td>
                              <td className="mono" style={{ fontSize: 12 }}>
                                {p.type}
                              </td>
                              <td>{p.required ? <span className="badge badge-danger">Required</span> : 'Optional'}</td>
                              <td>{p.description}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="docs-ep-io-grid">
                    <CodeSnippet code={ep.requestExample(origin)} title="Request Example" label={`Request ${ep.path}`} />
                    <CodeSnippet code={ep.responseExample(origin)} title={ep.responseStatus} label={`Response ${ep.path}`} />
                  </div>
                </article>
              ))}
            </div>
          </section>

          {/* ─── Section 5: Code Examples ────────────────────────────────── */}
          <section id="code-examples" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>5. Code mẫu WebSocket tự Reconnect + Bù since_id &amp; REST</h2>
                <p className="panel-sub">
                  Đầy đủ backoff luỹ tiến, ping 25s, cập nhật con trỏ since_id và fallback D1 khi missed_events === true.
                </p>
              </div>
              <div className="segmented" role="tablist" aria-label="Chọn ngôn ngữ code mẫu">
                {(Object.keys(codeExamples) as CodeLang[]).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    className={codeLang === lang ? 'is-active' : ''}
                    onClick={() => setCodeLang(lang)}
                  >
                    {codeExamples[lang].label}
                  </button>
                ))}
              </div>
            </div>
            <div className="panel-body">
              <CodeSnippet
                code={codeExamples[codeLang].code}
                title={codeExamples[codeLang].filename}
                label={codeExamples[codeLang].label}
              />
            </div>
          </section>

          {/* ─── Section 6: Interactive Playground & Live WS Console ────── */}
          <section id="playground" className="docs-section panel">
            <div className="panel-header">
              <div>
                <h2>6. Thử REST API và WebSocket</h2>
                <p className="panel-sub">
                  Bấm Gửi Request để thử GET công khai trên <span className="mono">{origin}</span>. Chỉ nhập khóa thử nghiệm khi cần quyền riêng. Lệnh POST tạo hoặc hủy đơn thật trên máy chủ đang kết nối.
                </p>
              </div>
              <span className="badge badge-success">
                <Shield size={12} aria-hidden="true" /> In-Memory Only (No localStorage)
              </span>
            </div>

            <div className="panel-body docs-stack">
              {/* Ephemeral API Key Bar */}
              <div className="flat-well docs-key-bar">
                <div className="field" style={{ flex: '1 1 320px' }}>
                  <label className="field-label" htmlFor="docs-playground-key">
                    API Key (<span className="mono">ppk_...</span>) — Chỉ lưu trong React State
                  </label>
                  <div className="input-with-action">
                    <KeyRound size={15} className="input-leading-icon" aria-hidden="true" />
                    <input
                      id="docs-playground-key"
                      type={showKey ? 'text' : 'password'}
                      className="input mono"
                      style={{ paddingLeft: 34, paddingRight: 42, overflow: 'hidden', textOverflow: 'ellipsis' }}
                      placeholder="Dán ppk_... để test REST & WebSocket"
                      value={apiKey}
                      onChange={(e) => e.target.value ? setApiKey(e.target.value) : clearPlaygroundKey()}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="input-trailing-btn"
                      onClick={() => setShowKey((prev) => !prev)}
                      aria-label={showKey ? 'Ẩn API Key' : 'Hiện API Key'}
                      title={showKey ? 'Ẩn API Key' : 'Hiện API Key'}
                    >
                      {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <span className="field-hint">
                    Xoá Key sẽ ngắt WebSocket và xoá kết quả dùng thử. Thao tác này không huỷ yêu cầu đã gửi.
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!apiKey}
                    onClick={() => {
                      clearPlaygroundKey();
                      notify('Đã xoá API Key và kết quả dùng thử.', 'info');
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Xoá Key</span>
                  </button>
                </div>
              </div>

              {/* Dual Console: REST Tester + Live WebSocket */}
              <div className="docs-playground-grid">
                {/* REST API Tester */}
                <div className="docs-subpanel">
                  <div className="docs-subpanel-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Send size={15} style={{ color: 'var(--brand-ink)' }} aria-hidden="true" />
                      <strong>REST API Tester</strong>
                    </div>
                    <div className="segmented">
                      <button
                        type="button"
                        className={authHeaderMode === 'bearer' ? 'is-active' : ''}
                        onClick={() => setAuthHeaderMode('bearer')}
                      >
                        Bearer
                      </button>
                      <button
                        type="button"
                        className={authHeaderMode === 'x-api-key' ? 'is-active' : ''}
                        onClick={() => setAuthHeaderMode('x-api-key')}
                      >
                        X-Api-Key
                      </button>
                    </div>
                  </div>

                  <div className="docs-subpanel-body docs-stack-sm">
                    <div className="field">
                      <label className="field-label" htmlFor="pg-endpoint-select">
                        Chọn Endpoint
                      </label>
                      <select
                        id="pg-endpoint-select"
                        className="select mono"
                        value={presetId}
                        onChange={(e) => handleSelectPreset(e.target.value)}
                      >
                        {PLAYGROUND_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {activePreset.hasPathParam && (
                      <div className="field">
                        <label className="field-label" htmlFor="pg-path-param">
                          {activePreset.hasPathParam.label}
                        </label>
                        <input
                          id="pg-path-param"
                          className="input mono"
                          value={pathParamVal}
                          onChange={(e) => setPathParamVal(e.target.value)}
                          placeholder={activePreset.hasPathParam.defaultValue}
                        />
                      </div>
                    )}

                    <div className="field">
                      <label className="field-label" htmlFor="pg-query">
                        Query Parameters (tuỳ chọn)
                      </label>
                      <input
                        id="pg-query"
                        className="input mono"
                        value={queryText}
                        onChange={(e) => setQueryText(e.target.value)}
                        placeholder="since_id=0&limit=20"
                      />
                    </div>

                    {activePreset.method === 'POST' && (
                      <div className="field">
                        <label className="field-label" htmlFor="pg-body">
                          JSON Request Body
                        </label>
                        <textarea
                          id="pg-body"
                          className="textarea mono"
                          rows={6}
                          value={bodyText}
                          onChange={(e) => setBodyText(e.target.value)}
                        />
                      </div>
                    )}

                    {activePreset.method === 'GET' && (
                      <div className="docs-etag-row">
                        <label className="docs-checkbox-label">
                          <input
                            type="checkbox"
                            checked={useIfNoneMatch}
                            onChange={(e) => setUseIfNoneMatch(e.target.checked)}
                            disabled={!lastEtag}
                          />
                          <span>
                            Gửi kèm <code className="docs-inline-code">If-None-Match</code> (test 304)
                          </span>
                        </label>
                        {lastEtag ? (
                          <span className="badge badge-neutral mono docs-etag-pill" title={lastEtag}>
                            ETag: {lastEtag}
                          </span>
                        ) : (
                          <span className="field-hint">Chưa có ETag</span>
                        )}
                      </div>
                    )}

                    <div className="docs-url-preview mono" title={builtRestUrl}>
                      <MethodBadge method={activePreset.method} />
                      <span>{builtRestUrl}</span>
                    </div>

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={restLoading}
                        onClick={() => void handleSendRest()}
                      >
                        <Play size={14} aria-hidden="true" />
                        <span>{restLoading ? 'Đang gửi...' : 'Gửi Request'}</span>
                      </button>
                      {restResult && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setRestResult(null)}
                        >
                          Xoá kết quả
                        </button>
                      )}
                    </div>

                    {restResult && (
                      <div className="docs-rest-output">
                        <div className="docs-rest-meta">
                          <span
                            className={`http-pill ${
                              restResult.status >= 200 && restResult.status < 400
                                ? 'is-2xx'
                                : 'is-err'
                            }`}
                          >
                            {restResult.status > 0
                              ? `${restResult.status} ${restResult.statusText}`
                              : restResult.statusText}
                          </span>
                          <span className="badge badge-neutral mono">{restResult.latencyMs} ms</span>
                          {restResult.bodyText && (
                            <CopyButton value={restResult.bodyText} label="JSON Response" size="sm" text="Chép JSON" />
                          )}
                        </div>

                        {restResult.error && (
                          <div className="notice notice-danger" style={{ margin: '8px 0 0' }}>
                            {restResult.error}
                          </div>
                        )}

                        {restResult.headers.length > 0 && (
                          <details className="raw-details" style={{ marginTop: 8 }}>
                            <summary>
                              <span>Response Headers ({restResult.headers.length})</span>
                            </summary>
                            <div className="raw-details-body">
                              <div className="docs-headers-list mono">
                                {restResult.headers.map(([k, v]) => (
                                  <div key={k} className="docs-header-line">
                                    <span className="docs-header-key">{k}:</span>
                                    <span>{v}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </details>
                        )}

                        {restResult.bodyText && (
                          <pre className="code-block docs-output-pre" style={{ marginTop: 8 }}>
                            <code>{restResult.bodyText}</code>
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Live WebSocket Console */}
                <div className="docs-subpanel">
                  <div className="docs-subpanel-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {wsStatus === 'connected' ? (
                        <Wifi size={15} style={{ color: 'var(--emerald-ink)' }} aria-hidden="true" />
                      ) : (
                        <WifiOff size={15} style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
                      )}
                      <strong>Live WebSocket Console</strong>
                    </div>
                    <span
                      className={`badge ${
                        wsStatus === 'connected'
                          ? 'badge-success'
                          : wsStatus === 'connecting'
                            ? 'badge-warning'
                            : 'badge-neutral'
                      }`}
                    >
                      {wsStatus === 'connected'
                        ? 'Đã kết nối (Live)'
                        : wsStatus === 'connecting'
                          ? 'Đang kết nối...'
                          : 'Ngắt kết nối'}
                    </span>
                  </div>

                  <div className="docs-subpanel-body docs-stack-sm">
                    <div className="docs-ws-controls">
                      <div className="field" style={{ width: 150 }}>
                        <label className="field-label" htmlFor="pg-ws-since">
                          since_id (tự cập nhật)
                        </label>
                        <input
                          id="pg-ws-since"
                          type="number"
                          min={0}
                          className="input mono"
                          value={wsSinceId}
                          onChange={(e) => setWsSinceId(e.target.value)}
                        />
                      </div>

                      <div className="docs-ws-btns">
                        {wsStatus === 'disconnected' ? (
                          <button type="button" className="btn btn-primary" onClick={handleConnectWs}>
                            <Radio size={14} aria-hidden="true" />
                            <span>Connect WS</span>
                          </button>
                        ) : (
                          <button type="button" className="btn btn-danger" onClick={handleDisconnectWs}>
                            <X size={14} aria-hidden="true" />
                            <span>Disconnect</span>
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn"
                          disabled={wsStatus !== 'connected'}
                          onClick={handleSendWsPing}
                        >
                          <Zap size={14} aria-hidden="true" />
                          <span>Gửi ping</span>
                        </button>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={wsLogs.length === 0}
                          onClick={() => setWsLogs([])}
                        >
                          Xoá log
                        </button>
                      </div>
                    </div>

                    <div className="field-hint">
                      Kết nối qua <code className="docs-inline-code">new WebSocket(wssUrl, ['pay-v1', apiKey])</code>.
                      Con trỏ <code className="docs-inline-code">since_id</code> tự động nhảy theo{' '}
                      <code className="docs-inline-code">latest_event_id</code> và <code className="docs-inline-code">event_id</code> nhận được.
                      {wsCloseMeta ? ` · Lần đóng gần nhất: ${wsCloseMeta}` : ''}
                    </div>

                    <div className="docs-ws-stream" aria-live="polite">
                      {wsLogs.length === 0 ? (
                        <div className="docs-ws-empty">
                          <Terminal size={22} aria-hidden="true" />
                          <span>Chưa có khung tin nào. Nhập API Key và bấm Connect WS để theo dõi sự kiện realtime.</span>
                        </div>
                      ) : (
                        wsLogs.map((entry) => (
                          <div key={entry.id} className={`docs-ws-frame is-${entry.dir}`}>
                            <div className="docs-ws-frame-head">
                              <span className="docs-ws-frame-tag mono">
                                {entry.dir === 'in' ? '↓ IN' : entry.dir === 'out' ? '↑ OUT' : '• SYS'} · {entry.label}
                              </span>
                              <span className="docs-ws-frame-time mono">{entry.time}</span>
                            </div>
                            <pre className="docs-ws-frame-body mono">{entry.payload}</pre>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Scoped Stylesheet (Uses tokens from src/client/styles.css for Light & Dark)
   ═══════════════════════════════════════════════════════════════════════════ */

const DOCS_SCOPED_CSS = `
.docs-root {
  min-height: 100vh;
  background: var(--bg-canvas);
  color: var(--ink-primary);
  overflow-x: clip;
}

.docs-topbar {
  position: sticky;
  top: 0;
  z-index: 35;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-sm);
}

.docs-topbar-inner {
  max-width: 1380px;
  margin: 0 auto;
  padding: 12px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.docs-brand-group {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.docs-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-main-title {
  margin: 0;
  font-size: 16.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--ink-primary);
}

.docs-subtitle {
  font-size: 12px;
  color: var(--ink-muted);
  margin-top: 2px;
}

.docs-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-actions a.btn {
  text-decoration: none;
}

.docs-mobile-toc-btn {
  display: none;
}

.docs-shell {
  max-width: 1380px;
  margin: 0 auto;
  padding: 22px 24px 64px;
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 22px;
  align-items: start;
}

.docs-toc {
  position: sticky;
  top: 78px;
}

.docs-toc-card {
  padding: 12px;
}

.docs-toc-title {
  font-size: 11.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-muted);
  padding: 4px 8px 8px;
}

.docs-toc-nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.docs-toc-link {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--ink-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.docs-toc-link:hover {
  background: var(--bg-hover);
  color: var(--ink-primary);
}

.docs-toc-link.is-active {
  background: var(--brand-soft);
  border-color: var(--brand-border);
  color: var(--brand-ink);
  font-weight: 600;
}

.docs-toc-foot {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.docs-origin-chip {
  max-width: 100%;
  overflow: hidden;
}

.docs-origin-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docs-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.docs-section {
  scroll-margin-top: 84px;
}

.docs-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.docs-stack-sm {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.docs-arch-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.docs-filters-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.docs-well-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 13.5px;
  color: var(--ink-primary);
}

.docs-p {
  margin: 0 0 10px;
  font-size: 13.5px;
  line-height: 1.55;
  color: var(--ink-secondary);
}

.docs-p-sm {
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink-secondary);
}

.docs-h3 {
  margin: 0 0 10px;
  font-size: 14.5px;
  font-weight: 700;
  color: var(--ink-primary);
}

.docs-inline-code {
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-well);
  border: 1px solid var(--border-subtle);
  color: var(--brand-ink);
}

.docs-table-box {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow-x: auto;
}

.docs-code-wrap {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: #0b1426;
}

.docs-code-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  background: #111d35;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  color: #cbd5e1;
  font-size: 12px;
}

.docs-code-pre {
  border: none;
  border-radius: 0;
  max-height: 440px;
}

.docs-schema-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--bg-surface);
}

.docs-schema-head {
  padding: 12px 14px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.docs-schema-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--ink-primary);
}

.docs-endpoint-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 16px;
  background: var(--bg-subtle);
}

.docs-endpoint-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.docs-endpoint-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.docs-endpoint-path {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink-primary);
  word-break: break-all;
}

.docs-endpoint-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  max-width: 100%;
  min-width: 0;
}

.docs-endpoint-badges .badge {
  white-space: normal;
  word-break: break-word;
  max-width: 100%;
  text-align: left;
}

.docs-method {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 8px;
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 700;
  border: 1px solid transparent;
}

.docs-method-get {
  background: var(--brand-soft);
  color: var(--brand-ink);
  border-color: var(--brand-border);
}

.docs-method-post {
  background: var(--emerald-soft);
  color: var(--emerald-ink);
  border-color: var(--emerald-border);
}

.docs-method-ws {
  background: var(--warning-soft);
  color: var(--warning);
  border-color: var(--warning-border);
}

.docs-note-list {
  margin: 0 0 12px;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--ink-secondary);
}

.docs-ep-io-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.docs-key-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.docs-playground-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}

.docs-subpanel {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
  min-width: 0;
}

.docs-subpanel-head {
  padding: 12px 14px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.docs-subpanel-body {
  padding: 14px;
}

.docs-etag-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
}

.docs-etag-row > * {
  min-width: 0;
}

.docs-checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--ink-primary);
  cursor: pointer;
}

.docs-etag-pill {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-block;
  vertical-align: middle;
}

.docs-url-preview {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-well);
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  color: var(--ink-secondary);
  overflow-x: auto;
  white-space: nowrap;
}

.docs-rest-output {
  border-top: 1px solid var(--border-subtle);
  padding-top: 12px;
}

.docs-rest-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-headers-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}

.docs-header-line {
  display: flex;
  gap: 6px;
  word-break: break-all;
}

.docs-header-key {
  color: var(--brand-ink);
  font-weight: 600;
}

.docs-output-pre {
  max-height: 320px;
}

.docs-ws-controls {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  flex-wrap: wrap;
}

.docs-ws-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-ws-stream {
  height: 380px;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: #0b1426;
  color: #e2e8f0;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.docs-ws-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  color: #94a3b8;
  font-size: 13px;
  padding: 20px;
}

.docs-ws-frame {
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: var(--radius-sm);
  background: #111d35;
  padding: 8px 10px;
}

.docs-ws-frame.is-in {
  border-left: 3px solid #34d399;
}

.docs-ws-frame.is-out {
  border-left: 3px solid #60a5fa;
}

.docs-ws-frame.is-sys {
  border-left: 3px solid #fbbf24;
}

.docs-ws-frame-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  margin-bottom: 4px;
}

.docs-ws-frame-tag {
  font-weight: 700;
  color: #f8fafc;
}

.docs-ws-frame-time {
  color: #94a3b8;
}

.docs-ws-frame-body {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #e2e8f0;
  white-space: pre-wrap;
  word-break: break-word;
}

@media (max-width: 1120px) {
  .docs-arch-grid,
  .docs-ep-io-grid,
  .docs-playground-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 960px) {
  .docs-mobile-toc-btn {
    display: inline-flex;
  }
  .docs-shell {
    grid-template-columns: 1fr;
    padding: 16px 14px 52px;
  }
  .docs-toc {
    position: static;
    display: none;
  }
  .docs-toc.is-open {
    display: block;
  }
  .docs-filters-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 600px) {
  .docs-topbar {
    position: static;
  }
  .docs-topbar-inner {
    padding: 10px 14px;
    gap: 10px;
  }
  .docs-main-title {
    font-size: 15px;
  }
  .docs-subtitle,
  .docs-hide-xs {
    display: none;
  }
  .docs-actions {
    gap: 6px;
  }
  .docs-endpoint-card {
    padding: 12px;
  }
}
`;
