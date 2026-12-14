import React, { createContext, useContext, useState } from 'react';
import { ChevronDown, ChevronUp, GripVertical, X } from 'lucide-react';
import {
  defaults,
  enabled,
  modules,
  moduleIds,
  isPinnedPage,
  menuPages,
  salesNavMenu,
  pages,
  visibleShortcuts,
  widgets,
  type Page,
  type Preferences,
} from '../../shared/preferences';
import { requestJson } from '../api';
import { useToast } from './Toast';

export const PreferencesContext = createContext({ prefs: defaults, update: (_prefs: Preferences) => {}, labels: pages });

const sections = [
  ['menu', 'Menu'],
  ['features', 'Tính năng'],
  ['overview', 'Tổng quan'],
  ['shortcuts', 'Lối tắt'],
] as const;
type Section = (typeof sections)[number][0];

function move<T>(items: T[], from: number, to: number) {
  const next = [...items];
  if (from >= 0 && from < next.length && to >= 0 && to < next.length) {
    next.splice(to, 0, ...next.splice(from, 1));
  }
  return next;
}
function Arrows({
  index,
  size,
  label,
  onMove,
}: {
  index: number;
  size: number;
  label: string;
  onMove: (i: number) => void;
}) {
  return (
    <div className="ledger-actions">
      <button
        type="button"
        className="btn btn-sm"
        aria-label={`Đưa ${label} lên`}
        disabled={!index}
        onClick={() => onMove(index - 1)}
      >
        <ChevronUp size={16} />
      </button>
      <button
        type="button"
        className="btn btn-sm"
        aria-label={`Đưa ${label} xuống`}
        disabled={index === size - 1}
        onClick={() => onMove(index + 1)}
      >
        <ChevronDown size={16} />
      </button>
    </div>
  );
}

