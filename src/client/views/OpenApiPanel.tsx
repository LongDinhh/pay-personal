import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Code2,
  Edit3,
  ExternalLink,
  Globe,
  KeyRound,
  Landmark,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { BankAccountRecord } from '../../shared/types';
import { findBank } from '../../shared/banks';
import {
  api,
  type OpenApiKeyRecord,
  type OpenApiKeysMeta,
  type OpenApiScope,
} from '../api';
import { CopyButton, CopyChip, useToast } from '../components/Toast';
import { formatShortDateTime } from './DashboardView';

type SnippetLang = 'node' | 'python' | 'go' | 'browser' | 'curl';

const OPEN_API_SCOPES: ReadonlyArray<{
  id: OpenApiScope;
  label: string;
  desc: string;
}> = [
  {
    id: 'events:stream',
    label: 'events:stream',
    desc: 'Nghe thông báo tiền về & cập nhật đơn realtime (WebSocket / Sự kiện)',
  },
  {
    id: 'transactions:read',
    label: 'transactions:read',
    desc: 'Tra cứu giao dịch & tài khoản nhận tiền (gồm /userapi/* chuẩn SePay)',
  },
  {
    id: 'links:read',
    label: 'links:read',
    desc: 'Xem trạng thái Link thanh toán',
  },
  {
    id: 'links:write',
    label: 'links:write',
    desc: 'Tạo & hủy Link thanh toán VietQR',
  },
];

const DEFAULT_CREATE_SCOPES: OpenApiScope[] = ['events:stream', 'transactions:read', 'links:read'];

const SNIPPET_TABS: ReadonlyArray<{ id: SnippetLang; label: string }> = [
  { id: 'node', label: 'Node.js / TS' },
  { id: 'python', label: 'Python' },
  { id: 'go', label: 'Go' },
  { id: 'browser', label: 'Trình duyệt JS' },
  { id: 'curl', label: 'cURL' },
];

function resolveAbsoluteUrl(baseOrigin: string, maybeRelative: string, ws = false): string {
  const cleanOrigin = (baseOrigin || '').replace(/\/+$/, '');
  const targetOrigin = ws ? cleanOrigin.replace(/^http/i, 'ws') : cleanOrigin;
  if (!maybeRelative) return targetOrigin;
  if (/^(https?|wss?):\/\//i.test(maybeRelative)) {
    return ws ? maybeRelative.replace(/^http/i, 'ws') : maybeRelative;
  }
  const path = maybeRelative.startsWith('/') ? maybeRelative : `/${maybeRelative}`;
  return `${targetOrigin}${path}`;
}

