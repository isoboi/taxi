import { z } from 'zod';
import { timeOfDaySchema } from './time.js';

const whole = z.int().nonnegative();
const positive = z.int().positive();

const version = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/);

/** Старая ли версия приложения. Непонятная считается самой старой. */
export function isOlder(current: string | undefined, min: string): boolean {
  const parts = (value: string) => value.split('.').map(Number);
  const have = parts(version.safeParse(current).data ?? '0.0.0');
  for (const [i, need] of parts(min).entries()) {
    const one = have[i] ?? 0;
    if (one !== need) return one < need;
  }
  return false;
}

/** Все ключи таблицы Setting. Сами числа только в базе: docs/02-business-rules.md, раздел 1. */
export const settingsSchema = z.object({
  seat_hold_sec: positive,
  group_min_people: positive,
  confirm_before_min: positive,
  confirm_evening_at: timeOfDaySchema,
  confirm_push2_min: positive,
  confirm_sms_min: positive,
  confirm_deadline_min: positive,
  time_offer_min: positive,
  surcharge_answer_min: positive,
  short_wait_min: positive,
  no_driver_alert_before_min: positive,
  no_driver_choice_before_min: positive,
  urgent_before_min: positive,
  urgent_choice_before_min: positive,
  urgent_free_cancel_min: whole,
  found_free_cancel_min: whole,
  later_search_min: whole,
  min_lead_min: whole,
  board_wait_min: whole,
  in_car_answer_min: positive,
  noshow_limit: positive,
  noshow_days: positive,
  cancel_limit: positive,
  cancel_days: positive,
  block_days: positive,
  driver_rest_hours: whole,
  commission_notice_days: whole,
  contacts_visible_hours: whole,
  review_days: positive,
  rating_min_reviews: whole,
  rating_check_below: z.number().min(0).max(5),
  doc_remind_days: z.array(positive),
  day_start: timeOfDaySchema,
  day_end: timeOfDaySchema,
  time_step_min: positive,
  booking_days_ahead: positive,
  departure_round_min: positive,
  offer_gap_min: whole,
  alternatives_max: positive,
  complete_alert_after_min: positive,
  auto_complete_after_min: positive,
  sos_alert_after_min: positive,
  max_active_requests: positive,
  otp_ttl_min: positive.max(60),
  otp_attempts: positive,
  otp_resend_sec: positive,
  otp_phone_per_hour: positive,
  otp_ip_per_hour: positive,
  access_ttl_min: positive,
  refresh_ttl_days: positive,
  refresh_grace_sec: whole,
  staff_login_attempts: positive,
  staff_lock_min: positive,
  staff_session_hours: positive.max(24),
  staff_login_ip_per_hour: positive,
  cleanup_after_days: positive,
  track_keep_days: positive,
  riders_found_gap_min: whole,
  group_ready_per_day: whole,
  quiet_from: timeOfDaySchema,
  quiet_to: timeOfDaySchema,
  dispatcher_phone: z.string().nullable(),
  emergency_numbers: z.array(z.string()),
  min_version_passenger: version,
  min_version_driver: version,
});
export type Settings = z.infer<typeof settingsSchema>;

/** Что видят приложения в GET /config: слева поле ответа, справа ключ настройки. */
export const PUBLIC_SETTINGS = {
  seatHoldSec: 'seat_hold_sec',
  groupMinPeople: 'group_min_people',
  confirmBeforeMin: 'confirm_before_min',
  confirmDeadlineMin: 'confirm_deadline_min',
  timeOfferMin: 'time_offer_min',
  surchargeAnswerMin: 'surcharge_answer_min',
  shortWaitMin: 'short_wait_min',
  noDriverChoiceBeforeMin: 'no_driver_choice_before_min',
  urgentBeforeMin: 'urgent_before_min',
  urgentFreeCancelMin: 'urgent_free_cancel_min',
  minLeadMin: 'min_lead_min',
  boardWaitMin: 'board_wait_min',
  inCarAnswerMin: 'in_car_answer_min',
  noshowLimit: 'noshow_limit',
  noshowDays: 'noshow_days',
  cancelLimit: 'cancel_limit',
  cancelDays: 'cancel_days',
  blockDays: 'block_days',
  driverRestHours: 'driver_rest_hours',
  contactsVisibleHours: 'contacts_visible_hours',
  reviewDays: 'review_days',
  ratingMinReviews: 'rating_min_reviews',
  dayStart: 'day_start',
  dayEnd: 'day_end',
  timeStepMin: 'time_step_min',
  bookingDaysAhead: 'booking_days_ahead',
  maxActiveRequests: 'max_active_requests',
  otpResendSec: 'otp_resend_sec',
  dispatcherPhone: 'dispatcher_phone',
  emergencyNumbers: 'emergency_numbers',
  minVersionPassenger: 'min_version_passenger',
  minVersionDriver: 'min_version_driver',
} as const satisfies Record<string, keyof Settings>;

type Public = typeof PUBLIC_SETTINGS;
export type AppConfig = { [Field in keyof Public]: Settings[Public[Field]] } & {
  /** Адрес карты из MAP_STYLE_URL. null: карты нет, экраны работают без неё. */
  mapStyleUrl: string | null;
};

export const appConfigSchema = z.object({
  ...(Object.fromEntries(
    Object.entries(PUBLIC_SETTINGS).map(([field, key]) => [field, settingsSchema.shape[key]]),
  ) as { [Field in keyof Public]: (typeof settingsSchema.shape)[Public[Field]] }),
  mapStyleUrl: z.url().nullable(),
});

export function toAppConfig(settings: Settings, mapStyleUrl: string | null): AppConfig {
  const fields = Object.fromEntries(
    Object.entries(PUBLIC_SETTINGS).map(([field, key]) => [field, settings[key]]),
  ) as Omit<AppConfig, 'mapStyleUrl'>;
  return { ...fields, mapStyleUrl };
}
