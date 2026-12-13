/// <reference types="vite/client" />
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Search } from 'lucide-react';
import { CopyButton } from '../components/Toast';
import { GuideArticle } from './GuideArticle';
import './integration-guides.css';

const commerce = 'Cửa hàng & hóa đơn';
const alerts = 'Chia sẻ giao dịch';
const developer = 'Dành cho lập trình viên';
const readOnly = 'Dòng lệnh · Chỉ đọc tại shop';
const trial = 'Plugin · Dùng thử';
const local = 'Webhook · Đã thử cục bộ';

// Metadata is deliberately small. Each article is its own lazy Vite chunk.
export const guides = [
  [commerce, 'woocommerce', 'WooCommerce', 'Plugin 0.2.1 · Dùng thử', 'Cài cổng VietQR và đối chiếu giao dịch với đơn WordPress.'],
  [commerce, 'ladipage', 'LadiPage Ecom Store', local, 'Gửi một lần khoản thu đúng mã đơn cho cửa hàng.'],
  [commerce, 'learnpress', 'LearnPress', trial, 'Kiểm tra thanh toán và quyền vào khóa học.'],
  [commerce, 'haravan', 'Haravan', readOnly, 'Tạo link thu tiền rồi đối soát đơn Haravan.'],
  [commerce, 'sapo', 'Sapo Web', readOnly, 'Kiểm tra khoản thu trước khi xác nhận tại Sapo.'],
  [commerce, 'shopify', 'Shopify', readOnly, 'Tra cứu đơn chuyển khoản qua Admin GraphQL.'],
  [commerce, 'botble', 'Botble CMS · Shofy', trial, 'Tạo VietQR và dùng Artisan để đối soát trên shop thử.'],
  [commerce, 'nukeviet', 'NukeViet Shops', 'Qua Wallet · Dùng thử', 'Kiểm tra đơn của khách đã đăng nhập, không dùng để nạp ví.'],
  [commerce, 'ezyplatform', 'EzyPlatform', 'Cần SDK · Chưa có plugin', 'Chuẩn bị Ecommerce SDK và môi trường kiểm thử.'],
  [commerce, 'callio', 'Callio', readOnly, 'Lọc đơn VND theo trường do shop quản lý.'],
  [commerce, 'hostbill', 'HostBill', 'Dòng lệnh · Chỉ đọc hóa đơn', 'Đối chiếu khoản thu, không tự ghi nhận thanh toán.'],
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
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replaceAll('đ', 'd');
}

export function GuideIndex() {
  const [query, setQuery] = useState('');
  const filtered = guides.filter(g => normalize([g.title, g.slug, g.status, g.summary, g.group].join(' ')).includes(normalize(query.trim())));
  return <>
    <header className="page-header">
      <div>
        <h1>Hướng dẫn tích hợp</h1>
        <p>Chọn trong {guides.length} hướng dẫn để xem cách thiết lập, kiểm tra và xử lý lỗi.</p>
      </div>
      <label className="guide-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" className="input" aria-label="Tìm hướng dẫn" placeholder="Tìm tên hoặc tính năng…"
          value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </header>
    {!filtered.length && <div className="flat-well" role="status">
      Không có kết quả. <button type="button" className="link-btn" onClick={() => setQuery('')}>Xóa bộ lọc</button>
    </div>}
    {[commerce, alerts, developer].map(group => {
      const entries = filtered.filter(g => g.group === group);
      return entries.length > 0 && <section key={group} className="guide-group">
        <h2>{group} <span>{entries.length}</span></h2>
        <div className="guide-cards">
          {entries.map(g => <a className="guide-card" href={'#webhooks?guide=' + g.slug} key={g.slug}>
            <strong>{g.title}<ChevronRight size={16} aria-hidden="true" /></strong>
            <span>{g.summary}</span>
            <small>{g.status}</small>
          </a>)}
        </div>
      </section>;
    })}
  </>;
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
      <Detail key={slug} slug={slug} />
      <div className="guide-nav">
        <a href="#webhooks?guide=all" className="link-btn">Tất cả hướng dẫn</a>
        <button type="button" className="btn btn-sm" onClick={() => top.current?.scrollIntoView()}>Về đầu trang</button>
      </div>
    </> : <GuideIndex />}
  </div>;
}
