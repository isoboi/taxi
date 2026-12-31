const moment = new Intl.DateTimeFormat('ru', {
  timeZone: 'Asia/Dushanbe',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export const momentText = (at: string): string => moment.format(new Date(at));
