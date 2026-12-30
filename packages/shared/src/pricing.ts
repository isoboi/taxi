/** SEAT-1: одно место спереди, три сзади. */
export const CAR_SEATS = 4;

export const routeSeatPrices = (route: { priceBack: number; priceFront: number }): number[] => [
  route.priceFront,
  ...Array<number>(CAR_SEATS - 1).fill(route.priceBack),
];

/** COM-8: комиссия с округлением до дирама. Ставка в сотых долях процента: 800 это 8%. */
export function splitPayment(passengers: number, commissionRate: number) {
  const commission = Math.round((passengers * commissionRate) / 10_000);
  return { passengers, commissionRate, commission, driver: passengers - commission };
}

/** «150 или 170» (PRICE-3): сколько стоят count мест, пока не выбрано, какие из free. */
export function priceRange(free: number[], count: number): { low: number; high: number } {
  // не toSorted: в движке JavaScript на телефоне его нет
  const sorted = [...free].sort((a, b) => a - b);
  const sum = (prices: number[]) => prices.reduce((total, price) => total + price, 0);
  return { low: sum(sorted.slice(0, count)), high: sum(sorted.slice(-count)) };
}

/** Дирамы в сомони: 15000 → «150», 4960 → «49,60». */
export function somoni(dirams: number): string {
  const rest = dirams % 100;
  const whole = String((dirams - rest) / 100);
  return rest === 0 ? whole : `${whole},${String(rest).padStart(2, '0')}`;
}
