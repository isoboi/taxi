import { Gallery, useAppFonts } from '@taxi/ui';
import { StatusBar } from 'expo-status-bar';

// Временно: экран со всеми компонентами. Настоящий первый экран появится в T-103.
export default function App() {
  if (!useAppFonts()) return null;
  return (
    <>
      <Gallery initialTheme="passenger" />
      <StatusBar style="light" />
    </>
  );
}
