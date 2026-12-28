import { format, type Language } from '@taxi/i18n';
import type { ThemeName } from '@taxi/tokens';
import { type ReactNode, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button } from './button';
import { Card, Divider, Row, Tag } from './card';
import { Segmented, Stars, Stepper } from './controls';
import { Banner, BottomBar, EmptyState, Sheet, Skeleton } from './feedback';
import { CodeField, Field, PhoneField } from './fields';
import { Header, Screen } from './screen';
import { type Seat, SeatMap, SeatMini, type SeatNo } from './seats';
import { Txt } from './text';
import { UiProvider, useMessages } from './theme';
import { Countdown, PlaceCard, PlateNumber, TimeScale } from './trip';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nothing = () => undefined;

/** Все компоненты сразу. Временно первый экран приложений, до регистрации (T-103). */
export function Gallery({ initialTheme }: { initialTheme: ThemeName }) {
  const [theme, setTheme] = useState(initialTheme);
  const [language, setLanguage] = useState<Language>('ru');
  return (
    <UiProvider theme={theme} language={language}>
      <Components theme={theme} onTheme={setTheme} language={language} onLanguage={setLanguage} />
    </UiProvider>
  );
}

interface ComponentsProps {
  theme: ThemeName;
  onTheme: (theme: ThemeName) => void;
  language: Language;
  onLanguage: (language: Language) => void;
}

function Components({ theme, onTheme, language, onLanguage }: ComponentsProps) {
  const { gallery: t } = useMessages();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [shift, setShift] = useState<'exact' | 'half' | 'hour' | 'any'>('hour');
  const [hour, setHour] = useState(9);
  const [stars, setStars] = useState(4);
  const [own, setOwn] = useState<SeatNo[]>([4]);
  const [sheet, setSheet] = useState(false);
  const [until] = useState(() => new Date(Date.now() + 165_000));

  const at = (value: number) => `${String(value).padStart(2, '0')}:00`;
  const sum = (value: number) => format(t.somoni, { sum: value });
  const seat = (seatNo: SeatNo, price: number): Seat => ({
    seatNo,
    status: own.includes(seatNo) ? 'own' : 'free',
    price: sum(price),
  });
  const seats: Seat[] = [
    seat(1, 170),
    { seatNo: 2, status: 'taken' },
    { seatNo: 3, status: 'held' },
    seat(4, 150),
  ];
  const total = (own.includes(1) ? 170 : 0) + (own.includes(4) ? 150 : 0);

  return (
    <Screen
      header={<Header title={t.title} subtitle={t.subtitle} onBack={nothing} />}
      banner={<Banner text={t.offline} />}
      footer={
        <BottomBar caption={t.total} value={sum(total)}>
          <Button label={t.takeSeat} disabled={total === 0} onPress={() => wait(1500)} />
        </BottomBar>
      }
    >
      <Card>
        <Segmented
          label={t.theme}
          options={[
            { value: 'passenger', label: t.passenger },
            { value: 'driver', label: t.driverTheme },
          ]}
          value={theme}
          onChange={onTheme}
        />
        <Segmented
          label={t.language}
          options={[
            { value: 'ru', label: 'Русский' },
            { value: 'tg', label: 'Тоҷикӣ' },
          ]}
          value={language}
          onChange={onLanguage}
        />
      </Card>

      <Section title={t.texts}>
        <Txt variant="display">{t.where}</Txt>
        <Txt variant="number">10:00</Txt>
        <Txt>Ғ ғ Ӣ ӣ Қ қ Ӯ ӯ Ҳ ҳ Ҷ ҷ</Txt>
      </Section>

      <Section title={t.buttons}>
        <Button label={t.find} onPress={() => wait(1500)} />
        <Button label={t.callDispatcher} variant="secondary" onPress={nothing} />
        <Button label={t.cancelTrip} variant="danger" onPress={() => setSheet(true)} />
        <Button label={t.getSms} variant="text" onPress={nothing} />
        <Button label={t.unavailable} disabled onPress={nothing} />
      </Section>

      <Section title={t.tags}>
        <View style={styles.tags}>
          <Tag label={t.driverFound} tone="ok" />
          <Tag label={t.searching} tone="wait" />
          <Tag label={t.urgent} tone="error" />
          <Tag label="4,8" />
        </View>
        <Row label={t.seatsCount} value="2" />
        <Divider />
        <Row label={t.price} value={sum(320)} />
      </Section>

      <Section title={t.input}>
        <Field label={t.name} value={name} onChangeText={setName} hint={t.nameHint} />
        <Field label={t.name} value="" onChangeText={nothing} error={t.nameError} />
        <PhoneField value={phone} onChange={setPhone} />
        <CodeField value={code} onChange={setCode} />
        <Segmented
          label={t.shift}
          options={[
            { value: 'exact', label: t.exact },
            { value: 'half', label: t.min30 },
            { value: 'hour', label: t.hour1 },
            { value: 'any', label: t.any },
          ]}
          value={shift}
          onChange={setShift}
        />
        <Stepper
          label={t.departure}
          value={at(hour)}
          onLess={() => setHour(hour - 1)}
          onMore={() => setHour(hour + 1)}
          canLess={hour > 5}
          canMore={hour < 19}
        />
        <TimeScale
          start="04:00"
          end="20:00"
          from={at(hour - 1)}
          to={at(hour + 1)}
          wish={at(hour)}
        />
      </Section>

      <Section title={t.trip}>
        <SeatMap
          seats={seats}
          driver={theme === 'passenger' ? 'Фаррух' : undefined}
          onPress={(seatNo) =>
            setOwn(own.includes(seatNo) ? own.filter((no) => no !== seatNo) : [...own, seatNo])
          }
        />
        <View style={styles.line}>
          <Txt color="muted">{t.holdSeat}</Txt>
          <Countdown until={until} serverOffset={0} variant="heading" />
        </View>
        <View style={styles.line}>
          <SeatMini seats={seats} />
          <PlateNumber value="1234 AA 02" />
          <Stars value={4.8} />
        </View>
      </Section>
      <PlaceCard title={t.place} hint={t.placeHint} onMap={nothing} />
      <Section title={t.rate}>
        <Stars value={stars} onChange={setStars} />
      </Section>

      <Section title={t.states}>
        <Banner text={t.seatTaken} action={{ label: t.retry, onPress: nothing }} />
        <Banner text={t.arrived} tone="ok" />
        <Skeleton height={96} />
        <EmptyState
          title={t.emptyTitle}
          text={t.emptyText}
          action={{ label: t.leaveRequest, onPress: nothing }}
        />
        <Button variant="secondary" label={t.openSheet} onPress={() => setSheet(true)} />
      </Section>

      <Sheet visible={sheet} title={t.sheetTitle} onClose={() => setSheet(false)}>
        <Txt>{t.sheetText}</Txt>
        <Button variant="danger" label={t.cancelTrip} onPress={() => setSheet(false)} />
        <Button variant="secondary" label={t.keepTrip} onPress={() => setSheet(false)} />
      </Sheet>
    </Screen>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <Txt variant="heading" accessibilityRole="header">
        {title}
      </Txt>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  line: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
});
