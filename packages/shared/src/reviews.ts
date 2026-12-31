import { z } from 'zod';
import { needsHelp, driverContactSchema } from './questions.js';
import { caseStatusSchema } from './safety.js';

const starsSchema = z.int().min(1).max(5);
const commentSchema = z
  .string()
  .trim()
  .max(500)
  .nullish()
  .transform((text) => text || null);

/** Метки экрана 9. */
export const reviewTagSchema = z.enum(['careful', 'on_time', 'clean_car', 'polite']);
export type ReviewTag = z.infer<typeof reviewTagSchema>;

/** POST /trips/{id}/reviews. Пассажир оценивает только водителя, поэтому кого, не спрашиваем. */
export const tripReviewSchema = z.object({
  stars: starsSchema,
  tags: z
    .array(reviewTagSchema)
    .default([])
    .transform((tags) => [...new Set(tags)]),
  comment: commentSchema,
});
export type TripReview = z.infer<typeof tripReviewSchema>;

/** POST /driver/trips/{id}/reviews, REV-4: «Всё хорошо» или оценка каждого. */
export const driverReviewsSchema = z.union([
  z.object({ allGood: z.literal(true) }),
  z.object({
    riders: z
      .array(
        z.object({ requestId: z.uuid().toLowerCase(), stars: starsSchema, comment: commentSchema }),
      )
      .min(1)
      .max(4),
  }),
]);
export type DriverReviews = z.infer<typeof driverReviewsSchema>;

/** POST /trips/{id}/complaints, для пассажира и водителя. */
export const complaintSchema = z.object({ text: z.string().trim().min(1).max(1000) });
export type Complaint = z.infer<typeof complaintSchema>;
export const complaintSentSchema = z.object({ id: z.uuid() });
export type ComplaintSent = z.infer<typeof complaintSentSchema>;

/** GET /admin/complaints. Новые сверху. */
export const complaintEntrySchema = needsHelp.extend({
  departsAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  text: z.string(),
  person: z.object({ name: z.string(), phone: z.string().nullable(), isDriver: z.boolean() }),
  driver: driverContactSchema.nullable(),
  plate: z.string().nullable(),
  status: caseStatusSchema,
  resolution: z.string().nullable(),
});
export type ComplaintEntry = z.infer<typeof complaintEntrySchema>;
export const complaintPageSchema = z.object({
  items: z.array(complaintEntrySchema),
  nextCursor: z.uuid().nullable(),
});
export type ComplaintPage = z.infer<typeof complaintPageSchema>;

/** PATCH /admin/complaints/{id}: взять, отпустить, решить. */
export const caseChangeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('open') }),
  z.object({ status: z.literal('in_work') }),
  z.object({ status: z.literal('resolved'), resolution: z.string().trim().min(1).max(1000) }),
]);
export type CaseChange = z.infer<typeof caseChangeSchema>;
