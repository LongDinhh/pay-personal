import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  buildAndroidIntentUri, buildIosLaunchUri, findBankDeeplink, getBankAppLogo,
  getOrderedBankDeeplinks, type BankAppDeeplinkSpec,
} from '../../../shared/deeplinks';
import { useToast } from '../../components/Toast';

const savedKey = 'pp_last_bank_app';

function normalize(s: string) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().trim();
}

export function BankApps({ bank }: { bank: string }) {
  const { notify } = useToast();
  const [query, setQuery] = useState('');
  const [preferred, setPreferred] = useState(() => {
    try { return localStorage.getItem(savedKey); } catch { return null; }
  });
  const requested = findBankDeeplink(new URLSearchParams(location.search).get('app'));
  const apps = getOrderedBankDeeplinks([requested?.appId, preferred, bank]).filter(spec =>
    normalize(`${spec.appName} ${spec.bankName} ${spec.bankCode} ${spec.appId}`).includes(normalize(query)));

  function open(spec: BankAppDeeplinkSpec) {
    const ua = navigator.userAgent;
    if (!/Android|iPhone|iPad|iPod/i.test(ua)) {
      notify('Dùng ứng dụng ngân hàng trên điện thoại để quét mã trên màn hình này.', 'info');
      return;
    }
    const uri = /Android/i.test(ua)
      ? buildAndroidIntentUri(spec, location.origin + location.pathname)
      : buildIosLaunchUri(spec);
    if (!uri) {
      notify('Không thể mở trực tiếp. Hãy tự mở ứng dụng ngân hàng rồi chọn ảnh QR.', 'info');
      return;
    }
    try { localStorage.setItem(savedKey, spec.appId); } catch { /* private browsing */ }
    setPreferred(spec.appId);
    location.href = uri;
  }

  return (
    <details className="pp-disclosure" open={requested ? true : undefined}>
      <summary>Mở ứng dụng ngân hàng <ChevronDown size={17} aria-hidden="true" /></summary>
      <p>Nếu không mở được, hãy tự mở ứng dụng và chọn ảnh QR đã lưu.</p>
      <input type="search" className="input" aria-label="Tìm ngân hàng" placeholder="Tìm tên hoặc mã ngân hàng"
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="deeplink-grid">
        {apps.map(spec => (
          <button type="button" className="deeplink-btn" key={spec.appId} onClick={() => open(spec)}>
            <img src={getBankAppLogo(spec)} loading="lazy" alt="" referrerPolicy="no-referrer"
              onError={e => { e.currentTarget.hidden = true; }} />
            <span>{spec.appName}</span>
          </button>
        ))}
      </div>
      {!apps.length && <p role="status">Không tìm thấy. Hãy thử mã ngân hàng hoặc tự mở ứng dụng.</p>}
    </details>
  );
}
