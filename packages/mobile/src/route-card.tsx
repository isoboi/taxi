import { useLanguage } from './app-provider';
import type { Route, RouteEnd } from '@taxi/shared';
import { size, space } from '@taxi/tokens';
import { Button, Card, Divider, IconButton, Sheet, Txt, useMessages } from '@taxi/ui';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

interface RouteCardProps {
  routes: Route[];
  route: Route;
  onChange: (routeId: string) => void;
}

export function RouteCard({ routes, route, onChange }: RouteCardProps) {
  const { search: t } = useMessages();
  const { language } = useLanguage();
  const [side, setSide] = useState<'from' | 'to' | null>(null);

  const find = (from: string, to: string) =>
    routes.find((item) => item.from.cityId === from && item.to.cityId === to);
  const back = find(route.to.cityId, route.from.cityId);
  const ends = routes.map((item) => item[side ?? 'from']);
  const cities = ends.filter(
    (end, index) => ends.findIndex(({ cityId }) => cityId === end.cityId) === index,
  );

  const choose = ({ cityId }: RouteEnd) => {
    const from = side === 'from' ? cityId : route.from.cityId;
    const to = side === 'to' ? cityId : route.to.cityId;
    // выбрали тот же город, что с другой стороны: значит едут обратно
    const next =
      from === to
        ? back
        : (find(from, to) ?? routes.find((item) => item[side ?? 'from'].cityId === cityId));
    setSide(null);
    if (next) onChange(next.id);
  };

  const city = (which: 'from' | 'to') => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t[which]}: ${route[which].city[language]}`}
      onPress={() => setSide(which)}
      style={({ pressed }) => [styles.city, pressed && styles.pressed]}
    >
      <Txt variant="label" color="muted">
        {t[which]}
      </Txt>
      <Txt variant="heading">{route[which].city[language]}</Txt>
    </Pressable>
  );

  return (
    <Card>
      <View style={styles.row}>
        <View style={styles.cities}>
          {city('from')}
          <Divider />
          {city('to')}
        </View>
        <IconButton
          icon="swap"
          label={t.swap}
          disabled={!back}
          onPress={() => back && onChange(back.id)}
        />
      </View>
      <Sheet visible={side !== null} title={t[side ?? 'from']} onClose={() => setSide(null)}>
        {cities.map((end) => (
          <Button
            key={end.cityId}
            variant="secondary"
            label={end.city[language]}
            onPress={() => choose(end)}
          />
        ))}
      </Sheet>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cities: { flex: 1, gap: space.sm },
  city: { minHeight: size.touch, justifyContent: 'center' },
  pressed: { opacity: 0.7 },
});
