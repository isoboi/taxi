import type { RequestStatus, TripStatus } from '../../generated/prisma/enums.js';

// Переходы из docs/04-database.md, раздел 5. Чего здесь нет, того сделать нельзя.

const TRIP: Record<TripStatus, readonly TripStatus[]> = {
  gathering: ['full', 'assigned', 'cancelled'],
  full: ['gathering', 'assigned', 'cancelled'],
  // completed без посадки и выезда: водитель забыл их отметить, поездку закрыл worker (BOARD-11)
  assigned: ['confirmed', 'gathering', 'full', 'completed', 'cancelled'],
  confirmed: ['boarding', 'gathering', 'full', 'completed', 'cancelled'],
  boarding: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['completed'],
  completed: [],
  cancelled: [],
};

const REQUEST: Record<RequestStatus, readonly RequestStatus[]> = {
  searching: [
    'grouped',
    'driver_found',
    'confirmed',
    'cancelled_by_passenger',
    'cancelled_by_service',
  ],
  grouped: [
    'searching',
    'driver_found',
    'confirmed',
    'cancelled_by_passenger',
    'cancelled_by_service',
  ],
  driver_found: [
    'searching',
    'grouped',
    'confirmed',
    'onboard',
    'completed',
    'no_show',
    'cancelled_by_passenger',
    'cancelled_by_service',
  ],
  confirmed: [
    'searching',
    'grouped',
    'onboard',
    'completed',
    'no_show',
    'cancelled_by_passenger',
    'cancelled_by_service',
  ],
  onboard: ['completed', 'cancelled_by_service'],
  // BOARD-4: пассажир ответил «Да, я в машине», возможно уже после завершения
  no_show: ['onboard', 'completed'],
  completed: [],
  cancelled_by_passenger: [],
  cancelled_by_service: [],
};

export const canMoveTrip = (from: TripStatus, to: TripStatus) => TRIP[from].includes(to);
export const canMoveRequest = (from: RequestStatus, to: RequestStatus) =>
  REQUEST[from].includes(to);

/** Водителя ещё нет или он отказался. */
export const isWithoutDriver = (status: TripStatus) => status === 'gathering' || status === 'full';

/** Заявка держит место и ждёт выезда. */
export const WAITING = [
  'searching',
  'grouped',
  'driver_found',
  'confirmed',
] as const satisfies RequestStatus[];
export const ACTIVE = [...WAITING, 'onboard'] as const satisfies RequestStatus[];
