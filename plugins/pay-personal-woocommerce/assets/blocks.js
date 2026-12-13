/* All registered methods delegate processing to the same server-side gateway. */
(function (wc, wp) {
  'use strict';
  if (!wc?.wcBlocksRegistry || !wc.wcSettings || !wp?.element) return;
  const decode = wp.htmlEntities.decodeEntities;
  const element = wp.element.createElement;
  const ids = Array.isArray(window.ppwcMethodIds) ? window.ppwcMethodIds : ['pay_personal'];
  for (const id of new Set(ids)) {
    if (typeof id !== 'string' || !/^pay_personal(?:_[a-z][a-z0-9_]{0,23})?$/.test(id)) continue;
    const settings = wc.wcSettings.getSetting(id + '_data', null);
    if (!settings) continue;
    const title = decode(settings.title || 'Chuyển khoản qua Pay Personal');
    const content = element('p', null, decode(settings.description || ''));
    const icon = settings.icon ? element('img', {
      src: settings.icon, width: 34, height: 26, alt: '', style: { objectFit: 'contain', verticalAlign: 'middle', marginInlineEnd: '8px' },
    }) : null;
    wc.wcBlocksRegistry.registerPaymentMethod({
      name: id, paymentMethodId: id,
      label: element('span', null, icon, title),
      ariaLabel: title, content, edit: content,
      canMakePayment: ({ cartTotals } = {}) => !cartTotals?.currency_code || cartTotals.currency_code === 'VND',
      supports: { features: settings.supports || ['products'] },
    });
  }
})(window.wc, window.wp);
