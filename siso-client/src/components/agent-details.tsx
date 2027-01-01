import { router, useFocusEffect } from 'expo-router';
import { type SymbolViewProps } from 'expo-symbols';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AgentContextCard } from '@/components/agent-context-card';
import { Pressable } from '@/components/pressable';
import { DANGER, Group, Pill, Row, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { type AgentDetails, type AgentRunSummary, getAgentDetails } from '@/lib/agents-api';
import { formatReminderTime } from '@/lib/reminder-format';

type Capability = { title: string; subtitle: string; icon: SymbolViewProps['name'] };

/** Friendly names for the tools in siso-backend/src/lib/agent-tools.ts. */
const CAPABILITIES: Record<string, Capability> = {
  create_reminder: {
    title: 'Create reminders',
    subtitle: 'Posted in this chat when due',
    icon: { ios: 'bell.badge', android: 'add_alert', web: 'add_alert' },
  },
  list_reminders: {
    title: 'List reminders',
    subtitle: 'Reads the ones it has set',
    icon: { ios: 'list.bullet', android: 'list', web: 'list' },
  },
  update_reminder: {
    title: 'Change reminders',
    subtitle: 'New time, name or repeat',
    icon: { ios: 'pencil', android: 'edit', web: 'edit' },
  },
  cancel_reminder: {
    title: 'Cancel reminders',
    subtitle: 'Only ones set in this chat',
    icon: { ios: 'bell.slash', android: 'notifications_off', web: 'notifications_off' },
  },
  complete_reminder: {
    title: 'Mark reminders done',
    subtitle: 'When you say you did it',
    icon: { ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' },
  },
  snooze_reminder: {
    title: 'Ask again later',
    subtitle: 'When you need more time',
    icon: { ios: 'clock', android: 'schedule', web: 'schedule' },
  },
  add_memory: {
    title: 'Remember facts',
    subtitle: 'Saves what matters about you',
    icon: { ios: 'plus.circle', android: 'add_circle', web: 'add_circle' },
  },
  remove_memory: {
    title: 'Forget facts',
    subtitle: 'Removes wrong or old ones',
    icon: { ios: 'minus.circle', android: 'do_not_disturb_on', web: 'do_not_disturb_on' },
  },
  create_note: {
    title: 'Write notes',
    subtitle: 'Shown in your Notes tab',
    icon: { ios: 'square.and.pencil', android: 'edit_note', web: 'edit_note' },
  },
  read_note: {
    title: 'Read its notes',
    subtitle: 'Never the ones you wrote',
    icon: { ios: 'doc.text', android: 'description', web: 'description' },
  },
  update_note: {
    title: 'Update its notes',
    subtitle: 'Adds to, edits or rewrites them',
    icon: { ios: 'pencil', android: 'edit', web: 'edit' },
  },
  delete_note: {
    title: 'Delete its notes',
    subtitle: 'When you ask it to',
    icon: { ios: 'trash', android: 'delete', web: 'delete' },
  },
};

const OUTCOME_LABEL: Record<AgentRunSummary['outcome'], string> = {
  ok: 'OK',
  fallback: 'No answer',
  rate_limited: 'Rate limited',
  limit_reached: 'Monthly limit',
  not_configured: 'Not set up',
  error: 'Error',
};

function capability(name: string): Capability {
  return (
    CAPABILITIES[name] ?? {
      title: name.replace(/^mcp_/, '').replaceAll('_', ' '),
      subtitle: 'Tool',
      icon: { ios: 'wrench', android: 'build', web: 'build' },
    }
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** `- [k3f9a2] 2026-12-19: Likes sci-fi` becomes `• Likes sci-fi`; your own lines stay as written. */
function readableMemory(memory: string): string {
  return memory.trim().replace(/^- \[[a-z0-9]{1,12}\] \d{4}-\d{2}-\d{2}: /gm, '• ');
}

function describeRun(run: AgentRunSummary): string {
  if (run.trigger === 'reminder') return 'Sent on schedule';
  const parts = [`${(run.durationMs / 1000).toFixed(1)} s`, plural(run.modelCalls, 'model call')];
  if (run.model) parts.push(run.model);
  return parts.join(' · ');
}

function Stat({ value, label }: { value: number; label: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${value} ${label}`}
      style={[
        styles.stat,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
      ]}>
      <ThemedText style={styles.statValue}>{value}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
    </View>
  );
}

function TextCard({ text, empty }: { text: string; empty: string }) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.textCard,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
      ]}>
      <ThemedText selectable type="small" themeColor={text ? 'text' : 'textSecondary'}>
        {text || empty}
      </ThemedText>
    </View>
  );
}

/** An agent's usage, environment, instructions, memory, context, capabilities and latest activity. */
export function AgentDetailsSections({
  agentUserId,
  conversationId,
}: {
  agentUserId: string;
  conversationId: string;
}) {
  const theme = useTheme();
  const { session } = useSession();
  const [details, setDetails] = useState<AgentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Bumped by "Try again". */
  const [loadKey, setLoadKey] = useState(0);

  // On every focus, so it is current again after editing the memory or chatting.
  useFocusEffect(
    useCallback(() => {
      if (!session) return;
      let cancelled = false;
      getAgentDetails(session, agentUserId)
        .then((loaded) => {
          if (cancelled) return;
          setDetails(loaded);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load the agent');
        });
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- loadKey only asks for another load
    }, [session, agentUserId, loadKey])
  );

  if (!details) {
    return (
      <View style={styles.centered}>
        {error ? (
          <>
            <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
              {error}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setLoadKey((key) => key + 1);
              }}
              style={({ pressed }) => [
                styles.retryButton,
                { borderColor: theme.text },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          </>
        ) : (
          <ActivityIndicator color={theme.text} />
        )}
      </View>
    );
  }

  const {
    agent,
    environment,
    capabilities,
    mcpServers,
    usage,
    scheduledReminders,
    noteCount = 0,
    runs,
  } = details;
  const activeServers = mcpServers?.filter((server) => server.enabled) ?? [];

  return (
    <>
      {agent.description ? <ThemedText>{agent.description}</ThemedText> : null}

      <View style={styles.section}>
        <SectionLabel>{`Last ${usage.days} days`}</SectionLabel>
        <View style={styles.stats}>
          <Stat value={usage.runs} label="Replies" />
          <Stat value={usage.toolCalls} label="Tool uses" />
          <Stat value={usage.fallbacks + usage.toolErrors} label="Problems" />
        </View>
      </View>

      <View style={styles.section}>
        <SectionLabel>Environment</SectionLabel>
        <Group>
          <Row
            icon={{ ios: 'cpu', android: 'memory', web: 'memory' }}
            tint={TINTS.violet}
            title="Model"
            subtitle={environment.modelName}
            accessibilityLabel={`Model: ${environment.modelName}. Change model`}
            onPress={() => router.push({ pathname: '/agents/model', params: { id: agent.userId } })}
            trailing={
              environment.ready ? (
                <ThemedText type="smallBold" themeColor="textSecondary">
                  Change
                </ThemedText>
              ) : (
                <Pill label="Not set up" color={TINTS.amber} />
              )
            }
          />
          <Row
            icon={{ ios: 'globe', android: 'public', web: 'public' }}
            tint={TINTS.blue}
            title="Time zone"
            subtitle={environment.timeZone}
          />
          <Row
            icon={{ ios: 'slider.horizontal.3', android: 'tune', web: 'tune' }}
            tint={TINTS.amber}
            title="Limits"
            subtitle={`Reads the last ${environment.historyMessages} messages, up to ${plural(environment.maxModelCalls, 'model call')} per reply`}
          />
          <Row
            icon={{ ios: 'calendar', android: 'calendar_today', web: 'calendar_today' }}
            title="Created"
            subtitle={formatReminderTime(new Date(agent.createdAt))}
          />
        </Group>
      </View>

      <View style={styles.section}>
        <SectionLabel>Instructions</SectionLabel>
        <TextCard text={agent.instructions} empty="No instructions. It replies as a general assistant." />
      </View>

      <View style={styles.section}>
        <SectionLabel
          action={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Edit memory"
              hitSlop={8}
              onPress={() => router.push({ pathname: '/agents/memory', params: { id: agent.userId } })}>
              <ThemedText type="smallBold" themeColor="textSecondary">
                Edit
              </ThemedText>
            </Pressable>
          }>
          {`Memory · ${agent.memory.length} / ${environment.maxMemoryLength}`}
        </SectionLabel>
        <TextCard text={readableMemory(agent.memory)} empty="Nothing remembered yet." />
      </View>

      {mcpServers ? (
        <View style={styles.section}>
          <SectionLabel>Connected tools</SectionLabel>
          <Group>
            <Row
              icon={{ ios: 'puzzlepiece.extension', android: 'extension', web: 'extension' }}
              tint={TINTS.violet}
              title="MCP servers"
              subtitle={
                activeServers.length > 0
                  ? activeServers
                      .map(({ name, enabledTools }) => `${name} (${plural(enabledTools, 'tool')})`)
                      .join(', ')
                  : mcpServers.length > 0
                    ? 'Turned off'
                    : 'Link outside tools to this agent only'
              }
              onPress={() => router.push({ pathname: '/agents/mcp', params: { id: agent.userId } })}
            />
          </Group>
        </View>
      ) : null}

      <AgentContextCard details={details} conversationId={conversationId} />

      <View style={styles.section}>
        <SectionLabel>Capabilities</SectionLabel>
        <Group>
          {capabilities.map(({ name, uses }) => {
            const { title, subtitle, icon } = capability(name);
            return (
              <Row
                key={name}
                icon={icon}
                tint={TINTS.blue}
                title={title}
                subtitle={subtitle}
                trailing={
                  <ThemedText type="small" themeColor="textSecondary">
                    {uses > 0 ? `Used ${uses}×` : 'Not used'}
                  </ThemedText>
                }
              />
            );
          })}
        </Group>
      </View>

      {scheduledReminders > 0 || noteCount > 0 ? (
        <Group>
          {scheduledReminders > 0 ? (
            <Row
              icon={{ ios: 'clock', android: 'schedule', web: 'schedule' }}
              tint={TINTS.green}
              title={plural(scheduledReminders, 'upcoming reminder')}
              subtitle="See them in Automations"
              onPress={() => router.push('/automations')}
            />
          ) : null}
          {noteCount > 0 ? (
            <Row
              icon={{ ios: 'doc.text', android: 'description', web: 'description' }}
              tint={TINTS.amber}
              title={plural(noteCount, 'note')}
              subtitle="See them in Notes"
              onPress={() => router.push('/notes')}
            />
          ) : null}
        </Group>
      ) : null}

      <View style={styles.section}>
        <SectionLabel>Recent activity</SectionLabel>
        {runs.length > 0 ? (
          <Group>
            {runs.map((run) => (
              <View key={run.id} style={styles.run}>
                <View style={styles.runHeader}>
                  <ThemedText style={styles.runTitle}>
                    {run.trigger === 'reminder' ? 'Reminder' : 'Reply'}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.runTime}>
                    {formatReminderTime(new Date(run.startedAt))}
                  </ThemedText>
                  <Pill
                    label={OUTCOME_LABEL[run.outcome]}
                    color={run.outcome === 'ok' ? TINTS.green : TINTS.red}
                  />
                </View>
                <ThemedText type="small" themeColor="textSecondary">
                  {describeRun(run)}
                </ThemedText>
                {run.tools.length > 0 ? (
                  <View style={styles.pills}>
                    {run.tools.map((tool, index) => (
                      <Pill
                        key={index}
                        label={`${tool.label ?? capability(tool.name).title}${tool.ok ? '' : ' · failed'}`}
                        color={tool.ok ? TINTS.blue : TINTS.red}
                      />
                    ))}
                  </View>
                ) : null}
              </View>
            ))}
          </Group>
        ) : (
          <TextCard text="" empty="No activity yet. Send a message to see how it replies." />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  section: {
    gap: Spacing.two,
  },
  stats: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  stat: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
  },
  statValue: {
    fontSize: 24,
    lineHeight: 30,
    fontWeight: '700',
  },
  textCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
  },
  run: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    gap: Spacing.one,
  },
  runHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  runTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  runTime: {
    flex: 1,
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  errorText: {
    color: DANGER,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  pressed: {
    opacity: 0.65,
  },
});