export function PreferencesPanel({
  dashboardOnly = false,
  focusShortcuts = false,
  close,
}: {
  dashboardOnly?: boolean;
  focusShortcuts?: boolean;
  close?: () => void;
}) {
  const { prefs, update, labels } = useContext(PreferencesContext);
  const initial = dashboardOnly ? 'overview' : focusShortcuts ? 'shortcuts' : 'menu';
  const [section, setSection] = useState<Section>(initial);
  React.useEffect(() => setSection(initial), [initial]);
  const [draft, setDraft] = useState(prefs);
  const [width, setWidth] = useState(375);
  const heading = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    // The shop header and settings tabs can push every switch below the
    // sticky mobile save bar. Start at the editor, not the top of the shop.
    if (focusShortcuts || window.matchMedia?.('(max-width: 780px)').matches) {
      heading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [focusShortcuts]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(-1);
  const { notify } = useToast();
  const layout = draft.dashboard_layout;
  const shortcuts = draft.mobile_quick_nav;
  const setLayout = (value: Preferences['dashboard_layout']) => setDraft({ ...draft, dashboard_layout: value });
  const setShortcuts = (items: Preferences['mobile_quick_nav']) => setDraft({ ...draft, mobile_quick_nav: items });
  const disabled = prefs.enabled_modules.filter((id) => !enabled(draft, id));
  const menu = draft.nav_menu ?? defaults.nav_menu;
  const setMenu = (nav_menu: Preferences['nav_menu']) => setDraft({ ...draft, nav_menu });
  const visible = menuPages(draft);
  const choices = visible.filter((id) => !shortcuts.some((s) => s.id === id));
  async function save() {
    if (
      disabled.length &&
      !window.confirm('Tạm dừng ' + disabled.map((id) => modules[id][0]).join(', ') + '? Dữ liệu vẫn được giữ.')
    )
      return;
    setBusy(true);
    try {
      const next = await requestJson<Preferences>('/api/preferences', {
        method: 'PUT',
        body: JSON.stringify(draft),
      });
      update(next);
      setDraft(next);
      notify('Đã lưu tùy chỉnh.');
      close?.();
    } catch (e) {
      notify((e as Error).message, 'error');
      try {
        update(await requestJson<Preferences>('/api/preferences'));
      } catch {
        /* keep editor for retry */
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel panel-body ledger-panel">
      {!dashboardOnly && (
        <div ref={heading} className="segmented prefs-sections" role="group" aria-label="Giao diện và tính năng">
          {sections.map(([key, name]) => (
            <button
              type="button"
              key={key}
              className={section === key ? 'is-active' : ''}
              aria-pressed={section === key}
              onClick={() => setSection(key)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {section === 'menu' && (
        <>
          <h2>Hiện trên menu</h2>
          <p className="panel-sub">
            Áp dụng cho thanh bên và menu điện thoại của mọi quản trị viên. Ẩn một mục sẽ ẩn cả lối tắt,
            không dừng nhận tiền hay gửi webhook. Mở mục đã ẩn ở Cài đặt → Nâng cao.
          </p>
          <div className="ledger-actions">
            <button type="button" className="btn btn-sm" onClick={() => setMenu(salesNavMenu())}>
              Bán hàng gọn
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setMenu(defaults.nav_menu)}>
              Menu mặc định
            </button>
          </div>
          <div className="prefs-menu-grid">
            <div className="prefs-menu-list">
              {menu.order.map((id, i) => {
                const pinned = isPinnedPage(id);
                const off = !enabled(draft, id);
                return (
                  <div className="prefs-row" key={id} data-page={id}>
                    <label>
                      <input
                        type="checkbox"
                        role="switch"
                        className="prefs-switch"
                        aria-label={`Hiện ${labels[id]} trên menu`}
                        disabled={pinned || off}
                        checked={visible.includes(id)}
                        onChange={(e) => setMenu({
                          ...menu,
                          hidden: e.target.checked ? menu.hidden.filter((v) => v !== id) : [...menu.hidden, id],
                        })}
                      />
                      <span>
                        {labels[id]}
                        {pinned && <small>Luôn hiện</small>}
                        {off && <small>Đang tắt · Bật ở mục Tính năng</small>}
                      </span>
                    </label>
                    <Arrows
                      index={i}
                      size={menu.order.length}
                      label={labels[id]}
                      onMove={(to) => setMenu({ ...menu, order: move(menu.order, i, to) })}
                    />
                  </div>
                );
              })}
            </div>
            <div className="prefs-menu-preview">
              <strong aria-live="polite">Xem trước · {visible.length} mục</strong>
              <ol aria-label="Xem trước menu">
                {visible.map((id) => <li key={id}>{labels[id]}</li>)}
              </ol>
              <p className="panel-sub">
                Thanh dưới điện thoại giữ thứ tự riêng. Để đổi, chọn Lối tắt.
              </p>
            </div>
          </div>
        </>
      )}
      {section === 'features' && (
        <>
          <h2>Quản lý tính năng</h2>
          <p className="panel-sub">
            Áp dụng cho các thiết bị quản trị của cửa hàng. Tắt tính năng sẽ tạm ẩn cả lối tắt liên quan.
          </p>
          {moduleIds.map((id) => (
            <label className="prefs-row" key={id}>
              <input
                type="checkbox"
                aria-label={modules[id][0]}
                role="switch"
                className="prefs-switch"
                checked={enabled(draft, id)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    enabled_modules: e.target.checked
                      ? [...draft.enabled_modules, id]
                      : draft.enabled_modules.filter((m) => m !== id),
                  })
                }
              />
              <span>
                <strong>{modules[id][0]}</strong>
                <small>{modules[id][1]}</small>
                {enabled(draft, id) && menu.hidden.includes(id) && <small>Đang ẩn trên menu. Chọn Menu để hiện lại.</small>}
              </span>
            </label>
          ))}
        </>
      )}
      {section === 'overview' && (
        <>
          <h2>Bố cục Tổng quan</h2>
          <p className="panel-sub">Kéo hoặc dùng mũi tên để sắp xếp. Bỏ dấu chọn để ẩn một khối.</p>
          {layout.order.map((id, i) => (
            <div
              className="prefs-row"
              key={id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', id);
                setDrag(i);
              }}
              onDragEnd={() => setDrag(-1)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                setLayout({ ...layout, order: move(layout.order, drag, i) });
                setDrag(-1);
              }}
            >
              <GripVertical size={16} />
              <label>
                <input
                  type="checkbox"
                  checked={!layout.hidden.includes(id)}
                  onChange={(e) =>
                    setLayout({
                      ...layout,
                      hidden: e.target.checked ? layout.hidden.filter((v) => v !== id) : [...layout.hidden, id],
                    })
                  }
                />{' '}
                {widgets[id]}
              </label>
              <Arrows
                index={i}
                size={layout.order.length}
                label={widgets[id]}
                onMove={(to) => setLayout({ ...layout, order: move(layout.order, i, to) })}
              />
            </div>
          ))}
          <div className="prefs-preview" aria-label="Xem trước thứ tự">
            {layout.order
              .filter((id) => !layout.hidden.includes(id))
              .map((id) => (
                <span key={id}>{widgets[id]}</span>
              ))}
            {layout.order.length === layout.hidden.length && <span>Đã ẩn tất cả khối</span>}
          </div>
          <button type="button" className="btn btn-sm" onClick={() => setLayout(defaults.dashboard_layout)}>
            Bố cục mặc định
          </button>
        </>
      )}
      {section === 'shortcuts' && (
        <>
          <h2>Menu nhanh trên điện thoại</h2>
          <p className="panel-sub">Chọn tối đa 4 lối tắt. Menu luôn hiển thị để bạn quay lại Cài đặt.</p>
          {shortcuts.map((item, i) => (
            <div key={item.id} className="prefs-row">
              <label>
                {pages[item.id]}
                {!visible.includes(item.id) && ' · tạm ẩn'}
                <input
                  className="input"
                  maxLength={14}
                  value={item.alias}
                  placeholder={pages[item.id]}
                  onChange={(e) =>
                    setShortcuts(shortcuts.map((s) => (s.id === item.id ? { ...s, alias: e.target.value } : s)))
                  }
                />
              </label>
              <Arrows
                index={i}
                size={shortcuts.length}
                label={pages[item.id]}
                onMove={(to) => setShortcuts(move(shortcuts, i, to))}
              />
              <button
                type="button"
                className="btn btn-sm"
                aria-label={`Bỏ ${pages[item.id]}`}
                disabled={shortcuts.length < 2}
                onClick={() => setShortcuts(shortcuts.filter((s) => s.id !== item.id))}
              >
                <X size={15} />
              </button>
            </div>
          ))}
          {shortcuts.length < 4 && (
            <select
              className="select"
              value=""
              aria-label="Thêm lối tắt"
              onChange={(e) => {
                if (e.target.value) setShortcuts([...shortcuts, { id: e.target.value as Page, alias: '' }]);
              }}
            >
              <option value="">Thêm lối tắt…</option>
              {choices.map((id) => (
                <option value={id} key={id}>
                  {pages[id]}
                </option>
              ))}
            </select>
          )}
          <div className="ledger-actions" role="group" aria-label="Chiều rộng xem trước">
            {[320, 375, 430].map((size) => (
              <button
                key={size}
                type="button"
                className={width === size ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                aria-pressed={width === size}
                onClick={() => setWidth(size)}
              >
                {size} px
              </button>
            ))}
          </div>
          <div className="ledger-scroll">
            <div
              className="prefs-preview mobile-preview"
              style={{ width }}
              aria-label="Xem trước thanh điều hướng"
            >
              {visibleShortcuts(draft).map((item) => (
                <span key={item.id}>{item.alias.trim() || pages[item.id]}</span>
              ))}
              <span>Menu</span>
            </div>
          </div>
          <button className="btn btn-sm" type="button" onClick={() => setShortcuts(defaults.mobile_quick_nav)}>
            Lối tắt mặc định
          </button>
        </>
      )}
      {prefs.revision !== draft.revision && (
        <p role="alert">Cấu hình đã thay đổi trên thiết bị khác. Chọn Hủy để tải lại.</p>
      )}
      <div className="sticky-save-bar prefs-save">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void save()}
          disabled={busy || prefs.revision !== draft.revision}
        >
          Lưu tùy chỉnh
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            setDraft(prefs);
            close?.();
          }}
        >
          Hủy
        </button>
      </div>
    </section>
  );
}
