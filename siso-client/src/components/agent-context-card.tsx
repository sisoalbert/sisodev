import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { SectionLabel } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import {
  buildAgentContext,
  type ContextValue,
  formatShare,
  formatTokens,
} from '@/lib/agent-context';
import type { AgentDetails } from '@/lib/agents-api';
import { useChatStore } from '@/store/chat-store';

function describe(value: ContextValue, format: (value: number) => string = String): string {
  if (value === 'unsupported') return 'Not supported';
  return value === 'unknown' ? '—' : format(value);
}

function Line({
  label,
  value,
  share,
  color,
  format,
}: {
  label: string;
  value: ContextValue;
  /** Given (even as null) on lines that have a percentage column. */
  share?: string | null;
  color?: string;
  format?: (value: number) => string;
}) {
  const text = describe(value, format);
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${text}${share ? `, ${share}` : ''}`}
      style={styles.line}>
      {color ? <View style={[styles.swatch, { backgroundColor: color }]} /> : null}
      <ThemedText type="small" themeColor="textSecondary" style={styles.label}>
        {label}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={styles.number}>
        {text}
      </ThemedText>
      {share !== undefined && value !== 'unsupported' ? (
        <ThemedText type="small" style={[styles.number, styles.share]}>
          {share ?? '—'}
        </ThemedText>
      ) : null}
    </View>
  );
}

/** What fills the agent's context window, by part, with the parts Siso does not have yet marked. */
export function AgentContextCard({
  details,
  conversationId,
}: {
  details: AgentDetails;
  conversationId: string;
}) {
  const theme = useTheme();
  const { session } = useSession();
  const thread = useChatStore((state) => state.threads[conversationId]);
  const loadMessages = useChatStore((state) => state.loadMessages);

  // Already in the store when coming from the chat; loaded when opened from a link.
  useEffect(() => {
    if (!session) return;
    if (useChatStore.getState().threads[conversationId]?.status === 'ready') return;
    void loadMessages(session, conversationId);
  }, [session, conversationId, loadMessages]);

  const context = buildAgentContext(
    details,
    thread?.status === 'ready'
      ? thread.messages
          .filter((item) => item.status === 'sent')
          // The agent reads what was said in a voice message.
          .map((item) => ({ ...item, text: item.audio?.transcription ?? item.text }))
      : null
  );
  const usedShare = formatShare(context.used, context.window);
  const freeColor = theme.backgroundSelected;

  return (
    <View style={styles.section}>
      <SectionLabel>Context</SectionLabel>
      <View
        style={[
          styles.card,
          { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        ]}>
        <View style={styles.block}>
          <View style={styles.header}>
            <ThemedText style={styles.used}>{usedShare ? `${usedShare} used` : '—'}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.number}>
              {`${describe(context.used, formatTokens)} / ${describe(context.window, formatTokens)}`}
            </ThemedText>
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.bar}>
            {context.rows.map(({ key, value, color }) =>
              typeof value === 'number' && value > 0 ? (
                <View
                  key={key}
                  style={[styles.segment, { flexGrow: value, backgroundColor: color ?? freeColor }]}
                />
              ) : null
            )}
          </View>
          <Line label="Auto-compact at" value={context.autoCompactAt} format={formatTokens} />
          <ThemedText type="small" themeColor="textSecondary">
            {`Token counts are estimates. Each reply reads the last ${details.environment.historyMessages} messages, and older ones are left out.`}
          </ThemedText>
        </View>

        <View style={styles.block}>
          {context.rows.map(({ key, label, value, color }) => (
            <Line
              key={key}
              label={label}
              value={value}
              color={color ?? freeColor}
              share={formatShare(value, context.window)}
              format={formatTokens}
            />
          ))}
        </View>

        <View style={styles.block}>
          {context.deferred.map(({ key, label, value, color }) => (
            <Line
              key={key}
              label={label}
              value={value}
              color={color ?? freeColor}
              format={formatTokens}
            />
          ))}
        </View>

        <View style={styles.block}>
          {context.counts.map(({ key, label, value }) => (
            <Line key={key} label={label} value={value} />
          ))}
        </View>

        <View style={styles.block}>
          <Line label="Until auto-compact" value={context.untilAutoCompact} format={formatTokens} />
          <Line label="Compact session" value="unsupported" />
          <Line label="Last compacted" value={context.lastCompacted} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.two,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
    padding: Spacing.three,
    gap: Spacing.four,
  },
  block: {
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  used: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  bar: {
    flexDirection: 'row',
    height: 8,
    gap: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  // The minimum keeps small parts visible next to a very large window.
  segment: {
    flexBasis: 0,
    minWidth: 8,
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  swatch: {
    width: 12,
    height: 12,
    borderRadius: 3,
    marginRight: Spacing.one,
  },
  label: {
    flex: 1,
  },
  number: {
    fontVariant: ['tabular-nums'],
  },
  share: {
    minWidth: 56,
    textAlign: 'right',
  },
});
