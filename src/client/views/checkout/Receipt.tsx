import { useState } from 'react';
import { Receipt } from 'lucide-react';
import { DEFAULT_RECEIPT_STYLE } from '../../../shared/catalog';
import type { PublicPaymentCheckout, TransactionRecord } from '../../../shared/types';
import { useToast } from '../../components/Toast';
import { renderStyledReceiptBlob } from '../../receipt-templates';
import { formatShortDateTime } from '../DashboardView';
import { checkoutState } from './state';

export function ReceiptButton({ checkout }: { checkout: PublicPaymentCheckout }) {
  const [busyReceipt, setBusyReceipt] = useState(false);
  const { notify } = useToast();
  const handleDownloadPaidReceipt = async () => {
    if (!checkout.paid_at || !['paid', 'overpaid', 'late'].includes(checkoutState(checkout))) return;
    setBusyReceipt(true);
    try {
      const baseStyle = {
        ...(checkout.receipt_style || DEFAULT_RECEIPT_STYLE),
        stamp_label: 'ĐÃ NHẬN TIỀN',
      };
      const paidIso = checkout.paid_at;
      const paidDt = formatShortDateTime(paidIso);
      const hasItems = checkout.items && checkout.items.length > 0;
      const subtotal = hasItems
        ? checkout.items.reduce((s, it) => s + it.qty * it.price, 0)
        : checkout.expected_amount || checkout.paid_amount;

      const syntheticTx: TransactionRecord | null = hasItems
        ? null
        : {
            id: 0,
            order_id: checkout.order_code,
            reference_code: checkout.order_code,
            amount: checkout.paid_amount || checkout.expected_amount,
            bank_code: checkout.bank_code,
            bank_name: checkout.bank_name,
            account_number: checkout.account_number,
            sender_name: checkout.customer_name,
            transaction_type: 'credit',
            transaction_date: paidIso,
            description: checkout.title,
            balance_after: null,
            source: 'webhook',
            webhook_status: 'delivered',
            raw_data: null,
            created_at: paidIso,
          };

      const blob = await renderStyledReceiptBlob({
        mode: hasItems ? 'custom' : 'transaction',
        paperSize: 'k80',
        appTitle: checkout.app_title,
        shop: {
          shopName: checkout.app_title,
          address: checkout.shop_address || '',
          phone: checkout.shop_phone || '',
          footerNote: checkout.receipt_footer || 'Cảm ơn Quý khách và hẹn gặp lại!',
        },
        style: baseStyle,
        logoDataUrl: checkout.receipt_logo || '',
        activeTx: syntheticTx,
        txFormattedDt: paidDt,
        billNumber: checkout.order_code,
        nowFormattedDt: paidDt,
        customerName: checkout.customer_name || '',
        items: (checkout.items || []).map((it, idx) => ({
          id: String(idx),
          name: it.name,
          qty: it.qty,
          price: it.price,
        })),
        subtotal,
        discount: checkout.discount || 0,
        grandTotal: checkout.paid_amount || checkout.expected_amount,
        includeQrOnBill: false,
        chosenAccount: null,
        billQrDataUrl: '',
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bien-lai-${checkout.order_code.toLowerCase()}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify('Đã tạo ảnh biên lai');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể xuất ảnh biên lai', 'error');
    } finally {
      setBusyReceipt(false);
    }
  };

  return (
    <button type="button" className="btn btn-primary" disabled={busyReceipt} onClick={handleDownloadPaidReceipt}>
      <Receipt size={17} aria-hidden="true" />
      {busyReceipt ? 'Đang tạo biên lai…' : 'Tải biên lai'}
    </button>
  );
}
