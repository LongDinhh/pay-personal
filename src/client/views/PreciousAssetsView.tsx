import React, { useEffect, useState } from 'react';
import { Coins, Pencil, Trash2 } from 'lucide-react';
import {
  assetLabels, assetUnits, holdingValue, maxHoldings, parseHolding,
  type AssetType, type PreciousBook, type PreciousHolding,
} from '../../shared/precious-assets';
import { requestJson } from '../api';
import { useToast } from '../components/Toast';

const url = '/api/precious';
const empty: PreciousHolding = { asset_type: 'gold', unit: 'chỉ', quantity: '', unit_price: '' };
const money = (value: bigint) => value.toLocaleString('vi-VN') + ' ₫';
const title = (item: PreciousHolding) =>
  `${assetLabels[item.asset_type]} · ${item.quantity.replace('.', ',')} ${item.unit}`;

export default function PreciousAssetsView() {
  const [book, setBook] = useState<PreciousBook>();
  const [draft, setDraft] = useState(empty);
  const [index, setIndex] = useState<number | null>(null);
  const kindField = React.useRef<HTMLSelectElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const { notify } = useToast();

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    requestJson<PreciousBook>(url, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          setBook(value);
          setDraft(empty);
          setIndex(null);
        }
      })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [reload]);

  function resetForm() {
    setIndex(null);
    setDraft(empty);
    setError('');
  }
  async function save(holdings: PreciousHolding[], message: string) {
    if (!book || busy) return;
    setBusy(true);
    setError('');
    try {
      setBook(await requestJson<PreciousBook>(url, {
        method: 'PUT', body: JSON.stringify({ revision: book.revision, holdings }),
      }));
      resetForm();
      notify(message);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!book || busy) return;
    try {
      const holding = parseHolding(draft);
      const next = book.holdings.slice();
      next[index ?? next.length] = holding;
      void save(next, index === null ? 'Đã thêm tài sản.' : 'Đã cập nhật tài sản.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    if (index !== null) kindField.current?.focus();
  }, [index]);

  let preview = '';
  if (draft.quantity && draft.unit_price) {
    try { preview = money(holdingValue(parseHolding(draft))); }
    catch { /* Show validation when the user submits. */ }
  }
  const rows = book?.holdings ?? [];
  const full = rows.length >= maxHoldings && index === null;
  return (
    <section className="panel panel-body ledger-panel" aria-busy={busy}>
      <h2><Coins size={18} /> Vàng, bạc &amp; ngoại tệ</h2>
      <p className="panel-sub">
        Ghi số lượng đang giữ và giá tự nhập. Không lấy giá thị trường, không tạo giao dịch thu chi.
        Sổ này không nằm trong bản sao lưu sổ giao dịch.
      </p>
      {error && <div className="ledger-actions" role="alert">
        <span>{error}</span>
        <button className="btn btn-sm" type="button" disabled={busy}
          onClick={() => setReload((n) => n + 1)}>Tải lại sổ</button>
      </div>}
      {!book && busy && <p role="status">Đang tải sổ…</p>}
      {book && <>
        <div className="prefs-preview">
          <small>Tổng giá trị theo đơn giá đã nhập</small>
          <strong>{money(rows.reduce((sum, item) => sum + holdingValue(item), 0n))}</strong>
        </div>
        <form onSubmit={submit}>
          <fieldset disabled={busy || full} style={{ minWidth: 0 }}>
            <legend>{index === null ? 'Thêm tài sản' : `Sửa dòng ${index + 1}`}</legend>
            <div className="ledger-fields">
              <label>Loại tài sản
                <select ref={kindField} className="select" value={draft.asset_type} onChange={(e) => {
                  const type = e.target.value as AssetType;
                  setDraft({ ...empty, asset_type: type, unit: assetUnits[type][0] });
                }}>
                  {Object.entries(assetLabels).map(([value, label]) =>
                    <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Đơn vị
                <select className="select" value={draft.unit}
                  onChange={(e) => setDraft({ ...draft, unit: e.target.value, unit_price: '' })}>
                  {assetUnits[draft.asset_type].map((unit) => <option key={unit}>{unit}</option>)}
                </select>
              </label>
              <label>Số lượng
                <input className="input" required inputMode="decimal" value={draft.quantity}
                  placeholder="Ví dụ: 1,5"
                  onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} />
              </label>
              <label>Đơn giá (₫/{draft.unit})
                <input className="input" required inputMode="numeric" value={draft.unit_price}
                  placeholder="Nhập số đồng"
                  onChange={(e) => setDraft({ ...draft, unit_price: e.target.value })} />
              </label>
            </div>
            <p className="field-hint">Không dùng dấu tách hàng nghìn. Số lượng có thể dùng dấu phẩy thập phân.</p>
            <div className="ledger-actions">
              <button className="btn btn-primary" type="submit">{index === null ? 'Thêm vào sổ' : 'Lưu thay đổi'}</button>
              {index !== null && <button className="btn" type="button" onClick={resetForm}>Hủy sửa</button>}
              <output aria-live="polite">{preview}</output>
            </div>
          </fieldset>
        </form>
        {full && <p className="panel-sub">Sổ đã đủ {maxHoldings} dòng. Bạn vẫn có thể sửa hoặc xóa từng dòng.</p>}
        {!rows.length && <p className="panel-sub">Chưa có tài sản nào.</p>}
        {rows.map((item, i) => (
          <div key={i} className="prefs-row">
            <span>
              <strong>{title(item)}</strong>
              <small>{money(BigInt(item.unit_price))}/{item.unit} · {money(holdingValue(item))}</small>
            </span>
            <div className="ledger-actions">
              <button className="btn btn-sm" type="button" disabled={busy || index !== null}
                aria-label={`Sửa dòng ${i + 1}: ${title(item)}`} onClick={() => {
                  setIndex(i);
                  setError('');
                  setDraft(item);
                }}><Pencil size={15} /></button>
              <button className="btn btn-sm btn-danger" type="button" disabled={busy || index !== null}
                aria-label={`Xóa dòng ${i + 1}: ${title(item)}`} onClick={() => {
                  if (window.confirm(`Xóa dòng ${i + 1}: ${title(item)} (${money(holdingValue(item))})?`)) {
                    void save(rows.filter((_, j) => j !== i), 'Đã xóa dòng tài sản.');
                  }
                }}><Trash2 size={15} /></button>
            </div>
          </div>
        ))}
      </>}
    </section>
  );
}
