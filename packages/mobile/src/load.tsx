import { EmptyState, useMessages } from '@taxi/ui';
import { ApiFailure } from './api';

export function useErrorText(): (error: unknown) => string {
  const { errors, ui } = useMessages();
  return (error) => {
    if (!(error instanceof ApiFailure)) return errors.INTERNAL;
    return error.code === 'OFFLINE' ? ui.offline : errors[error.code];
  };
}

interface LoadFailedProps {
  error: unknown;
  onRetry: () => void | Promise<void>;
}

/** Данных нет и загрузить не вышло. */
export function LoadFailed({ error, onRetry }: LoadFailedProps) {
  const { load } = useMessages();
  const errorText = useErrorText();
  return (
    <EmptyState
      title={load.failed}
      text={errorText(error)}
      action={{ label: load.retry, onPress: onRetry }}
    />
  );
}
