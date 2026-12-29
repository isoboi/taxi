import type { SeatNo } from '@taxi/shared';
import { useMessages } from '@taxi/ui';

/** Названия мест. separator: внутри фразы запятая, в строке таблицы каждое место отдельно. */
export function useSeatNames() {
  const { ui } = useMessages();
  const names = { 1: ui.seat1, 2: ui.seat2, 3: ui.seat3, 4: ui.seat4 };
  return (seats: SeatNo[], separator = ', ') =>
    seats.map((seatNo) => names[seatNo]).join(separator);
}
