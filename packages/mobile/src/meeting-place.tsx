import type { RouteEnd } from '@taxi/shared';
import { PlaceCard } from '@taxi/ui';
import { useLanguage } from './app-provider';
import { openMap } from './map';

/** Место встречи с кнопкой «На карте». */
export function MeetingPlace({ from, hint }: { from: RouteEnd; hint?: string }) {
  const { language } = useLanguage();
  const { place } = from;
  const name = place.name[language];
  return <PlaceCard title={name} hint={hint} onMap={() => void openMap(place, name)} />;
}
