// Keep declaration order aligned with the original sidebar for existing stores.
export const pages = {
  dashboard: 'Tổng quan',
  orders: 'Link thu',
  vietqr: 'VietQR',
  qrdisplay: 'QR Quầy',
  billing: 'Hoá đơn',
  voice: 'Loa đọc',
  transactions: 'Sổ GD',
  inbound: 'Nhận tin',
  mailbox: 'Hộp thư',
  debts: 'Vay nợ',
  webhooks: 'Báo đơn',
  creditcards: 'Thẻ tín dụng',
  precious: 'Sổ tài sản',
  settings: 'Cài đặt',
  parser: 'Tách tin',
  mcp: 'Trợ lý AI',
};
export const modules = {
  debts: ['Sổ vay nợ', 'Tạm dừng trang vay nợ, API và lệnh vay nợ Telegram. Các bút toán vẫn ở sổ giao dịch.'],
  voice: ['Loa đọc tiền về', 'Dừng chuông và giọng đọc trên trang quản trị. Thu ngân có cài đặt riêng.'],
  billing: ['In hoá đơn', 'Ẩn trang in và nút in từ giao dịch. Giữ mẫu hoá đơn.'],
  qrdisplay: ['QR tại quầy', 'Ẩn màn hình QR tại quầy. VietQR và link thu tiền vẫn hoạt động.'],
  creditcards: ['Thẻ tín dụng', 'Theo dõi hạn mức, dư nợ và trả góp. Tắt để tạm dừng truy cập, không xóa dữ liệu.'],
  precious: ['Sổ tài sản', 'Ghi chép vàng, bạc và ngoại tệ. Tắt để tạm dừng truy cập, không xóa dữ liệu.'],
};
export const widgets = {
  guide: 'Hướng dẫn thiết lập',
  metrics: 'Thu chi hôm nay',
  accounts: 'Số dư theo tài khoản',
  cashflow: 'Biểu đồ 7 ngày',
  recent: 'Giao dịch gần đây',
};
export type ModuleId = keyof typeof modules;
export type Widget = keyof typeof widgets;
export type Page = keyof typeof pages;
export type Shortcut = { id: Page; alias: string };
export type Preferences = {
  revision: string;
  enabled_modules: ModuleId[];
  nav_menu: { order: Page[]; hidden: Page[] };
  dashboard_layout: { order: Widget[]; hidden: Widget[] };
  mobile_quick_nav: Shortcut[];
};

export const moduleIds = Object.keys(modules) as ModuleId[];
export const widgetIds = Object.keys(widgets) as Widget[];
export const pageIds = Object.keys(pages) as Page[];
export const defaults: Preferences = {
  revision: '',
  // New modules require explicit opt-in, including on a fresh installation.
  enabled_modules: ['debts', 'voice', 'billing', 'qrdisplay'],
  nav_menu: { order: pageIds, hidden: [] },
  dashboard_layout: { order: widgetIds, hidden: [] },
  mobile_quick_nav: (['dashboard', 'transactions', 'qrdisplay', 'billing'] as Page[]).map((id) => ({
    id,
    alias: '',
  })),
};

export function isPinnedPage(id: Page): boolean {
  return id === 'dashboard' || id === 'settings';
}

export function salesNavMenu(): Preferences['nav_menu'] {
  const visible: Page[] = ['dashboard', 'transactions', 'orders', 'settings'];
  const hidden = pageIds.filter((id) => !visible.includes(id));
  return { order: [...visible, ...hidden], hidden };
}

export function normalizePreferences(input: unknown): Preferences {
  const raw = (input || {}) as Partial<Preferences>;
  function ids<T extends string>(list: unknown, allowed: T[], fallback: T[]) {
    return Array.isArray(list) ? ([...new Set(list.filter((id) => allowed.includes(id)))] as T[]) : fallback;
  }
  const order = ids(raw.dashboard_layout?.order, widgetIds, []);
  const menuOrder = ids(raw.nav_menu?.order, pageIds, []);
  const shortcuts: Shortcut[] = [];
  if (Array.isArray(raw.mobile_quick_nav)) {
    for (const item of raw.mobile_quick_nav) {
      if (!item || !pageIds.includes(item.id) || shortcuts.some((s) => s.id === item.id)) continue;
      shortcuts.push({
        id: item.id,
        alias: typeof item.alias === 'string' ? item.alias.trim().replace(/\s+/g, ' ').slice(0, 14) : '',
      });
      if (shortcuts.length === 4) break;
    }
  }
  return {
    revision: typeof raw.revision === 'string' ? raw.revision : '',
    enabled_modules: ids(raw.enabled_modules, moduleIds, defaults.enabled_modules),
    nav_menu: {
      order: [...menuOrder, ...pageIds.filter((id) => !menuOrder.includes(id))],
      hidden: ids(raw.nav_menu?.hidden, pageIds, []).filter((id) => !isPinnedPage(id)),
    },
    dashboard_layout: {
      order: [...order, ...widgetIds.filter((id) => !order.includes(id))],
      hidden: ids(raw.dashboard_layout?.hidden, widgetIds, []),
    },
    mobile_quick_nav: shortcuts.length ? shortcuts : defaults.mobile_quick_nav,
  };
}

export function enabled(prefs: Preferences, id: string): boolean {
  return !Object.hasOwn(modules, id) || prefs.enabled_modules.includes(id as ModuleId);
}

// Menu visibility is a presentation preference, not a module or permission gate.
export function menuPages(prefs: Preferences): Page[] {
  const menu = prefs.nav_menu ?? defaults.nav_menu;
  return menu.order.filter((id) => enabled(prefs, id) && (isPinnedPage(id) || !menu.hidden.includes(id)));
}

export function visibleShortcuts(prefs: Preferences) {
  // Retain aliases and positions so temporarily hidden items can be restored.
  const visible = menuPages(prefs);
  const items = prefs.mobile_quick_nav.filter((item) => visible.includes(item.id));
  return items.length ? items : defaults.mobile_quick_nav.slice(0, 1);
}
