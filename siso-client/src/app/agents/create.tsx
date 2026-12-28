import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { AgentModelPicker } from '@/components/agent-model-picker';
import { Pressable } from '@/components/pressable';
import { DANGER, SectionLabel, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing, WebNoOutlineStyle } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import {
  type Agent,
  MAX_AGENT_DESCRIPTION_LENGTH,
  MAX_AGENT_HANDLE_LENGTH,
  MAX_AGENT_INSTRUCTIONS_LENGTH,
  MAX_AGENT_NAME_LENGTH,
  MIN_AGENT_HANDLE_LENGTH,
} from '@/lib/agents-api';
import { AuthApiError } from '@/lib/auth-api';
import {
  AGENT_COLOR_KEYS,
  AGENT_COLORS,
  type AgentColor,
  FROG_EYE_COUNT,
  frogUri,
} from '@/lib/frog';
import { haptic } from '@/lib/haptics';
import { useAgentsStore } from '@/store/agents-store';
import { useChatStore } from '@/store/chat-store';

const EYE_OPTIONS = Array.from({ length: FROG_EYE_COUNT }, (_, index) => index);

/** `Research Assistant` becomes `research_assistant`: a starting point for the @username. */
function handleFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_AGENT_HANDLE_LENGTH);
}

/** Usernames are shared by everyone, so a random ending keeps the ones we pick free. */
function withSuffix(handle: string, suffix: string): string {
  const base = handle.slice(0, MAX_AGENT_HANDLE_LENGTH - suffix.length - 1).replace(/_+$/, '');
  return `${base || 'agent'}_${suffix}`;
}

function randomSuffix(): string {
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
}

function randomItem<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/** `Agent 1`, or the first number none of the user's agents has yet. */
function nextAgentName(agents: Agent[]): string {
  const taken = new Set(agents.map((agent) => agent.name.toLowerCase()));
  let number = 1;
  while (taken.has(`agent ${number}`)) number += 1;
  return `Agent ${number}`;
}

function cleanHandle(raw: string): string {
  return raw
    .replace(/^@/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, MAX_AGENT_HANDLE_LENGTH);
}

type FieldProps = {
  label: string;
  optional?: boolean;
  children: React.ReactNode;
};

function Field({ label, optional, children }: FieldProps) {
  return (
    <View style={styles.field}>
      <SectionLabel>
        {label}
        {optional ? ' (optional)' : ''}
      </SectionLabel>
      {children}
    </View>
  );
}

/**
 * Everything is picked up front (name, @username, color and eyes), so creating an agent takes one
 * tap. Edit opens the same choices for changing.
 */
