import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { Pressable } from '@/components/pressable';
import { DANGER, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { getAgentMemory, MAX_AGENT_MEMORY_LENGTH, saveAgentMemory } from '@/lib/agents-api';
import { AGENT_COLORS } from '@/lib/frog';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';

type LoadState = 'loading' | 'ready' | 'error';

/**
 * What an agent remembers about you (`agents.memory_md`): one fact per line, written by the agent
 * when you tell it something worth keeping. Edit or clear it here when it got something wrong.
 */
export default function AgentMemoryScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const agent = useAgentsStore((state) => state.agents.find((item) => item.userId === id));

  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  /** Bumped by "Try again" to load once more. */
  const [loadKey, setLoadKey] = useState(0);

  useEffect(() => {
    if (!session || !id) return;
    let cancelled = false;
    getAgentMemory(session, id)
      .then((memory) => {
        if (cancelled) return;
        setSaved(memory);
        setDraft(memory);
        setLoadState('ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not load the memory');
        setLoadState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [session, id, loadKey]);

  const retry = useCallback(() => {
    setLoadState('loading');
    setError(null);
    setLoadKey((key) => key + 1);
  }, []);

  const save = async (memory: string) => {
    if (!session || !id || isSaving) return;
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const stored = await saveAgentMemory(session, id, memory);
      setSaved(stored);
      setDraft(stored);
      haptic('success');
      setNotice(stored ? 'Memory saved.' : 'Memory cleared.');
    } catch (err) {
      haptic('error');
      setError(err instanceof Error ? err.message : 'Could not save the memory');
    } finally {
      setIsSaving(false);
      setConfirmingClear(false);
    }
  };

  const handleClear = () => {
    if (!confirmingClear) {
      setConfirmingClear(true);
      return;
    }
    void save('');
  };

  const name = agent?.name ?? 'Your agent';
  const dirty = draft !== saved;

  return (
    <SubPage
      title="Memory"
      subtitle={`What ${name} remembers about you between chats.`}
      backHref="/new-chat">
      <View style={styles.form}>
        {agent ? (
          <View style={styles.agentRow}>
            <AgentAvatar color={agent.color} eyes={agent.eyes} size={44} />
            <ThemedText type="small" themeColor="textSecondary" style={styles.agentHint}>
              {name} saves facts here when you tell it something worth keeping. Fix or delete
              anything it got wrong, one fact per line.
            </ThemedText>
          </View>
        ) : null}

        {loadState === 'loading' ? <ActivityIndicator color={theme.text} style={styles.centered} /> : null}

        {loadState === 'error' ? (
          <View style={styles.centered}>
            <ThemedText type="small" style={styles.errorText}>
              {error}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={retry}
              style={[styles.secondaryButton, { borderColor: theme.text }]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          </View>
        ) : null}

        {loadState === 'ready' ? (
          <>
            <TextInput
              value={draft}
              onChangeText={(value) => {
                setDraft(value);
                setNotice(null);
                setConfirmingClear(false);
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              multiline
              textAlignVertical="top"
              maxLength={MAX_AGENT_MEMORY_LENGTH}
              placeholder={`Nothing yet. Tell ${name} something like "I'm reading Dune".`}
              placeholderTextColor={theme.textSecondary}
              accessibilityLabel={`${name}'s memory`}
              style={[
                styles.input,
                WebNoOutlineStyle,
                {
                  color: theme.text,
                  backgroundColor: theme.backgroundElement,
                  borderColor: focused ? theme.text : theme.backgroundSelected,
                },
              ]}
            />
            <ThemedText type="small" themeColor="textSecondary" style={styles.counter}>
              {draft.length} / {MAX_AGENT_MEMORY_LENGTH}
            </ThemedText>

            {error ? (
              <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
                {error}
              </ThemedText>
            ) : null}
            {notice ? (
              <ThemedText type="small" themeColor="textSecondary">
                {notice}
              </ThemedText>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={!dirty || isSaving}
              onPress={() => save(draft)}
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: AGENT_COLORS.blue },
                (!dirty || isSaving) && styles.disabled,
                pressed && styles.pressed,
              ]}>
              {isSaving ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <ThemedText type="smallBold" style={styles.primaryLabel}>
                  Save memory
                </ThemedText>
              )}
            </Pressable>

            {saved ? (
              <Pressable
                accessibilityRole="button"
                disabled={isSaving}
                haptic="warning"
                onPress={handleClear}
                style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}>
                <ThemedText type="smallBold" style={styles.errorText}>
                  {confirmingClear ? 'Tap again to clear everything' : 'Clear memory'}
                </ThemedText>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: Spacing.three,
  },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  agentHint: {
    flex: 1,
  },
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  input: {
    minHeight: 260,
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    fontSize: 15,
    lineHeight: 22,
  },
  counter: {
    alignSelf: 'flex-end',
  },
  primaryButton: {
    borderRadius: 999,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryLabel: {
    color: '#FFFFFF',
    fontSize: 17,
  },
  secondaryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  clearButton: {
    alignItems: 'center',
    paddingVertical: Spacing.two,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
