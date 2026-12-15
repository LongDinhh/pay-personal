import { describe, expect, it } from 'vitest';
import { wooWebhookUrl } from '../src/client/views/woo-guide-url';

describe('WooCommerce guide webhook address', () => {
  it('composes a callback from HTTPS site and preserves WordPress subfolder', () => {
    expect(wooWebhookUrl(' https://shop.example.com/ ')).toBe('https://shop.example.com/wp-json/pay-personal/v1/webhook');
    expect(wooWebhookUrl('https://shop.example.com/wordpress/')).toBe(
      'https://shop.example.com/wordpress/wp-json/pay-personal/v1/webhook',
    );
  });
  it.each([
    '', 'http://shop.example.com', 'javascript:alert(1)', 'https://user:pass@shop.example.com',
    'https://shop.example.com/wordpress/wp-admin/', 'https://shop.example.com/wp-login.php',
    'https://shop.example.com/wp-json/pay-personal/v1/webhook', 'https://shop.example.com/?token=example',
    'https://shop.example.com/#secret', 'https://shop.example.com\\unexpected',
  ])('does not convert non-root or sensitive input: %s', (url) => {
    expect(wooWebhookUrl(url)).toBeNull();
  });
});
