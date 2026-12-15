/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Clock3, Hand, Search, Webhook } from 'lucide-react';
import { CopyButton } from '../components/Toast';
import { GuideArticle } from './GuideArticle';
import './integration-guides.css';

const payment = 'Cổng thanh toán';
const manual = 'Chỉ đọc';
const alerts = 'Liên kết & thông báo';
const developer = 'Lập trình';
const groups = [payment, manual, alerts, developer];
const flowIcons: Record<string, typeof Webhook> = {
  woocommerce: Webhook, ezyplatform: Webhook, botble: Clock3, learnpress: Clock3, nukeviet: Hand,
};
const readOnly = 'Dòng lệnh · Chỉ đọc tại shop';
const local = 'Webhook · Đã thử cục bộ';

// Keep the discovery metadata small. Each article is its own lazy Vite chunk.
export const guides = [
  [payment, 'woocommerce', 'WooCommerce', 'Webhook có chữ ký · Bản thử', 'Cài cổng VietQR cho WordPress. Khi nhận đủ tiền, WooCommerce cập nhật đơn.'],
  [payment, 'learnpress', 'LearnPress', 'Theo lịch WP-Cron · Bản thử', 'Thu học phí một lần. WordPress kiểm tra khoản thu để mở khóa học.'],
  [payment, 'nukeviet', 'NukeViet Shops', 'Khách kiểm tra · Bản thử', 'Khách đăng nhập, mở VietQR rồi quay lại Wallet để kiểm tra thanh toán.'],
  [payment, 'botble', 'Botble CMS · Shofy', 'Theo lịch Artisan · Bản thử', 'Cần đặt lịch đối soát trên máy chủ. Chưa thử trên shop có bản quyền.'],
  [payment, 'ezyplatform', 'EzyPlatform', 'Webhook SePay · Đã thử cục bộ', 'Dùng dịch vụ SePay của EzyPayment. Chưa có plugin Pay Personal riêng.'],
  [manual, 'haravan', 'Haravan', readOnly, 'Tạo link thu tiền rồi đối soát đơn Haravan.'],
  [manual, 'sapo', 'Sapo Web', readOnly, 'Kiểm tra khoản thu trước khi xác nhận tại Sapo.'],
  [manual, 'shopify', 'Shopify', readOnly, 'Tra cứu đơn chuyển khoản qua Admin GraphQL.'],
  [manual, 'callio', 'Callio', readOnly, 'Lọc đơn VND theo trường do shop quản lý.'],
  [manual, 'hostbill', 'HostBill', 'Dòng lệnh · Chỉ đọc hóa đơn', 'Đối chiếu khoản thu, không tự ghi nhận thanh toán.'],
  [alerts, 'public-checkout', 'Trang thanh toán VietQR', 'Dành cho khách và chủ shop', 'Tải ảnh QR, kiểm tra tiền nhận và quay lại đơn khi chỉ dùng một điện thoại.'],
  [alerts, 'ladipage', 'LadiPage Ecom Store', local, 'Gửi một lần khoản thu đúng mã đơn cho cửa hàng.'],
  [alerts, 'telegram', 'Telegram', 'Bot có sẵn', 'Gửi tin giao dịch tới đúng cuộc trò chuyện.'],
  [alerts, 'lark', 'Lark Custom Bot', local, 'Chọn tài khoản, nhóm và có chia sẻ số dư hay không.'],
  [alerts, 'google-sheets', 'Google Sheets', 'Apps Script · Mẫu thử', 'Thử ghi dữ liệu giả vào bảng tính riêng.'],
  [alerts, 'mobile', 'Ứng dụng di động', 'PWA · Web Push', 'Cài trên màn hình chính và quản lý thông báo.'],
  [developer, 'webhook', 'Webhook gửi ra', 'Có sẵn', 'Định dạng, xác thực và theo dõi lần gửi.'],
  [developer, 'laravel', 'Laravel', 'Bộ nhận có chữ ký', 'Nhận thông báo trên ứng dụng Laravel.'],
  [developer, 'php-mysql', 'PHP + MySQL', 'Bộ nhận có chữ ký', 'Xác thực và lưu biên nhận, không tự cập nhật đơn.'],
].map(([group, slug, title, status, summary]) => ({ group, slug, title, status, summary }));

const articles: Partial<Record<string, () => Promise<string>>> = import.meta.glob<string>(
  ['../../../docs/integrations/*.md', '!../../../docs/integrations/README.md'],
  { query: '?raw', import: 'default' },
);

export function loadGuide(slug: string) {
  const load = articles['../../../docs/integrations/' + slug + '.md'];
  return load && guides.some(g => g.slug === slug) ? load() : Promise.reject(new Error('Không tìm thấy hướng dẫn.'));
}

function normalize(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[-_]+/g, '');
}

export function filterGuides(query: string, group = '') {
  const terms = normalize(query.trim()).split(/\s+/);
  return guides.filter(g => {
    if (group && g.group !== group) return false;
    const index = normalize([g.title, g.slug, g.status, g.summary, g.group].join(' '));
    return terms.every(term => index.includes(term));
  });
}

