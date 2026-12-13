import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { guides, GuideIndex, loadGuide } from '../src/client/views/IntegrationGuides';
import { GuideArticle } from '../src/client/views/GuideArticle';

describe('Integration guides', () => {
  it('links to all 18 distinct guides and labels platform limits', () => {
    const page = renderToStaticMarkup(createElement(GuideIndex));
    expect(new Set(guides.map(g => g.slug)).size).toBe(18);
    for (const { slug } of guides) expect(page).toContain('href="#webhooks?guide=' + slug + '"');
    expect(page).toContain('Chỉ đọc tại shop');
    expect(page).toContain('Chưa có plugin');
  });

  it.each(guides)('loads the canonical Markdown for $slug', async ({ slug }) => {
    const markdown = await loadGuide(slug);
    const html = renderToStaticMarkup(createElement(GuideArticle, { markdown, slugs: guides.map(g => g.slug) }));
    expect(html).toContain('<h1 ');
    expect(html).toContain('<h2 ');
    expect(html).toContain('aria-label="Mục lục"');
    expect(html).not.toContain('<script');
  });

  it('renders literal examples, HTTPS references and local guide links without embedding raw markup', async () => {
    const markdown = [
      '# Ví dụ', '## Chuẩn bị', '<em>Thẻ dạng văn bản</em>', '[Văn bản](file:guide.md)',
      '[Lark](./lark.md)', '[Tài liệu](https://docs.example/guide)', '**Mục** và `code`',
      '1. Chọn', '2. Lưu', '| Lỗi | Cách sửa |', '|---|---|', '| 400 | Kiểm tra |',
      '```json', '{"order":"demo"}', '```',
    ].join('\n');
    const html = renderToStaticMarkup(createElement(GuideArticle, { markdown, slugs: ['lark'] }));
    expect(html).toContain('&lt;em&gt;');
    expect(html).not.toContain('href="file:');
    expect(html).toContain('href="#webhooks?guide=lark"');
    expect(html).toContain('href="https://docs.example/guide"');
    expect(html).toContain('<strong>Mục</strong>');
    expect(html).toContain('<li>Lưu</li>');
    expect(html).toContain('<td>400</td>');
    expect(html).toContain('Sao chép đoạn mã');
    await expect(loadGuide('missing')).rejects.toThrow('Không tìm thấy hướng dẫn');
  });
});
