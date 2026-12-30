import { radius, space } from '@taxi/tokens';
import { fontStyle, Icon, useColors } from '@taxi/ui';
import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';

/** Вид нижней панели, одинаковый в двух приложениях. Сами вкладки у каждого свои. */
export function useTabLook() {
  const colors = useColors();
  return {
    screenOptions: {
      headerShown: false,
      tabBarHideOnKeyboard: true,
      tabBarActiveTintColor: colors.text,
      tabBarInactiveTintColor: colors.muted,
      tabBarLabelStyle: fontStyle('label'),
      tabBarStyle: {
        backgroundColor: colors.card,
        borderTopColor: colors.line,
        elevation: 0,
      },
    },
    tab: (title: string, icon: ComponentProps<typeof Icon>['name']) => ({
      title,
      tabBarIcon: ({ focused }: { focused: boolean }) => (
        <View style={[styles.icon, focused && { backgroundColor: colors.accent }]}>
          <Icon name={icon} color={focused ? 'onAccent' : 'muted'} />
        </View>
      ),
    }),
  };
}

const styles = StyleSheet.create({
  icon: { paddingHorizontal: space.lg, paddingVertical: 2, borderRadius: radius.small },
});
