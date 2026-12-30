import { ApiFailure, useErrorText } from '@taxi/mobile';
import { EmptyState, useMessages } from '@taxi/ui';
import { useRouter } from 'expo-router';
import { codeOf } from './use-groups';

const CLOSED = new Set(['DRIVER_NOT_APPROVED', 'DRIVER_BLOCKED', 'DOCUMENT_EXPIRED']);
/** Водителю сейчас нельзя брать поездки. Взятых это не касается. */
export const isDriverClosed = (error: unknown) => CLOSED.has(codeOf(error) ?? '');

export function DriverClosed({ error }: { error: unknown }) {
  const { groups: t, driverBlocked } = useMessages();
  const router = useRouter();
  const errorText = useErrorText();
  // DOC-7: сегодня документ ещё действует, а в день поездки уже нет
  const isLater = error instanceof ApiFailure && typeof error.details.date === 'string';
  return (
    <EmptyState
      title={t.closedTitle}
      text={isLater ? t.expiresBefore : errorText(error)}
      action={
        codeOf(error) === 'DRIVER_BLOCKED'
          ? { label: driverBlocked.more, onPress: () => router.push('/blocked') }
          : { label: t.toDocuments, onPress: () => router.push('/documents') }
      }
    />
  );
}
