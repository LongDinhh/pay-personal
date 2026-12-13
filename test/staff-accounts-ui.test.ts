import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StaffCredentials, StaffRows } from '../src/client/views/NamedStaffView';

describe('Named cashier, restricted UI', () => {
  it('does not reuse the admin login or offer data on password-change screens', () => {
    const render = (changing: boolean) => renderToStaticMarkup(React.createElement(StaffCredentials,
      { changing, busy: false, onSubmit: vi.fn() }));
    const login = render(false);
    expect(login).toContain('Đăng nhập thu ngân');
    expect(login).toContain('name="username"');
    expect(login).not.toContain('new-password');
    const change = render(true);
    expect(change).toContain('current-password');
    expect(change).toContain('new-password');
    expect(change).not.toContain('name="username"');
    expect(change).not.toContain('Tiền vào');
  });

  it('shows a masked, date-correct read-only history or empty state', () => {
    const render = (rows: Parameters<typeof StaffRows>[0]['history']['rows']) =>
      renderToStaticMarkup(React.createElement(StaffRows, { history: { username: 'lan', rows, next_before: null } }));
    expect(render([])).toContain('Chưa có khoản tiền vào');
    const html = render([{ bank_code: 'VCB', account_id: 1, last_four: '6789',
      amount: 100000, booked_at: '2026-12-31T17:00:00.000Z' }]);
    expect(html).toContain('••••6789');
    expect(html).toContain('100.000');
    expect(html).toContain('2027');
    expect(html).not.toContain('<button');
  });
});
