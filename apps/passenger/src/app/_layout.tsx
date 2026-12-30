import { AppProvider, useSession } from '@taxi/mobile';
import { useNotifications } from '@taxi/mobile/push';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useOpenNotification } from '../question/use-open-notification';

export default function Layout() {
  return (
    <AppProvider app="passenger" theme="passenger" apiUrl={process.env.EXPO_PUBLIC_API_URL}>
      <Routes />
      <StatusBar style="light" />
    </AppProvider>
  );
}

function Routes() {
  const signedIn = useSession().status === 'user';
  useNotifications(useOpenNotification());
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="now" />
        <Stack.Screen name="cars" />
        <Stack.Screen name="wish" />
        <Stack.Screen name="trip/[id]/seat" />
        <Stack.Screen name="request/[id]" />
        <Stack.Screen name="question/[id]" />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="(auth)/login" />
      </Stack.Protected>
      {/* только для разработки: taxi-passenger://gallery */}
      <Stack.Protected guard={__DEV__}>
        <Stack.Screen name="gallery" />
      </Stack.Protected>
    </Stack>
  );
}