export default function CreateAgentScreen() {
  const theme = useTheme();
  const { session } = useSession();
  const agents = useAgentsStore((state) => state.agents);
  const loadAgents = useAgentsStore((state) => state.load);
  const loadModels = useAgentsStore((state) => state.loadModels);
  const createAgent = useAgentsStore((state) => state.create);
  const openDirectChat = useChatStore((state) => state.openDirectChat);

  const [isEditing, setIsEditing] = useState(false);
  const [color, setColor] = useState<AgentColor>(() => randomItem(AGENT_COLOR_KEYS));
  const [eyes, setEyes] = useState(() => randomItem(EYE_OPTIONS));
  const [suffix] = useState(randomSuffix);
  // `null` until edited; the picked values are used until then, and again when left empty.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [handleDraft, setHandleDraft] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  // `null` until picked: the server's default model.
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const modelList = useAgentsStore((state) => state.modelList);
  const model = modelDraft ?? modelList?.defaultModel ?? null;
  const modelName = modelList?.models.find((item) => item.id === model)?.name;
  const [focused, setFocused] = useState<string | null>(null);
  // Held while saving: the new agent joins the list first, which would move on to the next name.
  const [saving, setSaving] = useState<{ name: string; handle: string } | null>(null);
  const isSaving = saving !== null;
  const [formError, setFormError] = useState<string | null>(null);

  const accent = AGENT_COLORS[color];
  const autoName = nextAgentName(agents);
  const name = saving?.name ?? (nameDraft?.trim() || autoName);
  const nameHandle = handleFromName(name);
  // The @username follows the name until it is edited.
  const autoHandle =
    name === autoName || nameHandle.length < MIN_AGENT_HANDLE_LENGTH
      ? withSuffix(nameHandle, suffix)
      : nameHandle;
  const handle = saving?.handle ?? (handleDraft || autoHandle);

  // The next free "Agent N" needs the list, also when the page is opened from a link.
  useEffect(() => {
    if (session) {
      void loadAgents(session);
      // The picker shows its own error and retry; without the list the server uses its default.
      loadModels(session).catch(() => {});
    }
  }, [session, loadAgents, loadModels]);

  const inputStyle = useCallback(
    (key: string) => [
      styles.input,
      WebNoOutlineStyle,
      {
        color: theme.text,
        backgroundColor: theme.backgroundElement,
        borderColor: focused === key ? theme.textSecondary : theme.backgroundSelected,
      },
    ],
    [theme, focused]
  );

  const handleCreate = async () => {
    if (!session || isSaving) return;
    if (handle.length < MIN_AGENT_HANDLE_LENGTH) {
      haptic('error');
      setFormError(
        `The @username needs ${MIN_AGENT_HANDLE_LENGTH}-${MAX_AGENT_HANDLE_LENGTH} letters, numbers or underscores.`
      );
      return;
    }
    setSaving({ name, handle });
    setFormError(null);
    const input = {
      name,
      handle,
      description: description.trim(),
      instructions: instructions.trim(),
      color,
      eyes,
      ...(modelDraft ? { model: modelDraft } : {}),
    };
    try {
      const agent = await createAgent(session, input).catch((error: unknown) => {
        // A username we picked is ours to change when someone already has it.
        if (!handleDraft && error instanceof AuthApiError && error.status === 409) {
          return createAgent(session, { ...input, handle: withSuffix(handle, randomSuffix()) });
        }
        throw error;
      });
      haptic('success');
      try {
        const conversation = await openDirectChat(session, agent.userId);
        router.replace({ pathname: '/chat/[id]', params: { id: conversation.id } });
      } catch {
        // The agent exists; it is listed in New chat if the chat could not be opened right away.
        router.replace('/new-chat');
      }
    } catch (error) {
      haptic('error');
      setFormError(error instanceof Error ? error.message : 'Could not create the agent.');
      setSaving(null);
    }
  };

  const eyeButtons = useMemo(
    () =>
      EYE_OPTIONS.map((index) => {
        const selected = index === eyes;
        return (
          <Pressable
            key={index}
            accessibilityRole="radio"
            accessibilityLabel={`Eyes ${index + 1}`}
            accessibilityState={{ checked: selected }}
            onPress={() => setEyes(index)}
            style={({ pressed }) => [
              styles.eyeButton,
              {
                borderColor: selected ? accent : theme.backgroundSelected,
                backgroundColor: selected ? `${accent}26` : theme.background,
              },
              pressed && !selected && styles.pressed,
            ]}>
            <Image
              source={{ uri: frogUri(index, selected ? accent : theme.textSecondary, 'face') }}
              accessibilityIgnoresInvertColors
              contentFit="contain"
              style={styles.eyeImage}
            />
          </Pressable>
        );
      }),
    [eyes, accent, theme]
  );

  return (
    <SubPage
      title="Create agent"
      subtitle="Ready to go. Edit it if you like."
      backHref="/new-chat">
      <View style={styles.form}>
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
          ]}>
          <View style={styles.previewRow}>
            <AgentAvatar color={color} eyes={eyes} size={72} />
            <View style={styles.previewText}>
              <ThemedText numberOfLines={1} style={styles.previewTitle}>
                {name}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                @{handle}
              </ThemedText>
              {modelName ? (
                <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                  {modelName}
                </ThemedText>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isEditing ? 'Done editing' : 'Edit agent'}
              accessibilityState={{ expanded: isEditing }}
              onPress={() => setIsEditing((value) => !value)}
              hitSlop={8}
              style={({ pressed }) => [
                styles.editButton,
                { borderColor: theme.backgroundSelected, backgroundColor: theme.background },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">{isEditing ? 'Done' : 'Edit'}</ThemedText>
            </Pressable>
          </View>

          {isEditing ? (
            <>
              <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel="Color">
                {AGENT_COLOR_KEYS.map((key) => {
                  const selected = key === color;
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="radio"
                      accessibilityLabel={key}
                      accessibilityState={{ checked: selected }}
                      onPress={() => setColor(key)}
                      style={[
                        styles.swatchRing,
                        { borderColor: selected ? theme.text : 'transparent' },
                      ]}>
                      <View style={[styles.swatch, { backgroundColor: AGENT_COLORS[key] }]} />
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.eyes} accessibilityRole="radiogroup" accessibilityLabel="Eyes">
                {eyeButtons}
              </View>
            </>
          ) : null}
        </View>

        {isEditing ? (
          <>
            <Field label="Name">
              <TextInput
                value={nameDraft ?? autoName}
                onChangeText={setNameDraft}
                onFocus={() => setFocused('name')}
                onBlur={() => setFocused(null)}
                placeholder={autoName}
                placeholderTextColor={theme.textSecondary}
                maxLength={MAX_AGENT_NAME_LENGTH}
                returnKeyType="next"
                accessibilityLabel="Agent name"
                style={inputStyle('name')}
              />
            </Field>

            <Field label="Username">
              <View style={[...inputStyle('handle'), styles.handleBox]}>
                <ThemedText themeColor="textSecondary" style={styles.at}>
                  @
                </ThemedText>
                <TextInput
                  value={handleDraft ?? autoHandle}
                  onChangeText={(value) => setHandleDraft(cleanHandle(value))}
                  onFocus={() => setFocused('handle')}
                  onBlur={() => setFocused(null)}
                  placeholder={autoHandle}
                  placeholderTextColor={theme.textSecondary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={MAX_AGENT_HANDLE_LENGTH}
                  returnKeyType="next"
                  accessibilityLabel="Agent username"
                  style={[styles.handleInput, WebNoOutlineStyle, { color: theme.text }]}
                />
              </View>
            </Field>

            <AgentModelPicker value={model} onChange={setModelDraft} disabled={isSaving} />

            <Field label="Description" optional>
              <TextInput
                value={description}
                onChangeText={setDescription}
                onFocus={() => setFocused('description')}
                onBlur={() => setFocused(null)}
                placeholder="Summarizes articles, papers & notes"
                placeholderTextColor={theme.textSecondary}
                maxLength={MAX_AGENT_DESCRIPTION_LENGTH}
                returnKeyType="next"
                accessibilityLabel="Short description"
                style={inputStyle('description')}
              />
            </Field>

            <Field label="Instructions" optional>
              <TextInput
                value={instructions}
                onChangeText={setInstructions}
                onFocus={() => setFocused('instructions')}
                onBlur={() => setFocused(null)}
                placeholder="Define personality, rules, tone, and how this agent should respond…"
                placeholderTextColor={theme.textSecondary}
                maxLength={MAX_AGENT_INSTRUCTIONS_LENGTH}
                multiline
                textAlignVertical="top"
                accessibilityLabel="System instructions"
                style={[...inputStyle('instructions'), styles.multiline]}
              />
            </Field>
          </>
        ) : null}

        {formError ? (
          <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
            {formError}
          </ThemedText>
        ) : null}

        <Pressable
          accessibilityRole="button"
          disabled={isSaving}
          haptic="press"
          onPress={handleCreate}
          style={({ pressed }) => [
            styles.primaryButton,
            { backgroundColor: AGENT_COLORS.blue },
            (pressed || isSaving) && styles.pressed,
          ]}>
          {isSaving ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <ThemedText type="smallBold" style={styles.primaryLabel}>
              Create Agent
            </ThemedText>
          )}
        </Pressable>
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  form: {
    gap: Spacing.four,
  },
  card: {
    borderWidth: 1,
    borderRadius: 20,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  previewText: {
    flex: 1,
    gap: 2,
  },
  previewTitle: {
    fontSize: 17,
    fontWeight: '600',
    lineHeight: 22,
  },
  editButton: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  swatches: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  swatchRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  eyes: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  eyeButton: {
    width: 64,
    height: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeImage: {
    width: 56,
    height: 28,
  },
  field: {
    gap: Spacing.two,
  },
  input: {
    borderWidth: 1.5,
    borderRadius: 16,
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    fontSize: 16,
  },
  handleBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 0,
  },
  at: {
    fontSize: 16,
    marginRight: 6,
  },
  handleInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 14,
    fontSize: 16,
  },
  multiline: {
    minHeight: 120,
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
  pressed: {
    opacity: 0.65,
  },
  errorText: {
    color: DANGER,
  },
});
