/* Read-only. No browser event, elapsed timer or screenshot can mark a payment complete. */
(function () {
  'use strict';
  const terminal = {
    paid: ['Đã thanh toán', 'Cửa hàng đã ghi nhận thanh toán. Bạn không cần chuyển thêm.'],
    expired: ['Đã hết hạn thanh toán', 'Không chuyển thêm tiền. Nếu đã chuyển, hãy liên hệ cửa hàng.'],
    closed: ['Đơn không còn chờ thanh toán', 'Không chuyển thêm tiền. Nếu đã chuyển, hãy liên hệ cửa hàng.'],
    review: ['Vui lòng liên hệ cửa hàng', 'Không chuyển thêm tiền trong khi chờ kiểm tra.'],
  };

  function watch(root) {
    const find = key => root.querySelector('[data-ppwc-' + key + ']');
    const details = find('details');
    const wallet = details?.dataset.manualWallet === '1';
    const timer = find('timer');
    const qr = find('qr');
    const title = find('title');
    const message = find('message');
    const feedback = find('feedback');
    const sync = find('sync');
    const note = find('sync-note');
    const refresh = find('refresh');
    const autoNote = note?.textContent;
    let feedbackId, copiedButton, fallbackAmount;
    const canvas = qr?.querySelector('canvas');
    const copy = key => root.querySelector('[data-ppwc-copy="' + key + '"]');
    const orderId = Number(root.dataset.orderId);
    const endpoint = new URL(root.dataset.ppwcStatus, location.href);
    const key = new URL(location.href).searchParams.get('key');
    const headers = { 'Content-Type': 'application/json' };
    if (root.dataset.nonce) headers['X-WP-Nonce'] = root.dataset.nonce;
    else if (key) headers['X-PPWC-Order-Key'] = key;

    let start = performance.now();
    let deadline = 0;
    let pollId, tickId, timeoutId, controller;
    let stopped = false;
    let paused = false;
    let failures = 0;
    let renderedAmount = 0;
    const events = new AbortController();
    const listen = (target, event, handler) => target.addEventListener(event, handler, { signal: events.signal });

    function clearFeedback() {
      clearTimeout(feedbackId);
      if (copiedButton) copiedButton.textContent = 'Sao chép';
      if (feedback) feedback.textContent = '';
      copiedButton = null;
      fallbackAmount?.remove();
      fallbackAmount = null;
    }
    function hide() {
      if (details) details.hidden = true;
      if (timer) timer.textContent = '';
      clearFeedback();
      if (qr) qr.hidden = true;
      renderedAmount = 0;
    }
    function announce(state, heading, description) {
      root.dataset.state = state;
      if (title.textContent !== heading) title.textContent = heading;
      if (message.textContent !== description) message.textContent = description;
    }
    function cancelTimers() {
      clearTimeout(pollId);
      clearTimeout(timeoutId);
      clearInterval(tickId);
      if (controller) controller.abort();
      controller = null;
    }
    function finish(state) {
      stopped = true;
      cancelTimers();
      events.abort();
      clearFeedback();
      sync?.remove();
      details?.remove();
      announce(state, ...terminal[state]);
    }
    function draw(amount) {
      if (!details || renderedAmount === amount) return;
      const amountEl = details.querySelector('[data-field="amount"]');
      amountEl.textContent = amount.toLocaleString('vi-VN') + ' ₫';
      copy('amount').dataset.value = String(amount);
      clearFeedback();
      if (wallet || !qr || !canvas) {
        renderedAmount = amount;
        return;
      }
      try {
        window.PPWCVietQR.render(canvas, details.dataset.bin, copy('number').dataset.value, amount, copy('code').dataset.value);
        qr.hidden = false;
      } catch {
        qr.hidden = true;
        feedback.textContent = 'Không hiển thị được VietQR. Hãy dùng thông tin chuyển khoản.';
      }
      renderedAmount = amount;
    }
    function tick() {
      if (!timer || paused || stopped) return;
      const left = Math.ceil((deadline - performance.now()) / 1000);
      if (left <= 0) {
        clearInterval(tickId);
        hide();
        announce('checking', 'Đang kiểm tra hạn thanh toán', 'Tạm ngừng chuyển khoản trong khi chờ xác nhận.');
        if (!controller) void poll();
        return;
      }
      const seconds = String(left % 60).padStart(2, '0');
      timer.textContent = 'Còn ' + Math.floor(left / 60) + ':' + seconds;
    }
    function apply(data) {
      if (Object.hasOwn(terminal, data.state)) { finish(data.state); return; }
      clearInterval(tickId);
      if (data.state === 'checking') {
        hide();
        announce('checking', 'Đang đối soát giao dịch', 'Chưa cần chuyển thêm tiền. Nếu chờ lâu, hãy liên hệ cửa hàng.');
        return;
      }
      if (!['waiting', 'partial'].includes(data.state) || !Number.isSafeInteger(data.remaining_vnd) ||
          data.remaining_vnd <= 0 || data.remaining_vnd > 1_000_000_000_000 ||
          !Number.isSafeInteger(data.expires_at) || !Number.isSafeInteger(data.server_now) ||
          data.expires_at <= data.server_now || data.expires_at !== Number(root.dataset.expires)) {
        finish('review');
        return;
      }
      if (!details) {
        // No receiver data was sent while the initial order was under review.
        announce('checking', 'Cập nhật thông tin thanh toán', 'Hãy mở lại đơn để xem hướng dẫn mới nhất.');
        return;
      }
      if (data.state === 'partial') {
        announce('partial', 'Cần chuyển thêm', 'Chỉ chuyển số tiền còn thiếu và giữ nguyên nội dung chuyển khoản.');
      } else {
        announce('waiting', 'Chờ chuyển khoản', wallet
          ? 'Mở đúng ứng dụng ví, kiểm tra người nhận và ghi mã đơn nếu có ô lời nhắn. Cửa hàng xác nhận thủ công. Không chuyển lại khi chờ.'
          : 'Quét VietQR hoặc sao chép bên dưới. Kiểm tra tên người nhận trước khi chuyển.');
      }
      deadline = performance.now() + (data.expires_at - data.server_now) * 1000;
      draw(data.remaining_vnd);
      details.hidden = false;
      tickId = setInterval(tick, 1000);
      tick();
    }
    function schedule() {
      if (paused || stopped) return;
      const elapsed = performance.now() - start;
      const delay = elapsed < 60000 ? 2500 : elapsed < 300000 ? 8000 : 15000;
      pollId = setTimeout(() => poll(), failures ? Math.min(30000, 2500 * 2 ** failures) : delay);
    }
    async function poll(manual = false) {
      if (paused || stopped || controller) return;
      if (!root.isConnected) { cancelTimers(); events.abort(); return; }
      clearTimeout(pollId);
      if (refresh) refresh.disabled = true;
      if (manual && note) note.textContent = 'Đang kiểm tra trạng thái đơn…';
      const job = new AbortController();
      controller = job;
      timeoutId = setTimeout(() => job.abort(), 10000);
      try {
        const result = await fetch(endpoint.href, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
          redirect: 'error', signal: job.signal, headers, body: JSON.stringify({ order_id: orderId }),
        });
        if (controller !== job) return;
        if ([401, 403, 404].includes(result.status)) { finish('review'); return; }
        if (!result.ok) throw Error('status');
        const data = await result.json();
        if (controller !== job) return;
        failures = 0;
        apply(data);
        if (note && manual && !stopped) note.textContent = 'Đã kiểm tra. ' + autoNote;
      } catch {
        if (controller !== job) return;
        failures = Math.min(failures + 1, 4);
        if (note) note.textContent = 'Sẽ tự thử lại khi kết nối ổn định.';
        clearInterval(tickId);
        hide();
        announce('checking', 'Đang kết nối lại', 'Chưa xác minh được trạng thái. Không chuyển thêm cho tới khi có kết quả.');
      } finally {
        if (controller === job) {
          clearTimeout(timeoutId);
          controller = null;
          // Keep manual rechecks inside the original poll / retry budget.
          if (refresh) refresh.disabled = manual || failures > 0;
          if (note && !manual && !failures && note.textContent !== autoNote) note.textContent = autoNote;
          schedule();
        }
      }
    }
    function suspend() {
      paused = true;
      if (sync) sync.hidden = true;
      cancelTimers();
      hide();
    }
    function resume() {
      if (stopped || !paused || document.hidden || !navigator.onLine) return;
      paused = false;
      if (sync) sync.hidden = false;
      void poll();
    }
    if (endpoint.origin !== location.origin || !Number.isSafeInteger(orderId) || orderId < 1 ||
        (!headers['X-WP-Nonce'] && !headers['X-PPWC-Order-Key'])) {
      finish('review');
      return;
    }
    if (sync && refresh) {
      sync.hidden = false;
      listen(refresh, 'click', () => {
        if (!refresh.disabled && !failures) void poll(true);
      });
    }
    if (details) {
      details.querySelectorAll('[data-ppwc-copy]').forEach(button => {
        button.hidden = false;
        listen(button, 'click', async () => {
          if (details.hidden || stopped) return;
          const value = button.dataset.value;
          const outdated = () => stopped || details.hidden || button.dataset.value !== value;
          try {
            await navigator.clipboard.writeText(value);
            if (outdated()) return;
            clearFeedback();
            copiedButton = button;
            button.textContent = 'Đã chép';
            feedback.textContent = 'Đã sao chép.';
            feedbackId = setTimeout(clearFeedback, 2500);
          } catch {
            if (outdated()) return;
            clearFeedback();
            const text = details.querySelector('[data-field="' + button.dataset.ppwcCopy + '"]');
            if (button.dataset.ppwcCopy === 'amount') {
              // Copy digits, not the localized thousands separators or currency symbol.
              fallbackAmount = document.createElement('input');
              fallbackAmount.type = 'text';
              fallbackAmount.readOnly = true;
              fallbackAmount.value = value;
              fallbackAmount.setAttribute('aria-label', 'Số tiền để sao chép (VND)');
              button.parentElement.append(fallbackAmount);
              fallbackAmount.focus();
              fallbackAmount.select();
            } else {
              const range = document.createRange();
              range.selectNodeContents(text);
              const selection = window.getSelection();
              selection.removeAllRanges();
              selection.addRange(range);
            }
            feedback.textContent = 'Hãy chọn Sao chép trên thiết bị của bạn.';
          }
        });
      });
      if (qr && canvas) listen(find('download'), 'click', () => {
        if (details.hidden || qr.hidden || stopped) return;
        const link = document.createElement('a');
        link.download = 'vietqr.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
      });
    }
    listen(document, 'visibilitychange', () => document.hidden ? suspend() : resume());
    listen(window, 'pagehide', suspend);
    listen(window, 'pageshow', resume);
    listen(window, 'offline', () => {
      suspend();
      announce('checking', 'Mất kết nối', 'Chưa xác minh được trạng thái. Không chuyển thêm khi chưa có kết quả.');
    });
    listen(window, 'online', resume);
    if (!navigator.onLine) {
      suspend();
      announce('checking', 'Mất kết nối', 'Chưa xác minh được trạng thái. Không chuyển thêm khi chưa có kết quả.');
      return;
    }
    if (document.hidden) { suspend(); return; }
    apply({
      state: root.dataset.state, remaining_vnd: Number(copy('amount')?.dataset.value),
      expires_at: Number(root.dataset.expires), server_now: Number(root.dataset.now),
    });
    schedule();
  }
  document.querySelectorAll('[data-ppwc-status]').forEach(watch);
})();
