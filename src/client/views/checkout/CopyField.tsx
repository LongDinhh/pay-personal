import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

export function CopyField({ label, value, display = value }: { label: string; value: string; display?: string }) {
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  const fallback = useRef<HTMLInputElement | null>(null);
  const timeout = useRef<number>();

  useEffect(() => () => window.clearTimeout(timeout.current), []);
  useEffect(() => {
    if (manual) fallback.current?.select();
  }, [manual]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setManual(false);
      setCopied(true);
      window.clearTimeout(timeout.current);
      timeout.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
      setManual(true);
      fallback.current?.select();
    }
  }

  return (
    <div className="pp-field">
      <div>
        <span>{label}</span>
        <span role="status" className="pp-copied">{copied && ' · Đã chép'}</span>
        <strong>{display}</strong>
      </div>
      <button className={'btn' + (copied ? ' is-copied-btn' : '')} type="button" onClick={copy}
        title={'Sao chép ' + label.toLowerCase()} aria-label={'Sao chép ' + label.toLowerCase()}>
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      </button>
      {manual && (
        <label role="status">
          Không thể tự sao chép. Chọn và sao chép ô dưới:
          <input className="input" readOnly value={value} aria-label={label}
            ref={fallback} onFocus={event => event.target.select()} />
        </label>
      )}
    </div>
  );
}
