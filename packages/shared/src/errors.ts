import { z } from 'zod';

/** Коды ошибок и HTTP-статусы: docs/05-api.md, раздел 1. */
export const ERROR_STATUS = {
  VALIDATION: 400,
  OTP_INVALID: 400,
  OTP_EXPIRED: 400,
  LOGIN_INVALID: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  PASSENGER_RESTRICTED: 403,
  DRIVER_NOT_APPROVED: 403,
  DRIVER_BLOCKED: 403,
  DOCUMENT_EXPIRED: 403,
  NOT_FOUND: 404,
  SEAT_TAKEN: 409,
  TRIP_FULL: 409,
  HOLD_EXPIRED: 409,
  GROUP_TAKEN: 409,
  REQUEST_TAKEN: 409,
  TRIP_CHANGED: 409,
  TRIP_TIME_CHANGED: 409,
  TRIP_CLOSED: 409,
  TIME_CONFLICT: 409,
  TIME_PASSED: 409,
  TOO_MANY_REQUESTS_ACTIVE: 409,
  DOCUMENTS_CHANGED: 409,
  QUESTION_CLOSED: 409,
  LOW_BALANCE: 409,
  ACCOUNT_IN_USE: 409,
  TOO_EARLY: 409,
  IDEMPOTENCY_MISMATCH: 409,
  OTP_NOT_SENT: 409,
  UPDATE_REQUIRED: 426,
  RATE_LIMITED: 429,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

export const apiErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
