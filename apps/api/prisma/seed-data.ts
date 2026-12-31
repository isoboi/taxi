import type { Prisma } from '../src/generated/prisma/client.js';

// Постоянные id: повторный запуск находит свои строки и ничего не задваивает
export const id = (group: number, n: number) =>
  `00000000-0000-7000-8${String(group).padStart(3, '0')}-${String(n).padStart(12, '0')}`;

export const KHUJAND = id(1, 1);
export const DUSHANBE = id(1, 2);

/** docs/02-business-rules.md, раздел 1. Тест сверяет список с таблицей. */
export const settings: Record<string, Prisma.InputJsonValue | null> = {
  seat_hold_sec: 180,
  group_min_people: 3,
  confirm_before_min: 120,
  confirm_evening_at: '21:00',
  confirm_push2_min: 5,
  confirm_sms_min: 10,
  confirm_deadline_min: 15,
  time_offer_min: 15,
  surcharge_answer_min: 15,
  short_wait_min: 60,
  no_driver_alert_before_min: 120,
  no_driver_choice_before_min: 60,
  urgent_before_min: 120,
  urgent_choice_before_min: 30,
  urgent_free_cancel_min: 10,
  found_free_cancel_min: 10,
  later_search_min: 120,
  min_lead_min: 30,
  board_wait_min: 10,
  in_car_answer_min: 15,
  noshow_limit: 3,
  noshow_days: 30,
  cancel_limit: 3,
  cancel_days: 30,
  block_days: 30,
  driver_rest_hours: 8,
  commission_notice_days: 7,
  contacts_visible_hours: 24,
  review_days: 7,
  rating_min_reviews: 5,
  rating_check_below: 4.3,
  doc_remind_days: [30, 7],
  day_start: '04:00',
  day_end: '20:00',
  time_step_min: 30,
  booking_days_ahead: 14,
  departure_round_min: 5,
  offer_gap_min: 60,
  alternatives_max: 3,
  complete_alert_after_min: 60,
  auto_complete_after_min: 180,
  sos_alert_after_min: 2,
  max_active_requests: 3,
  otp_ttl_min: 5,
  otp_attempts: 5,
  otp_resend_sec: 60,
  otp_phone_per_hour: 5,
  otp_ip_per_hour: 30,
  access_ttl_min: 15,
  refresh_ttl_days: 30,
  refresh_grace_sec: 60,
  staff_login_attempts: 5,
  staff_lock_min: 15,
  staff_session_hours: 12,
  staff_login_ip_per_hour: 60,
  cleanup_after_days: 1,
  track_keep_days: 90,
  riders_found_gap_min: 15,
  group_ready_per_day: 6,
  quiet_from: '22:00',
  quiet_to: '07:00',
  dispatcher_phone: null,
  emergency_numbers: ['112', '102', '103'],
  min_version_passenger: '0.0.0',
  min_version_driver: '0.0.0',
};

export const cities = [
  { id: KHUJAND, nameRu: 'Худжанд', nameTg: 'Хуҷанд' },
  { id: DUSHANBE, nameRu: 'Душанбе', nameTg: 'Душанбе' },
];

// Примеры: точки и координаты (центр города) заменят в админке до запуска
export const meetingPlaces = [
  {
    id: id(2, 1),
    cityId: KHUJAND,
    nameRu: 'Рынок Панчшанбе, стоянка такси',
    nameTg: 'Бозори Панҷшанбе, истгоҳи таксӣ',
    lat: 40.2833,
    lng: 69.6222,
  },
  {
    id: id(2, 2),
    cityId: DUSHANBE,
    nameRu: 'Автовокзал',
    nameTg: 'Автовокзал',
    lat: 38.5598,
    lng: 68.787,
  },
];

// Цены в дирамах. Расстояние и длительность не подтверждены: docs/02, раздел 13
const route = {
  priceBack: 15000,
  priceFront: 17000,
  surcharge: 5000,
  distanceKm: 300,
  durationMin: 300,
};
export const routes = [
  { id: id(3, 1), fromCityId: KHUJAND, toCityId: DUSHANBE, ...route },
  { id: id(3, 2), fromCityId: DUSHANBE, toCityId: KHUJAND, ...route },
];

export const driverNames = [
  'Фаррух Тестов',
  'Далер Примеров',
  'Рустам Образцов',
  'Сухроб Пробный',
  'Бахтиёр Тестов',
  'Шерзод Примеров',
  'Умед Образцов',
  'Джамшед Пробный',
  'Парвиз Проверкин',
  'Исмоил Блокиров',
];

export const passengerNames = [
  'Мадина',
  'Фируз',
  'Нигина',
  'Алишер',
  'Зарина',
  'Комрон',
  'Шахноза',
  'Тимур',
  'Мехрубон',
  'Сабина',
  'Хуршед',
  'Манижа',
  'Азиз',
  'Дилноза',
  'Илхом',
  'Ситора',
  'Навруз',
  'Гулноз',
  'Самир',
  'Фарзона',
].map((name) => `${name} Тест`);
