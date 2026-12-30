import { AppProvider, useSession } from '@taxi/mobile';
import { useNotifications } from '@taxi/mobile/push';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { forgetPhotos } from '../documents/photo';
import { useOpenNotification } from '../question/use-open-notification';

export default function Layout() {
  // прошлый раз приложение могли закрыть посреди съёмки
  useEffect(forgetPhotos, []);
  return (
    <AppProvider app="driver" theme="driver" apiUrl={process.env.EXPO_PUBLIC_API_URL}>
      <Routes />
      <StatusBar style="light" />
    </AppProvider>
  );
}

function Routes() {
  useNotifications(useOpenNotification());
  const signedIn = useSession().status === 'user';
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="group/[id]" />
        <Stack.Screen name="trip/[id]" />
        <Stack.Screen name="trip/[id]/offers" />
        <Stack.Screen name="trip/[id]/cancel" />
        <Stack.Screen name="question/[id]" />
        <Stack.Screen name="blocked" />
        <Stack.Screen name="own" />
        <Stack.Screen name="documents/index" />
        <Stack.Screen name="documents/[type]" />
        <Stack.Screen name="documents/vehicle" />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="(auth)/login" />
      </Stack.Protected>
      {/* только для разработки: taxi-driver://gallery */}
      <Stack.Protected guard={__DEV__}>
        <Stack.Screen name="gallery" />
      </Stack.Protected>
    </Stack>
  );
}
