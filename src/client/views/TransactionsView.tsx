import { StatementImport } from '../components/StatementImport';
import { ManualTransaction } from '../components/ManualTransaction';
import { CloseoutButton } from '../components/Closeout';
import { TagFilters, TagBadges } from '../components/TransactionTags';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  RefreshCw,
  RotateCw,
  Trash2,
  X,
  ChevronLeft,
  ChevronRight,
  Search,
  ListFilter,
  SlidersHorizontal,
} from 'lucide-react';
import type { TransactionRecord } from '../../shared/types';
import { VIETQR_BANKS } from '../../shared/banks';
import { formatVND } from '../../shared/vietqr';
import { api } from '../api';
import { CopyChip, useToast } from '../components/Toast';
import { BankBadge, formatShortDateTime, StatusBadge, transactionSourceLabel } from './DashboardView';

interface TransactionsViewProps {
  onChanged: () => void;
  onInspectTransaction: (id: number) => void;
  refreshTrigger: number;
}

type QuickPeriod = 'all' | 'today' | '7d' | '30d' | 'custom';

function isoDateOffset(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 86400 * 1000 + 7 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export function TransactionsView({ onChanged, onInspectTransaction, refreshTrigger }: TransactionsViewProps) {
  const [items, setItems] = useState<TransactionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const latestRequest = useRef(0);
  const [pageSize, setPageSize] = useState(30);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [period, setPeriod] = useState<QuickPeriod>('all');
  const [search, setSearch] = useState('');
  const [tagMode, setTagMode] = useState('any');
  const [tagId, setTagId] = useState('');
  const [visibility, setVisibility] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [txType, setTxType] = useState('');
  const [source, setSource] = useState('');
  const [whStatus, setWhStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const { notify } = useToast();

  const load = useCallback(async () => {
    const request = ++latestRequest.current;
    setLoading(true);
    try {
      const res = await api.listTransactions({
        page,
        limit: pageSize,
        search: search || undefined,
        tag_ids: tagId || undefined,
        tag_mode: tagId ? tagMode : undefined,
        report_visibility: visibility || undefined,
        bank_code: bankCode || undefined,
        type: txType || undefined,
        source: source || undefined,
        webhook_status: whStatus || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      });
      if (request !== latestRequest.current) return;
      setItems(res.data);
      setTotal(res.total);
    } catch (err) {
      if (request !== latestRequest.current) return;
      notify(err instanceof Error ? err.message : 'Lỗi tải danh sách giao dịch', 'error');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [pageSize, page, search, bankCode, txType, source, whStatus, dateFrom, dateTo, tagId, tagMode, visibility, notify]);

  useEffect(() => {
    void load();
    return () => { latestRequest.current++; };
  }, [load, refreshTrigger]);

  useEffect(() => { setSelectedIds([]); setConfirmBulkDelete(false); }, [load]);

  const applyPeriod = (next: Exclude<QuickPeriod, 'custom'>) => {
    setPeriod(next);
    setPage(1);
    if (next === 'all') {
      setDateFrom('');
      setDateTo('');
    } else if (next === 'today') {
      const t = isoDateOffset(0);
      setDateFrom(t);
      setDateTo(t);
    } else if (next === '7d') {
      setDateFrom(isoDateOffset(-6));
      setDateTo(isoDateOffset(0));
    } else if (next === '30d') {
      setDateFrom(isoDateOffset(-29));
      setDateTo(isoDateOffset(0));
    }
  };

  const resetFilters = () => {
    setTagId('');
    setTagMode('any');
    setVisibility('');
    setSearch('');
    setBankCode('');
    setTxType('');
    setSource('');
    setWhStatus('');
    setDateFrom('');
    setDateTo('');
    setPeriod('all');
    setPage(1);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportTransactionsCsv({
        search: search || undefined,
        tag_ids: tagId || undefined,
        tag_mode: tagId ? tagMode : undefined,
        report_visibility: visibility || undefined,
        bank_code: bankCode || undefined,
        type: txType || undefined,
        source: source || undefined,
        webhook_status: whStatus || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      });
      notify('Đã tải xuống bảng kê CSV');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không tải được bảng kê, vui lòng thử lại', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleBulkRetry = async () => {
    if (!selectedIds.length) return;
    setBulkBusy(true);
    try {
      await Promise.allSettled(selectedIds.map((id) => api.retryTransactionWebhook(id)));
      notify(`Đã gửi báo đơn lại cho ${selectedIds.length} giao dịch`);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      void load();
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (!selectedIds.length) return;
    setBulkBusy(true);
    try {
      await api.bulkDeleteTransactions(selectedIds);
      notify(`Đã xoá ${selectedIds.length} giao dịch`);
      setSelectedIds([]);
      setConfirmBulkDelete(false);
      onChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Xoá giao dịch thất bại', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const pageSubtotals = useMemo(() => {
    let credit = 0;
    let debit = 0;
    for (const t of items) {
      if (t.transaction_type === 'debit') debit += t.amount;
      else credit += t.amount;
    }
    return { credit, debit };
  }, [items]);

  const advancedFilterCount = [bankCode, source, whStatus, period === 'custom' ? dateFrom || dateTo : ''].filter(
    Boolean,
  ).length;
  const hasFilters = Boolean(tagId || visibility || search || bankCode || txType || source || whStatus || dateFrom || dateTo);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const showStatus = items.some((tx) => tx.webhook_status !== 'no_endpoint');
  const allChecked = items.length > 0 && items.every((t) => selectedIds.includes(t.id));

  const periodChips: Array<{ key: Exclude<QuickPeriod, 'custom'>; label: string }> = [
    { key: 'all', label: 'Mọi lúc' },
    { key: 'today', label: 'Hôm nay' },
    { key: '7d', label: '7 ngày' },
    { key: '30d', label: '30 ngày' },
  ];

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Lịch sử giao dịch</h1>
          <p>
            Tìm kiếm nhanh theo mã đơn, nội dung chuyển khoản hoặc ngân hàng và tải bảng kê đối soát ra Excel.
          </p>
        </div>
        <div className="header-actions">
          <CloseoutButton />
          <button type="button" className="btn" aria-expanded={showImport} onClick={() => setShowImport(v => !v)}>
            {showImport ? 'Đóng nhập sao kê' : 'Nhập CSV / Excel'}
          </button>
          <ManualTransaction onCreated={() => {
            setSelectedIds([]);
            setConfirmBulkDelete(false);
            setPage(1);
            onChanged();
          }} />
          <button type="button" className="btn" onClick={() => void handleExport()} disabled={exporting}>
            <Download size={15} aria-hidden="true" />
            <span>{exporting ? 'Đang xuất...' : 'Tải bảng kê CSV'}</span>
          </button>
          <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'spin-icon' : ''} aria-hidden="true" />
            <span>Làm mới</span>
          </button>
        </div>
      </header>
      {showImport && <StatementImport onChanged={() => { setPage(1); onChanged(); void load(); }} />}

      <section className="panel">
        {/* Primary Search & Quick Chips — 1 compact line on desktop, wraps cleanly on mobile */}
        <div className="panel-header">
          <div className="tx-filter-toolbar">
            <div className="input-with-action tx-filter-search">
              <Search size={14} className="input-leading-icon" aria-hidden="true" />
              <input
                type="search"
                className="input"
                style={{ paddingLeft: 32 }}
                aria-label="Tìm mã đơn, nội dung hoặc số tài khoản"
                placeholder="Tìm mã đơn, nội dung, số tài khoản..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
            </div>

            <div className="segmented" role="group" aria-label="Lọc chiều tiền">
              <button
                type="button"
                aria-pressed={txType === ''}
                className={txType === '' ? 'is-active' : ''}
                onClick={() => {
                  setTxType('');
                  setPage(1);
                }}
              >
                Tất cả
              </button>
              <button
                type="button"
                aria-pressed={txType === 'credit'}
                className={txType === 'credit' ? 'is-active' : ''}
                onClick={() => {
                  setTxType('credit');
                  setPage(1);
                }}
              >
                Tiền vào (+)
              </button>
              <button
                type="button"
                aria-pressed={txType === 'debit'}
                className={txType === 'debit' ? 'is-active' : ''}
                onClick={() => {
                  setTxType('debit');
                  setPage(1);
                }}
              >
                Tiền ra (-)
              </button>
            </div>

            <div className="chip-group" role="group" aria-label="Chọn nhanh thời gian">
              {periodChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className={`filter-chip${period === chip.key ? ' is-active' : ''}`}
                  aria-pressed={period === chip.key}
                  onClick={() => applyPeriod(chip.key)}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`btn btn-sm${showAdvancedFilters || advancedFilterCount > 0 ? ' is-copied-btn' : ''}`}
              aria-expanded={showAdvancedFilters}
              onClick={() => setShowAdvancedFilters((v) => !v)}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>
                Lọc thêm{advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}
              </span>
            </button>

            {hasFilters && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={resetFilters}>
                <X size={13} aria-hidden="true" />
                <span>Xoá bộ lọc</span>
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Advanced Filters */}
        {showAdvancedFilters && (
          <div className="filter-bar">
            <label className="filter-item">
              <span>Ngân hàng</span>
              <select
                className="select"
                value={bankCode}
                onChange={(e) => {
                  setBankCode(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Tất cả ngân hàng</option>
                <option value="CASH">Tiền mặt</option>
                {VIETQR_BANKS.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.shortName} ({b.code})
                  </option>
                ))}
              </select>
            </label>

            <label className="filter-item" style={{ minWidth: 136 }}>
              <span>Nguồn nhận</span>
              <select
                className="select"
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Mọi nguồn</option>
                <option value="webhook">Điện thoại</option>
                <option value="manual">Ghi tay</option>
                <option value="import">Sao kê</option>
                <option value="debt">Sổ vay nợ</option>
                <option value="email">Email ngân hàng</option>
              </select>
            </label>

            <label className="filter-item" style={{ minWidth: 146 }}>
              <span>Trạng thái báo đơn</span>
              <select
                className="select"
                value={whStatus}
                onChange={(e) => {
                  setWhStatus(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Mọi trạng thái</option>
                <option value="success">Đã báo đơn</option>
                <option value="pending">Đang chờ báo đơn</option>
                <option value="failed">Gửi lỗi</option>
                <option value="no_endpoint">Đã lưu sổ (chưa nối web)</option>
              </select>
            </label>

            <label className="filter-item" style={{ minWidth: 142 }}>
              <span>Từ ngày</span>
              <input
                type="date"
                className="input mono"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPeriod('custom');
                  setPage(1);
                }}
              />
            </label>

            <label className="filter-item" style={{ minWidth: 142 }}>
              <span>Đến ngày</span>
              <input
                type="date"
                className="input mono"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPeriod('custom');
                  setPage(1);
                }}
              />
            </label>
          </div>
        )}

        <TagFilters refresh={refreshTrigger} filter={tagId} mode={tagMode} onMode={mode => { setTagMode(mode); setPage(1); }} visibility={visibility} selected={selectedIds}
          onFilter={(tag, visible) => { setTagId(tag); setVisibility(visible); setPage(1); }}
          onChanged={() => { setSelectedIds([]); void load(); }} />

        {/* Subtotals Summary Strip */}
        {items.length > 0 && (
          <div
            style={{
              padding: '9px 18px',
              background: 'var(--bg-subtle)',
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              fontSize: '12.5px',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>
              Tìm thấy <strong className="mono">{total.toLocaleString('vi-VN')}</strong> giao dịch
            </span>
            <span>
              Thu chi trên trang này:{' '}
              <strong className="amount-credit">+{formatVND(pageSubtotals.credit)}</strong>
              {pageSubtotals.debit > 0 && (
                <>
                  {' · '}
                  <strong className="amount-debit">-{formatVND(pageSubtotals.debit)}</strong>
                </>
              )}
            </span>
          </div>
        )}

        {/* Bulk Action Strip */}
        {selectedIds.length > 0 && (
          <div
            style={{
              padding: '10px 18px',
              background: 'var(--brand-soft)',
              borderBottom: '1px solid var(--brand-border)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ fontSize: '13px', color: 'var(--brand-ink)' }}>
              Đã chọn <span className="mono">{selectedIds.length}</span> giao dịch
            </strong>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={bulkBusy}
                onClick={() => void handleBulkRetry()}
              >
                <RotateCw size={13} aria-hidden="true" />
                <span>Gửi báo đơn lại</span>
              </button>

              {!confirmBulkDelete ? (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  disabled={bulkBusy}
                  onClick={() => setConfirmBulkDelete(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Xoá mục chọn</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkDelete()}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Chắc chắn xoá {selectedIds.length} GD?</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={bulkBusy}
                    onClick={() => setConfirmBulkDelete(false)}
                  >
                    Huỷ
                  </button>
                </>
              )}

              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setSelectedIds([]);
                  setConfirmBulkDelete(false);
                }}
              >
                Bỏ chọn
              </button>
            </div>
          </div>
        )}

        {loading && !items.length ? (
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="skeleton" style={{ height: 40 }} />
            <div className="skeleton" style={{ height: 40 }} />
            <div className="skeleton" style={{ height: 40 }} />
            <div className="skeleton" style={{ height: 40 }} />
          </div>
        ) : !items.length ? (
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <ListFilter size={20} />
            </div>
            <h3>{hasFilters ? 'Không có giao dịch nào khớp bộ lọc' : 'Chưa có giao dịch nào trong sổ'}</h3>
            <p>
              {hasFilters
                ? 'Hãy thử xoá từ khoá tìm kiếm hoặc chọn khoảng thời gian rộng hơn.'
                : 'Các giao dịch nhận từ điện thoại và Email ngân hàng sẽ tự động xuất hiện ở đây.'}
            </p>
            {hasFilters && (
              <button type="button" className="btn" onClick={resetFilters}>
                <X size={14} aria-hidden="true" />
                <span>Xem lại toàn bộ giao dịch</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile Activity Rows */}
            <div className="mobile-tx-list">
              {items.map((tx) => {
                const dt = formatShortDateTime(tx.transaction_date);
                const checked = selectedIds.includes(tx.id);
                return (
                  <div
                    key={tx.id}
                    role="button"
                    tabIndex={0}
                    className={`mobile-tx-item${checked ? ' is-selected' : ''}`}
                    onClick={() => onInspectTransaction(tx.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onInspectTransaction(tx.id);
                      }
                    }}
                  >
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      style={{ paddingTop: 2 }}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Chọn giao dịch #${tx.id}`}
                        checked={checked}
                        onChange={(e) => {
                          setConfirmBulkDelete(false);
                          if (e.target.checked) setSelectedIds((prev) => [...prev, tx.id]);
                          else setSelectedIds((prev) => prev.filter((id) => id !== tx.id));
                        }}
                      />
                    </div>

                    <div className="mobile-tx-left">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                        <BankBadge code={tx.bank_code} name={tx.bank_name} />
                        {tx.order_id && <CopyChip value={tx.order_id} label="mã đơn" stopPropagation />}
                      </div>
                      <TagBadges tx={tx} />
                      <div className="mobile-tx-desc">{tx.description || 'Không có nội dung'}</div>
                      <div className="mobile-tx-meta mono">
                        <span>{dt.time.slice(0, 5)} · {dt.date}</span>
                        {tx.account_number && <span>· {tx.account_number}</span>}
                      </div>
                    </div>

                    <div className="mobile-tx-right">
                      <span
                        className={tx.transaction_type === 'debit' ? 'amount-debit' : 'amount-credit'}
                        style={{ fontSize: '15px' }}
                      >
                        {tx.transaction_type === 'debit' ? '-' : '+'}
                        {formatVND(tx.amount)}
                      </span>
                      <StatusBadge status={tx.webhook_status} />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Ledger Table */}
            <div className="table-wrap desktop-table-only">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 38 }}>
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả giao dịch trong trang"
                        checked={allChecked}
                        onChange={(e) => {
                          setConfirmBulkDelete(false);
                          if (e.target.checked) {
                            setSelectedIds(items.map((t) => t.id));
                          } else {
                            setSelectedIds([]);
                          }
                        }}
                      />
                    </th>
                    <th>Thời gian</th>
                    <th>Ngân hàng</th>
                    <th>Số tài khoản</th>
                    <th>Mã đơn &amp; Nội dung chuyển khoản</th>
                    <th className="align-right">Số tiền</th>
                    <th>Nguồn</th>
                    {showStatus && <th>Trạng thái</th>}
                  </tr>
                </thead>
                <tbody>
                  {items.map((tx) => {
                    const dt = formatShortDateTime(tx.transaction_date);
                    const checked = selectedIds.includes(tx.id);
                    return (
                      <tr
                        key={tx.id}
                        className={`clickable${checked ? ' is-selected' : ''}`}
                        tabIndex={0}
                        aria-label={`Giao dịch #${tx.id} ${tx.bank_name} ${formatVND(tx.amount)}`}
                        onClick={() => onInspectTransaction(tx.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onInspectTransaction(tx.id);
                          }
                        }}
                      >
                        <td
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Chọn giao dịch #${tx.id}`}
                            checked={checked}
                            onChange={(e) => {
                              setConfirmBulkDelete(false);
                              if (e.target.checked) setSelectedIds((prev) => [...prev, tx.id]);
                              else setSelectedIds((prev) => prev.filter((id) => id !== tx.id));
                            }}
                          />
                        </td>
                        <td className="mono" style={{ fontSize: '12.5px' }}>
                          <div>{dt.date}</div>
                          <div style={{ color: 'var(--ink-muted)' }}>{dt.time}</div>
                        </td>
                        <td>
                          <BankBadge code={tx.bank_code} name={tx.bank_name} />
                        </td>
                        <td>
                          {tx.account_number ? (
                            <CopyChip
                              value={tx.account_number}
                              label="số tài khoản"
                              className="code-chip-neutral"
                              stopPropagation
                            />
                          ) : (
                            <span className="mono">—</span>
                          )}
                        </td>
                        <td style={{ maxWidth: 360 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            {tx.order_id && <CopyChip value={tx.order_id} label="mã đơn" stopPropagation />}
                            <span
                              title={tx.description || undefined}
                              style={{
                                color: 'var(--ink-secondary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                maxWidth: 250,
                              }}
                            >
                              {tx.description || '—'}
                            </span>
                            <TagBadges tx={tx} />
                          </div>
                        </td>
                        <td className="align-right">
                          <span className={tx.transaction_type === 'debit' ? 'amount-debit' : 'amount-credit'}>
                            {tx.transaction_type === 'debit' ? '-' : '+'}
                            {formatVND(tx.amount)}
                          </span>
                        </td>
                        <td>
                          <span className="badge badge-neutral">
                            {transactionSourceLabel(tx.source)}
                          </span>
                        </td>
                        {showStatus && <td><StatusBadge status={tx.webhook_status} /></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination */}
        {total > 0 && (
          <div
            style={{
              flexWrap: 'wrap', gap: 8,
              padding: '12px 18px',
              borderTop: '1px solid var(--border-subtle)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: 'var(--bg-subtle)',
            }}
          >
            <label>Số dòng mỗi trang{' '}
              <select className="select" style={{ width: 'auto' }} value={pageSize} onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
                setSelectedIds([]);
                setConfirmBulkDelete(false);
              }}>
                {[10, 30, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <span style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }} className="tabular">
              Trang <strong className="mono">{page}</strong> / <span className="mono">{totalPages}</span>
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>Trước</span>
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <span>Sau</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
