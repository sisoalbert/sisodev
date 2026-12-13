import {
  Tabs,
  TabList,
  TabTrigger,
  TabSlot,
  TabTriggerSlotProps,
  TabListProps,
} from 'expo-router/ui';
import { type ComponentPropsWithRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Fonts } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

import classes from './app-tabs.module.css';

type TabIconName = 'message' | 'notes' | 'automations' | 'profile';

function TabIcon({
  name,
  focused,
  color,
}: {
  name: TabIconName;
  focused?: boolean;
  color: string;
}) {
  switch (name) {
    case 'profile':
      return focused ? (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2Zm0 4.1a3.15 3.15 0 1 1 0 6.3 3.15 3.15 0 0 1 0-6.3Zm5.85 12.1A8.52 8.52 0 0 1 6.15 18.2C7.45 15.65 9.55 14.3 12 14.3s4.55 1.35 5.85 3.9Z"
            fill={color}
          />
        </svg>
      ) : (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9.25" stroke={color} strokeWidth="1.75" />
          <circle cx="12" cy="9.2" r="3" stroke={color} strokeWidth="1.75" />
          <path
            d="M6.4 18.25C7.65 15.85 9.65 14.65 12 14.65s4.35 1.2 5.6 3.6"
            stroke={color}
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'message':
      return (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M6.5 4.25h11A3.25 3.25 0 0 1 20.75 7.5v7A3.25 3.25 0 0 1 17.5 17.75h-7.2l-3.85 2.7c-.45.32-1.05-.05-.95-.6l.55-2.3A3.25 3.25 0 0 1 3.25 14.5v-7A3.25 3.25 0 0 1 6.5 4.25Z"
            fill={focused ? color : 'none'}
            stroke={focused ? 'none' : color}
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'notes':
      return (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5.25 4.75A1.5 1.5 0 0 1 6.75 3.25H18a.75.75 0 0 1 .75.75v13.5a.75.75 0 0 1-.75.75H6.75a1.5 1.5 0 0 0-1.5 1.5V4.75Zm0 14.5a1.5 1.5 0 0 0 1.5 1.5H18"
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.22 : 0}
            stroke={color}
            strokeWidth="1.75"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <path d="M9 8h6M9 11.5h4" stroke={color} strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );

    case 'automations':
      return (
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M13.3 2.6L5.6 12.7c-.35.46-.02 1.12.56 1.12h5.1l-.95 7.58c-.08.64.74.98 1.13.47l7.7-10.1c.35-.46.02-1.12-.56-1.12h-5.1l.95-7.58c.08-.64-.74-.98-1.13-.47Z"
            fill={focused ? color : 'none'}
            stroke={focused ? 'none' : color}
            strokeWidth="1.75"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}

export default function AppTabs() {
  return (
    <Tabs>
      <TabSlot style={{ height: '100%' }} />
      <TabList asChild>
        <CustomTabList>
          <TabTrigger name="index" href="/" asChild>
            <TabButton icon="message">Message</TabButton>
          </TabTrigger>
          <TabTrigger name="notes" href="/notes" asChild>
            <TabButton icon="notes">Notes</TabButton>
          </TabTrigger>
          <TabTrigger name="automations" href="/automations" asChild>
            <TabButton icon="automations">Automations</TabButton>
          </TabTrigger>
          <TabTrigger name="profile" href="/profile" asChild>
            <TabButton icon="profile">Profile</TabButton>
          </TabTrigger>
        </CustomTabList>
      </TabList>
    </Tabs>
  );
}

type TabButtonProps = Omit<TabTriggerSlotProps, 'ref'> & {
  icon: TabIconName;
  ref?: ComponentPropsWithRef<typeof Pressable>['ref'];
};

export function TabButton({ children, icon, isFocused, ...props }: TabButtonProps) {
  const isDark = useColorScheme() === 'dark';
  const tintColor = isDark ? '#FFFFFF' : '#000000';

  const triggerClassName = [
    classes.tabTrigger,
    isDark ? classes.tabTriggerDark : classes.tabTriggerLight,
    isFocused ? (isDark ? classes.tabTriggerActiveDark : classes.tabTriggerActiveLight) : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={triggerClassName}>
      <Pressable
        {...props}
        accessibilityRole="tab"
        accessibilityState={{ selected: !!isFocused }}
        style={({ pressed }) => [styles.tabButton, pressed && styles.pressed]}>
        <TabIcon name={icon} focused={isFocused} color={tintColor} />
        <Text
          numberOfLines={1}
          style={[
            styles.label,
            { color: tintColor, fontWeight: isFocused ? '600' : '500' },
          ]}>
          {children}
        </Text>
      </Pressable>
    </div>
  );
}

export function CustomTabList({ children, ...props }: TabListProps) {
  const isDark = useColorScheme() === 'dark';

  return (
    <View {...props} style={styles.tabListRoot}>
      <nav aria-label="Primary" className={classes.tabListWrapper}>
        <div
          role="tablist"
          className={`${classes.pill} ${isDark ? classes.pillDark : classes.pillLight}`}>
          {children}
        </div>
      </nav>
    </View>
  );
}

const styles = StyleSheet.create({
  tabListRoot: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    pointerEvents: 'box-none',
  },
  tabButton: {
    width: '100%',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingTop: 7,
    paddingBottom: 6,
    paddingHorizontal: 4,
    borderRadius: 9999,
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.96 }],
  },
  label: {
    fontFamily: Fonts.sans,
    fontSize: 10.5,
    lineHeight: 13,
    letterSpacing: -0.08,
  },
});
