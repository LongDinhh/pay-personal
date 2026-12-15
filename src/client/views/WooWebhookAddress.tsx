import { useId, useState } from 'react';
import { CopyButton } from '../components/Toast';
import { wooWebhookUrl } from './woo-guide-url';

export function WooWebhookAddress() {
  const id = useId();
  const [website, setWebsite] = useState('');
  const url = wooWebhookUrl(website);
  const invalid = !!website.trim() && !url;
  return <div className="woo-address-field">
    <label htmlFor={id}><strong>Địa chỉ gốc của WordPress</strong></label>
    <input id={id} className="input" type="url" autoCapitalize="none" autoComplete="off" spellCheck={false}
      value={website} placeholder="https://shop.example.com"
      onChange={event => setWebsite(event.currentTarget.value)}
      aria-describedby={id + '-help'} aria-invalid={invalid || undefined} />
    <small id={id + '-help'}>
      {invalid ? 'Dùng địa chỉ HTTPS của shop, không dán đường dẫn wp-admin, tên đăng nhập hay khóa.' :
        'Nếu WordPress ở thư mục con, nhập cả thư mục. Công cụ chỉ ghép địa chỉ, không gửi yêu cầu.'}
    </small>
    {url && <div className="woo-options">
      <CopyButton value={url} label="URL webhook của WordPress" text="Sao chép URL webhook" size="sm" />
    </div>}
    <pre className="code-block">{url || 'https://shop.example.com/wp-json/pay-personal/v1/webhook'}</pre>
  </div>;
}
