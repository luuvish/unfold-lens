import { getAvailableStock } from './stock.ts';

const shipments: Array<{ productId: string; requested: number }> = [];

export function ship(productId: string, requested: number) {
  const available = getAvailableStock(productId);
  if (available < requested) return 'rejected';
  shipments.push({ productId, requested });
  return 'approved';
}
