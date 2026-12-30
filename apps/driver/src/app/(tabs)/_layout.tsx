import { useTabLook } from '@taxi/mobile';
import { useMessages } from '@taxi/ui';
import { Tabs } from 'expo-router/js-tabs';
import { StartGate } from '../../trips/start-gate';

export default function TabsLayout() {
  const { tabs } = useMessages();
  const { screenOptions, tab } = useTabLook();
  return (
    <StartGate>
      <Tabs screenOptions={screenOptions}>
        <Tabs.Screen name="index" options={tab(tabs.groups, 'car')} />
        <Tabs.Screen name="trips" options={tab(tabs.trips, 'list')} />
        <Tabs.Screen name="profile" options={tab(tabs.profile, 'person')} />
      </Tabs>
    </StartGate>
  );
}
