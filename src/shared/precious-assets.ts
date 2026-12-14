// Adapted from trunghieuth10's PR #5 (961ebfa): PreciousHoldingRecord,
// createPreciousHolding validation and the per-holding totals. Manual entries
// only: a price belongs to one unit, never a quote feed or a bank transaction.
export const assetLabels = { gold: 'Vàng', silver: 'Bạc', fx: 'Ngoại tệ' };
export type AssetType = keyof typeof assetLabels;
export const assetUnits: Record<AssetType, string[]> = {
  gold: ['chỉ', 'lượng', 'g'],
  silver: ['g', 'kg', 'chỉ', 'lượng'],
  fx: ['USD', 'EUR', 'JPY', 'GBP', 'CNY', 'AUD', 'CAD', 'CHF', 'SGD', 'HKD', 'KRW', 'THB', 'TWD', 'NZD'],
};

export interface PreciousHolding {
  asset_type: AssetType;
  unit: string;
  quantity: string;
  unit_price: string;
}
export interface PreciousBook {
  revision: string;
  holdings: PreciousHolding[];
}
export const maxHoldings = 40;

// Quantities use at most four decimal places. Round each line to the
// nearest đồng using exact arithmetic, even for inputs like 1.005 × 100.
export function holdingValue({ quantity, unit_price }: PreciousHolding): bigint {
  const [whole, fraction = ''] = quantity.split('.');
  const scaled = BigInt(whole + fraction.padEnd(4, '0'));
  return (scaled * BigInt(unit_price) + 5000n) / 10000n;
}

export function parseHolding(input: unknown): PreciousHolding {
  const item = input as Partial<PreciousHolding>;
  const type = item?.asset_type;
  if (!type || typeof type !== 'string' || !Object.hasOwn(assetUnits, type) ||
      typeof item.unit !== 'string' || !assetUnits[type].includes(item.unit)) {
    throw Error('Chọn đúng loại tài sản và đơn vị.');
  }
  const quantity = typeof item.quantity === 'string' ? item.quantity.trim().replace(',', '.') : '';
  if (!/^\d{1,10}(?:\.\d{1,4})?$/.test(quantity) || Number(quantity) <= 0) {
    throw Error('Số lượng phải lớn hơn 0, tối đa 10 chữ số trước dấu phẩy và 4 chữ số sau.');
  }
  const unit_price = typeof item.unit_price === 'string' ? item.unit_price.trim() : '';
  if (!/^\d{1,12}$/.test(unit_price) || Number(unit_price) <= 0) {
    throw Error('Đơn giá phải là số đồng nguyên dương, tối đa 12 chữ số, không dùng dấu phân cách.');
  }
  return { asset_type: type, unit: item.unit, quantity, unit_price };
}

export function parseBook(input: unknown): PreciousBook {
  const book = input as Partial<PreciousBook>;
  if (typeof book?.revision !== 'string' || !Array.isArray(book.holdings)) {
    throw Error('Sổ tài sản không hợp lệ.');
  }
  if (book.holdings.length > maxHoldings) throw Error(`Sổ lưu tối đa ${maxHoldings} dòng tài sản.`);
  return { revision: book.revision, holdings: book.holdings.map(parseHolding) };
}
