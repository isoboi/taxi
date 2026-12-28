import { Onest_400Regular } from '@expo-google-fonts/onest/400Regular';
import { Onest_500Medium } from '@expo-google-fonts/onest/500Medium';
import { Onest_600SemiBold } from '@expo-google-fonts/onest/600SemiBold';
import { Onest_700Bold } from '@expo-google-fonts/onest/700Bold';
import { Onest_800ExtraBold } from '@expo-google-fonts/onest/800ExtraBold';
import { type Language, type Messages, messages } from '@taxi/i18n';
import { type Colors, type ThemeName, themes } from '@taxi/tokens';
import { useFonts } from 'expo-font';
import { createContext, type ReactNode, useContext } from 'react';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';

interface Ui {
  colors: Colors;
  messages: Messages;
}

const UiContext = createContext<Ui | null>(null);

function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('Экран должен быть внутри UiProvider');
  return ui;
}

export const useColors = (): Colors => useUi().colors;
export const useMessages = (): Messages => useUi().messages;

interface UiProviderProps {
  theme: ThemeName;
  language: Language;
  children: ReactNode;
}

export function UiProvider({ theme, language, children }: UiProviderProps) {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <UiContext value={{ colors: themes[theme], messages: messages[language] }}>
        {children}
      </UiContext>
    </SafeAreaProvider>
  );
}

/** Шрифт не загрузился: показываем системный, пустой экран хуже. */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    Onest_400Regular,
    Onest_500Medium,
    Onest_600SemiBold,
    Onest_700Bold,
    Onest_800ExtraBold,
  });
  return loaded || error !== null;
}
