import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { filterGuides, GuideIndex, guides, loadGuide } from '../src/client/views/IntegrationGuides';
import { GuideArticle } from '../src/client/views/GuideArticle';

const paymentModes = [
  ['woocommerce', 'webhook', 'ppwc-v1.template'],
  ['learnpress', 'WP-Cron', 'pplp_check_payment'],
  ['nukeviet', 'khách kiểm tra', 'Kiểm tra thanh toán'],
  ['botble', 'Artisan', 'pay-personal:reconcile'],
  ['ezyplatform', 'webhook', '/payment/verify/SEPAY'],
];

describe('Finding a payment guide', () => {
  it('separates the five gateways from read-only adapters', () => {
    const list = filterGuides('', 'Cổng thanh toán');
    expect(list.map(g => g.slug).sort()).toEqual(paymentModes.map(m => m[0]).sort());
    expect(filterGuides('', 'Chỉ đọc').map(g => g.slug).sort())
      .toEqual(['callio', 'haravan', 'hostbill', 'sapo', 'shopify']);
    expect(filterGuides('shopify', 'Cổng thanh toán')).toEqual([]);
    const html = renderToStaticMarkup(createElement(GuideIndex));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('role="status"');
  });

  it('searches by independent words even without Vietnamese accents', () => {
    const result = (text: string) => filterGuides(text).map(g => g.slug);
    expect(result('  NHAN   don    woocommerce   ')).toEqual(['woocommerce']);
    expect(result('wpcron')).toEqual(['learnpress']);
    expect(result('sepay ezy')).toEqual(['ezyplatform']);
    expect(result('kiem tra   WALLET')).toEqual(['nukeviet']);
    expect(result('EzyPayment')).toEqual(['ezyplatform']);
    expect(result('hướng dẫn không có')).toEqual([]);
    expect(result('')).toHaveLength(19);
  });

  it.each(paymentModes)('%s explains setup, proof of payment and shutdown', async (slug, method, expected) => {
    const entry = guides.find(g => g.slug === slug)!;
    expect(entry.status.toLowerCase()).toContain(method.toLowerCase());
    const markdown = await loadGuide(slug);
    const html = renderToStaticMarkup(createElement(GuideArticle, { markdown, slugs: guides.map(g => g.slug) }));
    expect(html).toContain('Bắt đầu nhanh');
    expect(html).toContain('Kiểm tra an toàn');
    expect(html).toContain(expected);
    expect(html).toContain('Tắt');
    expect(html).toContain('150.000');
    expect(html).not.toContain('<script');
  });

  it('does not advertise the EzyPayment adapter as an own plugin or an Open API checkout', async () => {
    const markdown = await loadGuide('ezyplatform');
    for (const term of ['Chưa có plugin Pay Personal', 'Secret key', 'LISTENING', 'HTTPS', 'PAID', 'Chỉ khi có Tiền vào', 'không bật song song']) {
      expect(markdown).toContain(term);
    }
    expect(markdown).not.toContain('links:write');
  });
});
