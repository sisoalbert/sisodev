import { NativeTabs } from 'expo-router/native-tabs';
import { DynamicColorIOS, Platform } from 'react-native';

import { Colors } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { haptic } from '@/lib/haptics';

// These tabs pad their scroll views with the safe-area insets themselves, so iOS must not add its own on top.
// iOS only: on Android the same prop removes the wrapper that keeps content above the tab bar.
const disableAutomaticContentInsets = Platform.OS === 'ios';

const tabListeners = { tabPress: () => haptic('select') };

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
      <NativeTabs.Trigger
        name="index"
        listeners={tabListeners}
        disableAutomaticContentInsets={disableAutomaticContentInsets}>
        <NativeTabs.Trigger.Label>Message</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'bubble.left', selected: 'bubble.left.fill' }}
          md="chat_bubble"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger
        name="notes"
        listeners={tabListeners}
        disableAutomaticContentInsets={disableAutomaticContentInsets}>
        <NativeTabs.Trigger.Label>Notes</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'book', selected: 'book.fill' }}
          md="menu_book"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger
        name="automations"
        listeners={tabListeners}
        disableAutomaticContentInsets={disableAutomaticContentInsets}>
        <NativeTabs.Trigger.Label>Automations</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'bolt', selected: 'bolt.fill' }}
          md="bolt"
        />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="profile" prominent listeners={tabListeners}>
        <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'person.crop.circle', selected: 'person.crop.circle.fill' }}
          md="account_circle"
        />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
