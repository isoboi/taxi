/** Никто не держит. Кто занял место, записывают отдельно. */
export const FREE = {
  status: 'free',
  heldById: null,
  heldByStaffId: null,
  holdExpiresAt: null,
} as const;
/** Занятое место снова свободно. */
export const VACATED = { ...FREE, requestId: null, isLocked: false } as const;
