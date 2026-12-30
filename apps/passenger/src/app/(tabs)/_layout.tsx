import { useTabLook } from '@taxi/mobile';
import { useMessages } from '@taxi/ui';
import { Tabs } from 'expo-router/js-tabs';
import { useStartScreen } from '../../request/use-start-screen';

export default function TabsLayout() {
  useStartScreen();
  const { tabs } = useMessages();
  const { screenOptions, tab } = useTabLook();
  return (
    <Tabs screenOptions={screenOptions}>
      <Tabs.Screen name="index" options={tab(tabs.request, 'car')} />
      <Tabs.Screen name="trips" options={tab(tabs.trips, 'list')} />
      <Tabs.Screen name="profile" options={tab(tabs.profile, 'person')} />
    </Tabs>
  );
}
