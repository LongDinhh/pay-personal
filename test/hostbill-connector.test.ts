import { describe, expect, it } from 'vitest';
import worker from '../src/worker/index';
import { createOpenApiKeyAdmin } from '../src/worker/open-api';
import { ingestWebhookJson } from '../src/worker/pipeline';
import { createMemoryD1 } from './helpers/d1-sqlite';
import { issueOnLedgerClock } from './helpers/payment-link-clock';
import { run } from '../plugins/pay-personal-hostbill/cli.mjs';

async function fixture() {
  const DB = createMemoryD1();
  const env = { DB, SESSION_SECRET: 'hostbill-test-only', ADMIN_PASSWORD: 'hostbill-test-only' };
  const { raw_key } = await createOpenApiKeyAdmin(env, {
    name: 'HostBill fixture', scopes: ['links:read', 'links:write'],
    allowed_banks: ['VCB'], order_prefixes: ['PAYB1'],
  });
  await DB.exec("INSERT INTO bank_accounts (bank_code,bank_bin,bank_name,account_number,account_holder) VALUES ('VCB','970436','Vietcombank','0012345678','DEMO')");
  const cfg = {
    HOSTBILL_ORIGIN: 'https://billing.example.com', HOSTBILL_API_ID: 'fixture-id', HOSTBILL_API_KEY: 'fixture-secret',
    HOSTBILL_BANK_MODULE_ID: '22', HOSTBILL_BANK_GATEWAY: 'Bank Transfer', HOSTBILL_DEFAULT_CURRENCY: 'VND',
    PP_ORIGIN: 'https://pay.example.com', PP_API_KEY: raw_key, PP_BANK_CODE: 'VCB', PP_ACCOUNT_NUMBER: '0012345678',
  };
  const bill = {
    success: true, call: 'getInvoiceDetails', transactions: [] as unknown[],
    invoice: {
      id: '58', status: 'Unpaid', date: '2024-03-01', datepaid: '0000-00-00 00:00:00', paid_id: '',
      credit: '0.00', total: '150000.00', currency_id: '0', rate: '1.0000',
      payment_module: '22', gateway: 'Bank Transfer', client: { email: 'private-client@example.test' },
    },
  };
  const actions: string[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const req = new Request(url, init);
    expect(req.redirect).toBe('error');
    if (url === cfg.HOSTBILL_ORIGIN + '/admin/api.php') {
      const form = Object.fromEntries(new URLSearchParams(await req.text()));
      expect(req.method).toBe('POST');
      expect(form).toEqual({ call: 'getInvoiceDetails', id: '58', api_id: 'fixture-id', api_key: 'fixture-secret' });
      expect(req.headers.has('Authorization')).toBe(false);
      actions.push(form.call);
      return Response.json(bill);
    }
    expect(new URL(url).origin).toBe(cfg.PP_ORIGIN);
    expect(req.headers.get('Authorization')).toBe('Bearer ' + raw_key);
    expect(await req.clone().text()).not.toMatch(/private-client|fixture-id|fixture-secret/);
    actions.push('pay:' + req.method);
    return worker.fetch(req, env);
  };
  const invoke = (action: string, amount = '150000') => run([action, '58', amount], cfg, { fetchFn });
  const receive = async (code: string, amount: number) => {
    const body = { bank_code: 'VCB', account_number: '0012345678', amount, order_id: code, reference_code: 'HOSTBILL123' };
    return ingestWebhookJson({ db: DB, env, body, rawBody: JSON.stringify(body) });
  };
  return { DB, cfg, bill, actions, invoke, receive };
}

describe('HostBill: read-only invoices and Pay Personal links', () => {
  it('creates one link, verifies a matched credit and does not send customer details', async () => {
    const f = await fixture();
    expect(await f.invoke('check')).toMatchObject({ state: 'no_link' });
    expect(f.actions).not.toContain('pay:POST');
    const first = await issueOnLedgerClock(f.DB, () => f.invoke('link'));
    expect(first.state).toBe('awaiting_payment');
    expect(first.order_code).toMatch(/^PAYB1[A-F0-9]{18}$/);
    expect(JSON.stringify(first)).not.toMatch(/private-client|fixture-id|fixture-secret/);
    expect(await f.invoke('link')).toEqual(first);
    expect(f.actions.filter(a => a === 'pay:POST')).toHaveLength(1);
    expect((await f.receive(first.order_code, 150000)).status).toBe('processed');
    expect(await f.invoke('check')).toMatchObject({ state: 'ready_for_manual_confirmation', amount: 150000 });
    expect(f.actions.at(-1)).toBe('getInvoiceDetails');
  });

  it('never reports a partial transfer as ready', async () => {
    const f = await fixture();
    const first = await f.invoke('link');
    await f.receive(first.order_code, 75000);
    expect(await f.invoke('check')).toMatchObject({ state: 'review_required', paid_amount: 75000 });
  });

  it.each([
    { id: '59' }, { status: 'Paid' }, { payment_module: '7' }, { gateway: 'COD' },
    { total: '150000.30' }, { total: '150001' }, { currency_id: '1' }, { rate: '1.01' },
    { credit: '5.00' }, { date: '2024-02-31' }, { datepaid: '2024-04-01 12:10:00' },
  ])('stops before using Pay Personal for a mismatched invoice: %o', async change => {
    const f = await fixture();
    Object.assign(f.bill.invoice, change);
    await expect(f.invoke('link')).rejects.toThrow();
    expect(f.actions).toEqual(['getInvoiceDetails']);
  });

  it('requires empty payment history and explicit VND configuration', async () => {
    const f = await fixture();
    f.bill.transactions.push({ amount: '100.00' });
    await expect(f.invoke('link')).rejects.toThrow();
    f.cfg.HOSTBILL_DEFAULT_CURRENCY = 'USD';
    await expect(f.invoke('link')).rejects.toThrow();
    expect(f.actions).toEqual(['getInvoiceDetails']);
  });
});
