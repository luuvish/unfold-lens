const inventory = new Map([['widget', { onHand: 7, reserved: 2 }]]);

function availableQuantity(onHand: number, reserved: number) {
  return onHand - reserved;
}

export function getAvailableStock(productId: string) {
  const stock = inventory.get(productId);
  if (!stock) throw new Error('Unknown product');
  return availableQuantity(stock.onHand, stock.reserved);
}
