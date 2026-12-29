import { Linking, Platform } from 'react-native';

/** «На карте»: карты телефона с точкой. Нет приложения карт: открываем в браузере. */
export async function openMap({ lat, lng }: { lat: number; lng: number }, name: string) {
  const point = `${lat},${lng}`;
  const label = encodeURIComponent(name);
  const app =
    Platform.OS === 'ios' ? `maps:?q=${label}&ll=${point}` : `geo:${point}?q=${point}(${label})`;
  await Linking.openURL(app)
    .catch(() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${point}`))
    .catch(() => undefined);
}