export function GuideIndex() {
  const [query, setQuery] = useState('');
  const [selected, setGroup] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const filtered = filterGuides(query, selected);
  function reset() {
    setQuery('');
    setGroup('');
    search.current?.focus();
  }
  return <>
    <header className="page-header">
      <div>
        <h1>Hướng dẫn tích hợp</h1>
        <p>Chọn nền tảng để xem cách cài đặt, thử một đơn và xử lý lỗi.</p>
      </div>
      <label className="guide-search">
        <Search size={16} aria-hidden="true" />
        <input ref={search} type="search" className="input" aria-label="Tìm hướng dẫn" placeholder="Tìm WooCommerce, VietQR…"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </header>
    <div className="guide-filters" role="group" aria-label="Lọc theo nhu cầu">
      {['', ...groups].map(value => <button type="button" key={value} aria-pressed={selected === value}
        onClick={() => setGroup(value)}>{value || 'Tất cả'}</button>)}
    </div>
    <div className="guide-results">
      <span role="status">{filtered.length ? filtered.length + ' hướng dẫn' : 'Không có kết quả. Thử tìm theo tên nền tảng.'}</span>
      {(selected || query) && <button type="button" className="link-btn" onClick={reset}>Xóa bộ lọc</button>}
    </div>
    {groups.map(group => {
      const entries = filtered.filter(g => g.group === group);
      return entries.length > 0 && <section key={group} className="guide-group">
        <h2>{group}{!selected && <span>{entries.length}</span>}</h2>
        {group === manual && <p>Công cụ chỉ đọc không tự xác nhận đơn. Kiểm tra khoản thu rồi cập nhật tại cửa hàng.</p>}
        <div className="guide-cards">
          {entries.map(g => {
            const Icon = flowIcons[g.slug];
            return <a className="guide-card" href={'#webhooks?guide=' + g.slug} key={g.slug}>
              <strong>{g.title}<ChevronRight size={16} aria-hidden="true" /></strong>
              <span>{g.summary}</span>
              <small>{Icon && <Icon size={15} aria-hidden="true" />}{g.status}</small>
            </a>;
          })}
        </div>
      </section>;
    })}
  </>;
}

// Transient only. Never equate a checked item with an API response or a paid order.
const verify: Record<string, string> = {
  woocommerce: 'WooCommerce đã chuyển đơn sang Đang xử lý hoặc Hoàn thành; đối chiếu cả ghi chú đơn.',
  learnpress: 'WP-Cron đã chạy, đơn hoàn thành và đúng học viên mở được khóa học.',
  nukeviet: 'Sau khi khách bấm Kiểm tra thanh toán, Wallet và Shops cùng ghi nhận đúng đơn.',
  botble: 'Artisan báo done và đúng đơn trong Botble có một bản ghi thanh toán hoàn tất.',
  ezyplatform: 'Đơn và thanh toán đều chuyển sang Đã thanh toán (PAID) trong E-Commerce.',
};

function TrialChecklist({ slug }: { slug: string }) {
  const [checked, setChecked] = useState<boolean[]>([]);
  const steps = [
    'Tôi đang dùng cửa hàng thử, dữ liệu giả và không chuyển tiền thật.',
    'Tài khoản nhận, số tiền và nội dung chuyển khoản khớp với đơn thử.',
    verify[slug],
    'Đã đối chiếu lịch sử, không có lần ghi tiền hoặc cấp quyền trùng.',
  ];
  return <details className="guide-checks">
    <summary>Kiểm tra trên shop thử <span aria-live="polite">{checked.filter(Boolean).length}/{steps.length}</span></summary>
    <p>Tự đánh dấu sau khi kiểm tra. Dấu chọn không thay đổi đơn và sẽ mất khi rời bài.</p>
    {steps.map((step, index) => <label key={index}>
      <input type="checkbox" checked={Boolean(checked[index])} onChange={e => {
        const next = checked.slice();
        next[index] = e.target.checked;
        setChecked(next);
      }} />
      <span>{step}</span>
    </label>)}
  </details>;
}

function Detail({ slug }: { slug: string }) {
  const [article, setArticle] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setArticle(null);
    void loadGuide(slug).then(text => { if (active) setArticle(text); })
      .catch(() => { if (active) setArticle(''); });
    return () => { active = false; };
  }, [slug, version]);

  if (article === null) return <p role="status">Đang tải hướng dẫn…</p>;
  if (!article) return <p role="alert">Chưa tải được hướng dẫn.{' '}
    <button className="link-btn" type="button" onClick={() => setVersion(v => v + 1)}>Thử lại</button>
  </p>;
  return <GuideArticle markdown={article} slugs={guides.map(g => g.slug)} />;
}

export function IntegrationGuides({ slug }: { slug: string }) {
  const current = guides.find(g => g.slug === slug);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { top.current?.scrollIntoView({ block: 'start' }); }, [slug]);
  return <div ref={top} className="integration-guides">
    <nav className="guide-nav" aria-label="Điều hướng hướng dẫn">
      <a href="#webhooks" className="btn btn-sm"><ArrowLeft size={15} aria-hidden="true" /> Báo đơn tự động</a>
      {current && <>
        <a href="#webhooks?guide=all" className="link-btn">Tất cả hướng dẫn</a>
        {typeof window !== 'undefined' && <CopyButton value={window.location.origin + window.location.pathname + '#webhooks?guide=' + current.slug}
          text="Chép liên kết" size="sm" label="liên kết hướng dẫn" />}
      </>}
    </nav>
    {current ? <>
      <div className="guide-meta">{current.group} · {current.status}</div>
      {current.group === payment && <TrialChecklist key={'checks-' + slug} slug={slug} />}
      <Detail key={slug} slug={slug} />
      <div className="guide-nav">
        <a href="#webhooks?guide=all" className="link-btn">Tất cả hướng dẫn</a>
        <button type="button" className="btn btn-sm" onClick={() => top.current?.scrollIntoView()}>Về đầu trang</button>
      </div>
    </> : <GuideIndex />}
  </div>;
}
