import { format } from '@taxi/i18n';
import { useMessages } from '@taxi/ui';

/** «2031-06-01» в «1 июня 2031». */
export function useDateText(): (day: string) => string {
  const { documents: t, months } = useMessages();
  return (date) => {
    const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
    return format(t.date, { day, month: months[month - 1] ?? '', year });
  };
}
