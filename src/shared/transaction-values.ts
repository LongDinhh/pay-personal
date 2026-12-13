/** A balance can be zero; a missing field or an unrecognised value must stay null. */
export function isExplicitZeroBalance(raw: string | null | undefined): boolean {
  return !!raw && /^(?:VND|VNĐ|[đ₫d])?\s*[+-]?\s*0+(?:[.,]0{3})*(?:[.,]0{1,2})?\s*(?:VND|VNĐ|[đ₫d])?\.?$/i.test(raw.trim());
}

const VN_OFFSET_MINUTES = 7 * 60;

/** Format already matched date fields, rejecting calendar rollover before applying any zone. */
export function formatVnTransactionTime(
  year: string, month: string, day: string,
  hour = '00', minute = '00', second = '00', fraction = '', zone = '',
): string | null {
  const yyyy = Number(year.length === 2 ? '20' + year : year);
  const mm = Number(month);
  const dd = Number(day);
  const hh = Number(hour);
  const mi = Number(minute);
  const ss = Number(second);
  if (hh > 23 || mi > 59 || ss > 59) return null;
  const millis = Number(fraction.slice(0, 3).padEnd(3, '0'));
  const wall = new Date(Date.UTC(yyyy, mm - 1, dd, hh, mi, ss, millis));
  if (wall.getUTCFullYear() !== yyyy || wall.getUTCMonth() !== mm - 1 || wall.getUTCDate() !== dd) {
    return null;
  }

  // A bank's unzoned clock is local. An ISO offset describes an instant, not a local label.
  if (zone) {
    let offset = 0;
    if (zone.toUpperCase() !== 'Z') {
      const h = Number(zone.slice(1, 3));
      const m = Number(zone.slice(-2));
      if (h > 23 || m > 59) return null;
      offset = (zone[0] === '-' ? -1 : 1) * (h * 60 + m);
    }
    wall.setUTCMinutes(mi + VN_OFFSET_MINUTES - offset);
  }
  return wall.toISOString().replace(/(?:\.000)?Z$/, '+07:00');
}

export function parseTransactionTime(raw: string | null | undefined, source: 'bank' | 'rule'): string | null {
  const val = raw?.trim();
  if (!val) return null;

  // Match YYYY-MM-DD before DD-MM-YY so the leading century cannot be skipped.
  const iso = val.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z\b|[+-]\d{2}:?\d{2})?(?!\d|[.:+-]\d)/i);
  if (iso) {
    const [, yyyy, mm, dd, hh, mi, ss, fraction, zone] = iso;
    return formatVnTransactionTime(yyyy, mm, dd, hh, mi, ss, fraction, zone);
  }
  const dmy = val.match(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})[,;\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d|:\d)/);
  if (dmy) {
    const [, dd, mm, year, hh, mi, ss] = dmy;
    return formatVnTransactionTime(year, mm, dd, hh, mi, ss);
  }
  const timeFirst = val.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?[,\s;]+(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/);
  if (timeFirst) {
    const [, hh, mi, ss, dd, mm, year] = timeFirst;
    return formatVnTransactionTime(year, mm, dd, hh, mi, ss);
  }
  if (source === 'rule') {
    const compact = val.match(/\b(\d{2})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})\b/);
    if (!compact) return null;
    const [, dd, mm, yy, hh, mi, ss] = compact;
    return formatVnTransactionTime(yy, mm, dd, hh, mi, ss);
  }

  // Date-only card notices use local midnight. A date in the transfer memo is not a payment date.
  const dateOnly = val.split(/(?:\bND|N[oộ]i dung|M[oô] t[aả])\s*:/i, 1)[0].match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  if (!dateOnly) return null;
  const [, dd, mm, yyyy] = dateOnly;
  return formatVnTransactionTime(yyyy, mm, dd);
}
