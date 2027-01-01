import { ActivityIndicator, Modal, StyleSheet, View } from 'react-native';
import Animated, { SlideInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar } from '@/components/agent-avatar';
import { STATUS_COLORS } from '@/components/office/workstation';
import { Pressable } from '@/components/pressable';
import { DANGER, Pill } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { agentTextPreview } from '@/lib/agent-markdown';
import type { AgentStatus } from '@/lib/agent-status';
import type { Agent } from '@/lib/agents-api';
import type { ConversationSummary } from '@/lib/chat-api';
import { formatReminderTime } from '@/lib/reminder-format';

type AgentPanelProps = {
  agent: Agent;
  status: AgentStatus;
  /** The chat with this agent, if there is one. */
  conversation: ConversationSummary | undefined;
  /** Shown instead of the latest message while the chats are not loaded. */
  conversationNote: string;
  opening: boolean;
  error: string | null;
  onOpenChat: () => void;
  onClose: () => void;
};

function Fact({ label, value, lines }: { label: string; value: string; lines?: number }) {
  return (
    <View style={styles.fact}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText numberOfLines={lines}>{value}</ThemedText>
    </View>
  );
}

/** Bottom sheet about one agent, opened from its desk. Tap outside it to go back to the office. */
export function AgentPanel({
  agent,
  status,
  conversation,
  conversationNote,
  opening,
  error,
  onOpenChat,
  onClose,
}: AgentPanelProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const last = conversation?.lastMessage ?? null;

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <View style={styles.fill}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to the office"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <Animated.View
          entering={SlideInDown.duration(220)}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: theme.background,
              borderColor: theme.backgroundSelected,
              paddingBottom: Spacing.four + insets.bottom,
            },
          ]}>
          <View style={[styles.handle, { backgroundColor: theme.backgroundSelected }]} />

          <View style={styles.header}>
            <AgentAvatar color={agent.color} eyes={agent.eyes} size={56} />
            <View style={styles.headerText}>
              <ThemedText accessibilityRole="header" numberOfLines={1} style={styles.name}>
                {agent.name}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                @{agent.handle}
              </ThemedText>
            </View>
            <Pill label={status === 'running' ? 'Running' : 'Idle'} color={STATUS_COLORS[status]} />
          </View>

          {agent.description ? (
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
              {agent.description}
            </ThemedText>
          ) : null}

          <Fact
            label="Latest message"
            lines={3}
            value={
              last
                ? last.senderId === agent.userId
                  ? agentTextPreview(last.text)
                  : `You: ${last.text}`
                : conversationNote
            }
          />
          {last ? (
            <Fact label="Last activity" value={formatReminderTime(new Date(last.createdAt))} />
          ) : null}

          {error ? (
            <ThemedText accessibilityRole="alert" type="small" style={styles.error}>
              {error}
            </ThemedText>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: theme.backgroundElement },
                pressed && styles.pressed,
              ]}>
              <ThemedText style={styles.buttonText}>Close</ThemedText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open chat with ${agent.name}`}
              disabled={opening}
              onPress={onOpenChat}
              style={({ pressed }) => [
                styles.button,
                styles.primary,
                (pressed || opening) && styles.pressed,
              ]}>
              {opening ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <ThemedText style={[styles.buttonText, styles.primaryText]}>Open chat</ThemedText>
              )}
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    gap: Spacing.three,
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.four,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
  },
  fact: {
    gap: 2,
  },
  error: {
    color: DANGER,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  button: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
  buttonText: {
    fontWeight: '600',
  },
  primary: {
    backgroundColor: '#2563EB',
  },
  primaryText: {
    color: '#FFFFFF',
  },
  pressed: {
    opacity: 0.65,
  },
});
