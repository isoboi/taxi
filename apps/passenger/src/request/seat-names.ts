import type { SeatNo } from '@taxi/shared';
import { useMessages } from '@taxi/ui';

/** «Спереди, Сзади справа» */
export function useSeatNames() {
  const { ui } = useMessages();
  const names = { 1: ui.seat1, 2: ui.seat2, 3: ui.seat3, 4: ui.seat4 };
  return (seats: SeatNo[]) => seats.map((seatNo) => names[seatNo]).join(', ');
}
