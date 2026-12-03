import { Chat, type IMessage } from '@kesha-antonov/react-native-chat';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { useSystemsStore } from '@/store/systems-store';

export default function ChatDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const theme = useTheme();
  const contentWidth = useContentWidth();
  const system = useSystemsStore((state) => state.systems.find((item) => item.id === id));
  const systemName = system?.name ?? 'AI System';

  const [messages, setMessages] = useState<IMessage[]>(() => [
    {
      _id: `welcome-${id ?? 'system'}`,
      text: `Hey! I'm ${systemName}. How can I help you today?`,
      createdAt: new Date(),
      user: {
        _id: id ?? 'assistant',
        name: systemName,
      },
    },
  ]);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const handleSend = useCallback((newMessages: IMessage[] = []) => {
    setMessages((previousMessages) => Chat.append(previousMessages, newMessages));
  }, []);

  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <View
        style={[
          styles.container,
          contentWidth !== undefined && { width: contentWidth },
        ]}>
        <View
          style={[
            styles.header,
            {
              paddingTop: Math.max(insets.top, Spacing.three),
              borderBottomColor: theme.backgroundSelected,
            },
          ]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={handleBack}
            style={({ pressed }) => [
              styles.backButton,
              { borderColor: theme.text },
              pressed && styles.pressed,
            ]}>
            <Icon name="arrow-left" size={20} color={theme.text} />
          </Pressable>

          <View style={styles.titleGroup}>
            <View style={[styles.avatarCircle, { borderColor: theme.text }]}>
              <Icon name="user" size={18} color={theme.text} />
            </View>
            <View style={styles.titleText}>
              <ThemedText numberOfLines={1} style={styles.systemName}>
                {systemName}
              </ThemedText>
              <ThemedText themeColor="textSecondary" style={styles.systemStatus}>
                Active • Primary Workspace
              </ThemedText>
            </View>
          </View>
        </View>

        <View style={styles.chatContainer}>
          <Chat
            messages={messages}
            onSend={handleSend}
            user={{ _id: 1, name: 'You' }}
            colorScheme={colorScheme}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  container: {
    flex: 1,
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: {
    flex: 1,
    gap: 2,
  },
  systemName: {
    fontSize: 16,
    fontWeight: '600',
  },
  systemStatus: {
    fontSize: 13,
    fontWeight: '400',
  },
  chatContainer: {
    flex: 1,
  },
});
