/* NAPAS QRIBFTTA, VND. Build the EMV fields locally, without a QR image service. */
(function (scope) {
  'use strict';
  const field = (tag, value) => tag + String(value.length).padStart(2, '0') + value;
  function payload(bin, number, amount, memo) {
    if (!/^\d{6}$/.test(bin) || !/^\d{6,19}$/.test(number) ||
        !Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000_000 ||
        !/^PP\d{16}$/.test(memo)) throw Error('Thông tin VietQR không hợp lệ.');
    const account = field('00', bin) + field('01', number);
    const merchant = field('00', 'A000000727') + field('01', account) + field('02', 'QRIBFTTA');
    const text = '000201010212' + field('38', merchant) + '5303704' +
      field('54', String(amount)) + '5802VN' + field('62', field('08', memo)) + '6304';
    let crc = 0xffff;
    for (let i = 0; i < text.length; i++) {
      crc ^= text.charCodeAt(i) << 8;
      for (let bit = 0; bit < 8; bit++) {
        crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
      }
    }
    return text + crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function render(canvas, bin, number, amount, memo) {
    const { modules } = scope.PPWCQRCode.create(payload(bin, number, amount, memo), { errorCorrectionLevel: 'M' });
    const scale = 8;
    const size = (modules.size + 8) * scale;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#0e1a2c';
    for (let y = 0; y < modules.size; y++) {
      for (let x = 0; x < modules.size; x++) {
        if (modules.get(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
      }
    }
  }
  scope.PPWCVietQR = { payload, render };
})(window);
