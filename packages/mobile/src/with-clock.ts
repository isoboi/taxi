/** На сколько часы сервера впереди часов телефона, мс. */
export const withClock = <Result extends { now: string }>(result: Result) => ({
  ...result,
  clockOffset: Date.parse(result.now) - Date.now(),
});
