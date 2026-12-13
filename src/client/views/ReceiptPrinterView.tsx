import { observeCounterPayment, type CounterPayment } from '../../shared/counter-payment';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Monitor,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShoppingBag,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  BankAccountRecord,
  BillSeqMode,
  CatalogItem,
  CounterOrderDraft,
  OrderLineItem,
  ReceiptStyleConfig,
  TransactionRecord,
} from '../../shared/types';
import { findBank, VIETQR_BANKS } from '../../shared/banks';
import { DEFAULT_RECEIPT_STYLE, formatBillCode } from '../../shared/catalog';
import { formatVND, generateVietQRPayload } from '../../shared/vietqr';
import { amountToVietnameseWords } from '../../shared/vn-speech';
import { api } from '../api';
import { useToast } from '../components/Toast';
import {
  receiptAccountLabel,
  renderStyledReceiptBlob,
  resolveEffectiveStyle,
} from '../receipt-templates';
import { formatShortDateTime } from './DashboardView';
import type { SettingsSection } from './SettingsView';

function normalizeSearchText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim();
}

interface BillItem {
  id: string;
  name: string;
  qty: number;
  price: number;
}

interface ShopProfile {
  shopName: string;
  address: string;
  phone: string;
  footerNote: string;
}

export function ReceiptPrinterView({
  appTitle = 'Pay Personal',
  refreshTrigger = 0,
  initialTransaction,
  lastRealtimeTx = null,
  onClearInitialTransaction,
  onPushToCounterQr,
  onNavigateToOrders,
  onOpenSettings,
}: {
  appTitle?: string;
  refreshTrigger?: number;
  initialTransaction: TransactionRecord | null;
  lastRealtimeTx?: TransactionRecord | null;
  onClearInitialTransaction: () => void;
  onPushToCounterQr?: (draft: CounterOrderDraft) => void;
  onNavigateToOrders?: () => void;
  onOpenSettings?: (section?: SettingsSection) => void;
}) {
  const [mode, setMode] = useState<'transaction' | 'custom'>(initialTransaction ? 'transaction' : 'custom');
  const [paperSize, setPaperSize] = useState<'k80' | 'k58' | 'a5'>('k80');
  const [shop, setShop] = useState<ShopProfile>({
    shopName: appTitle,
    address: '',
    phone: '',
    footerNote: 'Cảm ơn Quý khách và hẹn gặp lại!',
  });

  const [txLoadState, setTxLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [recentTxs, setRecentTxs] = useState<TransactionRecord[]>([]);
  const [selectedTxId, setSelectedTxId] = useState<number | ''>(initialTransaction?.id || '');
  const [selectedTx, setSelectedTx] = useState<TransactionRecord | null>(initialTransaction);

  // Custom bill fields + default bill numbering config
  const [billConfig, setBillConfig] = useState<{
    prefix: string;
    mode: BillSeqMode;
    nextSeq: number;
  }>({ prefix: 'HD', mode: 'date_random', nextSeq: 1 });
  const billInitializedRef = useRef(false);
  const [billNumber, setBillNumber] = useState(() => formatBillCode('HD', 'date_random', 1));
  const [creatingLink, setCreatingLink] = useState(false);
  const [createdPayLink, setCreatedPayLink] = useState<{
    slug: string;
    order_code: string;
    url: string;
    amount: number;
  } | null>(null);
  const [counterPayment, setRealtimeMatchedTx] = useState<CounterPayment>(null);
  const realtimeMatchedTx = counterPayment === 'review' ? null : counterPayment;
  const seenTxId = useRef(lastRealtimeTx?.id);
  const [customerName, setCustomerName] = useState('Khách lẻ');
  const [items, setItems] = useState<BillItem[]>([
    { id: '1', name: 'Sản phẩm / Dịch vụ 1', qty: 1, price: 150_000 },
  ]);
  const [discount, setDiscount] = useState(0);
  const [includeQrOnBill, setIncludeQrOnBill] = useState(true);
  const [accounts, setAccounts] = useState<BankAccountRecord[]>([]);
  const [selectedAccId, setSelectedAccId] = useState<number | ''>('');
  const [billQrDataUrl, setBillQrDataUrl] = useState('');

  // Product Catalog search & quick picker
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogApiConfigured, setCatalogApiConfigured] = useState(false);
  const [catalogSourceError, setCatalogSourceError] = useState<string | null>(null);
  const [savingMenu, setSavingMenu] = useState(false);

  // PNG Export state
  const [exportBusy, setExportBusy] = useState<'download' | 'copy' | null>(null);
  const [copiedImg, setCopiedImg] = useState(false);

  // Receipt Template & Logo (loaded from Settings defaults)
  const [receiptStyle, setReceiptStyle] = useState<ReceiptStyleConfig>(DEFAULT_RECEIPT_STYLE);
  const [receiptLogo, setReceiptLogo] = useState('');

  const { notify } = useToast();

  useEffect(() => {
    if (initialTransaction) {
      setMode('transaction');
      setSelectedTxId(initialTransaction.id);
      setSelectedTx(initialTransaction);
    }
  }, [initialTransaction]);

  const loadCatalog = useCallback(async (showToast = false) => {
    setCatalogLoading(true);
    try {
      const catRes = await api.getCatalogItems();
      setCatalogItems(catRes.data.items);
      setCatalogApiConfigured(catRes.data.api_configured);
      setCatalogSourceError(catRes.data.source_error);
      if (showToast) {
        if (catRes.data.source_error) {
          notify(`Không lấy được sản phẩm từ API: ${catRes.data.source_error}`, 'error');
        } else {
          notify(`Đã tải ${catRes.data.items.length} món / dịch vụ`);
        }
      }
    } catch {
      // non-fatal
    } finally {
      setCatalogLoading(false);
    }
  }, [notify]);

  const loadData = useCallback(async () => {
    try {
      const [txRes, accRes, setRes] = await Promise.all([
        api.listTransactions({ page: 1, limit: 25 }),
        api.listBankAccounts(),
        api.getSettings(),
      ]);
      setTxLoadState('ready');
      setRecentTxs(txRes.data);
      setAccounts(accRes.data);
      const cfg = setRes?.data;
      if (cfg) {
        setShop({
          shopName: cfg.shop_name?.trim() || appTitle,
          address: cfg.shop_address?.trim() || '',
          phone: cfg.shop_phone?.trim() || '',
          footerNote: cfg.receipt_footer?.trim() || 'Cảm ơn Quý khách và hẹn gặp lại!',
        });
        const nextBillCfg = {
          prefix: cfg.bill_prefix || 'HD',
          mode: cfg.bill_seq_mode || 'date_random',
          nextSeq: cfg.bill_next_seq || 1,
        };
        setBillConfig(nextBillCfg);
        if (!billInitializedRef.current) {
          billInitializedRef.current = true;
          setBillNumber(formatBillCode(nextBillCfg.prefix, nextBillCfg.mode, nextBillCfg.nextSeq));
        }
        if (cfg.receipt_style) {
          setReceiptStyle(cfg.receipt_style);
        }
        setReceiptLogo(cfg.receipt_logo || '');
      }
      if (accRes.data.length > 0 && (selectedAccId === '' || !accRes.data.some((a) => a.id === selectedAccId))) {
        const def = accRes.data.find((a) => a.is_default) || accRes.data[0];
        setSelectedAccId(def.id);
      }
      if (!initialTransaction && txRes.data.length > 0 && selectedTxId === '') {
        setSelectedTxId(txRes.data[0].id);
        setSelectedTx(txRes.data[0]);
      }
    } catch {
      setTxLoadState('error');
    }
  }, [appTitle, initialTransaction, selectedAccId, selectedTxId]);

  useEffect(() => {
    void loadData();
    void loadCatalog();
  }, [loadData, loadCatalog, refreshTrigger]);

  const subtotal = useMemo(
    () => items.reduce((sum, it) => sum + Math.max(0, it.qty) * Math.max(0, it.price), 0),
    [items],
  );
  const grandTotal = Math.max(0, subtotal - Math.max(0, discount));

  const chosenAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccId) || accounts[0] || null,
    [accounts, selectedAccId],
  );

  useEffect(() => {
    if (!includeQrOnBill || !chosenAccount || mode !== 'custom') {
      setBillQrDataUrl('');
      return;
    }
    const bank = findBank(chosenAccount.bank_code) || VIETQR_BANKS[0];
    try {
      const emv = generateVietQRPayload({
        bin: bank.bin,
        accountNumber: chosenAccount.account_number,
        amount: grandTotal > 0 ? grandTotal : undefined,
        addInfo: billNumber,
      });
      let cancelled = false;
      void QRCode.toDataURL(emv, {
        margin: 1,
        width: 180,
        color: { dark: '#0b1426', light: '#ffffff' },
      }).then((url) => {
        if (!cancelled) setBillQrDataUrl(url);
      });
      return () => {
        cancelled = true;
      };
    } catch {
      setBillQrDataUrl('');
    }
  }, [includeQrOnBill, chosenAccount, grandTotal, billNumber, mode]);

  const addBillRow = () => {
    setItems((prev) => [
      ...prev,
      { id: String(Date.now()), name: `Mục #${prev.length + 1}`, qty: 1, price: 0 },
    ]);
  };

  const updateBillRow = (id: string, patch: Partial<BillItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const removeBillRow = (id: string) => {
    setItems((prev) => (prev.length > 1 ? prev.filter((it) => it.id !== id) : prev));
  };

  const generateNextBillCode = async () => {
    if (billConfig.mode === 'counter') {
      const next = billConfig.nextSeq + 1;
      setBillNumber(formatBillCode(billConfig.prefix, 'counter', next));
      setBillConfig((prev) => ({ ...prev, nextSeq: next }));
      try {
        await api.updateSettings({ bill_next_seq: next });
      } catch {
        // non-fatal
      }
      return;
    }
    setBillNumber(formatBillCode(billConfig.prefix, billConfig.mode, billConfig.nextSeq));
  };

  const filteredCatalog = useMemo(() => {
    const q = normalizeSearchText(catalogQuery);
    const list = q
      ? catalogItems.filter((item) => {
          const haystack = normalizeSearchText(`${item.name} ${item.sku || ''} ${item.category || ''} ${item.price}`);
          return haystack.includes(q);
        })
      : catalogItems;
    return list.slice(0, 24);
  }, [catalogItems, catalogQuery]);

  const pickCatalogItem = (chosen: CatalogItem) => {
    setItems((prev) => {
      const isSinglePlaceholder =
        prev.length === 1 &&
        (prev[0].name.trim() === '' || prev[0].name === 'Sản phẩm / Dịch vụ 1');
      if (isSinglePlaceholder) {
        return [{ id: String(Date.now()), name: chosen.name, qty: 1, price: chosen.price }];
      }
      const existingIdx = prev.findIndex(
        (it) => it.name.trim().toLowerCase() === chosen.name.trim().toLowerCase() && it.price === chosen.price,
      );
      if (existingIdx >= 0) {
        return prev.map((it, idx) => (idx === existingIdx ? { ...it, qty: it.qty + 1 } : it));
      }
      return [...prev, { id: String(Date.now()), name: chosen.name, qty: 1, price: chosen.price }];
    });
  };

  const saveCurrentItemsToPreset = async () => {
    const cleanRows = items
      .map((it, idx) => ({
        id: `preset-${Date.now()}-${idx}`,
        name: it.name.trim().slice(0, 120),
        price: Math.max(0, Math.round(Number(it.price) || 0)),
      }))
      .filter((it) => it.name && it.name !== 'Sản phẩm / Dịch vụ 1');
    if (cleanRows.length === 0) {
      notify('Hãy nhập tên ít nhất 1 món / dịch vụ trước khi lưu vào menu', 'error');
      return;
    }
    setSavingMenu(true);
    try {
      const existingSet = await api.getSettings();
      const prevPresets = existingSet.data.catalog_preset_items || [];
      const merged = [...prevPresets];
      const seen = new Set(prevPresets.map((p) => `${p.name.toLowerCase()}::${p.price}`));
      let addedCount = 0;
      for (const row of cleanRows) {
        const key = `${row.name.toLowerCase()}::${row.price}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(row);
          addedCount += 1;
        }
      }
      await api.updateSettings({ catalog_preset_items: merged });
      await loadCatalog();
      notify(addedCount > 0 ? `Đã lưu thêm ${addedCount} món vào menu chọn nhanh` : 'Các món này đã có sẵn trong menu');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không lưu được menu món mẫu', 'error');
    } finally {
      setSavingMenu(false);
    }
  };

  const activeTx =
    selectedTx || recentTxs.find((t) => t.id === Number(selectedTxId)) || null;
  const txDt = activeTx ? formatShortDateTime(activeTx.transaction_date) : null;
  const nowDt = formatShortDateTime(new Date().toISOString());

  const { meta: tplMeta, align: effectiveAlign, divider: effectiveDivider } = useMemo(
    () => resolveEffectiveStyle(receiptStyle),
    [receiptStyle],
  );

  useEffect(() => {
    setRealtimeMatchedTx(null);
  }, [mode, billNumber, chosenAccount?.bank_code, chosenAccount?.account_number, grandTotal]);

  useEffect(() => {
    setCreatedPayLink(null);
  }, [billNumber]);

  useEffect(() => {
    if (!lastRealtimeTx || seenTxId.current === lastRealtimeTx.id) return;
    seenTxId.current = lastRealtimeTx.id;
    if (mode !== 'custom' || !chosenAccount || chosenAccount.id !== selectedAccId) return;
    setRealtimeMatchedTx(previous => observeCounterPayment(previous, lastRealtimeTx, chosenAccount, grandTotal, billNumber));
  }, [lastRealtimeTx, mode, billNumber, chosenAccount, selectedAccId, grandTotal]);

  // A notification is not proof of settlement. Never auto-stamp a custom bill.
  const effectiveReceiptStyle = receiptStyle;

  const renderReceiptImageBlob = async (): Promise<Blob> =>
    renderStyledReceiptBlob({
      mode,
      paperSize,
      appTitle,
      shop,
      style: effectiveReceiptStyle,
      logoDataUrl: receiptLogo,
      activeTx,
      txFormattedDt: txDt,
      billNumber,
      nowFormattedDt: nowDt,
      customerName,
      items,
      subtotal,
      discount,
      grandTotal,
      includeQrOnBill,
      chosenAccount,
      billQrDataUrl,
    });

  const handleCreateAndCopyPayLink = async () => {
    if (!chosenAccount) {
      notify('Vui lòng thêm tài khoản ngân hàng trong Cài đặt trước khi tạo link', 'error');
      return;
    }
    const cleanItems: OrderLineItem[] = items
      .filter((it) => it.name.trim())
      .map((it) => ({
        name: it.name.trim(),
        qty: Math.max(1, Math.round(it.qty)),
        price: Math.max(0, Math.round(it.price)),
      }));
    if (grandTotal <= 0 && cleanItems.length === 0) {
      notify('Vui lòng nhập ít nhất 1 món hoặc số tiền > 0đ', 'error');
      return;
    }
    setCreatingLink(true);
    try {
      const summaryTitle =
        cleanItems.length === 1
          ? `${cleanItems[0].name}${cleanItems[0].qty > 1 ? ` x${cleanItems[0].qty}` : ''}`
          : cleanItems.length > 1
            ? `${cleanItems[0].name} + ${cleanItems.length - 1} món khác`
            : `Thanh toán hoá đơn ${billNumber}`;
      const res = await api.createPaymentLink({
        title: summaryTitle,
        order_code: billNumber.trim(),
        customer_name: customerName.trim() || undefined,
        expected_amount: grandTotal,
        discount: Math.max(0, Math.round(discount)),
        items: cleanItems,
        bank_code: chosenAccount.bank_code,
        account_number: chosenAccount.account_number,
        account_holder: chosenAccount.account_holder,
        expires_in_minutes: 60,
      });
      const linkUrl = `${window.location.origin}/pay/${res.data.slug}`;
      setCreatedPayLink({
        slug: res.data.slug,
        order_code: res.data.order_code,
        url: linkUrl,
        amount: res.data.expected_amount,
      });
      try {
        await navigator.clipboard.writeText(linkUrl);
        notify(`Đã tạo Link thu tiền ${res.data.order_code} & sao chép sẵn để gửi Zalo!`);
      } catch {
        notify(`Đã tạo Link thu tiền ${res.data.order_code}`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể tạo Link thu tiền', 'error');
    } finally {
      setCreatingLink(false);
    }
  };

  const handlePushToCounterQr = () => {
    if (!chosenAccount || !onPushToCounterQr) {
      notify('Vui lòng chọn tài khoản ngân hàng nhận tiền', 'error');
      return;
    }
    const cleanItems: OrderLineItem[] = items
      .filter((it) => it.name.trim())
      .map((it) => ({
        name: it.name.trim(),
        qty: Math.max(1, Math.round(it.qty)),
        price: Math.max(0, Math.round(it.price)),
      }));
    onPushToCounterQr({
      order_code: billNumber.trim() || 'DH01',
      title: cleanItems[0]?.name || `Hoá đơn ${billNumber}`,
      customer_name: customerName.trim() || undefined,
      bank_code: chosenAccount.bank_code,
      account_number: chosenAccount.account_number,
      account_holder: chosenAccount.account_holder,
      amount: grandTotal,
      discount: Math.max(0, Math.round(discount)),
      items: cleanItems,
    });
  };

  const handleSharePayLinkToZalo = () => {
    if (!createdPayLink) return;
    const shareText = `Đơn ${createdPayLink.order_code} - Số tiền ${formatVND(createdPayLink.amount)}. Quý khách mở link sau để quét QR hoặc mở app ngân hàng chuyển khoản tự động:\n${createdPayLink.url}`;
    if (navigator.share) {
      void navigator.share({
        title: `Thanh toán đơn ${createdPayLink.order_code}`,
        text: shareText,
        url: createdPayLink.url,
      }).catch(() => {});
      return;
    }
    void navigator.clipboard?.writeText(shareText).catch(() => {});
    notify('Đã chép tin nhắn kèm link thanh toán — mở Zalo và dán (Ctrl+V) để gửi khách');
    window.open('https://chat.zalo.me/', '_blank', 'noopener,noreferrer');
  };

  const handleDownloadReceiptImage = async () => {
    setExportBusy('download');
    try {
      const blob = await renderReceiptImageBlob();
      const pngUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const code = mode === 'transaction' && activeTx ? `phieu-thu-${activeTx.id}` : `hoa-don-${billNumber.toLowerCase()}`;
      a.href = pngUrl;
      a.download = `${code}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(pngUrl);
      notify('Đã tải ảnh hoá đơn về máy');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể tải ảnh hoá đơn', 'error');
    } finally {
      setExportBusy(null);
    }
  };

  const handleCopyReceiptImage = async () => {
    setExportBusy('copy');
    try {
      const blob = await renderReceiptImageBlob();
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setCopiedImg(true);
        window.setTimeout(() => setCopiedImg(false), 1800);
        notify('Đã sao chép ảnh hoá đơn — bạn có thể dán thẳng vào Zalo hoặc Messenger');
      } else {
        await handleDownloadReceiptImage();
      }
    } catch {
      notify('Trình duyệt này chưa hỗ trợ chép ảnh trực tiếp, hãy bấm Tải ảnh hoá đơn', 'info');
    } finally {
      setExportBusy(null);
    }
  };

  return (
    <div>
      <header className="page-header no-print">
        <div>
          <h1>In hoá đơn &amp; Phiếu thu</h1>
          <p>
            In phiếu xác nhận chuyển khoản từ giao dịch đã nhận hoặc tạo hoá đơn tính tiền kèm mã VietQR (hỗ trợ khổ máy in nhiệt K58, K80 và giấy A5).
          </p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn"
            disabled={exportBusy !== null || (mode === 'transaction' && !activeTx)}
            onClick={() => void handleDownloadReceiptImage()}
          >
            <Download size={15} aria-hidden="true" />
            <span>{exportBusy === 'download' ? 'Đang tạo ảnh...' : 'Tải ảnh hoá đơn'}</span>
          </button>
          <button
            type="button"
            className="btn"
            disabled={exportBusy !== null || (mode === 'transaction' && !activeTx)}
            onClick={() => void handleCopyReceiptImage()}
          >
            {copiedImg ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copiedImg ? 'Đã chép ảnh' : 'Chép ảnh'}</span>
          </button>
          <button type="button" className="btn btn-primary" disabled={mode === 'transaction' && !activeTx} onClick={() => window.print()}>
            <Printer size={15} aria-hidden="true" />
            <span>In hoá đơn ngay</span>
          </button>
        </div>
      </header>

      <div className="receipt-workspace">
        {/* Left: Controls (Hidden during window.print()) */}
        <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Chế độ &amp; khổ giấy in</h2>
              </div>
              <div className="segmented">
                <button
                  type="button"
                  className={mode === 'transaction' ? 'is-active' : ''}
                  onClick={() => setMode('transaction')}
                >
                  <Receipt size={13} aria-hidden="true" />
                  <span>Từ giao dịch</span>
                </button>
                <button
                  type="button"
                  className={mode === 'custom' ? 'is-active' : ''}
                  onClick={() => {
                    onClearInitialTransaction();
                    setMode('custom');
                  }}
                >
                  <FileText size={13} aria-hidden="true" />
                  <span>Tạo hoá đơn mới</span>
                </button>
              </div>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="field">
                <span className="field-label">Khổ giấy máy in</span>
                <div className="chip-group">
                  {(
                    [
                      ['k80', 'Máy in nhiệt K80 (80mm)'],
                      ['k58', 'Máy in nhiệt K58 (58mm)'],
                      ['a5', 'Phiếu A5 (148mm)'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`filter-chip${paperSize === key ? ' is-active' : ''}`}
                      onClick={() => setPaperSize(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'transaction' ? (
                <label className="field">
                  <span className="field-label">Chọn giao dịch cần in phiếu xác nhận</span>
                  <select
                    className="select"
                    value={selectedTxId}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setSelectedTxId(id);
                      const hit = recentTxs.find((t) => t.id === id) || null;
                      setSelectedTx(hit);
                    }}
                  >
                    {selectedTx && !recentTxs.some((tx) => tx.id === selectedTx.id) && (
                      <option value={selectedTx.id}>#{selectedTx.id} · {selectedTx.bank_name} · {formatVND(selectedTx.amount)}</option>
                    )}
                    {!recentTxs.length && !selectedTx && <option value="">{txLoadState === 'loading' ? 'Đang tải giao dịch…' : txLoadState === 'error' ? 'Không tải được giao dịch' : 'Chưa có giao dịch'}</option>}
                    {recentTxs.map((t) => (
                      <option key={t.id} value={t.id}>
                        #{t.id} · {t.bank_name} · {t.transaction_type === 'debit' ? '-' : '+'}
                        {formatVND(t.amount)} {t.order_id ? `(${t.order_id})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <div className="form-grid">
                    <div className="field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="field-label">Số hoá đơn / Mã đơn</span>
                        {onOpenSettings && (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => onOpenSettings('accounts')}
                          >
                            <Settings size={11} aria-hidden="true" />
                            <span>Mẫu {billConfig.prefix} · Sửa →</span>
                          </button>
                        )}
                      </div>
                      <div className="copy-row">
                        <input
                          className="input mono"
                          value={billNumber}
                          onChange={(e) => setBillNumber(e.target.value.toUpperCase())}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Tạo số hoá đơn mới theo mẫu đã cài"
                          aria-label="Tạo số hoá đơn mới"
                          onClick={() => void generateNextBillCode()}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <label className="field">
                      <span className="field-label">Tên khách hàng / Bàn</span>
                      <input
                        className="input"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '13px', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ShoppingBag size={14} aria-hidden="true" />
                        <span>Chọn nhanh sản phẩm / dịch vụ</span>
                      </strong>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => void loadCatalog(true)}
                          disabled={catalogLoading}
                        >
                          <RefreshCw size={12} className={catalogLoading ? 'spin-icon' : ''} aria-hidden="true" />
                          <span>{catalogLoading ? 'Đang tải...' : 'Làm mới SP'}</span>
                        </button>
                        {onOpenSettings && (
                          <button type="button" className="link-btn" onClick={() => onOpenSettings('accounts')}>
                            <Settings size={12} aria-hidden="true" />
                            <span>Gắn nguồn / Sửa menu →</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ position: 'relative' }}>
                      <Search
                        size={14}
                        style={{
                          position: 'absolute',
                          left: 11,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          color: 'var(--ink-muted)',
                          pointerEvents: 'none',
                        }}
                        aria-hidden="true"
                      />
                      <input
                        className="input"
                        style={{ paddingLeft: 32 }}
                        placeholder="Tìm tên món hoặc mã"
                        value={catalogQuery}
                        onChange={(e) => setCatalogQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (filteredCatalog.length > 0) {
                              pickCatalogItem(filteredCatalog[0]);
                              setCatalogQuery('');
                            }
                          }
                        }}
                      />
                    </div>

                    {catalogSourceError && (
                      <div style={{ fontSize: '12px', color: 'var(--danger)' }}>
                        Nguồn API báo lỗi: {catalogSourceError}
                      </div>
                    )}

                    {filteredCatalog.length > 0 ? (
                      <div className="chip-group" role="group" aria-label="Danh sách món chọn nhanh">
                        {filteredCatalog.map((item, idx) => (
                          <button
                            key={`${item.id}-${idx}`}
                            type="button"
                            className="filter-chip"
                            onClick={() => pickCatalogItem(item)}
                            title={item.sku ? `Mã: ${item.sku}` : undefined}
                          >
                            + {item.name} · <strong className="mono">{formatVND(item.price)}</strong>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div style={{ fontSize: '12.5px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                        {catalogQuery.trim()
                          ? 'Không tìm thấy món khớp từ khoá. Bạn vẫn có thể gõ trực tiếp ở danh sách bên dưới.'
                          : catalogApiConfigured
                            ? 'Nguồn sản phẩm đang trống.'
                            : 'Chưa có danh sách món sẵn. Bạn có thể gõ các món bên dưới rồi bấm "Lưu vào menu mẫu", hoặc vào Cài đặt để gắn link web / Google Trang tính / dùng câu lệnh AI tạo JSON.'}
                      </div>
                    )}
                  </div>

                  <div className="field">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="field-label">Danh sách món / dịch vụ</span>
                      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => void saveCurrentItemsToPreset()}
                          disabled={savingMenu}
                        >
                          <span>{savingMenu ? 'Đang lưu...' : 'Lưu vào menu mẫu'}</span>
                        </button>
                        <button type="button" className="link-btn" onClick={addBillRow}>
                          <Plus size={13} aria-hidden="true" />
                          <span>Thêm dòng</span>
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {items.map((it) => (
                        <div key={it.id} className="bill-item-row">
                          <input
                            className="input"
                            placeholder="Tên món / dịch vụ"
                            aria-label="Tên món / dịch vụ"
                            value={it.name}
                            onChange={(e) => updateBillRow(it.id, { name: e.target.value })}
                          />
                          <label className="field">
                            <span className="field-label">Số lượng</span>
                            <input
                              type="number"
                              min={1}
                              className="input mono"
                              value={it.qty}
                              onChange={(e) => updateBillRow(it.id, { qty: Math.max(1, Number(e.target.value)) })}
                            />
                          </label>
                          <label className="field">
                            <span className="field-label">Đơn giá (₫)</span>
                            <input
                              type="number"
                              min={0}
                              step={1000}
                              className="input mono"
                              value={it.price}
                              onChange={(e) => updateBillRow(it.id, { price: Math.max(0, Number(e.target.value)) })}
                            />
                          </label>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => removeBillRow(it.id)}
                            aria-label="Xoá dòng"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="form-grid">
                    <label className="field">
                      <span className="field-label">Giảm giá (VND)</span>
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        className="input mono"
                        value={discount}
                        onChange={(e) => setDiscount(Math.max(0, Number(e.target.value)))}
                      />
                    </label>
                    {accounts.length > 0 && (
                      <label className="field">
                        <span className="field-label">Tài khoản QR in cuối bill</span>
                        <select
                          className="select"
                          value={selectedAccId}
                          onChange={(e) => setSelectedAccId(Number(e.target.value))}
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.bank_name} · {a.account_number}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>

                  <label className="switch-row" style={{ cursor: 'pointer' }}>
                    <div className="switch-copy">
                      <strong>In kèm mã VietQR cuối hoá đơn</strong>
                      <span>Khách chỉ cần quét mã trên tờ bill giấy để thanh toán đúng số tiền.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={includeQrOnBill}
                      onChange={(e) => setIncludeQrOnBill(e.target.checked)}
                    />
                  </label>
                </>
              )}
            </div>
          </section>

          {mode === 'custom' && (
            <section className="panel" style={{ borderColor: 'color-mix(in srgb, var(--accent) 30%, var(--line))' }}>
              <div className="panel-header">
                <div>
                  <h2>Thu tiền từ xa &amp; QR Quầy</h2>
                  <p className="panel-sub">
                    Đồng bộ nguyên danh sách món, giảm giá và mã đơn này sang Link thu tiền cho khách ở xa hoặc lên Màn hình QR Quầy.
                  </p>
                </div>
              </div>
              <div className="panel-body">
                {!chosenAccount && (
                  <div
                    className="flat-well"
                    style={{
                      marginBottom: 10,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                      fontSize: 12.5,
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <span>Cần cấu hình ít nhất 1 tài khoản ngân hàng nhận tiền để tạo Link thu tiền hoặc đẩy QR Quầy.</span>
                    {onOpenSettings && (
                      <button type="button" className="btn btn-sm" onClick={() => onOpenSettings('accounts')}>
                        <Settings size={13} aria-hidden="true" />
                        <span>Thêm tài khoản →</span>
                      </button>
                    )}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={creatingLink || !chosenAccount}
                    onClick={() => void handleCreateAndCopyPayLink()}
                  >
                    <Link2 size={15} aria-hidden="true" />
                    <span>{creatingLink ? 'Đang tạo Link...' : 'Tạo & Chép Link thu tiền'}</span>
                  </button>
                  {onPushToCounterQr && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!chosenAccount}
                      onClick={handlePushToCounterQr}
                    >
                      <Monitor size={15} aria-hidden="true" />
                      <span>Đẩy ra QR Quầy</span>
                    </button>
                  )}
                </div>

                {createdPayLink && (
                  <div
                    className="flat-well"
                    style={{
                      marginTop: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontSize: 12.5, fontWeight: 700, wordBreak: 'break-all' }}>
                        {createdPayLink.url}
                      </span>
                      <span className="pill is-ok">{formatVND(createdPayLink.amount)}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(createdPayLink.url);
                          notify('Đã chép lại link thanh toán');
                        }}
                      >
                        <Copy size={13} aria-hidden="true" />
                        <span>Chép Link</span>
                      </button>
                      <a
                        href={createdPayLink.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-sm"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>Mở trang khách</span>
                      </a>
                      <button type="button" className="btn btn-sm btn-primary" onClick={handleSharePayLinkToZalo}>
                        <Send size={13} aria-hidden="true" />
                        <span>Gửi Zalo</span>
                      </button>
                      {onNavigateToOrders && (
                        <button type="button" className="link-btn" onClick={onNavigateToOrders}>
                          Quản lý Link thu tiền →
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        {/* Right: Printable Receipt Paper Preview */}
        <section className="panel receipt-preview-wrap">
          <div className="panel-header no-print">
            <div>
              <h2>Xem trước bản in ({paperSize.toUpperCase()})</h2>
              <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span>{tplMeta.name} · {tplMeta.shapeLabel}</span>
                {onOpenSettings && (
                  <>
                    <button type="button" className="link-btn" onClick={() => onOpenSettings('receipt')}>
                      Đổi mẫu tại Cài đặt →
                    </button>
                    <button type="button" className="link-btn" onClick={() => onOpenSettings('accounts')}>
                      Sửa thông tin quán
                    </button>
                  </>
                )}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {mode === 'custom' && realtimeMatchedTx && (
                <span className="pill is-ok" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>KHỚP {formatVND(realtimeMatchedTx.amount)}</span>
                </span>
              )}
            </div>
          </div>

          {mode === 'custom' && counterPayment === 'review' && (
            <div className="notice notice-warning no-print" role="status">
              Cần đối chiếu thủ công. Kiểm tra từng khoản chuyển trong ứng dụng ngân hàng.
            </div>
          )}
          {mode === 'custom' && realtimeMatchedTx && (
            <div
              className="no-print"
              style={{
                margin: '0 20px 12px',
                padding: '10px 14px',
                borderRadius: 12,
                background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))',
                border: '1px solid color-mix(in srgb, var(--accent) 45%, var(--border-subtle))',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13.5, color: 'var(--accent)' }}>
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>
                  Thông báo khớp {formatVND(realtimeMatchedTx.amount)}. Hãy kiểm tra ứng dụng ngân hàng trước khi in phiếu thu.
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSelectedTx(realtimeMatchedTx);
                  setSelectedTxId(realtimeMatchedTx.id);
                  setMode('transaction');
                }}
              >
                <Receipt size={13} aria-hidden="true" />
                <span>Xem Phiếu thu #{realtimeMatchedTx.id}</span>
              </button>
            </div>
          )}

          <div className="receipt-canvas">
            <article
              className={`printable-receipt-sheet paper-${paperSize} tpl-${receiptStyle.template} font-${receiptStyle.font_style} header-${effectiveAlign}`}
              style={{ ['--r-accent' as string]: receiptStyle.accent_color }}
            >
              <div className="r-header">
                {receiptStyle.show_logo && receiptLogo && (
                  <div className="r-logo-wrap">
                    <img
                      src={receiptLogo}
                      alt={`Logo ${shop.shopName || appTitle}`}
                      width={receiptStyle.logo_size}
                      height={receiptStyle.logo_size}
                      className={`r-logo-img is-${receiptStyle.logo_shape}`}
                    />
                  </div>
                )}
                <div className="r-shop">{shop.shopName || appTitle}</div>
                {receiptStyle.custom_tagline && <div className="r-tagline">{receiptStyle.custom_tagline}</div>}
                {shop.address && <div className="r-sub">{shop.address}</div>}
                {shop.phone && <div className="r-sub">ĐT: {shop.phone}</div>}
              </div>

              {effectiveDivider === 'ornament' ? (
                <div className="r-divider-ornament" aria-hidden="true">❖</div>
              ) : (
                <div className={`r-divider div-${effectiveDivider}`} />
              )}

              {mode === 'transaction' ? (
                activeTx ? (
                  <>
                    <div className="r-title">PHIẾU XÁC NHẬN THANH TOÁN</div>
                    <div className="r-kv">
                      <span>Số phiếu:</span>
                      <strong className="mono">#{activeTx.id}</strong>
                    </div>
                    <div className="r-kv">
                      <span>Thời gian:</span>
                      <span className="mono">
                        {txDt?.date} {txDt?.time}
                      </span>
                    </div>
                    <div className="r-kv">
                      <span>Ngân hàng:</span>
                      <strong>{activeTx.bank_name}</strong>
                    </div>
                    {activeTx.account_number && (
                      <div className="r-kv">
                        <span>Số TK:</span>
                        <span className="mono">{receiptAccountLabel(activeTx.account_number)}</span>
                      </div>
                    )}
                    {activeTx.order_id && (
                      <div className="r-kv">
                        <span>Mã đơn:</span>
                        <strong className="mono">{activeTx.order_id}</strong>
                      </div>
                    )}
                    {activeTx.reference_code && (
                      <div className="r-kv">
                        <span>Mã tham chiếu:</span>
                        <span className="mono">{activeTx.reference_code}</span>
                      </div>
                    )}
                    {activeTx.sender_name && (
                      <div className="r-kv">
                        <span>Người gửi:</span>
                        <span>{activeTx.sender_name}</span>
                      </div>
                    )}

                    <div className={receiptStyle.template === 'ticket_stub' ? 'r-ticket-perf' : `r-divider div-${effectiveDivider}`} />

                    <div className="r-total-box">
                      <div className="r-total-label">
                        {activeTx.transaction_type === 'debit' ? 'SỐ TIỀN ĐÃ CHI' : 'ĐÃ THANH TOÁN'}
                      </div>
                      <div className="r-total-val mono">{formatVND(activeTx.amount)}</div>
                      <div className="r-words">({amountToVietnameseWords(activeTx.amount)})</div>
                      {receiptStyle.stamp_label && (
                        <div className="r-stamp-wrap">
                          <span className="r-stamp-badge">{receiptStyle.stamp_label}</span>
                        </div>
                      )}
                    </div>

                    {activeTx.description && (
                      <>
                        <div className={`r-divider div-${effectiveDivider}`} />
                        <div className="r-note">
                          <strong>Nội dung:</strong> {activeTx.description}
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <div style={{ textAlign: 'center', padding: '20px 0' }}>Chưa chọn giao dịch để in</div>
                )
              ) : (
                <>
                  <div className="r-title">HOÁ ĐƠN THANH TOÁN</div>
                  <div className="r-kv">
                    <span>Số HĐ:</span>
                    <strong className="mono">{billNumber}</strong>
                  </div>
                  <div className="r-kv">
                    <span>Ngày:</span>
                    <span className="mono">
                      {nowDt.date} {nowDt.time}
                    </span>
                  </div>
                  {customerName.trim() && (
                    <div className="r-kv">
                      <span>Khách hàng:</span>
                      <span>{customerName.trim()}</span>
                    </div>
                  )}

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
                      {items.map((it) => (
                        <tr key={it.id}>
                          <td>
                            <div>{it.name || '—'}</div>
                            <div className="r-item-unit mono">{formatVND(it.price)}</div>
                          </td>
                          <td style={{ textAlign: 'center' }} className="mono">
                            {it.qty}
                          </td>
                          <td style={{ textAlign: 'right' }} className="mono">
                            {formatVND(it.qty * it.price)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className={receiptStyle.template === 'ticket_stub' ? 'r-ticket-perf' : `r-divider div-${effectiveDivider}`} />

                  <div className="r-kv">
                    <span>Tạm tính:</span>
                    <span className="mono">{formatVND(subtotal)}</span>
                  </div>
                  {discount > 0 && (
                    <div className="r-kv">
                      <span>Giảm giá:</span>
                      <span className="mono">-{formatVND(discount)}</span>
                    </div>
                  )}

                  <div className="r-total-box" style={{ marginTop: 6 }}>
                    <div className="r-total-label">TỔNG CỘNG</div>
                    <div className="r-total-val mono">{formatVND(grandTotal)}</div>
                    <div className="r-words">({amountToVietnameseWords(grandTotal)})</div>
                    {effectiveReceiptStyle.stamp_label && (
                      <div className="r-stamp-wrap">
                        <span className="r-stamp-badge">{effectiveReceiptStyle.stamp_label}</span>
                      </div>
                    )}
                  </div>

                  {includeQrOnBill && chosenAccount && billQrDataUrl && (
                    <>
                      <div className={`r-divider div-${effectiveDivider}`} />
                      <div className="r-qr-block">
                        <img src={billQrDataUrl} alt="Mã VietQR thanh toán" width={140} height={140} />
                        <div className="r-sub">
                          {chosenAccount.bank_name} · <span className="mono">{receiptAccountLabel(chosenAccount.account_number)}</span>
                        </div>
                        <div className="r-sub">
                          Nội dung: <strong className="mono">{billNumber}</strong>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              {effectiveDivider === 'ornament' ? (
                <div className="r-divider-ornament" aria-hidden="true">❖</div>
              ) : (
                <div className={`r-divider div-${effectiveDivider}`} />
              )}
              <div className="r-footer">{shop.footerNote || 'Cảm ơn Quý khách!'}</div>
            </article>
          </div>
        </section>
      </div>
    </div>
  );
}
