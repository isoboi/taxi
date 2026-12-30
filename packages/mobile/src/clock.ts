import { serviceMinutes, toTime } from '@taxi/shared';

/** «09:50» по Душанбе. */
export const clock = (at: string) => toTime(serviceMinutes(new Date(at)));