function parseListInput(raw: string, uppercase = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const val = uppercase ? trimmed.toUpperCase() : trimmed;
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function buildSnippet(lang: SnippetLang, apiKey: string, origin: string): string {
  const httpBase = (origin || 'https://pay.example.com').replace(/\/+$/, '');
  const wsBase = httpBase.replace(/^http/i, 'ws');

  switch (lang) {
    case 'node':
      return `// Node.js 22+ / TypeScript (Native WebSocket, không cần cài thư viện ngoài)
const API_KEY = '${apiKey}';
const WS_URL = '${wsBase}/api/v1/stream';
const HTTP_URL = '${httpBase}';
let sinceId = 0;
let retryDelay = 1000;

function connect() {
  const ws = new WebSocket(\`\${WS_URL}?since_id=\${sinceId}\`, ['pay-v1', API_KEY]);
  let pingTimer: ReturnType<typeof setInterval> | undefined;

  ws.addEventListener('open', () => {
    retryDelay = 1000;
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 25000);
  });

  ws.addEventListener('message', (ev) => {
    if (ev.data === 'pong') return;
    const msg = JSON.parse(String(ev.data));
    if (msg.type === 'connected') {
      sinceId = Math.max(sinceId, msg.latest_event_id || 0);
      if (msg.missed_events) {
        // Vượt cửa sổ 100 event của DO SQLite: gọi REST backfill
        fetch(\`\${HTTP_URL}/api/v1/transactions?limit=50\`, {
          headers: { Authorization: \`Bearer \${API_KEY}\` },
        })
          .then((r) => r.json())
          .then((res) => console.log('Backfill:', res.data))
          .catch(console.error);
      }
      return;
    }
    handleEvent(msg);
  });

  ws.addEventListener('close', (ev) => {
    if (pingTimer) clearInterval(pingTimer);
    if (ev.code === 1008) {
      console.error('Key không hợp lệ hoặc đã bị thu hồi:', ev.reason);
      return;
    }
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  });
}

function handleEvent(ev: { event_id: number; type: string; test?: boolean; data: any }) {
  sinceId = Math.max(sinceId, ev.event_id || 0);
  if (ev.test) return console.log('[TEST EVENT]', ev.type, ev.data);
  if (ev.type === 'transaction.created') {
    console.log('Tiền về:', ev.data.amount, ev.data.order_code);
  } else if (ev.type === 'payment_link.updated') {
    console.log('Cập nhật link:', ev.data.order_code, ev.data.status);
  }
}

connect();`;

    case 'python':
      return `# pip install websockets
import asyncio
import json
import websockets

API_KEY = "${apiKey}"
WS_URL = "${wsBase}/api/v1/stream"

async def listen():
    since_id = 0
    retry_delay = 1
    while True:
        try:
            async with websockets.connect(
                f"{WS_URL}?since_id={since_id}",
                additional_headers={"Authorization": f"Bearer {API_KEY}"},
                ping_interval=25,
                ping_timeout=10,
            ) as ws:
                retry_delay = 1
                async for raw in ws:
                    if raw == "pong":
                        continue
                    msg = json.loads(raw)
                    if msg.get("type") == "connected":
                        since_id = max(since_id, msg.get("latest_event_id", 0))
                        if msg.get("missed_events"):
                            # Vượt cửa sổ 100 event của DO SQLite: gọi GET ${httpBase}/api/v1/transactions để backfill
                            print("missed_events=True, cần backfill qua REST /api/v1/transactions")
                        continue
                    since_id = max(since_id, msg.get("event_id", 0))
                    if msg.get("test"):
                        print("[TEST]", msg)
                    else:
                        print("Event:", msg["type"], msg["data"])
        except websockets.exceptions.InvalidStatus as err:
            print("Lỗi xác thực / từ chối:", err)
            break
        except Exception as err:
            print(f"Mất kết nối ({err}), thử lại sau {retry_delay}s...")
            await asyncio.sleep(retry_delay)
            retry_delay = min(retry_delay * 2, 30)

asyncio.run(listen())`;

    case 'go':
      return `// go get github.com/gorilla/websocket
package main

import (
\t"encoding/json"
\t"fmt"
\t"net/http"
\t"time"
\t"github.com/gorilla/websocket"
)

func main() {
\tapiKey := "${apiKey}"
\tvar sinceID int64 = 0
\tbackoff := time.Second

\tfor {
\t\turl := fmt.Sprintf("${wsBase}/api/v1/stream?since_id=%d", sinceID)
\t\theader := http.Header{"Authorization": []string{"Bearer " + apiKey}}
\t\tconn, resp, err := websocket.DefaultDialer.Dial(url, header)
\t\tif err != nil {
\t\t\tif resp != nil && (resp.StatusCode == 401 || resp.StatusCode == 403) {
\t\t\t\tpanic("API Key không hợp lệ hoặc bị chặn Origin")
\t\t\t}
\t\t\ttime.Sleep(backoff)
\t\t\tif backoff < 30*time.Second { backoff *= 2 }
\t\t\tcontinue
\t\t}
\t\tbackoff = time.Second

\t\tdone := make(chan struct{})
\t\tgo func() {
\t\t\tt := time.NewTicker(25 * time.Second)
\t\t\tdefer t.Stop()
\t\t\tfor {
\t\t\t\tselect {
\t\t\t\tcase <-t.C:
\t\t\t\t\t_ = conn.WriteMessage(websocket.TextMessage, []byte("ping"))
\t\t\t\tcase <-done:
\t\t\t\t\treturn
\t\t\t\t}
\t\t\t}
\t\t}()

\t\tfor {
\t\t\t_, raw, err := conn.ReadMessage()
\t\t\tif err != nil { break }
\t\t\tif string(raw) == "pong" { continue }
\t\t\tvar msg struct {
\t\t\t\tType          string          \`json:"type"\`
\t\t\t\tEventID       int64           \`json:"event_id"\`
\t\t\t\tLatestEventID int64           \`json:"latest_event_id"\`
\t\t\t\tMissedEvents  bool            \`json:"missed_events"\`
\t\t\t\tTest          bool            \`json:"test"\`
\t\t\t\tData          json.RawMessage \`json:"data"\`
\t\t\t}
\t\t\tif json.Unmarshal(raw, &msg) == nil {
\t\t\t\tif msg.LatestEventID > sinceID { sinceID = msg.LatestEventID }
\t\t\t\tif msg.EventID > sinceID { sinceID = msg.EventID }
\t\t\t\tif msg.Type == "connected" {
\t\t\t\t\tif msg.MissedEvents { fmt.Println("missed_events=true, hãy backfill GET /api/v1/transactions") }
\t\t\t\t\tcontinue
\t\t\t\t}
\t\t\t\tfmt.Println(msg.Type, string(msg.Data))
\t\t\t}
\t\t}
\t\tclose(done)
\t\tconn.Close()
\t\ttime.Sleep(backoff)
\t}
}`;

    case 'browser':
      return `// Trình duyệt (nhớ thêm domain vào Allowed Origins của API Key)
const API_KEY = '${apiKey}';
let sinceId = 0;

function connectPaymentStream() {
  const ws = new WebSocket(\`${wsBase}/api/v1/stream?since_id=\${sinceId}\`, ['pay-v1', API_KEY]);
  let pingTimer;

  ws.onopen = () => {
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 25000);
  };

  ws.onmessage = (event) => {
    if (event.data === 'pong') return;
    const msg = JSON.parse(event.data);
    if (msg.type === 'connected') {
      sinceId = Math.max(sinceId, msg.latest_event_id || 0);
      if (msg.missed_events) {
        fetch(\`${httpBase}/api/v1/transactions?limit=50\`, {
          headers: { Authorization: \`Bearer \${API_KEY}\` },
        })
          .then((r) => r.json())
          .then((res) => console.log('Đồng bộ bù:', res.data))
          .catch(console.error);
      }
      return;
    }
    sinceId = Math.max(sinceId, msg.event_id || 0);
    if (!msg.test && msg.type === 'payment_link.updated' && msg.data.status === 'paid') {
      console.log('Đơn đã thanh toán:', msg.data.order_code);
    }
  };

  ws.onclose = (ev) => {
    clearInterval(pingTimer);
    if (ev.code !== 1008) setTimeout(connectPaymentStream, 2000);
  };
}

connectPaymentStream();`;

    case 'curl':
      return `# 1. Lấy danh sách giao dịch (kèm ETag để nhận 304 Not Modified khi dữ liệu không đổi)
curl -i "${httpBase}/api/v1/transactions?limit=20" \\
  -H "Authorization: Bearer ${apiKey}"
# Lần sau gửi kèm ETag nhận được: -H 'If-None-Match: "<etag>"'

# 2. Bù các sự kiện realtime đã bỏ lỡ từ event_id (đọc từ bộ đệm của Durable Object)
curl "${httpBase}/api/v1/events?since_id=0&limit=50" \\
  -H "X-Api-Key: ${apiKey}"

# 3. Tạo Link thanh toán VietQR mới (cần quyền links:write)
curl -X POST "${httpBase}/api/v1/payment-links" \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"amount": 150000, "order_code": "SHOPA1024", "title": "Thanh toán đơn #1024", "expires_in_minutes": 15}'`;
  }
}

function CodeSnippetTabs({ apiKey, origin }: { apiKey: string; origin: string }) {
  const [lang, setLang] = useState<SnippetLang>('node');
  const code = useMemo(() => buildSnippet(lang, apiKey, origin), [lang, apiKey, origin]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div className="segmented" role="tablist" aria-label="Chọn ngôn ngữ code mẫu">
          {SNIPPET_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={lang === t.id}
              className={lang === t.id ? 'is-active' : ''}
              onClick={() => setLang(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <CopyButton value={code} label={`code mẫu ${lang}`} text="Chép code" size="sm" />
      </div>
      <pre className="code-block" style={{ maxHeight: 320 }}>
        {code}
      </pre>
    </div>
  );
}

export function OpenApiPanel({ refreshTrigger = 0 }: { refreshTrigger?: number }) {
  const [keys, setKeys] = useState<OpenApiKeyRecord[]>([]);
  const [meta, setMeta] = useState<OpenApiKeysMeta | null>(null);
  const [bankAccounts, setBankAccounts] = useState<BankAccountRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [testingKeyId, setTestingKeyId] = useState<number | null>(null);

  // Create / Edit Modal
  const formDialogRef = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<OpenApiKeyRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<OpenApiScope[]>(DEFAULT_CREATE_SCOPES);
  const [allowedBanks, setAllowedBanks] = useState<string[]>([]);
  const [orderPrefixesInput, setOrderPrefixesInput] = useState('');
  const [allowedOriginsInput, setAllowedOriginsInput] = useState('');
  const [allowSensitive, setAllowSensitive] = useState(false);

  // One-Time Secret Modal
  const secretDialogRef = useRef<HTMLDialogElement>(null);
  const [createdSecret, setCreatedSecret] = useState<{ record: OpenApiKeyRecord; raw_key: string } | null>(null);

  // Quick Code Snippet Modal
  const snippetDialogRef = useRef<HTMLDialogElement>(null);
  const [snippetTargetKey, setSnippetTargetKey] = useState<OpenApiKeyRecord | null>(null);

  const { notify } = useToast();

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const streamUrl = resolveAbsoluteUrl(origin, meta?.stream_url || '/api/v1/stream', true);
  const openapiUrl = resolveAbsoluteUrl(origin, meta?.openapi_url || '/api/v1/openapi.json', false);
  const docsUrl = '/docs';

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [keysRes, banksRes] = await Promise.all([
        api.listOpenApiKeys(),
        api.listBankAccounts().catch(() => ({ data: [] as BankAccountRecord[] })),
      ]);
      setKeys(keysRes.data);
      setMeta(keysRes.meta);
      setBankAccounts(banksRes.data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi tải danh sách API Key mở', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTrigger]);

  const parsedPrefixesPreview = useMemo(
    () => parseListInput(orderPrefixesInput, true),
    [orderPrefixesInput],
  );

  const parsedOriginsPreview = useMemo(
    () => parseListInput(allowedOriginsInput, false),
    [allowedOriginsInput],
  );

  const bankChoices = useMemo(() => {
    const map = new Map<string, { code: string; shortName: string; detail?: string }>();
    for (const acc of bankAccounts) {
      const code = acc.bank_code.toUpperCase();
      if (!map.has(code)) {
        const info = findBank(code);
        map.set(code, {
          code,
          shortName: info?.shortName || acc.bank_name || code,
          detail: acc.account_number,
        });
      }
    }
    for (const codeRaw of allowedBanks) {
      const code = codeRaw.toUpperCase();
      if (!map.has(code)) {
        const info = findBank(code);
        map.set(code, {
          code,
          shortName: info?.shortName || code,
        });
      }
    }
    return Array.from(map.values());
  }, [bankAccounts, allowedBanks]);

  const toggleScope = (scope: OpenApiScope) => {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const toggleBank = (code: string) => {
    const upper = code.toUpperCase();
    setAllowedBanks((prev) =>
      prev.includes(upper) ? prev.filter((b) => b !== upper) : [...prev, upper],
    );
  };

  const openCreate = () => {
    setEditing(null);
    setName('');
    setScopes(DEFAULT_CREATE_SCOPES);
    setAllowedBanks([]);
    setOrderPrefixesInput('');
    setAllowedOriginsInput('');
    setAllowSensitive(false);
    formDialogRef.current?.showModal();
  };

  const openEdit = (k: OpenApiKeyRecord) => {
    setEditing(k);
    setName(k.name);
    setScopes(k.scopes);
    setAllowedBanks(k.allowed_banks.map((b) => b.toUpperCase()));
    setOrderPrefixesInput(k.order_prefixes.join(', '));
    setAllowedOriginsInput(k.allowed_origins.join('\n'));
    setAllowSensitive(k.allow_sensitive);
    formDialogRef.current?.showModal();
  };

  const openSnippetsForKey = (k: OpenApiKeyRecord) => {
    setSnippetTargetKey(k);
    snippetDialogRef.current?.showModal();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      notify('Vui lòng nhập tên dịch vụ / API Key', 'error');
      return;
    }
    if (scopes.length === 0) {
      notify('Chọn ít nhất 1 quyền (Scope) cho API Key', 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: trimmedName,
        scopes,
        allowed_banks: allowedBanks,
        order_prefixes: parsedPrefixesPreview,
        allowed_origins: parsedOriginsPreview,
        allow_sensitive: allowSensitive,
      };

      if (editing) {
        await api.updateOpenApiKey(editing.id, payload);
        notify(`Đã cập nhật API Key "${trimmedName}"`);
        formDialogRef.current?.close();
        void loadData();
      } else {
        const res = await api.createOpenApiKey(payload);
        formDialogRef.current?.close();
        setCreatedSecret({ record: res.data, raw_key: res.raw_key });
        secretDialogRef.current?.showModal();
        notify(`Đã tạo API Key "${res.data.name}"`);
        void loadData();
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lưu API Key thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (k: OpenApiKeyRecord) => {
    try {
      await api.updateOpenApiKey(k.id, { is_active: !k.is_active });
      notify(
        k.is_active
          ? `Đã tạm tắt "${k.name}" và ngắt các socket đang mở`
          : `Đã bật lại "${k.name}"`,
      );
      void loadData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi đổi trạng thái API Key', 'error');
    }
  };

  const handleDelete = async (k: OpenApiKeyRecord) => {
    try {
      await api.deleteOpenApiKey(k.id);
      setConfirmDeleteId(null);
      notify(`Đã thu hồi và xoá API Key "${k.name}"`);
      void loadData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Thu hồi API Key thất bại', 'error');
    }
  };

  const handleTestRealtime = async (k: OpenApiKeyRecord) => {
    setTestingKeyId(k.id);
    try {
      const res = await api.testOpenApiKeyEvent(k.id);
      if (res.delivered_sockets > 0) {
        notify(
          `Đã bắn sự kiện thử nghiệm (test: true) tới ${res.delivered_sockets} kết nối WebSocket đang online`,
          'ok',
        );
      } else {
        notify(
          'Đã tạo sự kiện thử (test: true), nhưng hiện có 0 kết nối WebSocket đang online cho key này',
          'info',
        );
      }
      void loadData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Bắn thử Realtime thất bại', 'error');
    } finally {
      setTestingKeyId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Open API overview */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2>API Mở &amp; WebSocket Realtime</h2>
              <span className="badge badge-success">WebSocket Hibernation</span>
              <span className="badge badge-info">OpenAPI 3.1</span>
            </div>
            <p className="panel-sub">
              Dùng REST API v1 để tra cứu giao dịch và đơn hàng, hoặc nhận thay đổi qua WebSocket.
              Bạn có thể thử tải đặc tả công khai mà không cần tạo khóa.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <a
              href={docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn"
            >
              <BookOpen size={15} aria-hidden="true" />
              <span>Tài liệu và dùng thử API</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={15} aria-hidden="true" />
              <span>Tạo API Key mới</span>
            </button>
          </div>
        </div>

        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
            }}
          >
            <div className="flat-well">
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--ink-muted)' }}>
                Socket WebSocket đang online
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                <span
                  className={`rt-badge ${(meta?.total_online_sockets ?? 0) > 0 ? 'rt-live' : ''}`}
                >
                  <Radio size={13} aria-hidden="true" />
                  <span className="mono">{meta?.total_online_sockets ?? 0}</span>
                  <span>kết nối</span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => void loadData()}
                  title="Làm mới trạng thái"
                >
                  <RefreshCw size={13} className={loading ? 'spin-icon' : ''} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flat-well">
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--ink-muted)' }}>
                Event ID mới nhất (DO SQLite Ring Buffer)
              </div>
              <div className="mono" style={{ fontSize: '20px', fontWeight: 700, marginTop: 6 }}>
                #{meta?.latest_event_id ?? 0}
              </div>
            </div>

            <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--ink-muted)' }}>
                Điểm kết nối công khai
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start', width: '100%', minWidth: 0 }}>
                <CopyChip
                  value={streamUrl}
                  label="URL WebSocket Stream"
                  className="code-chip"
                />
                <CopyChip
                  value={openapiUrl}
                  label="URL OpenAPI 3.1 JSON"
                  className="code-chip-neutral"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* API Keys List */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Danh sách API Key mở ({keys.length})</h2>
            <p className="panel-sub">
              Mỗi Key có thể giới hạn quyền (Scope), ngân hàng, tiền tố mã đơn, Origin trình duyệt và quyền xem số dư / tiền ra.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void loadData()}>
            <RefreshCw size={13} className={loading ? 'spin-icon' : ''} aria-hidden="true" />
            <span>Làm mới</span>
          </button>
        </div>

        {loading && !keys.length ? (
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="skeleton" style={{ height: 46 }} />
            <div className="skeleton" style={{ height: 46 }} />
          </div>
        ) : !keys.length ? (
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <KeyRound size={20} />
            </div>
            <h3>Chưa có API Key mở nào</h3>
            <p>
              Tạo API Key (<code className="mono">ppk_...</code>) để tích hợp Bot Telegram, App bán hàng hoặc trang Checkout tự cập nhật realtime không cần Webhook server.
            </p>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={15} aria-hidden="true" />
              <span>Tạo API Key đầu tiên</span>
            </button>
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="mobile-tx-list">
              {keys.map((k) => {
                const lastUsed = k.last_used_at ? formatShortDateTime(k.last_used_at) : null;
                return (
                  <div
                    key={k.id}
                    className="mobile-tx-item"
                    style={{ cursor: 'default', opacity: k.is_active ? 1 : 0.65, flexDirection: 'column', gap: 10 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '14px' }}>{k.name}</strong>
                        <span className="badge badge-neutral mono">{k.key_prefix}</span>
                      </div>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={k.is_active}
                          onChange={() => void handleToggleActive(k)}
                        />
                        <span style={{ fontSize: '12px', fontWeight: 600 }}>
                          {k.is_active ? 'Đang bật' : 'Tạm tắt'}
                        </span>
                      </label>
                    </div>

                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className={`rt-badge ${k.online_sockets > 0 ? 'rt-live' : ''}`}>
                        <Radio size={11} aria-hidden="true" />
                        <span className="mono">{k.online_sockets}</span> socket
                      </span>
                      {k.scopes.map((s) => (
                        <span key={s} className="badge badge-brand mono">
                          {s}
                        </span>
                      ))}
                    </div>

                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {k.allowed_banks.length > 0 ? (
                        k.allowed_banks.map((b) => (
                          <span key={b} className="badge badge-neutral mono">
                            {b}
                          </span>
                        ))
                      ) : (
                        <span className="badge badge-neutral">Mọi ngân hàng</span>
                      )}
                      {k.order_prefixes.map((p) => (
                        <span key={p} className="badge badge-brand mono">
                          {p}*
                        </span>
                      ))}
                      {k.allow_sensitive ? (
                        <span className="badge badge-warning">Tiền ra &amp; Số dư</span>
                      ) : (
                        <span className="badge badge-neutral">Chỉ tiền vào</span>
                      )}
                    </div>

                    <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                      Dùng gần nhất: {lastUsed ? `${lastUsed.date} ${lastUsed.time}` : 'Chưa sử dụng'}
                    </div>

                    <div style={{ display: 'flex', gap: 6, width: '100%', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={testingKeyId === k.id || !k.is_active}
                        onClick={() => void handleTestRealtime(k)}
                      >
                        <Zap size={13} aria-hidden="true" />
                        <span>{testingKeyId === k.id ? 'Đang bắn...' : 'Bắn thử Realtime'}</span>
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => openSnippetsForKey(k)}>
                        <Code2 size={13} aria-hidden="true" />
                        <span>Lấy code mẫu</span>
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => openEdit(k)}>
                        <Edit3 size={13} aria-hidden="true" />
                        <span>Sửa</span>
                      </button>
                      {confirmDeleteId !== k.id ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setConfirmDeleteId(k.id)}
                          aria-label={`Thu hồi & Xóa ${k.name}`}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDelete(k)}
                          >
                            Thu hồi?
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
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="table-wrap desktop-table-only">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Dịch vụ / Key</th>
                    <th>Quyền (Scopes)</th>
                    <th>Phạm vi &amp; Bảo mật</th>
                    <th>Kết nối &amp; Dùng gần nhất</th>
                    <th>Trạng thái</th>
                    <th className="align-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => {
                    const lastUsed = k.last_used_at ? formatShortDateTime(k.last_used_at) : null;
                    return (
                      <tr key={k.id} style={{ opacity: k.is_active ? 1 : 0.65 }}>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <strong style={{ fontSize: '13.5px' }}>{k.name}</strong>
                            <span className="badge badge-neutral mono" style={{ alignSelf: 'flex-start' }}>
                              {k.key_prefix}
                            </span>
                          </div>
                        </td>
                        <td style={{ maxWidth: 260 }}>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {k.scopes.map((s) => (
                              <span key={s} className="badge badge-brand mono">
                                {s}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td style={{ maxWidth: 320 }}>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            {k.allowed_banks.length > 0 ? (
                              k.allowed_banks.map((b) => (
                                <span key={b} className="badge badge-neutral mono">
                                  {b}
                                </span>
                              ))
                            ) : (
                              <span className="badge badge-neutral">Mọi ngân hàng</span>
                            )}

                            {k.order_prefixes.map((p) => (
                              <span key={p} className="badge badge-brand mono">
                                {p}*
                              </span>
                            ))}

                            {k.allowed_origins.length > 0 ? (
                              <span
                                className="badge badge-info"
                                title={k.allowed_origins.join(', ')}
                              >
                                <Globe size={11} aria-hidden="true" />
                                {k.allowed_origins.length} origin
                              </span>
                            ) : (
                              <span className="badge badge-neutral">Server / Cùng domain</span>
                            )}

                            {k.allow_sensitive ? (
                              <span className="badge badge-warning">Tiền ra &amp; Số dư</span>
                            ) : (
                              <span className="badge badge-neutral">Chỉ tiền vào</span>
                            )}
                          </div>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                            <span className={`rt-badge ${k.online_sockets > 0 ? 'rt-live' : ''}`}>
                              <Radio size={11} aria-hidden="true" />
                              <span className="mono">{k.online_sockets}</span> socket
                            </span>
                            <span className="mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                              {lastUsed ? `${lastUsed.date} ${lastUsed.time}` : 'Chưa sử dụng'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                            <span className={k.is_active ? 'badge badge-success' : 'badge badge-neutral'}>
                              {k.is_active ? 'Đang bật' : 'Tạm tắt'}
                            </span>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={k.is_active}
                                onChange={() => void handleToggleActive(k)}
                              />
                              <span style={{ fontSize: '12px', color: 'var(--ink-secondary)' }}>
                                Kích hoạt
                              </span>
                            </label>
                          </div>
                        </td>
                        <td className="align-right">
                          <div style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={testingKeyId === k.id || !k.is_active}
                              onClick={() => void handleTestRealtime(k)}
                              title="Bắn thử sự kiện transaction.created (test: true) tới các WebSocket đang mở"
                            >
                              <Zap size={13} aria-hidden="true" />
                              <span>{testingKeyId === k.id ? 'Đang bắn...' : 'Bắn thử Realtime'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openSnippetsForKey(k)}
                              title="Lấy code mẫu kết nối nhanh"
                            >
                              <Code2 size={13} aria-hidden="true" />
                              <span>Lấy code mẫu</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => openEdit(k)}
                              aria-label={`Sửa ${k.name}`}
                              title="Sửa quyền & bộ lọc"
                            >
                              <Edit3 size={13} aria-hidden="true" />
                            </button>

                            {confirmDeleteId !== k.id ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                onClick={() => setConfirmDeleteId(k.id)}
                                aria-label={`Thu hồi & Xóa ${k.name}`}
                                title="Thu hồi & Xóa"
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  onClick={() => void handleDelete(k)}
                                >
                                  Thu hồi?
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Reusable Quick Code Snippets Panel */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Code mẫu tích hợp nhanh (Auto-Reconnect &amp; Bù ?since_id=)</h2>
            <p className="panel-sub">
              Tự động kết nối lại với backoff và truyền <code className="mono">?since_id=</code> để không mất giao dịch khi rớt mạng.
            </p>
          </div>
          <a href={docsUrl} target="_blank" rel="noopener noreferrer" className="btn btn-sm">
            <BookOpen size={13} aria-hidden="true" />
            <span>Xem đầy đủ ở /docs</span>
          </a>
        </div>
        <div className="panel-body">
          <CodeSnippetTabs apiKey="<API_KEY_CUA_BAN>" origin={origin} />
        </div>
      </section>

      {/* Create / Edit API Key Modal */}
      <dialog
        ref={formDialogRef}
        className="modal-box"
        aria-label={editing ? `Chỉnh sửa ${editing.name}` : 'Tạo API Key mới'}
        onClick={(e) => {
          if (e.target === formDialogRef.current) formDialogRef.current.close();
        }}
      >
        <form onSubmit={handleSave} className="dialog-inner">
          <div className="dialog-head">
            <h3>{editing ? `Sửa API Key: ${editing.name}` : 'Tạo API Key mới'}</h3>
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
            <label className="field">
              <span className="field-label">Tên dịch vụ</span>
              <input
                className="input"
                placeholder="VD: Bot Telegram Shop A, Web bán hàng WooCommerce"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>

            <div className="field">
              <span className="field-label">Quyền truy cập (Scopes)</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {OPEN_API_SCOPES.map((s) => {
                  const checked = scopes.includes(s.id);
                  return (
                    <label
                      key={s.id}
                      className="switch-row"
                      style={{ cursor: 'pointer', padding: '9px 12px' }}
                    >
                      <div className="switch-copy">
                        <strong className="mono" style={{ fontSize: '13px' }}>
                          {s.label}
                        </strong>
                        <span>{s.desc}</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleScope(s.id)}
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Landmark size={13} aria-hidden="true" />
                  <span>Ngân hàng được phép ({allowedBanks.length > 0 ? `Đã chọn ${allowedBanks.length}` : 'Tất cả ngân hàng'})</span>
                </span>
              </div>
              <div className="bank-chip-selector" role="group" aria-label="Chọn ngân hàng được phép">
                <button
                  type="button"
                  className={`selectable-chip${allowedBanks.length === 0 ? ' is-selected' : ''}`}
                  aria-pressed={allowedBanks.length === 0}
                  onClick={() => setAllowedBanks([])}
                >
                  {allowedBanks.length === 0 && <Check size={12} aria-hidden="true" />}
                  <span>Tất cả ngân hàng</span>
                </button>
                {bankChoices.map((b) => {
                  const selected = allowedBanks.includes(b.code);
                  return (
                    <button
                      key={b.code}
                      type="button"
                      className={`selectable-chip${selected ? ' is-selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleBank(b.code)}
                    >
                      {selected && <Check size={12} aria-hidden="true" />}
                      <span>
                        {b.shortName} ({b.code})
                      </span>
                    </button>
                  );
                })}
              </div>
              {bankChoices.length === 0 && (
                <span className="field-hint">
                  Chưa có tài khoản ngân hàng nào được cấu hình trong hệ thống — mặc định áp dụng Tất cả ngân hàng.
                </span>
              )}
            </div>

            <div className="field">
              <label htmlFor="openapi-prefixes-input" className="field-label">
                Tiền tố mã đơn (cách nhau bởi dấu phẩy — rỗng = tất cả)
              </label>
              <input
                id="openapi-prefixes-input"
                className="input mono"
                placeholder="VD: SHOPA, VIP"
                value={orderPrefixesInput}
                onChange={(e) => setOrderPrefixesInput(e.target.value)}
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

            <div className="field">
              <label htmlFor="openapi-origins-input" className="field-label">
                Origin trình duyệt được phép (CORS Whitelist — rỗng = chỉ cho Server / Bot / cùng domain)
              </label>
              <textarea
                id="openapi-origins-input"
                className="textarea mono"
                rows={2}
                placeholder={'https://shop.example.com\nhttps://checkout.example.com'}
                value={allowedOriginsInput}
                onChange={(e) => setAllowedOriginsInput(e.target.value)}
              />
              <span className="field-hint">
                Nhập từng domain (hoặc cách nhau bằng dấu phẩy). Chỉ cần điền khi gọi API / WebSocket trực tiếp từ trình duyệt ở domain khác.
              </span>
            </div>

            <div className="field" style={{ gap: 8 }}>
              <label className="switch-row" style={{ cursor: 'pointer' }}>
                <div className="switch-copy">
                  <strong>Cho phép dữ liệu nhạy cảm (allow_sensitive)</strong>
                  <span>
                    Mặc định TẮT: chỉ đẩy tiền vào &amp; ẩn số dư (<code className="mono">balance_after: null</code>). BẬT: gửi cả tiền ra (<code className="mono">debit</code>) &amp; số dư tài khoản.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={allowSensitive}
                  onChange={(e) => setAllowSensitive(e.target.checked)}
                />
              </label>

              {allowSensitive && (
                <div className="notice notice-warning" style={{ marginBottom: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                    <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                    <span style={{ fontSize: '12.5px' }}>
                      Cảnh báo: Bật tuỳ chọn này sẽ làm lộ giao dịch chi tiền (<code className="mono">debit</code>) và số dư tài khoản ngân hàng cho bất kỳ ứng dụng nào giữ Key này. Không dùng cho client trình duyệt công khai.
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="dialog-foot">
            <button type="button" className="btn" onClick={() => formDialogRef.current?.close()}>
              Huỷ
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Tạo API Key'}
            </button>
          </div>
        </form>
      </dialog>

      {/* One-Time Secret Modal (Shown right after creating a key) */}
      <dialog
        ref={secretDialogRef}
        className="modal-box"
        aria-label="API Key vừa tạo"
        onClose={() => setCreatedSecret(null)}
        onClick={(e) => {
          if (e.target === secretDialogRef.current) secretDialogRef.current.close();
        }}
      >
        <div className="dialog-inner">
          <div className="dialog-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={18} style={{ color: 'var(--brand-ink)' }} aria-hidden="true" />
              <h3>API Key mới: {createdSecret?.record.name}</h3>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => secretDialogRef.current?.close()}
              aria-label="Đóng cửa sổ"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="notice notice-warning" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                <div>
                  <strong style={{ display: 'block', fontSize: '13.5px' }}>
                    Chỉ hiển thị 1 lần duy nhất, hãy lưu lại ngay!
                  </strong>
                  <span style={{ fontSize: '12.5px' }}>
                    Vì lý do bảo mật, hệ thống chỉ lưu mã băm SHA-256. Sau khi đóng cửa sổ này, bạn sẽ không thể xem lại chuỗi API Key gốc.
                  </span>
                </div>
              </div>
            </div>

            {createdSecret && (
              <>
                <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span className="field-label">Raw API Key của bạn</span>
                  <div className="copy-row" style={{ flexWrap: 'wrap' }}>
                    <CopyChip
                      value={createdSecret.raw_key}
                      label="API Key"
                      className="code-chip"
                    />
                    <CopyButton value={createdSecret.raw_key} label="API Key" text="Chép Key" size="sm" />
                  </div>
                </div>

                <div>
                  <div className="field-label" style={{ marginBottom: 8 }}>
                    Code mẫu điền sẵn Key này (tự động reconnect + bù <code className="mono">?since_id=</code>)
                  </div>
                  <CodeSnippetTabs apiKey={createdSecret.raw_key} origin={origin} />
                </div>
              </>
            )}
          </div>

          <div className="dialog-foot">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => secretDialogRef.current?.close()}
            >
              Tôi đã lưu API Key
            </button>
          </div>
        </div>
      </dialog>

      {/* Quick Code Snippet Modal for an Existing Key */}
      <dialog
        ref={snippetDialogRef}
        className="modal-box"
        aria-label={snippetTargetKey ? `Code mẫu cho ${snippetTargetKey.name}` : 'Code mẫu API Mở'}
        onClick={(e) => {
          if (e.target === snippetDialogRef.current) snippetDialogRef.current.close();
        }}
      >
        <div className="dialog-inner">
          <div className="dialog-head">
            <div>
              <h3>Code mẫu cho: {snippetTargetKey?.name}</h3>
              {snippetTargetKey && (
                <div className="mono" style={{ fontSize: '12px', color: 'var(--ink-muted)', marginTop: 2 }}>
                  Key prefix: {snippetTargetKey.key_prefix} — Thay &lt;API_KEY_CUA_BAN&gt; bằng Key đã lưu khi tạo
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => snippetDialogRef.current?.close()}
              aria-label="Đóng cửa sổ code mẫu"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <CodeSnippetTabs apiKey="<API_KEY_CUA_BAN>" origin={origin} />
          </div>

          <div className="dialog-foot">
            <a href={docsUrl} target="_blank" rel="noopener noreferrer" className="btn">
              <BookOpen size={14} aria-hidden="true" />
              <span>Mở Tài liệu &amp; Playground (/docs)</span>
            </a>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => snippetDialogRef.current?.close()}
            >
              Đóng
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
