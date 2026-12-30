import { format } from '@taxi/i18n';
import { callPhone, LoadFailed, useConfig, useErrorText } from '@taxi/mobile';
import { AskNotifications } from '@taxi/mobile/push';
import { type DriverDocumentView, type DriverView, serviceDay } from '@taxi/shared';
import {
  Banner,
  BottomBar,
  Button,
  Card,
  Header,
  Row,
  Screen,
  Skeleton,
  Tag,
  type Tone,
  Txt,
  useMessages,
} from '@taxi/ui';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { SignOut } from '../profile/sign-out';
import { useDateText } from './use-date-text';
import { isEditable, isLacking, useDriver } from './use-driver';

const tones: Record<DriverDocumentView['status'], Tone> = {
  missing: 'neutral',
  draft: 'neutral',
  pending: 'wait',
  approved: 'ok',
  needs_photo: 'error',
  rejected: 'error',
  expired: 'error',
};

interface DocumentsScreenProps {
  /** Есть, если открыли из профиля. До одобрения водитель видит только этот экран (DRV-1). */
  onBack?: () => void;
}

/** 1. Документы. */
export function DocumentsScreen({ onBack }: DocumentsScreenProps) {
  const { documents: t } = useMessages();
  const errorText = useErrorText();
  const { view, submit } = useDriver();
  const [failure, setFailure] = useState<unknown>(null);
  const { data, error, refetch } = view;
  const header = <Header title={t.title} subtitle={t.subtitle} onBack={onBack} />;
  const signOut = !onBack && <SignOut />;

  if (!data)
    return (
      <Screen header={header}>
        {error ? (
          <LoadFailed
            error={error}
            onRetry={async () => {
              await refetch();
            }}
          />
        ) : (
          <>
            <Skeleton height={80} />
            <Skeleton height={120} />
            <Skeleton height={120} />
          </>
        )}
        {signOut}
      </Screen>
    );

  const problem = failure ?? error;
  const canSubmit = data.status === 'draft' || data.status === 'needs_photo';
  const lacks = [
    ...data.documents.filter(isLacking).map(({ type }) => t[type].toLowerCase()),
    ...(data.vehicle ? [] : [t.lacksCar]),
  ];
  const send = async () => {
    setFailure(null);
    await submit().catch(setFailure);
  };
  return (
    <Screen
      header={header}
      banner={problem ? <Banner text={errorText(problem)} /> : undefined}
      footer={
        canSubmit && (
          <BottomBar>
            {lacks.length > 0 && (
              <Txt variant="small" color="muted">
                {format(t.lacks, { list: lacks.join(', ') })}
              </Txt>
            )}
            <Button label={t.submit} disabled={lacks.length > 0} onPress={send} />
          </BottomBar>
        )
      }
    >
      <State driver={data} />
      <Vehicle driver={data} />
      {data.documents.map((document) => (
        <Document key={document.type} document={document} editable={isEditable(data)} />
      ))}
      {signOut}
      {/* теперь понятно, о чём сообщать (REG-6) */}
      {data.status === 'pending' && <AskNotifications />}
    </Screen>
  );
}

/** Что сейчас с анкетой и что делать дальше. */
function State({ driver }: { driver: DriverView }) {
  const { documents: t, errors, driverBlocked } = useMessages();
  const router = useRouter();
  const dateText = useDateText();
  const dispatcher = useConfig().data?.dispatcherPhone;
  switch (driver.status) {
    case 'draft':
      return <Banner tone="neutral" text={t.stateDraft} />;
    case 'pending':
      return <Banner tone="wait" text={t.statePending} />;
    case 'needs_photo':
      return <Banner text={t.stateNeedsPhoto} />;
    case 'rejected':
      return (
        <Banner
          text={[t.stateRejected, driver.reason, t.askDispatcher]
            .filter(Boolean)
            .map((text) => text?.replace(/\.$/, ''))
            .join('. ')}
          {...(dispatcher && {
            action: {
              label: t.callDispatcher,
              onPress: () => callPhone(dispatcher),
            },
          })}
        />
      );
    case 'approved':
      if (driver.closedBy === 'DRIVER_BLOCKED' && driver.blockedUntil)
        return (
          <Banner
            text={format(t.blockedUntil, {
              date: dateText(serviceDay(new Date(driver.blockedUntil))),
            })}
            action={{ label: driverBlocked.more, onPress: () => router.push('/blocked') }}
          />
        );
      return driver.closedBy ? (
        <Banner text={errors[driver.closedBy]} />
      ) : (
        <Banner tone="ok" text={t.stateApproved} />
      );
  }
}

function Vehicle({ driver }: { driver: DriverView }) {
  const { documents: t } = useMessages();
  const router = useRouter();
  const { vehicle } = driver;
  return (
    <Card>
      <Txt variant="heading" accessibilityRole="header">
        {t.car}
      </Txt>
      {vehicle && (
        <>
          <Row label={t.plate} value={vehicle.plate} />
          <Row label={t.model} value={vehicle.model} />
          <Row label={t.color} value={vehicle.color} />
        </>
      )}
      {isEditable(driver) && (
        <Button
          variant="secondary"
          label={vehicle ? t.changeCar : t.addCar}
          onPress={() => router.push('/documents/vehicle')}
        />
      )}
    </Card>
  );
}

function Document({ document, editable }: { document: DriverDocumentView; editable: boolean }) {
  const { documents: t } = useMessages();
  const router = useRouter();
  const dateText = useDateText();
  const { type, status, expiresAt, reason, hasValid } = document;
  const action = {
    missing: t.shoot,
    draft: t.retake,
    pending: t.replace,
    approved: t.replace,
    needs_photo: t.retake,
    rejected: t.retake,
    expired: t.replace,
  }[status];
  return (
    <Card>
      <Txt variant="heading">{t[type]}</Txt>
      <Tag label={status === 'missing' ? t.notShot : t[status]} tone={tones[status]} />
      {reason && <Txt color="dangerText">{reason}</Txt>}
      {expiresAt && (
        <Txt color="muted">
          {status === 'expired'
            ? dateText(expiresAt)
            : format(t.until, { date: dateText(expiresAt) })}
        </Txt>
      )}
      {hasValid && status !== 'approved' && <Txt color="muted">{t.oldValid}</Txt>}
      {editable && (
        <Button
          variant="secondary"
          label={action}
          accessibilityLabel={`${t[type]}: ${action}`}
          onPress={() => router.push({ pathname: '/documents/[type]', params: { type } })}
        />
      )}
    </Card>
  );
}
