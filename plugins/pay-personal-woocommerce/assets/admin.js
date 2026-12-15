/* Copy only non-secret, immutable values on these two admin screens. */
(function () {
  'use strict';
  const panel = document.querySelector('.ppwc-admin');
  if (!panel) return;
  const note = panel.querySelector('[data-ppwc-copy-note]');
  panel.querySelectorAll('[data-ppwc-clipboard]').forEach(button => {
    const id = button.dataset.ppwcClipboard;
    if (!['ppwc-endpoint', 'ppwc-template', 'ppwc-example'].includes(id)) return;
    const source = panel.querySelector('#' + id);
    if (!source?.readOnly || !note) return;
    button.hidden = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source.value);
        note.textContent = 'Đã sao chép.';
      } catch {
        source.focus();
        source.select();
        note.textContent = 'Đã chọn nội dung. Hãy dùng lệnh Sao chép trên thiết bị.';
      }
    });
  });
})();
