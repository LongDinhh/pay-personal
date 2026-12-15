// Progressive enhancement: LearnPress retains the radio selection, validation and AJAX submit.
(() => {
    'use strict';

    const review = document.querySelector('.pplp-panel .pplp-review');
    if (review) {
        const button = review.querySelector('button[type=submit]');
        const status = review.querySelector('[role=status]');
        const link = review.parentElement.querySelector('a[data-until]');
        if (link) {
            const retire = () => {
                link.hidden = true;
                link.removeAttribute('href');
                status.textContent = 'Đã chuyển? Đừng chuyển lại. Kiểm tra để xem trạng thái mới.';
            };
            // Do not offer a stale payment after the learner revisits this tab.
            link.addEventListener('click', () => setTimeout(retire, 0), { once: true });
            setTimeout(retire, Math.max(0, Number(link.dataset.until) * 1000 - Date.now()));
            window.addEventListener('pageshow', event => { if (event.persisted) retire(); });
        }
        review.addEventListener('submit', () => {
            button.disabled = true;
            status.textContent = 'Đang kiểm tra với Pay Personal…';
        });
        window.addEventListener('pageshow', () => {
            button.disabled = false;
            if (!link?.hidden) status.textContent = '';
        });
    }

    const form = document.getElementById('learn-press-checkout-form');
    const method = form?.querySelector('input[name="payment_method"][value="pay-personal-lp"]');
    const guide = form?.querySelector('.pplp-guide');
    if (!method || !guide) return;

    // Do not collapse required fields, restored drafts or custom note templates.
    const box = form.querySelector('.learn-press-checkout-comment');
    const note = box?.querySelector(':scope > textarea.order-comments[name="order_comments"]');
    if (note && !note.value && !note.required && !note.hasAttribute('aria-required') &&
        !note.hasAttribute('aria-invalid') && box.children.length === 2 && box.firstElementChild.matches('h4')) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        details.className = 'pplp-note';
        summary.lang = 'vi';
        summary.textContent = 'Thêm ghi chú (không bắt buộc)';
        box.before(details);
        details.append(summary, box);
        if (!note.labels.length && !note.hasAttribute('aria-label')) note.setAttribute('aria-label', 'Ghi chú cho nơi bán');
        note.addEventListener('invalid', () => { details.open = true; });
        window.addEventListener('pageshow', () => { if (note.value) details.open = true; });
    }

    const button = form.querySelector('#learn-press-checkout-place-order');
    const status = guide.querySelector('[role=status]');
    if (!button || !status) return;
    // Only change the default text-only button; don't replace custom markup/events.
    const original = button.childElementCount === 0 ? button.textContent : null;
    const label = method.getAttribute('data-order_button_text');
    function update() {
        const active = method.checked;
        const busy = active && form.classList.contains('processing');
        form.classList.toggle('pplp-active', active);
        button.classList.toggle('pplp-selected', active);
        if (original && label && !button.childElementCount) {
            if (active) button.textContent = label;
            else if (button.textContent === label) button.textContent = original;
        }
        status.textContent = busy ? 'Đang tạo đơn và mở mã. Đừng gửi lại…' : '';
    }
    form.addEventListener('change', event => { if (event.target.name === 'payment_method') update(); });
    new MutationObserver(update).observe(form, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('pageshow', update);
    update();
})();
