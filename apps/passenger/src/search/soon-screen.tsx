import { Card, Header, Row, Screen, Txt, useMessages } from '@taxi/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCatalog, useTexts } from './use-catalog';

/** Временно вместо экранов T-208 и T-209: показывает, что выбор дошёл. */
export function SoonScreen({ screen }: { screen: 'cars' | 'seat' | 'wish' }) {
  const { soon: t } = useMessages();
  const router = useRouter();
  const texts = useTexts();
  const { routeId, date, time, seats, isUrgent } = useLocalSearchParams<{
    routeId?: string;
    date?: string;
    time?: string;
    seats?: string;
    isUrgent?: string;
  }>();
  const route = useCatalog().data?.routes.find(({ id }) => id === routeId);
  return (
    <Screen header={<Header title={t[screen]} onBack={router.back} />}>
      <Card>
        <Txt>{t.text}</Txt>
        {route && <Row label={t.route} value={texts.route(route)} />}
        {date && <Row label={t.day} value={texts.date(date)} />}
        {time && <Row label={t.time} value={time} />}
        {isUrgent && <Row label={t.time} value={t.urgent} />}
        {seats && <Row label={t.seats} value={seats} />}
      </Card>
    </Screen>
  );
}
