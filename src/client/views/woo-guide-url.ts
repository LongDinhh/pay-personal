const endpoint = '/wp-json/pay-personal/v1/webhook';

export function wooWebhookUrl(raw: string): string | null {
  const value = raw.trim();
  if (!/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password || url.search || url.hash) return null;
    const path = url.pathname.replace(/\/+$/, '');
    if (/(?:^|\/)(?:wp-admin|wp-login\.php|wp-json)(?:\/|$)/i.test(path)) return null;
    return url.origin + path + endpoint;
  } catch {
    return null;
  }
}
