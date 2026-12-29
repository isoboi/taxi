import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Button, Sheet, useMessages } from '@taxi/ui';
import { useState } from 'react';
import { Platform } from 'react-native';
import { useApi, useLanguage } from './app-provider';

/** Календарь работает во времени телефона. Полдень не даёт дню съехать в другом поясе. */
export function toPicker(day: string): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12);
}
export function fromPicker(at: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

interface CalendarOptions {
  value: string;
  first: string;
  last: string;
  onPick: (day: string) => void;
  /** До даты годы: день, месяц и год прокруткой, а не по одному месяцу. */
  isFar?: boolean;
}

/** Системный календарь: на Android отдельное окно, на iPhone внутри нашего окна снизу. */
export function useCalendar({ value, first, last, onPick, isFar }: CalendarOptions) {
  const { search } = useMessages();
  const { language } = useLanguage();
  const { options } = useApi();
  const [draft, setDraft] = useState<string | null>(null);
  const range = {
    minimumDate: toPicker(first),
    maximumDate: toPicker(last),
    mode: 'date',
  } as const;

  const open = () => {
    if (Platform.OS !== 'android') return setDraft(value);
    DateTimePickerAndroid.open({
      ...range,
      value: toPicker(value),
      firstDayOfWeek: 1,
      display: isFar ? 'spinner' : 'default',
      onValueChange: (_, at) => onPick(fromPicker(at)),
    });
  };
  const element = draft !== null && (
    <Sheet visible title={search.date} onClose={() => setDraft(null)}>
      <DateTimePicker
        {...range}
        value={toPicker(draft)}
        display={isFar ? 'spinner' : 'inline'}
        locale={language}
        themeVariant={options.app === 'driver' ? 'dark' : 'light'}
        onValueChange={(_, at) => setDraft(fromPicker(at))}
      />
      <Button
        label={search.done}
        onPress={() => {
          setDraft(null);
          onPick(draft);
        }}
      />
    </Sheet>
  );
  return { open, element };
}
