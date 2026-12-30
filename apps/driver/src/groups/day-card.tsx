import { useCalendar, useTexts } from '@taxi/mobile';
import { Card, Segmented, useMessages } from '@taxi/ui';

interface DayCardProps {
  date: string;
  day: 'today' | 'tomorrow' | 'date';
  hasToday: boolean;
  first: string;
  last: string;
  /** 'today', 'tomorrow' или дата. */
  onChange: (day: string) => void;
}

/** Сегодня, завтра или день из календаря. */
export function DayCard({ date, day, hasToday, first, last, onChange }: DayCardProps) {
  const { search } = useMessages();
  const texts = useTexts();
  const calendar = useCalendar({ value: date, first, last, onPick: onChange });
  return (
    <Card>
      <Segmented
        label={search.day}
        options={[
          { value: 'today', label: search.today, disabled: !hasToday },
          { value: 'tomorrow', label: search.tomorrow },
          { value: 'date', label: day === 'date' ? texts.date(date) : search.date },
        ]}
        value={day}
        onChange={(next) => (next === 'date' ? calendar.open() : onChange(next))}
      />
      {calendar.element}
    </Card>
  );
}
