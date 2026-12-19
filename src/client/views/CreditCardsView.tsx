import { CardActivityPanel } from '../components/CardActivity';
import { useEffect, useState, type FormEvent } from 'react';
import { CreditCard as CardIcon, Plus } from 'lucide-react';
import {
  installmentSchedule, latestStatementMonth, MAX_AMOUNT, MAX_PLANS, parseCreditCard,
  statementCycle, todayVN, type CreditCard, type CreditCardRecord, type Installment,
} from '../../shared/credit-cards';
import { formatVND } from '../../shared/vietqr';
import { requestJson } from '../api';
import { useToast } from '../components/Toast';

const endpoint = '/api/credit-cards';
const asDate = (iso: string) => iso.split('-').reverse().join('/');
const amountInput = { className: 'input', type: 'number', inputMode: 'numeric', min: 0, max: MAX_AMOUNT, required: true } as const;

function InstallmentSummary({ plan }: { plan: Installment }) {
  const schedule = installmentSchedule(plan);
  const next = schedule[plan.paid_months];
  const remaining = schedule.reduce((sum, item) => sum + (item.paid ? 0 : item.amount), 0);
  return (
    <details>
      <summary>
        {plan.title} · Đã trả {plan.paid_months}/{plan.total_months} kỳ · Còn {formatVND(remaining)}
        {next && <div className="panel-sub">Kỳ tiếp theo: {formatVND(next.amount)} ngày {asDate(next.date)}</div>}
      </summary>
      <table style={{ tableLayout: 'fixed', overflowWrap: 'anywhere' }}>
        <thead><tr><th>Ngày</th><th>Số tiền</th><th>Trạng thái</th></tr></thead>
        <tbody>
          {schedule.map(({ date, amount, paid }) => (
            <tr key={date}>
              <td>{asDate(date)}</td><td>{formatVND(amount)}</td><td>{paid ? 'Đã trả' : 'Chưa trả'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Summary({ card }: { card: CreditCard }) {
  const { statementDate, nextStatementDate, dueDate, daysUntilDue } = statementCycle(card);
  const available = card.credit_limit - card.billed_amount - card.unbilled_amount;
  return (
    <>
      <div className="ledger-fields">
        <div><span className="panel-sub">Đã chốt còn nợ</span><br /><strong>{formatVND(card.billed_amount)}</strong></div>
        <div><span className="panel-sub">Chưa chốt</span><br /><strong>{formatVND(card.unbilled_amount)}</strong></div>
        <div><span className="panel-sub">{available < 0 ? 'Vượt hạn mức' : 'Hạn mức còn lại'}</span><br />
          <strong>{formatVND(Math.abs(available))}</strong> / {formatVND(card.credit_limit)}
        </div>
      </div>
      <div>
        Chốt ngày {asDate(statementDate)} · Hạn dự kiến {asDate(dueDate)}
        {card.billed_amount > 0 && daysUntilDue <= 0 &&
          <strong style={{ color: 'var(--danger)' }}>{daysUntilDue ? ' · Đã qua hạn' : ' · Hôm nay'}</strong>}
        {nextStatementDate <= todayVN() &&
          <div className="panel-sub">Đã sang kỳ mới. Cập nhật tháng và số dư theo sao kê của ngân hàng.</div>}
      </div>
      {card.installments.map((plan, index) => <InstallmentSummary key={index} plan={plan} />)}
    </>
  );
}

function CardEditor({ initial, onSave, onCancel }: {
  initial: CreditCardRecord | null;
  onSave: (value: CreditCardRecord) => void;
  onCancel: () => void;
}) {
  const card = initial?.card;
  const [id] = useState(() => initial?.id ?? crypto.randomUUID());
  const [plans, setPlans] = useState(() =>
    (card?.installments || []).map((plan) => ({ key: crypto.randomUUID(), plan: plan as Installment | null })));
  const [month, setMonth] = useState(() => card?.statement_month ?? latestStatementMonth(25));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    const number = (key: string) => Number(data.get(key));
    setError('');
    setBusy(true);
    try {
      const next = parseCreditCard({
        issuer: data.get('issuer'), nickname: data.get('nickname'), last4: data.get('last4'),
        credit_limit: number('credit_limit'), statement_day: number('statement_day'),
        payment_due_day: number('payment_due_day'), statement_month: month,
        billed_amount: number('billed_amount'), unbilled_amount: number('unbilled_amount'),
        installments: plans.map(({ key }) => ({
          title: data.get(key + 'title'), total_amount: number(key + 'total_amount'),
          start_date: data.get(key + 'start_date'), total_months: number(key + 'total_months'),
          paid_months: number(key + 'paid_months'),
        })),
      });
      const saved = await requestJson<{ card: CreditCardRecord }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ action: 'save', id, revision: initial?.revision ?? '', card: next }),
      });
      onSave(saved.card);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel panel-body ledger-panel" onSubmit={save} autoComplete="off">
      <h2>{card ? 'Cập nhật thẻ' : 'Thêm thẻ tín dụng'}</h2>
      <p className="panel-sub">Chỉ nhập 4 số cuối. Không nhập số thẻ đầy đủ, mã PIN hoặc mã bảo mật.</p>
      <fieldset disabled={busy} className="ledger-stack">
        <div className="ledger-fields">
          <label>Ngân hàng phát hành<input className="input" autoFocus required name="issuer" maxLength={60} defaultValue={card?.issuer} /></label>
          <label>Tên gợi nhớ<input className="input" required name="nickname" maxLength={60} defaultValue={card?.nickname} placeholder="Ví dụ: Chi tiêu" /></label>
          <label>4 số cuối<input className="input" required name="last4" inputMode="numeric" maxLength={4} pattern="[0-9]{4}"
            defaultValue={card?.last4} onPaste={(e) => {
              if (!/^[0-9]{4}$/.test(e.clipboardData.getData('text'))) {
                e.preventDefault();
                setError('Chỉ dán đúng 4 số cuối của thẻ.');
              }
            }} /></label>
          <label>Hạn mức (₫)<input {...amountInput} min={1} name="credit_limit" defaultValue={card?.credit_limit} /></label>
        </div>
        <div className="ledger-fields">
          <label>Ngày chốt sao kê<input {...amountInput} min={1} max={31} name="statement_day" defaultValue={card?.statement_day ?? 25}
            onChange={(e) => {
              const day = e.target.valueAsNumber;
              if (!card && day >= 1 && day <= 31) setMonth(latestStatementMonth(day));
            }} /></label>
          <label>Ngày đến hạn<input {...amountInput} min={1} max={31} name="payment_due_day" defaultValue={card?.payment_due_day ?? 10} /></label>
          <label>Tháng đã chốt<input className="input" type="month" required value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        </div>
        <div className="form-grid">
          <label>Dư nợ đã chốt còn phải trả (₫)<input {...amountInput} name="billed_amount" defaultValue={card?.billed_amount ?? 0} /></label>
          <label>Dư nợ chưa chốt (₫)<input {...amountInput} name="unbilled_amount" defaultValue={card?.unbilled_amount ?? 0} /></label>
        </div>
        <div>
          <strong>Trả góp</strong>
          <p className="panel-sub">Nhập tổng tiền gồm cả phí. Lịch chia đều theo tháng, không tự cộng vào dư nợ.</p>
        </div>
        {plans.map(({ key, plan }, i) => (
          <fieldset key={key}>
            <legend>Khoản {i + 1}</legend>
            <div className="ledger-fields">
              <label>Tên khoản trả góp<input className="input" required maxLength={60} name={key + 'title'} defaultValue={plan?.title} /></label>
              <label>Tổng tiền (₫)<input {...amountInput} min={1} name={key + 'total_amount'} defaultValue={plan?.total_amount} /></label>
              <label>Hạn kỳ đầu<input className="input" type="date" required name={key + 'start_date'} defaultValue={plan?.start_date} /></label>
              <label>Số kỳ<input {...amountInput} min={1} max={120} name={key + 'total_months'} defaultValue={plan?.total_months ?? 6} /></label>
              <label>Số kỳ đã trả<input {...amountInput} max={120} name={key + 'paid_months'} defaultValue={plan?.paid_months ?? 0} /></label>
            </div>
            <button type="button" className="btn btn-ghost" onClick={() => {
              if (!plan || window.confirm('Bỏ khoản này khi lưu thẻ?')) setPlans(plans.filter((p) => p.key !== key));
            }}>Bỏ khoản {i + 1}</button>
          </fieldset>
        ))}
        <div className="ledger-actions">
          <button type="button" className="btn" disabled={plans.length >= MAX_PLANS}
            onClick={() => setPlans([...plans, { key: crypto.randomUUID(), plan: null }])}>
            <Plus size={16} /> Thêm khoản trả góp
          </button>
        </div>
        {error && <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}
        <div className="ledger-actions">
          <button className="btn btn-primary" type="submit">{busy ? 'Đang lưu…' : 'Lưu thẻ'}</button>
          <button className="btn" type="button" onClick={onCancel}>Hủy</button>
        </div>
      </fieldset>
    </form>
  );
}

export function CreditCardsView() {
  const [cards, setCards] = useState<CreditCardRecord[]>([]);
  const [editor, setEditor] = useState<CreditCardRecord | null | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadVersion, setLoadVersion] = useState(0);
  const { notify } = useToast();
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setLoading(true);
    requestJson<{ cards: CreditCardRecord[] }>(endpoint, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setCards(data.cards); })
      .catch((err) => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadVersion]);

  async function remove({ id, revision, card }: CreditCardRecord) {
    if (!window.confirm('Xóa thẻ ' + card.nickname + ' và lịch trả góp nếu chưa có nguồn hoặc lịch sử? Không thể hoàn tác.')) return;
    setLoading(true);
    try {
      await requestJson(endpoint, { method: 'POST', body: JSON.stringify({ action: 'delete', id, revision }) });
      setCards(cards.filter((item) => item.id !== id));
      notify('Đã xóa thẻ.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  if (editor !== undefined) {
    return <CardEditor initial={editor} onCancel={() => setEditor(undefined)} onSave={(saved) => {
      setCards([saved, ...cards.filter((item) => item.id !== saved.id)]);
      setEditor(undefined);
      notify('Đã lưu thẻ.');
    }} />;
  }
  if (loading) return <p role="status">Đang tải thẻ…</p>;
  if (error) return <div className="ledger-actions"><p role="alert">{error}</p>
    <button className="btn" onClick={() => setLoadVersion(loadVersion + 1)}>Tải lại</button></div>;
  return (
    <>
      <section className="panel panel-body ledger-panel">
        <h2><CardIcon size={19} /> Thẻ tín dụng và trả góp</h2>
        <p className="panel-sub">Dư nợ và lịch trả góp cập nhật theo sao kê. Đối soát thẻ ở bên dưới; không tạo thêm giao dịch tiền.</p>
        <div className="ledger-actions">
          <button className="btn btn-primary" onClick={() => setEditor(null)}><Plus size={16} /> Thêm thẻ</button>
          <button className="btn" onClick={() => setLoadVersion(loadVersion + 1)}>Tải lại</button>
        </div>
      </section>
      <CardActivityPanel cards={cards} revision={loadVersion} />
      {cards.map((item) => (
        <article className="panel panel-body ledger-panel" key={item.id}>
          <h2 style={{ overflowWrap: 'anywhere' }}>{item.card.nickname} · {item.card.issuer} •••• {item.card.last4}</h2>
          <Summary card={item.card} />
          <div className="ledger-actions">
            <button className="btn" onClick={() => setEditor(item)}>Cập nhật</button>
            <button className="btn btn-danger" onClick={() => void remove(item)}>Xóa thẻ</button>
          </div>
        </article>
      ))}
    </>
  );
}
