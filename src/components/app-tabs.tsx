import { NativeTabs } from 'expo-router/native-tabs';
import { DynamicColorIOS, Platform, useColorScheme } from 'react-native';

import { Colors } from '@/constants/theme';

export default function AppTabs() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];

  const dynamicTint =
    Platform.OS === 'ios'
      ? DynamicColorIOS({ dark: 'white', light: 'black' })
      : colors.text;

  return (
    <NativeTabs
      minimizeBehavior="onScrollDown"
      backgroundColor={colors.background}
      indicatorColor={colors.backgroundElement}
      tintColor={dynamicTint}
      labelStyle={{
        default: {
          color:
            Platform.OS === 'ios'
              ? DynamicColorIOS({ dark: 'white', light: 'black' })
              : colors.textSecondary,
        },
        selected: {
          color: dynamicTint,
        },
      }}>
      <NativeTabs.Trigger name="avatar" prominent>
        <NativeTabs.Trigger.Label>Avatar</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }}
          md="account_circle"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>Message</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'bubble.left', selected: 'bubble.left.fill' }}
          md="chat_bubble"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="automations">
        <NativeTabs.Trigger.Label>Automations</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'bolt', selected: 'bolt.fill' }}
          md="bolt"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="notifications">
        <NativeTabs.Trigger.Label>Notifications</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'bell', selected: 'bell.fill' }}
          md="notifications"
        />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
