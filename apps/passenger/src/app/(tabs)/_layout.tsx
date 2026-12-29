import { radius, space } from '@taxi/tokens';
import { fontStyle, Icon, useColors, useMessages } from '@taxi/ui';
import { Tabs } from 'expo-router/js-tabs';
import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { useStartScreen } from '../../request/use-start-screen';

export default function TabsLayout() {
  useStartScreen();
  const colors = useColors();
  const { tabs } = useMessages();
  const tab = (title: string, icon: ComponentProps<typeof Icon>['name']) => ({
    title,
    tabBarIcon: ({ focused }: { focused: boolean }) => (
      <View style={[styles.icon, focused && { backgroundColor: colors.accent }]}>
        <Icon name={icon} color={focused ? 'onAccent' : 'muted'} />
      </View>
    ),
  });
  return (
    <Tabs
      screenOptions={{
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
      }}
    >
      <Tabs.Screen name="index" options={tab(tabs.request, 'car')} />
      <Tabs.Screen name="trips" options={tab(tabs.trips, 'list')} />
      <Tabs.Screen name="profile" options={tab(tabs.profile, 'person')} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  icon: { paddingHorizontal: space.lg, paddingVertical: 2, borderRadius: radius.small },
});
